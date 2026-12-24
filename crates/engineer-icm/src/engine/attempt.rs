//! Finding and creating the attempts of a node.

use crate::error::{IcmError, Result};
use crate::model::{
    GovernanceState, InternalTask, InternalTaskStatus, NodeDef, NodeExecStatus, NodeExecution,
    WorkflowDef, WorkflowRun,
};

pub(super) fn find_node<'a>(wf: &'a WorkflowDef, node_id: &str) -> Result<&'a NodeDef> {
    wf.node(node_id).ok_or_else(|| {
        IcmError::NotFound(format!(
            "node '{node_id}' not found in workflow '{}'",
            wf.id
        ))
    })
}

pub(super) fn check_expected_attempt(
    run: &WorkflowRun,
    node_id: &str,
    expected_attempt: u32,
) -> Result<usize> {
    let (idx, current) = run
        .executions
        .iter()
        .enumerate()
        .filter(|(_, e)| e.node_id == node_id)
        .max_by_key(|(_, e)| e.attempt)
        .map(|(i, e)| (i, e.attempt))
        .ok_or_else(|| IcmError::NotFound(format!("execution not found for node '{node_id}'")))?;
    if current != expected_attempt {
        return Err(IcmError::StaleAttempt {
            node_id: node_id.to_owned(),
            expected: expected_attempt,
            current,
        });
    }
    Ok(idx)
}

pub(super) fn execution_at(run: &WorkflowRun, idx: usize) -> Result<&NodeExecution> {
    run.executions
        .get(idx)
        .ok_or_else(|| IcmError::NotFound("node execution index out of bounds".to_owned()))
}

pub(super) fn execution_at_mut(run: &mut WorkflowRun, idx: usize) -> Result<&mut NodeExecution> {
    run.executions
        .get_mut(idx)
        .ok_or_else(|| IcmError::NotFound("node execution index out of bounds".to_owned()))
}

pub(super) fn make_execution(
    node: &NodeDef,
    attempt: u32,
    epoch: u32,
    status: NodeExecStatus,
    revision_reason: Option<String>,
) -> NodeExecution {
    let internal_tasks: Vec<InternalTask> = node
        .task_policy
        .internal_tasks
        .iter()
        .map(|tpl| InternalTask {
            id: tpl.id.clone(),
            title: tpl.title.clone(),
            required: tpl.required,
            allow_waiver: tpl.allow_waiver,
            status: InternalTaskStatus::Pending,
            waiver_reason: None,
            waived_by: None,
            updated_at: None,
        })
        .collect();

    NodeExecution {
        node_id: node.id.clone(),
        attempt,
        epoch,
        status,
        cancel_reason: None,
        blocked_reason: None,
        governance_state: GovernanceState::NotRequired,
        internal_tasks,
        result: None,
        approvals: Vec::new(),
        revision_reason,
        started_at: None,
        completed_at: None,
    }
}

/// Ensures `node_id` has a non-superseded execution in the current epoch,
/// allocating `attempt = prev + 1` if its latest execution is `Superseded`.
/// Returns the index of the latest execution.
pub(super) fn ensure_current_epoch_execution(
    run: &mut WorkflowRun,
    node: &NodeDef,
    initial_status: NodeExecStatus,
) -> Option<usize> {
    let latest_info = run
        .executions
        .iter()
        .enumerate()
        .filter(|(_, e)| e.node_id == node.id)
        .max_by_key(|(_, e)| e.attempt)
        .map(|(i, e)| (i, e.attempt, e.status));

    match latest_info {
        Some((_, prev_attempt, NodeExecStatus::Superseded)) => {
            let new_exec = make_execution(node, prev_attempt + 1, run.epoch, initial_status, None);
            let idx = run.executions.len();
            run.executions.push(new_exec);
            Some(idx)
        }
        Some((idx, _, _)) => Some(idx),
        None => {
            let new_exec = make_execution(node, 1, run.epoch, initial_status, None);
            let idx = run.executions.len();
            run.executions.push(new_exec);
            Some(idx)
        }
    }
}
