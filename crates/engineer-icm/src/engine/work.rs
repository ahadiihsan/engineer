//! Starting a run and working on one of its steps.

use std::collections::BTreeMap;

use chrono::{DateTime, Utc};

use crate::engine::attempt::{
    check_expected_attempt, execution_at, execution_at_mut, find_node, make_execution,
};
use crate::engine::command::RunFacts;
use crate::engine::finish::ensure_way_forward;
use crate::engine::join::settle_downstream_joins;
use crate::engine::propagate::propagate_from;
use crate::engine::status::{any_latest_in_human_wait, recompute_run_status};
use crate::error::{IcmError, Result};
use crate::model::{
    CancelReason, EdgeKind, EdgeState, GovernanceState, IcmWorkItem, InputResolutionStatus,
    InternalTaskStatus, NodeDef, NodeExecStatus, NodeExecution, NodeKind, PinnedPolicyRef,
    ResolvedInput, RunExecutionState, RunStatus, WorkflowDef, WorkflowRun,
};

/// Initializes a new [`WorkflowRun`] at `epoch = 1`, completes the unique
/// `Start` node, and propagates forward activation to initial nodes.
pub fn start_run(
    run_id: String,
    work_item: &IcmWorkItem,
    wf: &WorkflowDef,
    pinned_policies: BTreeMap<String, PinnedPolicyRef>,
    now: DateTime<Utc>,
) -> Result<WorkflowRun> {
    let start_nodes: Vec<&NodeDef> = wf
        .nodes
        .iter()
        .filter(|n| matches!(n.kind, NodeKind::Start))
        .collect();
    let start_node = match start_nodes.as_slice() {
        [only] => *only,
        [] => {
            return Err(IcmError::ValidationFailed(
                "workflow has no Start node".to_owned(),
            ));
        }
        _ => {
            return Err(IcmError::ValidationFailed(format!(
                "workflow has {} Start nodes; expected 1",
                start_nodes.len()
            )));
        }
    };

    let executions: Vec<NodeExecution> = wf
        .nodes
        .iter()
        .map(|node| make_execution(node, 1, 1, NodeExecStatus::Pending, None))
        .collect();

    let mut edge_states = BTreeMap::new();
    for edge in &wf.edges {
        if edge.kind == EdgeKind::Forward {
            edge_states.insert(edge.id.clone(), EdgeState::Pending);
        }
    }

    let mut run = WorkflowRun {
        id: run_id,
        work_item_id: work_item.id.clone(),
        workflow_id: wf.id.clone(),
        workflow_scope: wf.scope,
        workflow_version: wf.version,
        epoch: 1,
        status: RunStatus::Active,
        pinned_policies,
        executions,
        edge_states,
        revisions: Vec::new(),
        reconciliation_items: Vec::new(),
        created_at: now,
        updated_at: now,
    };

    if let Some(exec) = run.latest_execution_mut(&start_node.id) {
        exec.status = NodeExecStatus::Completed;
        exec.started_at = Some(now);
        exec.completed_at = Some(now);
    }

    let execution = RunExecutionState::default();
    let facts = RunFacts {
        workflow: wf,
        work_item,
        tasks: &[],
        execution: &execution,
    };
    propagate_from(
        &mut run,
        &facts,
        &start_node.id,
        None,
        GovernanceState::NotRequired,
        &|_: &str| false,
        now,
    );
    run.updated_at = now;
    recompute_run_status(&mut run, wf);
    ensure_way_forward(None, &run, &facts, &start_node.id)?;
    Ok(run)
}

/// Validates all input contracts for `node_id` and transitions it from
/// `Ready | Blocked` to `Running` (or `AwaitingApproval` for `Approval` nodes).
///
/// Any `MissingRequired | ExcludedByPolicy | Superseded | Unapproved | RejectedProducer`
/// input (or `ProducerNotActivated` when required and `!allow_if_branch_not_taken`)
/// transitions the node to `Blocked`, records `blocked_reason`, updates `run.updated_at`,
/// and returns [`IcmError::InputBlocked`].
pub(super) fn start_node(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    node_id: &str,
    expected_attempt: u32,
    resolved_inputs: &[ResolvedInput],
    now: DateTime<Utc>,
) -> Result<()> {
    let node = find_node(wf, node_id)?;
    let idx = check_expected_attempt(run, node_id, expected_attempt)?;
    let current_status = execution_at(run, idx)?.status;

    if !matches!(
        current_status,
        NodeExecStatus::Ready | NodeExecStatus::Blocked
    ) {
        return Err(IcmError::InvalidTransition(format!(
            "cannot start node '{node_id}' from status {current_status:?}"
        )));
    }

    let mut blocking_reasons = Vec::new();
    for ri in resolved_inputs {
        let allow_not_taken = node
            .inputs
            .iter()
            .find(|r| r.node_id == ri.node_id && r.path == ri.path)
            .is_some_and(|r| r.allow_if_branch_not_taken);

        let is_blocking = match ri.status {
            InputResolutionStatus::Resolved | InputResolutionStatus::MissingOptional => false,
            InputResolutionStatus::ProducerNotActivated => ri.required && !allow_not_taken,
            InputResolutionStatus::MissingRequired
            | InputResolutionStatus::ExcludedByPolicy
            | InputResolutionStatus::Superseded
            | InputResolutionStatus::Unapproved
            | InputResolutionStatus::RejectedProducer => true,
        };

        if is_blocking {
            let detail = ri
                .message
                .as_deref()
                .map(|m| format!(": {m}"))
                .unwrap_or_default();
            blocking_reasons.push(format!(
                "{}/{} ({:?}){detail}",
                ri.node_id, ri.path, ri.status
            ));
        }
    }

    // Fail closed if any declared required input was omitted from resolved_inputs.
    for req in &node.inputs {
        if !req.required {
            continue;
        }
        let provided = resolved_inputs
            .iter()
            .any(|ri| ri.node_id == req.node_id && ri.path == req.path);
        if !provided {
            blocking_reasons.push(format!(
                "{}/{} (MissingRequired): omitted from resolved_inputs",
                req.node_id, req.path
            ));
        }
    }

    if !blocking_reasons.is_empty() {
        let reason = format!(
            "input contract(s) unsatisfied: {}",
            blocking_reasons.join("; ")
        );
        let exec = execution_at_mut(run, idx)?;
        exec.status = NodeExecStatus::Blocked;
        exec.blocked_reason = Some(reason.clone());
        run.updated_at = now;
        recompute_run_status(run, wf);
        return Err(IcmError::InputBlocked(reason));
    }

    let exec = execution_at_mut(run, idx)?;
    exec.blocked_reason = None;
    exec.started_at = Some(now);
    if matches!(node.kind, NodeKind::Approval) {
        exec.status = NodeExecStatus::AwaitingApproval;
        exec.governance_state = GovernanceState::Pending;
    } else {
        exec.status = NodeExecStatus::Running;
    }
    run.updated_at = now;
    recompute_run_status(run, wf);
    Ok(())
}

/// Transitions a `Running` node attempt to `WaitingHuman` for `HumanAgent` collaboration.
pub(super) fn request_human_input(
    run: &mut WorkflowRun,
    node_id: &str,
    expected_attempt: u32,
    now: DateTime<Utc>,
) -> Result<()> {
    let idx = check_expected_attempt(run, node_id, expected_attempt)?;
    let status = execution_at(run, idx)?.status;
    if status != NodeExecStatus::Running {
        return Err(IcmError::InvalidTransition(format!(
            "cannot request human input for node '{node_id}' from status {status:?}"
        )));
    }
    let exec = execution_at_mut(run, idx)?;
    exec.status = NodeExecStatus::WaitingHuman;
    run.updated_at = now;
    run.status = RunStatus::WaitingHuman;
    Ok(())
}

/// Answers a `WaitingHuman` attempt, which goes back to `Running`. A remark on an attempt that is
/// already running leaves its status alone.
pub(super) fn submit_human_input(
    run: &mut WorkflowRun,
    node_id: &str,
    expected_attempt: u32,
    now: DateTime<Utc>,
) -> Result<()> {
    let idx = check_expected_attempt(run, node_id, expected_attempt)?;
    let status = execution_at(run, idx)?.status;
    if !matches!(
        status,
        NodeExecStatus::WaitingHuman | NodeExecStatus::Running
    ) {
        return Err(IcmError::InvalidTransition(format!(
            "cannot submit human input for node '{node_id}' from status {status:?}"
        )));
    }
    let exec = execution_at_mut(run, idx)?;
    exec.status = NodeExecStatus::Running;
    run.updated_at = now;
    if run.status == RunStatus::WaitingHuman
        && !any_latest_in_human_wait(run)
        && !run.reconciliation_items.iter().any(|r| !r.resolved)
    {
        run.status = RunStatus::Active;
    }
    Ok(())
}

/// Updates the status of a node-scoped internal task on `expected_attempt`.
pub(super) fn update_internal_task(
    run: &mut WorkflowRun,
    node_id: &str,
    expected_attempt: u32,
    task_id: &str,
    status: InternalTaskStatus,
    now: DateTime<Utc>,
) -> Result<()> {
    let idx = check_expected_attempt(run, node_id, expected_attempt)?;
    let exec_status = execution_at(run, idx)?.status;
    if exec_status.is_terminal() {
        return Err(IcmError::InvalidTransition(format!(
            "cannot update internal task '{task_id}' on terminal node '{node_id}' ({exec_status:?})"
        )));
    }
    let exec = execution_at_mut(run, idx)?;
    let task = exec
        .internal_tasks
        .iter_mut()
        .find(|t| t.id == task_id)
        .ok_or_else(|| {
            IcmError::NotFound(format!(
                "internal task '{task_id}' not found on node '{node_id}'"
            ))
        })?;
    task.status = status;
    if status != InternalTaskStatus::Skipped {
        task.waiver_reason = None;
        task.waived_by = None;
    }
    task.updated_at = Some(now);
    run.updated_at = now;
    Ok(())
}

/// Fails a node attempt somebody can work on and immediately re-evaluates downstream joins.
pub(super) fn fail_node(
    run: &mut WorkflowRun,
    facts: &RunFacts<'_>,
    node_id: &str,
    expected_attempt: u32,
    reason: String,
    now: DateTime<Utc>,
) -> Result<Vec<String>> {
    let _ = find_node(facts.workflow, node_id)?;
    let idx = check_expected_attempt(run, node_id, expected_attempt)?;
    let status = execution_at(run, idx)?.status;
    if !status.is_open() {
        return Err(IcmError::InvalidTransition(format!(
            "cannot fail node '{node_id}' from status {status:?}"
        )));
    }

    let exec = execution_at_mut(run, idx)?;
    exec.status = NodeExecStatus::Failed;
    exec.blocked_reason = Some(reason);
    exec.completed_at = Some(now);

    let newly_ready = settle_downstream_joins(run, facts, node_id, now);
    run.updated_at = now;
    recompute_run_status(run, facts.workflow);
    Ok(newly_ready)
}

/// Cancels a node attempt somebody can work on with [`CancelReason::UserCancelled`]
/// and immediately re-evaluates downstream joins.
pub(super) fn cancel_node(
    run: &mut WorkflowRun,
    facts: &RunFacts<'_>,
    node_id: &str,
    expected_attempt: u32,
    now: DateTime<Utc>,
) -> Result<Vec<String>> {
    let _ = find_node(facts.workflow, node_id)?;
    let idx = check_expected_attempt(run, node_id, expected_attempt)?;
    let status = execution_at(run, idx)?.status;
    if !status.is_open() {
        return Err(IcmError::InvalidTransition(format!(
            "cannot cancel node '{node_id}' from status {status:?}"
        )));
    }

    let exec = execution_at_mut(run, idx)?;
    exec.status = NodeExecStatus::Cancelled;
    exec.cancel_reason = Some(CancelReason::UserCancelled);
    exec.completed_at = Some(now);

    let newly_ready = settle_downstream_joins(run, facts, node_id, now);
    run.updated_at = now;
    recompute_run_status(run, facts.workflow);
    Ok(newly_ready)
}
