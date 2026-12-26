//! Work item, workflow run, epoch/attempt node execution, governance, and reconciliation models.

use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{IcmError, Result};
use crate::model::actor::AuthorityEnforcement;
use crate::model::policy::{PolicyScope, ResolvedInput};
use crate::model::task::InternalTask;
use crate::model::workflow::PinnedPolicyRef;

/// Run-independent ICM work item (`work_item.yaml`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IcmWorkItem {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub objective: String,
    pub work_type: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub metadata: BTreeMap<String, Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_run_id: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// Overall lifecycle status of a [`WorkflowRun`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunStatus {
    #[default]
    Active,
    WaitingHuman,
    Completed,
    Failed,
    Cancelled,
}

/// Lifecycle status of a single [`NodeExecution`] attempt.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NodeExecStatus {
    #[default]
    Pending,
    Ready,
    Blocked,
    Running,
    WaitingHuman,
    AwaitingApproval,
    Completed,
    Failed,
    Skipped,
    Superseded,
    Cancelled,
}

impl NodeExecStatus {
    /// Returns `true` if this execution status is terminal and will not advance further.
    pub fn is_terminal(self) -> bool {
        matches!(
            self,
            Self::Completed | Self::Failed | Self::Skipped | Self::Superseded | Self::Cancelled
        )
    }

    /// Whether an attempt in this status can be started.
    pub fn can_start(self) -> bool {
        matches!(self, Self::Ready | Self::Blocked)
    }

    /// Returns `true` while somebody can work on this execution. A `Pending` one still waits for
    /// the steps before it.
    pub fn is_open(self) -> bool {
        !self.is_terminal() && self != Self::Pending
    }
}

/// Structured reason explaining why a node execution was cancelled.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CancelReason {
    JoinSatisfied,
    ExplicitWaiver,
    UserCancelled,
    Superseded,
}

/// Evaluation state of a forward edge within a run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EdgeState {
    #[default]
    Pending,
    Activated,
    NotTaken,
}

/// Independent governance decision state for a node execution.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GovernanceState {
    #[default]
    NotRequired,
    Pending,
    Approved,
    Rejected,
    RevisionRequested,
}

/// Candidate work result produced by a node attempt (`result.yaml`).
///
/// Governance approvals never mutate `outcome` or `data`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NodeResult {
    pub outcome: String,
    #[serde(default)]
    pub data: BTreeMap<String, Value>,
    #[serde(default)]
    pub artifact_digests: BTreeMap<String, String>,
    pub candidate_digest: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actor_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actor_role: Option<String>,
    #[serde(default)]
    pub summary: String,
    pub completed_at: DateTime<Utc>,
}

/// Decision recorded in an [`ApprovalRecord`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "decision", rename_all = "snake_case")]
pub enum ApprovalDecision {
    Approved,
    Rejected,
    RevisionRequested {
        target_node_id: String,
        reason: String,
    },
}

/// Governance decision record bound to an exact `(attempt, candidate_digest)`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApprovalRecord {
    pub attempt: u32,
    pub candidate_digest: String,
    #[serde(default)]
    pub authority_enforcement: AuthorityEnforcement,
    pub actor_id: String,
    pub actor_role: String,
    pub decision: ApprovalDecision,
    #[serde(default)]
    pub comment: String,
    pub decided_at: DateTime<Utc>,
}

/// The [`RevisionRecord::actor_id`] of an agent that sends work back through the MCP tools.
pub const MCP_ACTOR_ID: &str = "mcp";

/// Audit entry recorded whenever an upstream revision increments `run.epoch`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RevisionRecord {
    pub epoch: u32,
    pub from_node_id: String,
    pub from_attempt: u32,
    pub target_node_id: String,
    pub new_attempt: u32,
    pub reason: String,
    pub actor_id: String,
    pub requested_at: DateTime<Utc>,
}

/// Post-rewind side effect requiring explicit human resolution before run completion.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReconciliationItem {
    pub id: String,
    pub epoch: u32,
    pub kind: String,
    /// The task whose merged work this is about, and the repository it is in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repo: Option<String>,
    pub description: String,
    #[serde(default)]
    pub resolved: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolution_note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_by: Option<String>,
}

/// Single attempt of a node within a [`WorkflowRun`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NodeExecution {
    pub node_id: String,
    pub attempt: u32,
    pub epoch: u32,
    #[serde(default)]
    pub status: NodeExecStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cancel_reason: Option<CancelReason>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blocked_reason: Option<String>,
    #[serde(default)]
    pub governance_state: GovernanceState,
    #[serde(default)]
    pub internal_tasks: Vec<InternalTask>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<NodeResult>,
    #[serde(default)]
    pub approvals: Vec<ApprovalRecord>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revision_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed_at: Option<DateTime<Utc>>,
}

/// Persistent state of a single ICM workflow run (`run.yaml`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkflowRun {
    pub id: String,
    pub work_item_id: String,
    pub workflow_id: String,
    pub workflow_scope: PolicyScope,
    pub workflow_version: u32,
    pub epoch: u32,
    #[serde(default)]
    pub status: RunStatus,
    #[serde(default)]
    pub pinned_policies: BTreeMap<String, PinnedPolicyRef>,
    #[serde(default)]
    pub executions: Vec<NodeExecution>,
    #[serde(default)]
    pub edge_states: BTreeMap<String, EdgeState>,
    #[serde(default)]
    pub revisions: Vec<RevisionRecord>,
    #[serde(default)]
    pub reconciliation_items: Vec<ReconciliationItem>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl WorkflowRun {
    /// Returns the execution with the highest `attempt` for `node_id`.
    pub fn latest_execution(&self, node_id: &str) -> Option<&NodeExecution> {
        self.executions
            .iter()
            .filter(|e| e.node_id == node_id)
            .max_by_key(|e| e.attempt)
    }

    /// The attempt that wrote a document which a later step builds on.
    pub fn producer_of(&self, input: &ResolvedInput) -> Option<&NodeExecution> {
        self.executions.iter().find(|execution| {
            execution.node_id == input.node_id && Some(execution.attempt) == input.producer_attempt
        })
    }

    /// The latest execution of a node, if it is the attempt that the caller has in mind.
    pub fn latest_attempt(&self, node_id: &str, expected: u32) -> Result<&NodeExecution> {
        let latest = self
            .latest_execution(node_id)
            .ok_or_else(|| IcmError::NotFound(format!("node '{node_id}' not found in the run")))?;
        if latest.attempt == expected {
            return Ok(latest);
        }
        Err(IcmError::StaleAttempt {
            node_id: node_id.to_owned(),
            expected,
            current: latest.attempt,
        })
    }

    /// Whether nobody should work on this attempt any more, because it was cancelled or because
    /// work was sent back past it. Retrying or reopening a step replaces its attempt too, but the
    /// work goes on, so then the last attempt before the next send-back decides.
    pub fn is_called_off(&self, node_id: &str, attempt: u32) -> bool {
        let is_off = |e: &NodeExecution| {
            matches!(
                e.status,
                NodeExecStatus::Superseded | NodeExecStatus::Cancelled
            )
        };
        let of_node = || self.executions.iter().filter(|e| e.node_id == node_id);
        let Some(asked) = of_node().find(|e| e.attempt == attempt) else {
            return false;
        };
        let last = of_node()
            .filter(|e| e.epoch == asked.epoch)
            .max_by_key(|e| e.attempt);
        asked.status == NodeExecStatus::Cancelled || last.is_some_and(is_off)
    }

    /// Returns a mutable reference to the execution with the highest `attempt` for `node_id`.
    pub fn latest_execution_mut(&mut self, node_id: &str) -> Option<&mut NodeExecution> {
        self.executions
            .iter_mut()
            .filter(|e| e.node_id == node_id)
            .max_by_key(|e| e.attempt)
    }
}
