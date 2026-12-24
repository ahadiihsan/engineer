//! When a join fires, waits, fails or is skipped.

use std::collections::{BTreeSet, VecDeque};

use chrono::{DateTime, Utc};

use crate::engine::command::RunFacts;
use crate::engine::finish::collect_completed_artifacts;
use crate::engine::propagate::{
    expr_references_governance_decision, propagate, skip_outgoing_edges, PropItem,
};
use crate::model::{
    CancelReason, EdgeDef, EdgeState, GovernanceState, JoinPolicy, NodeDef, NodeExecStatus,
    NodeKind, WorkflowDef, WorkflowRun,
};
use crate::validate::{forward_ancestors, forward_descendants};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BranchState {
    Succeeded,
    FailedOrCancelled,
    NotSelected,
    StillPossible,
}

fn classify_incoming_branch(run: &WorkflowRun, wf: &WorkflowDef, edge: &EdgeDef) -> BranchState {
    let edge_state = run
        .edge_states
        .get(&edge.id)
        .copied()
        .unwrap_or(EdgeState::Pending);

    match edge_state {
        EdgeState::NotTaken => BranchState::NotSelected,
        EdgeState::Activated => match run.latest_execution(&edge.from) {
            Some(exec) => match exec.status {
                NodeExecStatus::Completed => {
                    if exec.governance_state == GovernanceState::Rejected {
                        let explicit_reject_edge = edge
                            .condition
                            .as_ref()
                            .is_some_and(expr_references_governance_decision);
                        if explicit_reject_edge {
                            BranchState::Succeeded
                        } else {
                            BranchState::FailedOrCancelled
                        }
                    } else {
                        BranchState::Succeeded
                    }
                }
                NodeExecStatus::Failed | NodeExecStatus::Cancelled => {
                    BranchState::FailedOrCancelled
                }
                NodeExecStatus::Skipped => BranchState::NotSelected,
                NodeExecStatus::Superseded
                | NodeExecStatus::Pending
                | NodeExecStatus::Ready
                | NodeExecStatus::Blocked
                | NodeExecStatus::Running
                | NodeExecStatus::WaitingHuman
                | NodeExecStatus::AwaitingApproval => BranchState::StillPossible,
            },
            None => BranchState::StillPossible,
        },
        EdgeState::Pending => match run.latest_execution(&edge.from).map(|e| e.status) {
            Some(NodeExecStatus::Skipped) => BranchState::NotSelected,
            Some(NodeExecStatus::Failed | NodeExecStatus::Cancelled) => {
                BranchState::FailedOrCancelled
            }
            _ => {
                if has_viable_path_from_start(run, wf, &edge.from, false) {
                    BranchState::StillPossible
                } else if has_viable_path_from_start(run, wf, &edge.from, true) {
                    BranchState::FailedOrCancelled
                } else {
                    BranchState::NotSelected
                }
            }
        },
    }
}

/// Returns `true` if there exists a forward path from any `Start` node to
/// `target` avoiding `NotTaken` edges and `Skipped` nodes. When
/// `ignore_failures` is `false`, `Failed | Cancelled` nodes also block the path.
fn has_viable_path_from_start(
    run: &WorkflowRun,
    wf: &WorkflowDef,
    target: &str,
    ignore_failures: bool,
) -> bool {
    let node_blocked = |nid: &str| match run.latest_execution(nid).map(|e| e.status) {
        Some(NodeExecStatus::Skipped) => true,
        Some(NodeExecStatus::Failed | NodeExecStatus::Cancelled) => !ignore_failures,
        _ => false,
    };

    if node_blocked(target) {
        return false;
    }

    let mut visited = BTreeSet::new();
    let mut queue = VecDeque::new();
    for node in &wf.nodes {
        if matches!(node.kind, NodeKind::Start) && !node_blocked(&node.id) {
            if node.id == target {
                return true;
            }
            if visited.insert(node.id.as_str()) {
                queue.push_back(node.id.as_str());
            }
        }
    }

    while let Some(cur) = queue.pop_front() {
        for edge in wf.outgoing_forward_edges(cur) {
            if run.edge_states.get(&edge.id).copied() == Some(EdgeState::NotTaken) {
                continue;
            }
            if node_blocked(&edge.to) {
                continue;
            }
            if edge.to == target {
                return true;
            }
            if visited.insert(edge.to.as_str()) {
                queue.push_back(edge.to.as_str());
            }
        }
    }

    false
}

pub(super) fn evaluate_join(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    join_id: &str,
    join_idx: usize,
    policy: &JoinPolicy,
    queue: &mut VecDeque<PropItem>,
    now: DateTime<Utc>,
) {
    let current_status = run.executions.get(join_idx).map(|e| e.status);
    if !matches!(
        current_status,
        Some(NodeExecStatus::Pending | NodeExecStatus::Ready)
    ) {
        return;
    }

    let incoming = wf.incoming_forward_edges(join_id);
    let mut succeeded = 0usize;
    let mut failed_or_cancelled = 0usize;
    let mut still_possible = 0usize;
    let mut uncompleted_sources = Vec::new();

    for edge in &incoming {
        match classify_incoming_branch(run, wf, edge) {
            BranchState::Succeeded => succeeded += 1,
            BranchState::FailedOrCancelled => failed_or_cancelled += 1,
            BranchState::NotSelected => {}
            BranchState::StillPossible => {
                still_possible += 1;
                uncompleted_sources.push(edge.from.clone());
            }
        }
    }

    enum JoinDecision {
        Wait,
        Fire { cancel_remaining: bool },
        Fail(String),
        Skip,
    }

    let decision = match *policy {
        JoinPolicy::AllActivated => {
            if still_possible > 0 {
                JoinDecision::Wait
            } else if failed_or_cancelled > 0 {
                JoinDecision::Fail(format!(
                    "AllActivated join '{join_id}' failed: {failed_or_cancelled} incoming branch(es) failed or cancelled"
                ))
            } else if succeeded == 0 {
                JoinDecision::Skip
            } else {
                JoinDecision::Fire {
                    cancel_remaining: false,
                }
            }
        }
        JoinPolicy::Any { cancel_remaining } => {
            if succeeded >= 1 {
                JoinDecision::Fire { cancel_remaining }
            } else if still_possible > 0 {
                JoinDecision::Wait
            } else if failed_or_cancelled > 0 {
                JoinDecision::Fail(format!(
                    "Any join '{join_id}' failed: 0 succeeded and {failed_or_cancelled} failed or cancelled"
                ))
            } else {
                JoinDecision::Skip
            }
        }
        JoinPolicy::Quorum {
            count,
            cancel_remaining,
        } => {
            if succeeded >= count {
                JoinDecision::Fire { cancel_remaining }
            } else if succeeded + still_possible >= count {
                JoinDecision::Wait
            } else if succeeded + still_possible + failed_or_cancelled >= count {
                JoinDecision::Fail(format!(
                    "Quorum({count}) join '{join_id}' cannot be satisfied: {succeeded} succeeded, {still_possible} still possible, {failed_or_cancelled} failed or cancelled"
                ))
            } else {
                JoinDecision::Skip
            }
        }
    };

    match decision {
        JoinDecision::Wait => {}
        JoinDecision::Fire { cancel_remaining } => {
            if cancel_remaining {
                cancel_exclusive_siblings(run, wf, join_id, &uncompleted_sources, now);
            }
            if let Some(exec) = run.executions.get_mut(join_idx) {
                exec.status = NodeExecStatus::Completed;
                exec.started_at = Some(now);
                exec.completed_at = Some(now);
            }
            queue.push_back(PropItem {
                node_id: join_id.to_owned(),
                result: None,
                governance_state: GovernanceState::NotRequired,
            });
        }
        JoinDecision::Fail(reason) => {
            if let Some(exec) = run.executions.get_mut(join_idx) {
                exec.status = NodeExecStatus::Failed;
                exec.blocked_reason = Some(reason);
                exec.completed_at = Some(now);
            }
            reevaluate_downstream_joins(run, wf, join_id, queue, now);
        }
        JoinDecision::Skip => {
            if let Some(exec) = run.executions.get_mut(join_idx) {
                exec.status = NodeExecStatus::Skipped;
                exec.completed_at = Some(now);
            }
            skip_outgoing_edges(run, wf, join_id, queue, now);
        }
    }
}

/// Cancels ONLY exclusive ancestors of `uncompleted_sources` that do not still
/// feed any other active non-sibling path, stamping [`CancelReason::JoinSatisfied`].
fn cancel_exclusive_siblings(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    join_id: &str,
    uncompleted_sources: &[String],
    now: DateTime<Utc>,
) {
    let mut candidates = BTreeSet::new();
    for src in uncompleted_sources {
        candidates.insert(src.clone());
        for anc in forward_ancestors(wf, src) {
            candidates.insert(anc);
        }
    }
    candidates.remove(join_id);
    for desc in forward_descendants(wf, join_id) {
        candidates.remove(&desc);
    }

    // Co-reachability fixed point: a non-terminal candidate is cancelable iff
    // every non-NotTaken outgoing edge leads to join_id, a Skipped node, or
    // another cancelable node.
    let mut cancelable = BTreeSet::new();
    loop {
        let mut added = false;
        for cand in &candidates {
            if cancelable.contains(cand) {
                continue;
            }
            let Some(latest) = run.latest_execution(cand) else {
                continue;
            };
            if latest.status.is_terminal() {
                continue;
            }
            let outgoing = wf.outgoing_forward_edges(cand);
            if outgoing.is_empty() {
                continue;
            }
            let all_exclusive = outgoing.iter().all(|e| {
                if run.edge_states.get(&e.id).copied() == Some(EdgeState::NotTaken) {
                    return true;
                }
                if e.to == join_id || cancelable.contains(&e.to) {
                    return true;
                }
                run.latest_execution(&e.to)
                    .is_some_and(|ex| ex.status == NodeExecStatus::Skipped)
            });
            if all_exclusive && cancelable.insert(cand.clone()) {
                added = true;
            }
        }
        if !added {
            break;
        }
    }

    for node_id in cancelable {
        if let Some(exec) = run.latest_execution_mut(&node_id) {
            exec.status = NodeExecStatus::Cancelled;
            exec.cancel_reason = Some(CancelReason::JoinSatisfied);
            exec.completed_at = Some(now);
        }
    }
}

/// Re-evaluates all downstream `Join` nodes after `changed_node_id` failed, was cancelled or gets
/// another try. A join that another branch already satisfies completes here and joins the `queue`.
pub(super) fn reevaluate_downstream_joins(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    changed_node_id: &str,
    queue: &mut VecDeque<PropItem>,
    now: DateTime<Utc>,
) {
    let descendants = forward_descendants(wf, changed_node_id);
    for node in wf.nodes.iter().filter(|n| descendants.contains(&n.id)) {
        evaluate_latest_join(run, wf, node, queue, now);
    }
}

/// Lets the joins after `changed_node_id` react to it and follows whatever that sets off. Returns
/// the IDs of the nodes that can be started now.
pub(super) fn settle_downstream_joins(
    run: &mut WorkflowRun,
    facts: &RunFacts<'_>,
    changed_node_id: &str,
    now: DateTime<Utc>,
) -> Vec<String> {
    let mut queue = VecDeque::new();
    reevaluate_downstream_joins(run, facts.workflow, changed_node_id, &mut queue, now);
    let known_artifacts = collect_completed_artifacts(run, None);
    propagate(
        run,
        facts,
        queue,
        &|key: &str| known_artifacts.contains(key),
        now,
    )
}

/// Evaluates the latest execution of `node` when it is a join, and ignores any other node.
fn evaluate_latest_join(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    node: &NodeDef,
    queue: &mut VecDeque<PropItem>,
    now: DateTime<Utc>,
) {
    let NodeKind::Join { policy } = &node.kind else {
        return;
    };
    let latest = run
        .executions
        .iter()
        .enumerate()
        .filter(|(_, exec)| exec.node_id == node.id)
        .max_by_key(|(_, exec)| exec.attempt)
        .map(|(idx, _)| idx);
    if let Some(idx) = latest {
        evaluate_join(run, wf, &node.id, idx, policy, queue, now);
    }
}

pub(super) fn compute_reachable_pending(run: &WorkflowRun, wf: &WorkflowDef) -> BTreeSet<String> {
    let mut visited = BTreeSet::new();
    let mut queue = VecDeque::new();

    for node in &wf.nodes {
        if let Some(latest) = run.latest_execution(&node.id) {
            if matches!(
                latest.status,
                NodeExecStatus::Completed
                    | NodeExecStatus::Ready
                    | NodeExecStatus::Blocked
                    | NodeExecStatus::Running
                    | NodeExecStatus::WaitingHuman
                    | NodeExecStatus::AwaitingApproval
                    | NodeExecStatus::Superseded
            ) && visited.insert(node.id.clone())
            {
                queue.push_back(node.id.clone());
            }
        }
    }

    let mut reachable_pending = BTreeSet::new();
    while let Some(cur) = queue.pop_front() {
        for edge in wf.outgoing_forward_edges(&cur) {
            if run.edge_states.get(&edge.id).copied() == Some(EdgeState::NotTaken) {
                continue;
            }
            if let Some(latest) = run.latest_execution(&edge.to) {
                match latest.status {
                    NodeExecStatus::Pending => {
                        reachable_pending.insert(edge.to.clone());
                        if visited.insert(edge.to.clone()) {
                            queue.push_back(edge.to.clone());
                        }
                    }
                    NodeExecStatus::Failed
                    | NodeExecStatus::Cancelled
                    | NodeExecStatus::Skipped => {}
                    _ => {
                        if visited.insert(edge.to.clone()) {
                            queue.push_back(edge.to.clone());
                        }
                    }
                }
            }
        }
    }

    reachable_pending
}
