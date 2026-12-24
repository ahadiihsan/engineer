//! What a finished step sets off: which edges are taken, and which nodes that makes ready.

use std::collections::VecDeque;

use chrono::{DateTime, Utc};

use crate::engine::attempt::ensure_current_epoch_execution;
use crate::engine::command::RunFacts;
use crate::engine::evaluator::{evaluate_condition, EvalContext};
use crate::engine::join::{evaluate_join, reevaluate_downstream_joins};
use crate::engine::redo::reopen_failed_join;
use crate::model::{
    ConditionExpr, EdgeDef, EdgeState, GovernanceState, NodeExecStatus, NodeKind, NodeResult,
    WorkflowDef, WorkflowRun,
};

pub(super) fn expr_references_governance_decision(expr: &ConditionExpr) -> bool {
    match expr {
        ConditionExpr::Always | ConditionExpr::ArtifactExists { .. } => false,
        ConditionExpr::Compare { field, .. } => field == "governance.decision",
        ConditionExpr::All { conditions } | ConditionExpr::Any { conditions } => {
            conditions.iter().any(expr_references_governance_decision)
        }
        ConditionExpr::Not { condition } => expr_references_governance_decision(condition),
    }
}

fn edge_matches(edge: &EdgeDef, ctx: &EvalContext<'_>) -> bool {
    match &edge.condition {
        None => true,
        Some(expr) => evaluate_condition(expr, ctx),
    }
}

fn edge_matches_rejection(edge: &EdgeDef, ctx: &EvalContext<'_>) -> bool {
    if edge.is_default {
        return false;
    }
    let Some(expr) = &edge.condition else {
        return false;
    };
    if !expr_references_governance_decision(expr) || !evaluate_condition(expr, ctx) {
        return false;
    }
    // Verify the condition is genuinely gated on rejection and would not also
    // match under Approved or Pending (prevents compound Any bypasses).
    let approved_ctx = EvalContext {
        work_item: ctx.work_item,
        result: ctx.result,
        governance_state: GovernanceState::Approved,
        tasks: ctx.tasks,
        trunks: ctx.trunks,
        artifact_exists: ctx.artifact_exists,
    };
    let pending_ctx = EvalContext {
        work_item: ctx.work_item,
        result: ctx.result,
        governance_state: GovernanceState::Pending,
        tasks: ctx.tasks,
        trunks: ctx.trunks,
        artifact_exists: ctx.artifact_exists,
    };
    !evaluate_condition(expr, &approved_ctx) && !evaluate_condition(expr, &pending_ctx)
}

pub(super) struct PropItem {
    pub(super) node_id: String,
    pub(super) result: Option<NodeResult>,
    pub(super) governance_state: GovernanceState,
}

#[allow(clippy::too_many_arguments)]
pub(super) fn propagate_from(
    run: &mut WorkflowRun,
    facts: &RunFacts<'_>,
    start_node_id: &str,
    start_result: Option<NodeResult>,
    start_governance: GovernanceState,
    artifact_exists: &dyn Fn(&str) -> bool,
    now: DateTime<Utc>,
) -> Vec<String> {
    let queue = VecDeque::from([PropItem {
        node_id: start_node_id.to_owned(),
        result: start_result,
        governance_state: start_governance,
    }]);
    propagate(run, facts, queue, artifact_exists, now)
}

/// Follows the ways on from every finished node in `queue` until nothing completes by itself.
#[allow(clippy::too_many_arguments)]
pub(super) fn propagate(
    run: &mut WorkflowRun,
    facts: &RunFacts<'_>,
    mut queue: VecDeque<PropItem>,
    artifact_exists: &dyn Fn(&str) -> bool,
    now: DateTime<Utc>,
) -> Vec<String> {
    let wf = facts.workflow;
    let mut newly_ready = Vec::new();

    while let Some(item) = queue.pop_front() {
        let Some(node) = wf.node(&item.node_id) else {
            continue;
        };
        let outgoing = wf.outgoing_forward_edges(&item.node_id);
        if outgoing.is_empty() {
            continue;
        }

        let eval_ctx = EvalContext {
            work_item: facts.work_item,
            result: item.result.as_ref(),
            governance_state: item.governance_state,
            tasks: facts.tasks,
            trunks: Some(&facts.execution.trunks),
            artifact_exists,
        };

        let (activated, not_taken) = match node.kind {
            NodeKind::Decision => {
                // Non-default edges evaluated first in priority ASC, id ASC order.
                let mut chosen: Option<&str> = None;
                for edge in &outgoing {
                    if !edge.is_default && edge_matches(edge, &eval_ctx) {
                        chosen = Some(edge.id.as_str());
                        break;
                    }
                }
                if chosen.is_none() {
                    chosen = outgoing
                        .iter()
                        .find(|e| e.is_default)
                        .map(|e| e.id.as_str());
                }

                match chosen {
                    Some(chosen_id) => {
                        let mut act = Vec::new();
                        let mut nt = Vec::new();
                        for &edge in &outgoing {
                            if edge.id == chosen_id {
                                act.push(edge);
                            } else {
                                nt.push(edge);
                            }
                        }
                        (act, nt)
                    }
                    None => {
                        // Fail the Decision node with explicit diagnostic.
                        // Leave outgoing edges Pending (not NotTaken) so downstream joins
                        // classify this path as FailedOrCancelled rather than NotSelected.
                        if let Some(exec) = run.latest_execution_mut(&item.node_id) {
                            exec.status = NodeExecStatus::Failed;
                            exec.blocked_reason = Some(format!(
                                "NO_MATCHING_OUTGOING_EDGE: Decision node '{}' matched 0 outgoing edges and has no default fallback",
                                item.node_id
                            ));
                            exec.completed_at = Some(now);
                        }
                        reevaluate_downstream_joins(run, wf, &item.node_id, &mut queue, now);
                        continue;
                    }
                }
            }
            _ if item.governance_state == GovernanceState::Rejected => {
                let mut act = Vec::new();
                let mut nt = Vec::new();
                for &edge in &outgoing {
                    if edge_matches_rejection(edge, &eval_ctx) {
                        act.push(edge);
                    } else {
                        nt.push(edge);
                    }
                }
                if act.is_empty() {
                    // No edge matches governance.decision == "rejected": fail node (keeping governance_state = Rejected).
                    // Leave outgoing edges Pending (not NotTaken) so downstream joins
                    // classify this path as FailedOrCancelled rather than NotSelected.
                    if let Some(exec) = run.latest_execution_mut(&item.node_id) {
                        exec.status = NodeExecStatus::Failed;
                        exec.blocked_reason = Some(format!(
                            "No outgoing edge matches governance.decision == \"rejected\" on node '{}'",
                            item.node_id
                        ));
                    }
                    reevaluate_downstream_joins(run, wf, &item.node_id, &mut queue, now);
                    continue;
                }
                (act, nt)
            }
            NodeKind::Start | NodeKind::Split => {
                let mut act = Vec::new();
                let mut nt = Vec::new();
                for &edge in &outgoing {
                    if edge_matches(edge, &eval_ctx) {
                        act.push(edge);
                    } else {
                        nt.push(edge);
                    }
                }
                (act, nt)
            }
            _ => {
                // Task / Approval (Approved) / Join
                let has_conditional_or_default = outgoing
                    .iter()
                    .any(|e| e.is_default || e.condition.is_some());
                if !has_conditional_or_default {
                    (outgoing.clone(), Vec::new())
                } else {
                    let mut act = Vec::new();
                    let mut nt = Vec::new();
                    for &edge in &outgoing {
                        if !edge.is_default && edge_matches(edge, &eval_ctx) {
                            act.push(edge);
                        } else if !edge.is_default {
                            nt.push(edge);
                        }
                    }
                    if act.is_empty() {
                        for &edge in &outgoing {
                            if edge.is_default {
                                act.push(edge);
                            }
                        }
                    } else {
                        for &edge in &outgoing {
                            if edge.is_default {
                                nt.push(edge);
                            }
                        }
                    }
                    (act, nt)
                }
            }
        };

        for edge in not_taken {
            run.edge_states.insert(edge.id.clone(), EdgeState::NotTaken);
            handle_not_taken_target(run, wf, &edge.to, &mut queue, now);
        }

        for edge in activated {
            run.edge_states
                .insert(edge.id.clone(), EdgeState::Activated);
            handle_activated_target(
                run,
                wf,
                &edge.to,
                item.result.clone(),
                item.governance_state,
                &mut queue,
                &mut newly_ready,
                now,
            );
        }
    }

    newly_ready
}

#[allow(clippy::too_many_arguments)]
pub(super) fn handle_activated_target(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    target_id: &str,
    upstream_result: Option<NodeResult>,
    upstream_governance: GovernanceState,
    queue: &mut VecDeque<PropItem>,
    newly_ready: &mut Vec<String>,
    now: DateTime<Utc>,
) {
    let Some(target) = wf.node(target_id) else {
        return;
    };

    match &target.kind {
        NodeKind::Join { policy } => {
            let policy = policy.clone();
            let Some(idx) = ensure_current_epoch_execution(run, target, NodeExecStatus::Pending)
            else {
                return;
            };
            evaluate_join(run, wf, target_id, idx, &policy, queue, now);
        }
        NodeKind::Split | NodeKind::Decision => {
            let Some(idx) = ensure_current_epoch_execution(run, target, NodeExecStatus::Pending)
            else {
                return;
            };
            let should_run = run
                .executions
                .get(idx)
                .is_some_and(|e| e.status == NodeExecStatus::Pending);
            if should_run {
                if let Some(exec) = run.executions.get_mut(idx) {
                    exec.status = NodeExecStatus::Completed;
                    exec.started_at = Some(now);
                    exec.completed_at = Some(now);
                }
                queue.push_back(PropItem {
                    node_id: target_id.to_owned(),
                    result: upstream_result,
                    governance_state: upstream_governance,
                });
            }
        }
        NodeKind::End => {
            let Some(idx) = ensure_current_epoch_execution(run, target, NodeExecStatus::Pending)
            else {
                return;
            };
            if let Some(exec) = run.executions.get_mut(idx) {
                if exec.status == NodeExecStatus::Pending {
                    exec.status = NodeExecStatus::Completed;
                    exec.started_at = Some(now);
                    exec.completed_at = Some(now);
                }
            }
        }
        NodeKind::Task | NodeKind::Approval | NodeKind::Start => {
            let Some(idx) = ensure_current_epoch_execution(run, target, NodeExecStatus::Ready)
            else {
                return;
            };
            if let Some(exec) = run.executions.get_mut(idx) {
                if exec.status == NodeExecStatus::Pending {
                    exec.status = NodeExecStatus::Ready;
                }
                if exec.status == NodeExecStatus::Ready
                    && !newly_ready.iter().any(|id| id == target_id)
                {
                    newly_ready.push(target_id.to_owned());
                }
            }
        }
    }
}

pub(super) fn handle_not_taken_target(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    target_id: &str,
    queue: &mut VecDeque<PropItem>,
    now: DateTime<Utc>,
) {
    let Some(target) = wf.node(target_id) else {
        return;
    };

    if let NodeKind::Join { policy } = &target.kind {
        let policy = policy.clone();
        // It may have failed while this branch still seemed possible, and be out of reach now.
        reopen_failed_join(run, target_id);
        let Some(idx) = ensure_current_epoch_execution(run, target, NodeExecStatus::Pending) else {
            return;
        };
        evaluate_join(run, wf, target_id, idx, &policy, queue, now);
        return;
    }

    // For non-Join nodes, skip if all incoming forward edges are NotTaken.
    let incoming = wf.incoming_forward_edges(target_id);
    let all_not_taken = !incoming.is_empty()
        && incoming
            .iter()
            .all(|e| run.edge_states.get(&e.id).copied() == Some(EdgeState::NotTaken));
    if !all_not_taken {
        return;
    }

    let Some(idx) = ensure_current_epoch_execution(run, target, NodeExecStatus::Skipped) else {
        return;
    };
    let should_skip = run
        .executions
        .get(idx)
        .is_some_and(|e| matches!(e.status, NodeExecStatus::Pending | NodeExecStatus::Ready));
    if should_skip {
        if let Some(exec) = run.executions.get_mut(idx) {
            exec.status = NodeExecStatus::Skipped;
            exec.completed_at = Some(now);
        }
        skip_outgoing_edges(run, wf, target_id, queue, now);
    } else if run
        .executions
        .get(idx)
        .is_some_and(|e| e.status == NodeExecStatus::Skipped)
    {
        skip_outgoing_edges(run, wf, target_id, queue, now);
    }
}

pub(super) fn skip_outgoing_edges(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    node_id: &str,
    queue: &mut VecDeque<PropItem>,
    now: DateTime<Utc>,
) {
    let outgoing = wf.outgoing_forward_edges(node_id);
    for edge in outgoing {
        if run.edge_states.get(&edge.id).copied() != Some(EdgeState::NotTaken) {
            run.edge_states.insert(edge.id.clone(), EdgeState::NotTaken);
            handle_not_taken_target(run, wf, &edge.to, queue, now);
        }
    }
}
