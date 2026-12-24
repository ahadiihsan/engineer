//! The status of a whole run, and what still stands in the way of its end.

use std::collections::BTreeSet;

use chrono::{DateTime, Utc};

use crate::engine::join::compute_reachable_pending;
use crate::error::{IcmError, Result};
use crate::model::{
    CancelReason, EdgeState, NodeExecStatus, NodeKind, RunStatus, WorkflowDef, WorkflowRun,
};

/// Marks a post-rewind [`ReconciliationItem`] as resolved with actor provenance.
pub(super) fn resolve_reconciliation(
    run: &mut WorkflowRun,
    item_id: &str,
    actor_id: &str,
    note: String,
    now: DateTime<Utc>,
) -> Result<()> {
    let item = run
        .reconciliation_items
        .iter_mut()
        .find(|i| i.id == item_id)
        .ok_or_else(|| IcmError::NotFound(format!("reconciliation item '{item_id}' not found")))?;
    if item.resolved {
        return Err(IcmError::InvalidTransition(format!(
            "reconciliation item '{item_id}' is already resolved"
        )));
    }
    item.resolved = true;
    item.resolution_note = Some(note);
    item.resolved_by = Some(actor_id.to_owned());
    run.updated_at = now;
    Ok(())
}

/// Recomputes [`WorkflowRun::status`] strictly over each node's latest execution.
///
/// `RunStatus::Completed` is reached **only** when:
/// - at least one `End` node's latest execution is `Completed`,
/// - zero nodes have a blocking latest execution (`Ready | Blocked | Running |
///   WaitingHuman | AwaitingApproval | Failed | Superseded`, reachable `Pending`,
///   or `Cancelled { reason: UserCancelled }`), and
/// - zero `reconciliation_items` are unresolved.
///
/// Historical replaced `Failed` / `Superseded` / `Cancelled` attempts never block completion, and
/// neither does a failed, cancelled or unreached branch whose join went on without it.
pub(super) fn recompute_run_status(run: &mut WorkflowRun, wf: &WorkflowDef) {
    let mut end_completed = false;
    let mut waiting_human = false;
    let mut has_failed = false;
    let mut has_in_flight = false;
    let mut has_blocking = false;
    let mut has_user_cancelled = false;

    let reachable_pending = compute_reachable_pending(run, wf);

    for node in &wf.nodes {
        let Some(latest) = run.latest_execution(&node.id) else {
            has_blocking = true;
            continue;
        };

        if matches!(node.kind, NodeKind::End) && latest.status == NodeExecStatus::Completed {
            end_completed = true;
        }

        match latest.status {
            NodeExecStatus::Pending
            | NodeExecStatus::Failed
            | NodeExecStatus::Cancelled
            | NodeExecStatus::Superseded
                if is_left_behind(run, wf, &node.id) => {}
            NodeExecStatus::WaitingHuman | NodeExecStatus::AwaitingApproval => {
                waiting_human = true;
                has_in_flight = true;
                has_blocking = true;
            }
            NodeExecStatus::Ready | NodeExecStatus::Blocked | NodeExecStatus::Running => {
                has_in_flight = true;
                has_blocking = true;
            }
            NodeExecStatus::Failed => {
                has_failed = true;
                has_blocking = true;
            }
            NodeExecStatus::Superseded => {
                has_blocking = true;
            }
            NodeExecStatus::Pending => {
                if reachable_pending.contains(&node.id) {
                    has_blocking = true;
                }
            }
            NodeExecStatus::Cancelled => {
                if matches!(
                    latest.cancel_reason,
                    Some(CancelReason::UserCancelled) | None
                ) {
                    has_user_cancelled = true;
                    has_blocking = true;
                }
            }
            NodeExecStatus::Completed | NodeExecStatus::Skipped => {}
        }
    }

    let has_unresolved_reconciliation = run.reconciliation_items.iter().any(|r| !r.resolved);

    run.status = if end_completed && !has_blocking && !has_unresolved_reconciliation {
        RunStatus::Completed
    } else if waiting_human || (end_completed && has_unresolved_reconciliation && !has_failed) {
        RunStatus::WaitingHuman
    } else if has_failed && !has_in_flight {
        RunStatus::Failed
    } else if has_user_cancelled && !has_in_flight {
        RunStatus::Cancelled
    } else {
        RunStatus::Active
    };
}

/// Whether the run went on without `node_id`: every way on from it ends at a join that already
/// completed or at a branch that was not taken. It does not matter any more how such a node ends.
pub(super) fn is_left_behind(run: &WorkflowRun, wf: &WorkflowDef, node_id: &str) -> bool {
    let mut visited = BTreeSet::new();
    let mut open = vec![node_id.to_owned()];
    while let Some(current) = open.pop() {
        let outgoing = wf.outgoing_forward_edges(&current);
        if outgoing.is_empty() {
            return false;
        }
        for edge in outgoing {
            let status = run.latest_execution(&edge.to).map(|exec| exec.status);
            let went_on = status == Some(NodeExecStatus::Completed)
                && wf
                    .node(&edge.to)
                    .is_some_and(|node| matches!(node.kind, NodeKind::Join { .. }));
            let is_closed = run.edge_states.get(&edge.id) == Some(&EdgeState::NotTaken)
                || status == Some(NodeExecStatus::Skipped);
            if !went_on && !is_closed && visited.insert(edge.to.clone()) {
                open.push(edge.to.clone());
            }
        }
    }
    true
}

pub(super) fn any_latest_in_human_wait(run: &WorkflowRun) -> bool {
    let node_ids: BTreeSet<&str> = run.executions.iter().map(|e| e.node_id.as_str()).collect();
    node_ids.into_iter().any(|nid| {
        run.latest_execution(nid).is_some_and(|e| {
            matches!(
                e.status,
                NodeExecStatus::WaitingHuman | NodeExecStatus::AwaitingApproval
            )
        })
    })
}
