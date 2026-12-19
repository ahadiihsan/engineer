//! Managed tasks, node-internal tasks, and standalone execution runner state.

use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::model::default_true;

/// Scheduling priority for a managed task.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ManagedTaskPriority {
    Critical,
    High,
    #[default]
    Medium,
    Low,
}

impl ManagedTaskPriority {
    /// Returns a numeric sort rank where lower values mean higher priority.
    pub fn rank(self) -> u8 {
        match self {
            Self::Critical => 0,
            Self::High => 1,
            Self::Medium => 2,
            Self::Low => 3,
        }
    }
}

/// Lifecycle state of a run-scoped managed task.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ManagedTaskStatus {
    #[default]
    Open,
    Assigned,
    InProgress,
    InReview,
    Blocked,
    Done,
    Cancelled,
    ReconciliationRequired,
}

/// Audit record created by governed scope expansion (`revise-scope`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScopeExceptionRecord {
    pub actor_id: String,
    pub actor_role: String,
    pub reason: String,
    #[serde(default)]
    pub added_paths: Vec<String>,
    pub approved_at: DateTime<Utc>,
}

/// YAML frontmatter metadata for a managed task Markdown file (`tasks/<TASK_ID>.md`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ManagedTaskMeta {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub status: ManagedTaskStatus,
    #[serde(default)]
    pub priority: ManagedTaskPriority,
    pub origin_node_id: String,
    pub origin_attempt: u32,
    pub origin_epoch: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub executor_node_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_group: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_repo: Option<String>,
    #[serde(default)]
    pub target_paths: Vec<String>,
    #[serde(default)]
    pub depends_on: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retained_in_epoch: Option<u32>,
    #[serde(default)]
    pub scope_exceptions: Vec<ScopeExceptionRecord>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// Full managed task combining frontmatter metadata and Markdown body.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ManagedTask {
    pub meta: ManagedTaskMeta,
    #[serde(default)]
    pub body: String,
}

/// Status of a node-scoped internal checklist task.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InternalTaskStatus {
    #[default]
    Pending,
    InProgress,
    Done,
    Skipped,
}

/// Runtime instance of an [`crate::model::InternalTaskTemplate`] on a node attempt.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InternalTask {
    pub id: String,
    pub title: String,
    #[serde(default = "default_true")]
    pub required: bool,
    #[serde(default)]
    pub allow_waiver: bool,
    #[serde(default)]
    pub status: InternalTaskStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waiver_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waived_by: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<DateTime<Utc>>,
}

/// Execution runner status for a single managed task.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskExecStatus {
    #[default]
    Idle,
    Running,
    Interrupted,
    AwaitingReview,
    Conflict,
    Failed,
    Merged,
}

/// Per-task runner record persisted in `execution_state.yaml`.
///
/// Tracks both `task_exec_attempt` (incremented on every task run/retry) and
/// `executor_attempt` (owning node attempt) so stale callbacks are rejected.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaskExecRecord {
    pub task_id: String,
    #[serde(default)]
    pub status: TaskExecStatus,
    pub task_exec_attempt: u32,
    pub executor_attempt: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub executor_node_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repo: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree_path: Option<String>,
    #[serde(default)]
    pub dirty_worktree: bool,
    #[serde(default)]
    pub existing_commits: Vec<String>,
    #[serde(default)]
    pub scope_violations: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<DateTime<Utc>>,
}

/// Per-repository run trunk state persisted in `execution_state.yaml`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrunkState {
    pub repo: String,
    pub base_branch: String,
    pub trunk_branch: String,
    #[serde(default)]
    pub merged_tasks: Vec<String>,
    #[serde(default)]
    pub integrated: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handoff_pr_url: Option<String>,
}

/// Top-level standalone execution runner state persisted in `execution_state.yaml`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct RunExecutionState {
    #[serde(default)]
    pub active: bool,
    #[serde(default)]
    pub trunks: BTreeMap<String, TrunkState>,
    #[serde(default)]
    pub tasks: BTreeMap<String, TaskExecRecord>,
}
