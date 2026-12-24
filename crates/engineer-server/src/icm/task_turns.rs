//! Follows the agent session of a managed task and keeps the task's record in
//! step with it, including turns a person starts from the session's chat.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use chrono::Utc;
use engineer_core::config::WorkspaceConfig;
use engineer_icm::error::IcmError;
use engineer_icm::model::{
    ManagedTask, ManagedTaskStatus, RunExecutionState, TaskDiffStats, TaskExecRecord,
    TaskExecStatus,
};
use tokio::sync::broadcast;

use crate::icm::git::{compute_task_diff, run_trunk_branch, task_branch_name, task_worktree_dir};
use crate::icm::runner::resolve_ws_target;
use crate::icm::settle::has_running_task;
use crate::icm::supervisor::{register_agent, Agent, RunKey};
use crate::icm::task_recovery::wait_for_run_lock;
use crate::{load_ws, AppState};

/// How long to wait before saving a turn again that could not be saved.
const SAVE_RETRY_INTERVAL: Duration = Duration::from_secs(2);
/// How often that is tried once the agent is gone.
const MAX_FAILURES: u32 = 150;

/// Identifies one attempt at a managed task.
pub(super) struct TaskSession {
    pub(super) run: RunKey,
    pub(super) task_id: String,
    pub(super) node_id: String,
    pub(super) node_attempt: u32,
    pub(super) task_exec_attempt: u32,
    /// The chat it takes place in, and the folder that chat is saved in.
    pub(super) session_id: String,
    pub(super) item_dir: PathBuf,
}

/// Records every turn of `session` until its agent session ends. `in_turn` says
/// whether the agent was given work when it started: its first turn can then end,
/// or fail, without ever being announced.
pub(super) fn follow_task_session(
    state: Arc<AppState>,
    session: TaskSession,
    mut in_turn: bool,
    mut turns: broadcast::Receiver<(bool, String)>,
) {
    let agent = Agent {
        node_id: session.node_id.clone(),
        attempt: session.node_attempt,
        task_id: Some(session.task_id.clone()),
        session_id: session.session_id.clone(),
        item_dir: session.item_dir.clone(),
    };
    let on_the_books = register_agent(&state, &session.run, agent);
    tokio::spawn(async move {
        let _on_the_books = on_the_books;
        // The last change until it is saved. Without it a task could count as running for as long
        // as its agent waits for the next message.
        let mut unsaved: Option<(bool, String)> = None;
        let mut failures = 0;
        let mut is_over = false;
        while !is_over || unsaved.is_some() {
            let change = tokio::select! {
                turn = turns.recv(), if !is_over => match turn {
                    Ok(turn) => Some(turn),
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => Some((false, "closed".to_owned())),
                },
                () = tokio::time::sleep(SAVE_RETRY_INTERVAL), if unsaved.is_some() => None,
            };
            if let Some((active, status)) = change {
                is_over = has_ended(&status);
                // A reopened agent reports being idle before it is given anything to do.
                let is_news = active || in_turn || is_over;
                // How a turn ended says more than that the session is over.
                let is_known = is_over && matches!(unsaved, Some((false, _)));
                in_turn = active;
                failures = 0;
                if is_news && !is_known {
                    unsaved = Some((active, status));
                }
            }
            let Some((active, status)) = &unsaved else {
                continue;
            };
            match record_turn(&state, &session, *active, status).await {
                Ok(()) => unsaved = None,
                Err(err) if failures == 0 => {
                    eprintln!(
                        "icm: could not record a turn of task '{}': {err}",
                        session.task_id
                    );
                    failures += 1;
                }
                // Without its agent, the task is marked as interrupted when the run can be read.
                Err(_) if is_over && failures >= MAX_FAILURES => break,
                Err(_) => failures += 1,
            }
        }
    });
}

/// Keeps the agent of a step's own chat on the books until its session ends.
pub(super) fn follow_step_session(
    state: &Arc<AppState>,
    run: &RunKey,
    agent: Agent,
    mut turns: broadcast::Receiver<(bool, String)>,
) {
    let on_the_books = register_agent(state, run, agent);
    tokio::spawn(async move {
        let _on_the_books = on_the_books;
        loop {
            match turns.recv().await {
                Ok((_, status)) if has_ended(&status) => break,
                Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => {}
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    });
}

/// Whether a turn change reports that the session is over.
fn has_ended(status: &str) -> bool {
    matches!(status, "closed" | "killed") || status.starts_with("error:")
}

/// What the end of an agent's turn means for its task. Only a turn that ran to
/// its end (`idle`) produces work to review.
fn turn_outcome(status: &str) -> (TaskExecStatus, Option<String>) {
    match status {
        "idle" => (TaskExecStatus::AwaitingReview, None),
        "killed" | "interrupted" => (
            TaskExecStatus::Interrupted,
            Some("The agent was stopped before it finished.".to_owned()),
        ),
        "closed" => (
            TaskExecStatus::Interrupted,
            Some("The agent session ended before the task was finished.".to_owned()),
        ),
        status => {
            let reason = status.strip_prefix("error:").unwrap_or(status).trim();
            (
                TaskExecStatus::Failed,
                Some(format!("The agent failed: {reason}")),
            )
        }
    }
}

/// Applies one turn change to the task's record. Turns of an attempt that has
/// been replaced are ignored, and a finished or queued task cannot be started.
pub(super) async fn record_turn(
    state: &AppState,
    session: &TaskSession,
    active: bool,
    status: &str,
) -> Result<(), String> {
    let TaskSession { run, task_id, .. } = session;
    let (work_item_id, run_id) = (&run.work_item_id, &run.run_id);
    let ws = load_ws(state, &run.workspace).map_err(|err| err.to_string())?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let lock = state.icm.run_lock(run).await;
    let describe = |err: IcmError| err.to_string();
    // Giving up here would leave the task marked as running with no agent behind it.
    let _locks = wait_for_run_lock(lock, &store, work_item_id, run_id)
        .await
        .map_err(describe)?;
    let mut exec_state = store
        .load_execution_state(work_item_id, run_id)
        .map_err(describe)?;
    let task = store
        .load_managed_task(work_item_id, run_id, task_id)
        .map_err(describe)?;

    let Some(record) = exec_state.tasks.get(task_id) else {
        return Ok(());
    };
    if record.task_exec_attempt != session.task_exec_attempt
        || record.executor_attempt != session.node_attempt
    {
        return Ok(());
    }
    let is_running = record.status == TaskExecStatus::Running;
    // The task's own status only matters for starting: whatever it says, a turn that
    // ends must be recorded, or the task counts as running for good.
    let can_continue = matches!(
        task.meta.status,
        ManagedTaskStatus::InProgress | ManagedTaskStatus::InReview | ManagedTaskStatus::Blocked
    ) && (record.status.is_stopped()
        || matches!(
            record.status,
            TaskExecStatus::AwaitingReview | TaskExecStatus::Conflict
        ));
    let (status, last_error) = match (active, is_running) {
        (true, false) if can_continue => (TaskExecStatus::Running, None),
        (false, true) => turn_outcome(status),
        _ => return Ok(()),
    };

    let diff_stats = if active {
        None
    } else {
        diff_stats(&ws, run_id, &task, record, &exec_state)
    };
    let updated = TaskExecRecord {
        status,
        last_error,
        diff_stats: diff_stats.or(record.diff_stats),
        updated_at: Some(Utc::now()),
        ..record.clone()
    };
    exec_state.tasks.insert(task_id.clone(), updated);
    exec_state.active =
        has_running_task(&exec_state) || !state.icm.supervisor.schedules(run).is_empty();
    store
        .save_execution_state(work_item_id, run_id, &exec_state)
        .map_err(describe)
}

/// Best effort: the diff view computes its own, so a failure here only leaves
/// the summary on the task as it was.
fn diff_stats(
    ws: &WorkspaceConfig,
    run_id: &str,
    task: &ManagedTask,
    record: &TaskExecRecord,
    exec_state: &RunExecutionState,
) -> Option<TaskDiffStats> {
    let task_id = &task.meta.id;
    let repo_name = record
        .repo
        .as_deref()
        .or(task.meta.target_repo.as_deref())?;
    let (repo_path, _) = resolve_ws_target(ws, repo_name).ok()?;
    let trunk_branch = exec_state
        .trunks
        .get(repo_name)
        .map(|trunk| trunk.trunk_branch.clone())
        .unwrap_or_else(|| run_trunk_branch(run_id));
    let task_branch = record
        .branch
        .clone()
        .unwrap_or_else(|| task_branch_name(run_id, task_id));
    let worktree = record
        .worktree_path
        .as_deref()
        .map(PathBuf::from)
        .unwrap_or_else(|| task_worktree_dir(&repo_path, run_id, task_id));
    let git_dir: &Path = if worktree.join(".git").exists() {
        &worktree
    } else {
        &repo_path
    };
    let diff = compute_task_diff(
        git_dir,
        &trunk_branch,
        &task_branch,
        &task.meta.target_paths,
        &[],
    )
    .ok()?;
    Some(TaskDiffStats {
        files_changed: diff.files_changed,
        additions: diff.additions,
        deletions: diff.deletions,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_finished_turn_produces_work_to_review() {
        for (status, expected) in [
            ("idle", TaskExecStatus::AwaitingReview),
            ("killed", TaskExecStatus::Interrupted),
            ("interrupted", TaskExecStatus::Interrupted),
            ("closed", TaskExecStatus::Interrupted),
            ("failed", TaskExecStatus::Failed),
            ("error:out of credit", TaskExecStatus::Failed),
        ] {
            let (outcome, reason) = turn_outcome(status);
            assert_eq!(outcome, expected, "{status:?}");
            assert_eq!(
                reason.is_none(),
                expected == TaskExecStatus::AwaitingReview,
                "{status:?}"
            );
        }
        let (_, reason) = turn_outcome("error:out of credit");
        assert_eq!(reason.as_deref(), Some("The agent failed: out of credit"));
    }
}
