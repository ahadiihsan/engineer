//! Keeps managed tasks from getting stuck when their agent stops, crashes, or
//! never starts.

use std::sync::Arc;
use std::time::Duration;

use chrono::{DateTime, Utc};
use engineer_icm::error::IcmError;
use engineer_icm::model::{
    ManagedTask, ManagedTaskStatus, NodeDef, RunExecutionState, TaskExecRecord, TaskExecStatus,
};
use engineer_icm::store::RunFileLock;
use engineer_icm::IcmStore;
use tokio::sync::{Mutex, OwnedMutexGuard};

use crate::icm::runner::task_in_node_scope;

const LOCK_RETRY_INTERVAL: Duration = Duration::from_millis(250);

/// Puts the tasks of `node` whose last attempt failed or was stopped back in the
/// queue and returns the ones that changed. Called when a person starts
/// execution, never by the runner itself, so a failing task cannot loop.
pub(super) fn requeue_stopped_tasks(
    tasks: &[ManagedTask],
    exec_state: &RunExecutionState,
    node: &NodeDef,
    now: DateTime<Utc>,
) -> Vec<ManagedTask> {
    let task_group = node
        .task_policy
        .managed_tasks
        .as_ref()
        .and_then(|policy| policy.task_group.as_deref());
    tasks
        .iter()
        .filter(|task| {
            task.meta.status == ManagedTaskStatus::InProgress
                && task_in_node_scope(task, &node.id, task_group)
                && exec_state
                    .tasks
                    .get(&task.meta.id)
                    .is_some_and(|rec| rec.status.is_stopped())
        })
        .map(|task| {
            let mut queued = task.clone();
            queued.meta.status = ManagedTaskStatus::Open;
            queued.meta.updated_at = now;
            queued
        })
        .collect()
}

/// Records that the runner could not launch `task`, so the reason is visible and
/// the runner does not try the same launch again on its next tick.
pub(super) fn record_launch_failure(
    task: &mut ManagedTask,
    exec_state: &mut RunExecutionState,
    node: &NodeDef,
    node_attempt: u32,
    reason: String,
    now: DateTime<Utc>,
) {
    task.meta.status = ManagedTaskStatus::InProgress;
    task.meta.updated_at = now;
    let record = exec_state
        .tasks
        .entry(task.meta.id.clone())
        .or_insert_with(|| TaskExecRecord {
            task_id: task.meta.id.clone(),
            status: TaskExecStatus::Failed,
            task_exec_attempt: 0,
            executor_attempt: node_attempt,
            executor_node_id: Some(node.id.clone()),
            repo: task.meta.target_repo.clone(),
            branch: None,
            worktree_path: None,
            dirty_worktree: false,
            existing_commits: Vec::new(),
            scope_violations: Vec::new(),
            diff_stats: None,
            last_error: None,
            updated_at: None,
        });
    record.status = TaskExecStatus::Failed;
    record.last_error = Some(reason);
    record.updated_at = Some(now);
}

/// Waits for the run lock however long another process holds it. For results
/// that would otherwise be lost, not for requests that somebody is waiting on.
/// `in_process` is released between tries so those requests can still answer.
pub(super) async fn wait_for_run_lock(
    in_process: Arc<Mutex<()>>,
    store: &IcmStore,
    work_item_id: &str,
    run_id: &str,
) -> Result<(OwnedMutexGuard<()>, RunFileLock), IcmError> {
    loop {
        let guard = Arc::clone(&in_process).lock_owned().await;
        match store.acquire_run_lock(work_item_id, run_id, 0) {
            Ok(file_lock) => return Ok((guard, file_lock)),
            Err(IcmError::LockBusy(_)) => drop(guard),
            Err(err) => return Err(err),
        }
        tokio::time::sleep(LOCK_RETRY_INTERVAL).await;
    }
}
