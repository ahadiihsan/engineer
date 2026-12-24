//! Keeps managed tasks from getting stuck when their agent stops, crashes, or
//! never starts.

use std::sync::Arc;
use std::time::Duration;

use chrono::{DateTime, Utc};
use engineer_core::config::{GlobalConfig, WorkspaceConfig};
use engineer_icm::error::IcmError;
use engineer_icm::model::{
    ManagedTask, ManagedTaskStatus, NodeDef, RunExecutionState, TaskExecRecord, TaskExecStatus,
};
use engineer_icm::store::RunFileLock;
use engineer_icm::IcmStore;
use tokio::sync::{Mutex, OwnedMutexGuard};

use crate::icm::runner::task_in_node_scope;
use crate::icm::settle::has_running_task;
use crate::AppState;

const LOCK_RETRY_INTERVAL: Duration = Duration::from_millis(250);
/// Only another process can hold a lock while ecplane starts, and it does not wait long for that.
const STARTUP_LOCK_TIMEOUT_MS: u64 = 1_000;

/// Marks the tasks that were running when ecplane stopped as interrupted, in every workspace.
/// Nothing is started again by itself. What cannot be read is logged and skipped: whoever opens
/// that run later puts it right (see [`crate::icm::settle`]).
pub(crate) fn recover_interrupted_tasks(state: &AppState) {
    let global = match GlobalConfig::load(&state.global_config_path) {
        Ok(global) => global,
        Err(err) => {
            eprintln!("icm: could not look for interrupted tasks: {err}");
            return;
        }
    };
    for (name, dir) in &global.workspaces {
        let recovered = WorkspaceConfig::load_from_dir(dir)
            .map_err(|err| err.to_string())
            .and_then(|ws| {
                let store = state.icm.store_for(&state.global_config_path, &ws);
                recover_workspace(&store).map_err(|err| err.to_string())
            });
        if let Err(err) = recovered {
            eprintln!("icm: could not look for interrupted tasks in '{name}': {err}");
        }
    }
}

fn recover_workspace(store: &IcmStore) -> Result<(), IcmError> {
    for work_item_id in store.work_item_ids()? {
        let run_ids = match store.run_ids(&work_item_id) {
            Ok(run_ids) => run_ids,
            Err(err) => {
                eprintln!("icm: could not look for interrupted tasks in '{work_item_id}': {err}");
                continue;
            }
        };
        for run_id in run_ids {
            if let Err(err) = recover_run(store, &work_item_id, &run_id) {
                eprintln!("icm: could not look for interrupted tasks in run '{run_id}': {err}");
            }
        }
    }
    Ok(())
}

fn recover_run(store: &IcmStore, work_item_id: &str, run_id: &str) -> Result<(), IcmError> {
    let saved = store.load_execution_state(work_item_id, run_id)?;
    if !saved.active && !has_running_task(&saved) {
        return Ok(());
    }
    let _lock = store.acquire_run_lock(work_item_id, run_id, STARTUP_LOCK_TIMEOUT_MS)?;
    let mut execution = store.load_execution_state(work_item_id, run_id)?;
    for record in execution.tasks.values_mut() {
        if record.status == TaskExecStatus::Running {
            record.status = TaskExecStatus::Interrupted;
            record.last_error = Some("ecplane stopped while the agent was working.".to_owned());
            record.updated_at = Some(Utc::now());
        }
    }
    execution.active = false;
    store.save_execution_state(work_item_id, run_id, &execution)
}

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
