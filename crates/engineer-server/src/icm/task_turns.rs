//! Follows the agent session of a managed task and keeps the task's record in
//! step with it, including turns a person starts from the session's chat.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use chrono::Utc;
use engineer_core::config::WorkspaceConfig;
use engineer_icm::error::IcmError;
use engineer_icm::model::{
    ManagedTask, ManagedTaskStatus, RunExecutionState, TaskDiffStats, TaskExecRecord,
    TaskExecStatus,
};
use tokio::sync::broadcast;

use crate::icm::git::{compute_task_diff, run_trunk_branch, task_branch_name, task_worktree_dir};
use crate::icm::handlers_runs::run_lock_key;
use crate::icm::runner::resolve_ws_target;
use crate::icm::task_recovery::wait_for_run_lock;
use crate::{load_ws, AppState};

/// Identifies one attempt at a managed task.
pub(super) struct TaskSession {
    pub(super) workspace: String,
    pub(super) work_item_id: String,
    pub(super) run_id: String,
    pub(super) task_id: String,
    pub(super) node_attempt: u32,
    pub(super) task_exec_attempt: u32,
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
    tokio::spawn(async move {
        loop {
            let (active, status) = match turns.recv().await {
                Ok(turn) => turn,
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => (false, "closed".to_owned()),
            };
            let ended =
                matches!(status.as_str(), "closed" | "killed") || status.starts_with("error:");
            // A reopened agent reports being idle before it is given anything to do.
            if active || in_turn || ended {
                if let Err(err) = record_turn(&state, &session, active, &status).await {
                    eprintln!(
                        "icm: could not record a turn of task '{}': {err}",
                        session.task_id
                    );
                }
            }
            if ended {
                break;
            }
            in_turn = active;
        }
    });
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
    let TaskSession {
        work_item_id,
        run_id,
        task_id,
        ..
    } = session;
    let ws = load_ws(state, &session.workspace).map_err(|err| err.to_string())?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let lock = state
        .icm
        .run_lock(&run_lock_key(&session.workspace, work_item_id, run_id))
        .await;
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
    exec_state.active = exec_state
        .tasks
        .values()
        .any(|record| record.status == TaskExecStatus::Running);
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
