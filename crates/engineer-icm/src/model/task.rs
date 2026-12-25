//! Managed tasks, node-internal tasks, and standalone execution runner state.

use std::collections::{BTreeMap, BTreeSet};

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

/// Impact severity for a managed task, used as a tiebreaker after priority.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ManagedTaskSeverity {
    Critical,
    Major,
    #[default]
    Minor,
    Trivial,
}

impl ManagedTaskSeverity {
    /// Returns a numeric sort rank where lower values mean higher severity.
    pub fn rank(self) -> u8 {
        match self {
            Self::Critical => 0,
            Self::Major => 1,
            Self::Minor => 2,
            Self::Trivial => 3,
        }
    }
}

/// Whether a managed task uses workspace/node default agent settings or a per-task override.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ManagedTaskAgentMode {
    #[default]
    Default,
    Custom,
}

/// Optional per-task coding agent configuration override.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ManagedTaskAgentConfig {
    #[serde(default)]
    pub mode: ManagedTaskAgentMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking_level: Option<String>,
}

impl ManagedTaskAgentConfig {
    /// Normalizes whitespace and enforces that `Custom` mode specifies an agent runner.
    pub fn normalized(self) -> Result<Self, String> {
        match self.mode {
            ManagedTaskAgentMode::Default => Ok(Self {
                mode: ManagedTaskAgentMode::Default,
                agent: None,
                model: None,
                thinking_level: None,
            }),
            ManagedTaskAgentMode::Custom => {
                let agent = self
                    .agent
                    .map(|s| s.trim().to_owned())
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        "agent_config.agent is required when agent_config.mode is 'custom'"
                            .to_owned()
                    })?;
                let model = self
                    .model
                    .map(|s| s.trim().to_owned())
                    .filter(|s| !s.is_empty());
                let thinking_level = self
                    .thinking_level
                    .map(|s| s.trim().to_owned())
                    .filter(|s| !s.is_empty());
                Ok(Self {
                    mode: ManagedTaskAgentMode::Custom,
                    agent: Some(agent),
                    model,
                    thinking_level,
                })
            }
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
    #[serde(default)]
    pub severity: ManagedTaskSeverity,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub order: Option<u32>,
    #[serde(default = "default_true")]
    pub auto_work: bool,
    #[serde(default)]
    pub agent_config: ManagedTaskAgentConfig,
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

impl TaskExecStatus {
    /// The last attempt ended without a result, so the task can run again.
    pub fn is_stopped(self) -> bool {
        matches!(self, Self::Interrupted | Self::Failed)
    }
}

/// Compact diff summary stored on a task execution record.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaskDiffStats {
    pub files_changed: u32,
    pub additions: u32,
    pub deletions: u32,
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
    pub diff_stats: Option<TaskDiffStats>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<DateTime<Utc>>,
}

/// Trims, drops empties, and deduplicates `depends_on` task IDs while preserving order.
pub fn normalize_task_depends_on(ids: Vec<String>) -> Vec<String> {
    let mut seen = BTreeSet::new();
    let mut out = Vec::with_capacity(ids.len());
    for raw in ids {
        let trimmed = raw.trim();
        if !trimmed.is_empty() && seen.insert(trimmed.to_owned()) {
            out.push(trimmed.to_owned());
        }
    }
    out
}

/// Returns `true` when scheduling/execution settings on `task` must be locked.
///
/// Settings are editable while the task is `Open` or `Assigned` and no runner
/// attempt is actively `Running`, `AwaitingReview`, in `Conflict`, or `Merged`.
/// They are also editable after an attempt stopped without a result, because
/// running again may need another agent or a corrected description.
pub fn is_task_settings_locked(task: &ManagedTask, exec: Option<&TaskExecRecord>) -> bool {
    if !matches!(
        task.meta.status,
        ManagedTaskStatus::Open | ManagedTaskStatus::Assigned
    ) {
        return task.meta.status != ManagedTaskStatus::InProgress
            || !exec.is_some_and(|rec| rec.status.is_stopped());
    }
    exec.is_some_and(|rec| {
        matches!(
            rec.status,
            TaskExecStatus::Running
                | TaskExecStatus::AwaitingReview
                | TaskExecStatus::Conflict
                | TaskExecStatus::Merged
        )
    })
}

/// Returns dependency IDs declared on `task` that are missing or not yet `Done`.
pub fn unsatisfied_task_dependencies(task: &ManagedTask, all_tasks: &[ManagedTask]) -> Vec<String> {
    let status_by_id: BTreeMap<&str, ManagedTaskStatus> = all_tasks
        .iter()
        .map(|t| (t.meta.id.as_str(), t.meta.status))
        .collect();
    task.meta
        .depends_on
        .iter()
        .filter(|dep| status_by_id.get(dep.as_str()) != Some(&ManagedTaskStatus::Done))
        .cloned()
        .collect()
}

/// Validates task dependency integrity across the full task set of a run:
/// rejects empty IDs, self-dependencies, unknown dependency references, and cycles.
pub fn validate_task_dependencies(tasks: &[ManagedTask]) -> Result<(), String> {
    let by_id: BTreeMap<&str, &ManagedTask> =
        tasks.iter().map(|t| (t.meta.id.as_str(), t)).collect();

    for task in tasks {
        let tid = task.meta.id.as_str();
        for dep in &task.meta.depends_on {
            let dep_id = dep.trim();
            if dep_id.is_empty() {
                return Err(format!("task '{tid}' contains an empty dependency ID"));
            }
            if dep_id == tid {
                return Err(format!("task '{tid}' cannot depend on itself"));
            }
            if !by_id.contains_key(dep_id) {
                return Err(format!("task '{tid}' depends on unknown task '{dep_id}'"));
            }
        }
    }

    // 0 = unvisited, 1 = visiting, 2 = done
    let mut color: BTreeMap<&str, u8> = BTreeMap::new();
    let mut stack: Vec<&str> = Vec::new();

    fn dfs<'a>(
        node: &'a str,
        by_id: &BTreeMap<&'a str, &'a ManagedTask>,
        color: &mut BTreeMap<&'a str, u8>,
        stack: &mut Vec<&'a str>,
    ) -> Result<(), String> {
        color.insert(node, 1);
        stack.push(node);
        if let Some(task) = by_id.get(node) {
            for dep in &task.meta.depends_on {
                let dep_id = dep.trim();
                match color.get(dep_id).copied().unwrap_or(0) {
                    0 => dfs(dep_id, by_id, color, stack)?,
                    1 => {
                        let start = stack.iter().position(|&n| n == dep_id).unwrap_or(0);
                        let mut cycle: Vec<&str> = stack[start..].to_vec();
                        cycle.push(dep_id);
                        return Err(format!(
                            "circular task dependency detected: {}",
                            cycle.join(" -> ")
                        ));
                    }
                    _ => {}
                }
            }
        }
        stack.pop();
        color.insert(node, 2);
        Ok(())
    }

    for &tid in by_id.keys() {
        if color.get(tid).copied().unwrap_or(0) == 0 {
            dfs(tid, &by_id, &mut color, &mut stack)?;
        }
    }
    Ok(())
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
    /// The latest check of this trunk, recorded by ecplane and not by the agent
    /// that asked for it. Merging more work clears it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verification: Option<TrunkVerification>,
}

impl TrunkState {
    /// Whether the trunk's changes reached the base branch or a pull request.
    pub fn is_delivered(&self) -> bool {
        self.integrated || self.handoff_pr_url.is_some()
    }

    /// Whether the merged work was checked and nothing failed. A trunk without
    /// merged work has nothing to check.
    pub fn is_verified(&self) -> bool {
        self.merged_tasks.is_empty()
            || self
                .verification
                .as_ref()
                .is_some_and(|check| check.outcome != VerificationOutcome::Failed)
    }
}

/// What ecplane saw when it ran the repository's verification command on a trunk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrunkVerification {
    pub outcome: VerificationOutcome,
    /// The trunk commit that was checked.
    pub commit: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    /// The last part of what the command wrote, so that a person can see why it failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output: Option<String>,
    pub checked_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VerificationOutcome {
    Passed,
    Failed,
    /// The repository has no verification command, so there was nothing to run.
    NoCommand,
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

impl RunExecutionState {
    /// Records what ecplane itself saw when it checked a trunk, so that nothing rests on what an
    /// agent writes in its report. Without a trunk there is no merged work to say anything about.
    #[must_use]
    pub fn with_trunk_check(&self, repo: &str, check: TrunkVerification) -> Self {
        let mut recorded = self.clone();
        if let Some(trunk) = recorded.trunks.get_mut(repo) {
            trunk.verification = Some(check);
        }
        recorded
    }
}
