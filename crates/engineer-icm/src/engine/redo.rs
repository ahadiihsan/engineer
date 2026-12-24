//! Doing a step again: retry, reopen and send back.

use std::collections::{BTreeSet, VecDeque};

use chrono::{DateTime, Utc};

use crate::engine::attempt::{
    check_expected_attempt, execution_at, execution_at_mut, make_execution,
};
use crate::engine::command::RunFacts;
use crate::engine::finish::collect_completed_artifacts;
use crate::engine::join::{needs_given_up_branches, settle_downstream_joins, was_given_up};
use crate::engine::propagate::{handle_activated_target, handle_not_taken_target, propagate};
use crate::engine::status::{is_left_behind, recompute_run_status};
use crate::error::{IcmError, Result};
use crate::model::{
    CancelReason, EdgeKind, EdgeState, GovernanceState, ManagedTask, ManagedTaskStatus, NodeDef,
    NodeExecStatus, NodeExecution, NodeKind, NodeResult, ReconciliationItem, RevisionRecord,
    RunExecutionState, WorkflowDef, WorkflowRun,
};
use crate::validate::{forward_ancestors, forward_descendants};

/// Retries a failed, blocked or user-cancelled node in the **same `epoch`** by appending
/// a fresh `Ready` attempt (`prev + 1`) without superseding downstream nodes.
/// Downstream joins that failed because of this node wait for it again.
///
/// A join is never retried: it follows from the branches before it.
pub(super) fn retry_node(
    run: &mut WorkflowRun,
    facts: &RunFacts<'_>,
    node_id: &str,
    expected_attempt: u32,
    now: DateTime<Utc>,
) -> Result<(u32, Vec<String>)> {
    let node = facts.workflow.required_node(node_id)?;
    let idx = check_expected_attempt(run, node_id, expected_attempt)?;
    if matches!(node.kind, NodeKind::Join { .. }) {
        return Err(IcmError::InvalidTransition(format!(
            "cannot retry join '{node_id}'; retry the step before it that failed"
        )));
    }
    let exec = execution_at(run, idx)?;
    if !can_retry(exec) {
        return Err(IcmError::InvalidTransition(format!(
            "cannot retry node '{node_id}' from status {:?}; only failed, blocked or cancelled steps can be retried",
            exec.status
        )));
    }

    let new_attempt = expected_attempt + 1;
    // Whoever tries again still has to know why the step was sent back.
    let revision_reason = exec.revision_reason.clone();
    let exec = make_execution(
        node,
        new_attempt,
        run.epoch,
        NodeExecStatus::Ready,
        revision_reason,
    );
    run.executions.push(exec);
    reopen_failed_downstream_joins(run, facts.workflow, node_id);
    // Some of them may have failed because of another branch as well.
    let newly_ready = settle_downstream_joins(run, facts, node_id, now);
    run.updated_at = now;
    recompute_run_status(run, facts.workflow);
    Ok((new_attempt, newly_ready))
}

pub(super) fn can_retry(exec: &NodeExecution) -> bool {
    match exec.status {
        NodeExecStatus::Failed | NodeExecStatus::Blocked => true,
        NodeExecStatus::Cancelled => exec.cancel_reason == Some(CancelReason::UserCancelled),
        _ => false,
    }
}

/// Whether the latest attempt is there because somebody sent work back to this step or reopened it.
/// Only reopening replaces an attempt within one epoch.
pub(super) fn was_asked_again(run: &WorkflowRun, node_id: &str) -> bool {
    let Some(latest) = run.latest_execution(node_id) else {
        return false;
    };
    let was_reopened = run.executions.iter().any(|exec| {
        exec.node_id == node_id
            && exec.status == NodeExecStatus::Superseded
            && exec.epoch == latest.epoch
            && exec.attempt < latest.attempt
    });
    latest.revision_reason.is_some() || was_reopened
}

/// Whether this node is still to be done again: because somebody asked for that, or because it had
/// ended and sending work back to a step before it made that void.
pub(super) fn has_to_be_redone(run: &WorkflowRun, node_id: &str) -> bool {
    let is_unfinished = run
        .latest_execution(node_id)
        .is_some_and(|latest| latest.status.is_open() || latest.status == NodeExecStatus::Pending);
    let was_voided = run.executions.iter().any(|exec| {
        exec.node_id == node_id
            && exec.status == NodeExecStatus::Superseded
            && exec.completed_at.is_some()
    });
    is_unfinished && (was_voided || was_asked_again(run, node_id))
}

fn reopen_failed_downstream_joins(run: &mut WorkflowRun, wf: &WorkflowDef, node_id: &str) {
    for id in forward_descendants(wf, node_id) {
        if !wf
            .node(&id)
            .is_some_and(|node| matches!(node.kind, NodeKind::Join { .. }))
        {
            continue;
        }
        reopen_failed_join(run, &id);
    }
}

pub(super) fn reopen_failed_join(run: &mut WorkflowRun, join_id: &str) {
    let Some(join) = run.latest_execution_mut(join_id) else {
        return;
    };
    if join.status == NodeExecStatus::Failed {
        join.status = NodeExecStatus::Pending;
        join.blocked_reason = None;
        join.completed_at = None;
    }
}

/// Reopens a `Completed` node in the **same `epoch`** when no downstream work
/// (`Task`, `Approval`, or `End`) has started or completed yet. Marks the
/// previous completed attempt as `Superseded` (preserving its artifacts for
/// audit history), reverts unstarted downstream nodes and intermediate
/// completed or failed structural routers (`Decision`/`Split`/`Join`) back to `Pending`,
/// and appends a fresh `Ready` attempt (`expected_attempt + 1`).
pub(super) fn reopen_completed_node(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    node_id: &str,
    expected_attempt: u32,
    now: DateTime<Utc>,
) -> Result<u32> {
    let node = wf.required_node(node_id)?;
    if !node.kind.is_worked_on() {
        return Err(IcmError::InvalidTransition(format!(
            "cannot reopen structural node '{node_id}'"
        )));
    }
    let idx = check_expected_attempt(run, node_id, expected_attempt)?;
    let status = execution_at(run, idx)?.status;
    if status != NodeExecStatus::Completed {
        return Err(IcmError::InvalidTransition(format!(
            "cannot reopen node '{node_id}' from status {status:?}; only Completed allowed"
        )));
    }

    let descendants = forward_descendants(wf, node_id);
    for desc_id in &descendants {
        let Some(latest) = run.latest_execution(desc_id) else {
            continue;
        };
        let is_router = wf.node(desc_id).is_some_and(|n| {
            matches!(
                n.kind,
                NodeKind::Decision | NodeKind::Split | NodeKind::Join { .. }
            )
        });
        let blocks = match latest.status {
            NodeExecStatus::Completed => !is_router,
            // A decision that found no way on is the reason to reopen the step before it.
            NodeExecStatus::Failed => !is_router,
            NodeExecStatus::Running
            | NodeExecStatus::WaitingHuman
            | NodeExecStatus::AwaitingApproval
            | NodeExecStatus::Blocked => true,
            _ => false,
        };
        if blocks {
            return Err(IcmError::InvalidTransition(format!(
                "cannot reopen '{node_id}' because downstream node '{desc_id}' is already {:?}; ask the active stage to propose a rewind",
                latest.status
            )));
        }
    }

    let prev = execution_at_mut(run, idx)?;
    prev.status = NodeExecStatus::Superseded;
    prev.cancel_reason = Some(CancelReason::Superseded);

    for edge in &wf.edges {
        if edge.kind == EdgeKind::Forward
            && (edge.from == node_id || descendants.contains(&edge.from))
        {
            run.edge_states.insert(edge.id.clone(), EdgeState::Pending);
        }
    }
    for desc_id in &descendants {
        if let Some(latest) = run.latest_execution_mut(desc_id) {
            if matches!(
                latest.status,
                NodeExecStatus::Ready
                    | NodeExecStatus::Skipped
                    | NodeExecStatus::Completed
                    | NodeExecStatus::Failed
            ) {
                latest.status = NodeExecStatus::Pending;
                latest.blocked_reason = None;
                latest.completed_at = None;
            }
        }
    }

    let new_attempt = expected_attempt + 1;
    run.executions.push(make_execution(
        node,
        new_attempt,
        run.epoch,
        NodeExecStatus::Ready,
        None,
    ));
    run.updated_at = now;
    recompute_run_status(run, wf);
    Ok(new_attempt)
}

/// Brings back cancelled nodes when the step `redone` before them is being done again.
///
/// Returns the IDs of the nodes that can be started again.
pub(super) fn revive_cancelled_steps(
    run: &mut WorkflowRun,
    facts: &RunFacts<'_>,
    redone: &str,
    now: DateTime<Utc>,
) -> Vec<String> {
    let wf = facts.workflow;
    let after = forward_descendants(wf, redone);
    let is_needed = |node: &&NodeDef| {
        let reason = run
            .latest_execution(&node.id)
            .and_then(|exec| exec.cancel_reason);
        match reason {
            Some(CancelReason::JoinSatisfied) => {
                after.contains(&node.id) && !is_left_behind(run, wf, &node.id)
            }
            Some(CancelReason::UserCancelled) => wf
                .incoming_forward_edges(&node.id)
                .iter()
                .all(|edge| run.edge_states.get(&edge.id) == Some(&EdgeState::Pending)),
            _ => false,
        }
    };
    let cancelled = wf.nodes.iter().filter(is_needed).collect();
    revive(run, facts, cancelled, now)
}

/// Brings back the branches that a join gave up, once it cannot be satisfied without them: the
/// step that made them unnecessary was done again and did not succeed this time. Not earlier, or
/// they could make that step unnecessary while somebody is redoing it.
///
/// Returns the IDs of the nodes that can be started again.
pub(super) fn revive_given_up_branches(
    run: &mut WorkflowRun,
    facts: &RunFacts<'_>,
    now: DateTime<Utc>,
) -> Vec<String> {
    let wf = facts.workflow;
    let mut ready = Vec::new();
    for join in &wf.nodes {
        if !needs_given_up_branches(run, wf, join) {
            continue;
        }
        let before = forward_ancestors(wf, &join.id);
        let given_up = wf.nodes.iter().filter(|node| {
            before.contains(&node.id)
                && was_given_up(run, &node.id)
                && !is_left_behind(run, wf, &node.id)
        });
        let given_up = given_up.collect();
        ready.extend(revive(run, facts, given_up, now));
    }
    ready
}

/// Gives every one of `nodes` a new attempt and lets the steps before them count again.
fn revive(
    run: &mut WorkflowRun,
    facts: &RunFacts<'_>,
    nodes: Vec<&NodeDef>,
    now: DateTime<Utc>,
) -> Vec<String> {
    let wf = facts.workflow;
    for node in &nodes {
        let attempt = run.latest_execution(&node.id).map_or(1, |e| e.attempt + 1);
        run.executions.push(make_execution(
            node,
            attempt,
            run.epoch,
            NodeExecStatus::Pending,
            None,
        ));
    }

    // The steps before a revived node may have ended while it was cancelled, so it has to be
    // reached again here: nothing else would do it.
    let mut ready = Vec::new();
    let mut queue = VecDeque::new();
    for node in nodes {
        for edge in wf.incoming_forward_edges(&node.id) {
            match run.edge_states.get(&edge.id) {
                Some(EdgeState::Activated) => {
                    let (result, governance_state) = outcome_of(run, wf, &edge.from);
                    handle_activated_target(
                        run,
                        wf,
                        &node.id,
                        result,
                        governance_state,
                        &mut queue,
                        &mut ready,
                        now,
                    );
                }
                Some(EdgeState::NotTaken) => {
                    handle_not_taken_target(run, wf, &node.id, &mut queue, now);
                }
                _ => {}
            }
        }
    }
    let known_artifacts = collect_completed_artifacts(run, None);
    ready.extend(propagate(
        run,
        facts,
        queue,
        &|key: &str| known_artifacts.contains(key),
        now,
    ));
    ready
}

/// The result and decision that a finished node hands to the nodes after it. Splits and decisions
/// pass on what they got themselves.
fn outcome_of(
    run: &WorkflowRun,
    wf: &WorkflowDef,
    node_id: &str,
) -> (Option<NodeResult>, GovernanceState) {
    let mut current = node_id;
    while wf
        .node(current)
        .is_some_and(|node| matches!(node.kind, NodeKind::Split | NodeKind::Decision))
    {
        match wf.incoming_forward_edges(current).first() {
            Some(edge) => current = &edge.from,
            None => break,
        }
    }
    run.latest_execution(current)
        .map_or((None, GovernanceState::NotRequired), |exec| {
            (exec.result.clone(), exec.governance_state)
        })
}

/// Rewinds execution to an authorized ancestor `target_node_id`, incrementing
/// `run.epoch`, superseding `target_node_id` and its forward descendants
/// (preserving unaffected ancestors and independent parallel branches), marking
/// managed tasks affected via **either origin OR executor** as
/// [`ManagedTaskStatus::ReconciliationRequired`], and recording already-merged
/// trunk commits in `run.reconciliation_items`.
#[allow(clippy::too_many_arguments)]
pub(super) fn request_revision(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    tasks: &mut [ManagedTask],
    exec_state: &RunExecutionState,
    from_node_id: &str,
    expected_attempt: u32,
    target_node_id: &str,
    reason: String,
    actor_id: String,
    now: DateTime<Utc>,
) -> Result<u32> {
    let from_node = wf.required_node(from_node_id)?;
    let _ = check_expected_attempt(run, from_node_id, expected_attempt)?;
    validate_revision_authorized(wf, from_node, from_node_id, target_node_id)?;

    let mut affected = forward_descendants(wf, target_node_id);
    affected.insert(target_node_id.to_owned());

    let new_epoch = run.epoch + 1;

    // Identify and mark affected managed tasks (origin OR executor OR exec_state record).
    let mut known_task_ids = BTreeSet::new();
    let mut affected_task_ids = BTreeSet::new();
    for task in tasks.iter_mut() {
        known_task_ids.insert(task.meta.id.clone());
        let origin_affected = affected.contains(&task.meta.origin_node_id);
        let executor_affected = task
            .meta
            .executor_node_id
            .as_deref()
            .is_some_and(|e| affected.contains(e));
        let exec_record_affected = exec_state
            .tasks
            .get(&task.meta.id)
            .and_then(|rec| rec.executor_node_id.as_deref())
            .is_some_and(|e| affected.contains(e));

        if origin_affected || executor_affected || exec_record_affected {
            affected_task_ids.insert(task.meta.id.clone());
            if task.meta.status != ManagedTaskStatus::Cancelled {
                task.meta.status = ManagedTaskStatus::ReconciliationRequired;
                task.meta.retained_in_epoch = None;
                task.meta.updated_at = now;
            }
        }
    }

    // Record merged trunk commits belonging to affected (or untracked) tasks.
    for (repo, trunk) in &exec_state.trunks {
        for merged_task_id in &trunk.merged_tasks {
            let is_affected_or_unknown = affected_task_ids.contains(merged_task_id)
                || !known_task_ids.contains(merged_task_id);
            if is_affected_or_unknown {
                run.reconciliation_items.push(ReconciliationItem {
                    id: format!("reconcile-e{new_epoch}-{repo}-{merged_task_id}"),
                    epoch: new_epoch,
                    kind: "merged_commit".to_owned(),
                    description: format!(
                        "Task '{merged_task_id}' was already merged into trunk '{}' (repo '{repo}') before revision to '{target_node_id}'",
                        trunk.trunk_branch
                    ),
                    resolved: false,
                    resolution_note: None,
                    resolved_by: None,
                });
            }
        }
    }

    let new_attempt = apply_revision_graph(
        run,
        wf,
        from_node_id,
        expected_attempt,
        target_node_id,
        reason,
        actor_id,
        now,
    )?;
    run.updated_at = now;
    recompute_run_status(run, wf);
    Ok(new_attempt)
}

fn validate_revision_authorized(
    wf: &WorkflowDef,
    from_node: &NodeDef,
    from_node_id: &str,
    target_node_id: &str,
) -> Result<()> {
    let target_node = wf.required_node(target_node_id)?;
    if !target_node.kind.is_worked_on() {
        return Err(IcmError::InvalidTransition(format!(
            "cannot send '{from_node_id}' back to '{target_node_id}': nobody works on that node; choose a task or approval"
        )));
    }
    if from_node_id == target_node_id {
        return Err(IcmError::InvalidTransition(format!(
            "cannot revise node '{from_node_id}' to itself; use retry_node instead"
        )));
    }

    let declared_edge = wf
        .edges
        .iter()
        .any(|e| e.kind == EdgeKind::Revision && e.from == from_node_id && e.to == target_node_id);
    if declared_edge {
        return Ok(());
    }

    if from_node.governance.allow_unlisted_ancestor_revision
        && forward_ancestors(wf, from_node_id).contains(target_node_id)
    {
        return Ok(());
    }

    Err(IcmError::InvalidTransition(format!(
        "revision from '{from_node_id}' to '{target_node_id}' is not authorized"
    )))
}

#[allow(clippy::too_many_arguments)]
fn apply_revision_graph(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    from_node_id: &str,
    from_attempt: u32,
    target_node_id: &str,
    reason: String,
    actor_id: String,
    now: DateTime<Utc>,
) -> Result<u32> {
    let target_node = wf.required_node(target_node_id)?;
    let mut affected = forward_descendants(wf, target_node_id);
    affected.insert(target_node_id.to_owned());

    run.epoch += 1;
    let new_epoch = run.epoch;

    // Supersede only each affected node's latest execution so older historical
    // attempts (e.g. an earlier Failed attempt) remain immutable for audit history.
    for node_id in &affected {
        if let Some(latest) = run.latest_execution_mut(node_id) {
            if latest.status != NodeExecStatus::Superseded {
                latest.status = NodeExecStatus::Superseded;
                latest.cancel_reason = Some(CancelReason::Superseded);
            }
        }
    }

    // Reset forward edges originating from affected nodes to Pending.
    for edge in &wf.edges {
        if edge.kind == EdgeKind::Forward && affected.contains(&edge.from) {
            run.edge_states.insert(edge.id.clone(), EdgeState::Pending);
        }
    }

    let prev_attempt = run
        .latest_execution(target_node_id)
        .map_or(0, |e| e.attempt);
    let new_attempt = prev_attempt + 1;
    run.executions.push(make_execution(
        target_node,
        new_attempt,
        new_epoch,
        NodeExecStatus::Ready,
        Some(reason.clone()),
    ));
    run.revisions.push(RevisionRecord {
        epoch: new_epoch,
        from_node_id: from_node_id.to_owned(),
        from_attempt,
        target_node_id: target_node_id.to_owned(),
        new_attempt,
        reason,
        actor_id,
        requested_at: now,
    });

    Ok(new_attempt)
}
