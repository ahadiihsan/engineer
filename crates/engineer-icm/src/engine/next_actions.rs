//! What somebody can do right now to move a run forward.

use crate::engine::redo::can_retry;
use crate::engine::status::is_left_behind;
use crate::model::{NodeExecStatus, NodeKind, RunStatus, WorkflowDef, WorkflowRun};

/// The kind of step that is waiting.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NextActionKind {
    Start,
    Finish,
    Answer,
    Decide,
    Retry,
    ResolveReconciliation,
}

/// One thing to do. `target` is a node ID, or the item ID for a reconciliation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NextAction {
    pub kind: NextActionKind,
    pub target: String,
    pub attempt: u32,
}

/// Lists what can be done on `run`. Only a completed run has nothing left to do.
pub fn next_actions(run: &WorkflowRun, wf: &WorkflowDef) -> Vec<NextAction> {
    if run.status == RunStatus::Completed {
        return Vec::new();
    }
    let on_nodes = wf.nodes.iter().filter_map(|node| {
        let exec = run.latest_execution(&node.id)?;
        let kind = match exec.status {
            NodeExecStatus::Ready | NodeExecStatus::Blocked => NextActionKind::Start,
            NodeExecStatus::Running => NextActionKind::Finish,
            NodeExecStatus::WaitingHuman => NextActionKind::Answer,
            NodeExecStatus::AwaitingApproval => NextActionKind::Decide,
            _ if can_retry(exec)
                && !matches!(node.kind, NodeKind::Join { .. })
                && !is_left_behind(run, wf, &node.id) =>
            {
                NextActionKind::Retry
            }
            _ => return None,
        };
        Some(NextAction {
            kind,
            target: node.id.clone(),
            attempt: exec.attempt,
        })
    });
    let reconciliations = run
        .reconciliation_items
        .iter()
        .filter(|item| !item.resolved)
        .map(|item| NextAction {
            kind: NextActionKind::ResolveReconciliation,
            target: item.id.clone(),
            attempt: 0,
        });
    on_nodes.chain(reconciliations).collect()
}
