//! Seven-contract generic node definition and related capability/task/governance specs.

use serde::{Deserialize, Serialize};

use crate::model::actor::ParticipantSpec;
use crate::model::policy::{ContextSource, DriftPolicy, PolicyRef, TargetAccessRule};
use crate::model::{default_one, default_true};

/// Synchronization policy for a [`NodeKind::Join`] node.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum JoinPolicy {
    AllActivated,
    Any {
        #[serde(default)]
        cancel_remaining: bool,
    },
    Quorum {
        count: usize,
        #[serde(default)]
        cancel_remaining: bool,
    },
}

/// Structural classification of a workflow node.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum NodeKind {
    Start,
    End,
    #[default]
    Task,
    Decision,
    Split,
    Join {
        policy: JoinPolicy,
    },
    Approval,
}

impl NodeKind {
    /// Whether somebody does this node. The other kinds only route the run and complete by
    /// themselves, except for a decision that found no way on: a person can retry it by hand. That
    /// only helps if its conditions read something the person submits.
    pub fn is_worked_on(&self) -> bool {
        matches!(self, Self::Task | Self::Approval)
    }
}

/// Execution capability profile.
///
/// `Cognitive` is unconditionally clamped to `ReadOnly` for repository targets
/// (artifact writes inside the attempt directory remain permitted and enforced).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExecutionProfile {
    #[default]
    Cognitive,
    Execution,
    Automation,
}

/// Safe structured capability for [`ExecutionProfile::Automation`] nodes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AutomationCapability {
    VerifyTarget {
        repo: String,
    },
    AllowedCommand {
        command_id: String,
        #[serde(default)]
        args: Vec<String>,
    },
}

/// Input artifact contract validated at node start.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ArtifactRef {
    pub node_id: String,
    pub path: String,
    #[serde(default = "default_true")]
    pub required: bool,
    #[serde(default)]
    pub require_approved: bool,
    #[serde(default)]
    pub allow_if_branch_not_taken: bool,
    #[serde(default)]
    pub allow_rejected_evidence: bool,
}

/// Output artifact contract validated at node completion and approval.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ArtifactContract {
    pub path: String,
    #[serde(default = "default_true")]
    pub required: bool,
    #[serde(default = "default_true")]
    pub non_empty: bool,
    #[serde(default)]
    pub description: String,
}

/// Node-scoped checklist item instantiated on each attempt.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InternalTaskTemplate {
    pub id: String,
    pub title: String,
    #[serde(default = "default_true")]
    pub required: bool,
    #[serde(default)]
    pub allow_waiver: bool,
}

/// Completion criterion for managed tasks owned by a node.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum ManagedTaskCompletionRule {
    AllDone {
        #[serde(default)]
        allow_zero_done: bool,
    },
    ExplicitComplete,
}

impl Default for ManagedTaskCompletionRule {
    fn default() -> Self {
        Self::AllDone {
            allow_zero_done: false,
        }
    }
}

/// Policy describing how a node generates or executes managed tasks.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ManagedTaskPolicy {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_group: Option<String>,
    #[serde(default)]
    pub generates_tasks: bool,
    #[serde(default)]
    pub executes_tasks: bool,
    #[serde(default)]
    pub min_tasks_required: usize,
    #[serde(default = "default_one")]
    pub max_parallel_tasks: usize,
    #[serde(default)]
    pub completion_rule: ManagedTaskCompletionRule,
}

impl Default for ManagedTaskPolicy {
    fn default() -> Self {
        Self {
            task_group: None,
            generates_tasks: false,
            executes_tasks: false,
            min_tasks_required: 0,
            max_parallel_tasks: 1,
            completion_rule: ManagedTaskCompletionRule::default(),
        }
    }
}

/// Composable task policy combining node-internal checklists and managed tasks.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct TaskPolicy {
    #[serde(default)]
    pub internal_tasks: Vec<InternalTaskTemplate>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub managed_tasks: Option<ManagedTaskPolicy>,
}

/// Governance approval and revision authority contract for a node.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct GovernanceSpec {
    #[serde(default)]
    pub approval_required: bool,
    #[serde(default)]
    pub approver_roles: Vec<String>,
    #[serde(default)]
    pub allow_unlisted_ancestor_revision: bool,
}

/// Context contract for a node.
///
/// `fresh_session` defaults to `true` and is the single source of truth for
/// session isolation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NodeContextSpec {
    #[serde(default)]
    pub policy_refs: Vec<PolicyRef>,
    #[serde(default)]
    pub mount: Vec<ContextSource>,
    #[serde(default)]
    pub reference: Vec<ContextSource>,
    #[serde(default)]
    pub exclude: Vec<String>,
    #[serde(default = "default_true")]
    pub fresh_session: bool,
    #[serde(default)]
    pub drift_policy: DriftPolicy,
}

impl Default for NodeContextSpec {
    fn default() -> Self {
        Self {
            policy_refs: Vec::new(),
            mount: Vec::new(),
            reference: Vec::new(),
            exclude: Vec::new(),
            fresh_session: true,
            drift_policy: DriftPolicy::default(),
        }
    }
}

/// Complete seven-contract generic node definition.
///
/// Intentionally omits `allow_write_in_cognitive`: `ExecutionProfile::Cognitive`
/// is always `ReadOnly` for repository targets.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NodeDef {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub instructions: String,
    #[serde(default)]
    pub instruction_constraints: Vec<String>,
    pub kind: NodeKind,
    #[serde(default)]
    pub context: NodeContextSpec,
    #[serde(default)]
    pub participant: ParticipantSpec,
    #[serde(default)]
    pub profile: ExecutionProfile,
    #[serde(default = "default_true")]
    pub requires_repo: bool,
    #[serde(default)]
    pub targets: Vec<TargetAccessRule>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub automation: Option<AutomationCapability>,
    #[serde(default)]
    pub task_policy: TaskPolicy,
    #[serde(default)]
    pub inputs: Vec<ArtifactRef>,
    #[serde(default)]
    pub outputs: Vec<ArtifactContract>,
    #[serde(default)]
    pub governance: GovernanceSpec,
    /// Optional column label for the run board projection.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub board_group: Option<String>,
    /// Advisory local actor suggested for human work on this node.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assignee: Option<String>,
    #[serde(default)]
    pub position_x: f64,
    #[serde(default)]
    pub position_y: f64,
}
