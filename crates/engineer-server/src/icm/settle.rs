//! Brings the records and worktrees of a run in line with what happened to it. Done whenever
//! ecplane opens a run for a change, so it does not matter who changed the run before, or whether
//! ecplane was running at the time.

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use chrono::{DateTime, Utc};
use engineer_icm::model::{ManagedTask, ManagedTaskStatus, RunExecutionState, TaskExecStatus};
use engineer_icm::OpenRun;

use crate::icm::git::release_moved_worktree;
use crate::icm::supervisor::{agents_called_off, stop_agents, RunKey};
use crate::AppState;

const QUARANTINE_DIR_NAME: &str = ".icm-quarantine";
const CALLED_OFF: &str = "The agent was stopped because its work was called off.";
const AGENT_GONE: &str = "The agent is no longer running.";

/// Stops the agents whose work was called off, sets aside the worktrees of tasks that have to be
/// reconciled, and marks tasks that count as running without an agent as interrupted. The caller
/// must hold the run's lock inside this process too.
///
/// Problems are logged rather than returned: whatever the run was opened for can still go ahead,
/// and the next one to open it tries again.
pub(super) async fn settle(
    state: &Arc<AppState>,
    key: &RunKey,
    open: &mut OpenRun<'_>,
    now: DateTime<Utc>,
) {
    let find_task = |id: &str| find(&open.tasks, id).cloned();
    let called_off = agents_called_off(state, key, &open.run, find_task).await;
    stop_agents(state, key, &called_off);

    let supervisor = &state.icm.supervisor;
    let agents = supervisor.agents(key);
    let working: BTreeSet<&str> = agents.iter().filter_map(|a| a.task_id.as_deref()).collect();
    let stopped: BTreeSet<&str> = called_off
        .iter()
        .filter_map(|a| a.task_id.as_deref())
        .collect();

    let mut settled = open.execution.clone();
    for (task_id, record) in &mut settled.tasks {
        if record.status == TaskExecStatus::Running && !working.contains(task_id.as_str()) {
            let was_called_off = stopped.contains(task_id.as_str())
                || record
                    .executor_node_id
                    .as_deref()
                    .is_some_and(|node| open.run.is_called_off(node, record.executor_attempt));
            let why = if was_called_off {
                CALLED_OFF
            } else {
                AGENT_GONE
            };
            record.status = TaskExecStatus::Interrupted;
            record.last_error = Some(why.to_owned());
            record.updated_at = Some(now);
        }
        let must_be_reconciled = find(&open.tasks, task_id)
            .is_some_and(|task| task.meta.status == ManagedTaskStatus::ReconciliationRequired);
        if !must_be_reconciled {
            continue;
        }
        let moved_to = record.worktree_path.as_deref().and_then(|path| {
            let run_dir = open.dir().ok()?;
            set_aside_worktree(&run_dir, Path::new(path), open.run.epoch, task_id)
        });
        if let Some(path) = moved_to {
            record.worktree_path = Some(path.to_string_lossy().into_owned());
            record.updated_at = Some(now);
        }
    }
    settled.active = has_running_task(&settled) || !supervisor.schedules(key).is_empty();

    if settled != open.execution {
        if let Err(err) = open.save_execution(settled) {
            eprintln!(
                "icm: could not record what the agents of run '{}' did: {err}",
                key.run_id
            );
        }
    }
    supervisor.mark_settled(key);
}

pub(super) fn has_running_task(execution: &RunExecutionState) -> bool {
    let mut records = execution.tasks.values();
    records.any(|record| record.status == TaskExecStatus::Running)
}

fn find<'t>(tasks: &'t [ManagedTask], id: &str) -> Option<&'t ManagedTask> {
    tasks.iter().find(|task| task.meta.id == id)
}

/// Moves the worktree of a task out of the way, so that a new attempt starts clean and nothing in
/// the old one is lost. Returns where it is now, or nothing if it stayed where it was.
fn set_aside_worktree(
    run_dir: &Path,
    worktree: &Path,
    epoch: u32,
    task_id: &str,
) -> Option<PathBuf> {
    let is_set_aside = worktree
        .components()
        .any(|part| part.as_os_str() == QUARANTINE_DIR_NAME);
    if is_set_aside || !worktree.exists() {
        return None;
    }
    // A folder can only be renamed within one file system, so the second place is next to it.
    let roots = [Some(run_dir), worktree.parent()];
    let mut problem = String::new();
    for root in roots.into_iter().flatten() {
        match move_into(&root.join(QUARANTINE_DIR_NAME), worktree, epoch, task_id) {
            Ok(moved) => {
                if let Err(err) = release_moved_worktree(&moved) {
                    eprintln!("icm: could not free the branch of task '{task_id}': {err}");
                }
                return Some(moved);
            }
            Err(err) => problem = err.to_string(),
        }
    }
    eprintln!("icm: could not set aside the worktree of task '{task_id}': {problem}");
    None
}

fn move_into(root: &Path, worktree: &Path, epoch: u32, task_id: &str) -> std::io::Result<PathBuf> {
    fs::create_dir_all(root)?;
    let name = format!("epoch-{epoch}-{task_id}");
    let numbered = (2u32..).map(|n| format!("{name}-{n}"));
    let mut names = std::iter::once(name.clone()).chain(numbered);
    let target = names
        .find_map(|name| Some(root.join(name)).filter(|path| !path.exists()))
        .ok_or_else(|| std::io::Error::other("no free folder name"))?;
    fs::rename(worktree, &target)?;
    Ok(target)
}
