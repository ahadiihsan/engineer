//! Brings the records and worktrees of a run in line with what happened to it. Done whenever
//! ecplane loads a whole run to change it, so it does not matter who changed the run before, or
//! whether ecplane was running at the time.

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use chrono::{DateTime, Utc};
use engineer_icm::model::{ManagedTask, ManagedTaskStatus, RunExecutionState, TaskExecStatus};
use engineer_icm::{validate_slug, OpenRun};

use crate::icm::check_runner::start_due_checks;
use crate::icm::git::{release_moved_worktree, task_worktree_dir};
use crate::icm::supervisor::{agents_called_off, mark_unsaved, stop_agents, RunKey};
use crate::{load_ws, AppState};

const QUARANTINE_DIR_NAME: &str = ".icm-quarantine";
const CALLED_OFF: &str = "The agent was stopped because its work was called off.";
const AGENT_GONE: &str = "The agent is no longer running.";

/// Stops the agents whose work was called off, sets aside the worktrees of tasks that have to be
/// reconciled, marks tasks that count as running without an agent as interrupted, and starts the
/// checks that are due. The caller must hold the run's lock inside this process too.
///
/// Problems are logged rather than returned: whatever the run was opened for can still go ahead,
/// and it is tried again later.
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
            let worktree = Path::new(path);
            if is_set_aside(worktree) || !worktree.exists() {
                return None;
            }
            let moved = check_worktree(state, key, worktree, task_id)
                .and_then(|()| set_aside(open, worktree, task_id));
            moved
                .map_err(|why| {
                    eprintln!("icm: the worktree of task '{task_id}' stays where it is: {why}");
                })
                .ok()
        });
        if let Some(path) = moved_to {
            record.worktree_path = Some(path.to_string_lossy().into_owned());
            record.updated_at = Some(now);
        }
    }
    settled.active = has_running_task(&settled) || !supervisor.schedules(key).is_empty();

    if settled != open.execution {
        if let Err(err) = open.save_execution(settled) {
            if mark_unsaved(state, key) {
                eprintln!(
                    "icm: could not record what the agents of run '{}' did: {err}",
                    key.run_id
                );
            }
            return;
        }
    }
    supervisor.mark_settled(key);
    start_due_checks(state, key, open);
}

pub(super) fn has_running_task(execution: &RunExecutionState) -> bool {
    let mut records = execution.tasks.values();
    records.any(|record| record.status == TaskExecStatus::Running)
}

fn find<'t>(tasks: &'t [ManagedTask], id: &str) -> Option<&'t ManagedTask> {
    tasks.iter().find(|task| task.meta.id == id)
}

fn is_set_aside(worktree: &Path) -> bool {
    let mut parts = worktree.components();
    parts.any(|part| part.as_os_str() == QUARANTINE_DIR_NAME)
}

/// Makes sure that `worktree` is the folder ecplane made for this task. The path comes from a file
/// that others can write, and moving any other folder could take away somebody's work.
fn check_worktree(
    state: &AppState,
    key: &RunKey,
    worktree: &Path,
    task_id: &str,
) -> Result<(), String> {
    validate_slug(task_id).map_err(|err| err.to_string())?;
    let ws = load_ws(state, &key.workspace).map_err(|err| err.to_string())?;
    let is_folder = fs::symlink_metadata(worktree).is_ok_and(|found| found.is_dir());
    let is_own = |repo: &Path| {
        let repo = repo.canonicalize()?;
        let own = task_worktree_dir(&repo, &key.run_id, task_id);
        std::io::Result::Ok(worktree.canonicalize()? == own)
    };
    let mut repos = ws.targets.iter().map(|target| target.path.as_path());
    if is_folder && repos.any(|repo| is_own(repo).unwrap_or(false)) {
        return Ok(());
    }
    Err(format!("'{}' is not its worktree", worktree.display()))
}

/// Moves the worktree of a task out of the way, so that a new attempt starts clean and nothing in
/// the old one is lost. Returns where it is now.
fn set_aside(open: &OpenRun<'_>, worktree: &Path, task_id: &str) -> Result<PathBuf, String> {
    let run_dir = open.dir().map_err(|err| err.to_string())?;
    // A folder can only be renamed within one file system, so the second place is next to it.
    let roots = [Some(run_dir.as_path()), worktree.parent()];
    let mut problem = String::new();
    for root in roots.into_iter().flatten() {
        let root = root.join(QUARANTINE_DIR_NAME);
        match move_into(&root, worktree, open.run.epoch, task_id) {
            Ok(moved) => {
                if let Err(err) = release_moved_worktree(&moved) {
                    eprintln!("icm: could not free the branch of task '{task_id}': {err}");
                }
                return Ok(moved);
            }
            Err(err) => problem = err.to_string(),
        }
    }
    Err(problem)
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
