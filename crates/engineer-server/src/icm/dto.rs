//! Request and response DTOs for ICM workflow, policy, preview, actor, work item,
//! run, node, artifact, collaboration, approval, revision, and reconciliation endpoints.

use std::collections::BTreeMap;

use engineer_core::config::MergeStrategy;
use engineer_icm::model::{
    ApprovalDecision, ApprovalRecord, CancelReason, ContextPolicyDef, ContextSnapshot, DriftPolicy,
    EnforcementLevel, GovernanceState, IcmWorkItem, InternalTask, InternalTaskStatus, ManagedTask,
    ManagedTaskPriority, ManagedTaskStatus, NodeDef, NodeExecStatus, NodeResult, PolicyRef,
    PolicyScope, ResolvedInput, RunExecutionState, ScopeExceptionRecord, TaskExecRecord,
    TrunkState, WorkflowDef, WorkflowRun,
};
use engineer_icm::ValidationIssue;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::icm::git::IcmDiffSummary;

/// Request body for `POST /api/icm/workflows`.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct SaveWorkflowBody {
    #[serde(default)]
    pub(crate) workspace: String,
    pub(crate) workflow: WorkflowDef,
}

/// Request body for `POST /api/icm/workflows/from-template`.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct InstallTemplateBody {
    #[serde(default)]
    pub(crate) workspace: String,
    pub(crate) template_id: String,
    #[serde(default)]
    pub(crate) scope: Option<PolicyScope>,
    #[serde(default)]
    pub(crate) workflow_id: Option<String>,
    #[serde(default)]
    pub(crate) name: Option<String>,
    #[serde(default)]
    pub(crate) description: Option<String>,
}

/// Response body for `POST /api/icm/workflows/from-template`.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct InstallTemplateResponse {
    pub(crate) workflow: WorkflowDef,
    pub(crate) installed_policies: Vec<String>,
    pub(crate) reused_policies: Vec<String>,
}

/// Response body for `POST /api/icm/workflows/{scope}/{id}/validate`.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct ValidationResponse {
    pub(crate) valid: bool,
    pub(crate) issues: Vec<ValidationIssue>,
}

/// Request body for `POST /api/icm/policies`.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct SavePolicyBody {
    #[serde(default)]
    pub(crate) workspace: String,
    pub(crate) policy: ContextPolicyDef,
}

/// Request body for `POST /api/icm/policies/preview`.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct PolicyPreviewRequest {
    #[serde(default)]
    pub(crate) workspace: String,
    pub(crate) node: NodeDef,
    #[serde(default)]
    pub(crate) policy_refs: Vec<PolicyRef>,
    #[serde(default)]
    pub(crate) inline_policies: Vec<ContextPolicyDef>,
    #[serde(default)]
    pub(crate) work_item_id: Option<String>,
    #[serde(default)]
    pub(crate) run_id: Option<String>,
    #[serde(default)]
    pub(crate) session_isolation: Option<EnforcementLevel>,
}

/// Honest v1 enforcement classification for a single boundary in policy preview output.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct EnforcementBoundarySummary {
    pub(crate) boundary: &'static str,
    pub(crate) level: &'static str,
    pub(crate) label: &'static str,
    pub(crate) description: &'static str,
}

/// Response body for `POST /api/icm/policies/preview`.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct PolicyPreviewResponse {
    pub(crate) is_preview: bool,
    pub(crate) preview_note: String,
    pub(crate) snapshot: ContextSnapshot,
    pub(crate) enforcement: Vec<EnforcementBoundarySummary>,
}

fn default_work_type() -> String {
    "generic".to_owned()
}

/// Optional query parameters locating a run (and optionally a specific attempt).
#[derive(Debug, Clone, Default, Deserialize)]
pub(crate) struct RunLookupQuery {
    #[serde(default)]
    pub(crate) work_item_id: Option<String>,
    #[serde(default)]
    pub(crate) attempt: Option<u32>,
}

/// Query parameters for `PUT .../nodes/{node_id}/artifacts/{*path}`.
#[derive(Debug, Clone, Default, Deserialize)]
pub(crate) struct ArtifactWriteQuery {
    #[serde(default)]
    pub(crate) work_item_id: Option<String>,
    #[serde(default)]
    pub(crate) expected_attempt: Option<u32>,
    #[serde(default)]
    pub(crate) actor_kind: Option<String>,
}

/// Request body for `POST /api/icm/workspaces/{workspace}/work-items`.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct CreateWorkItemRequest {
    #[serde(default)]
    pub(crate) id: Option<String>,
    pub(crate) title: String,
    #[serde(default)]
    pub(crate) objective: String,
    #[serde(default = "default_work_type")]
    pub(crate) work_type: String,
    #[serde(default)]
    pub(crate) tags: Vec<String>,
    #[serde(default)]
    pub(crate) metadata: BTreeMap<String, Value>,
}

/// Request body for `POST /api/icm/workspaces/{workspace}/work-items/{work_item_id}/runs`.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct CreateRunRequest {
    #[serde(default)]
    pub(crate) id: Option<String>,
    pub(crate) workflow_id: String,
    #[serde(default)]
    pub(crate) workflow_scope: Option<PolicyScope>,
    #[serde(default)]
    pub(crate) workflow_version: Option<u32>,
}

/// Detailed run payload returned by `GET /api/icm/workspaces/{workspace}/runs/{run_id}`
/// and mutating run lifecycle endpoints.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct RunDetailDto {
    #[serde(flatten)]
    pub(crate) run: WorkflowRun,
    pub(crate) work_item: IcmWorkItem,
    pub(crate) workflow: WorkflowDef,
    pub(crate) context_drift: BTreeMap<String, Vec<String>>,
    pub(crate) execution_state: RunExecutionState,
}

/// Response body for `GET .../runs/{run_id}/nodes/{node_id}/context` and `/start`.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct NodeContextResponse {
    pub(crate) node_id: String,
    pub(crate) attempt: u32,
    pub(crate) epoch: u32,
    pub(crate) status: NodeExecStatus,
    pub(crate) governance_state: GovernanceState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) cancel_reason: Option<CancelReason>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) blocked_reason: Option<String>,
    pub(crate) instructions: String,
    pub(crate) instruction_constraints: Vec<String>,
    pub(crate) context_snapshot: ContextSnapshot,
    pub(crate) input_statuses: Vec<ResolvedInput>,
    pub(crate) context_drift: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) candidate_digest: Option<String>,
    /// The artifacts changed after they were submitted for approval.
    pub(crate) submission_changed: bool,
    pub(crate) decisions: String,
    pub(crate) internal_tasks: Vec<InternalTask>,
    pub(crate) managed_tasks: Vec<ManagedTask>,
    pub(crate) artifacts: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) result: Option<NodeResult>,
    pub(crate) approvals: Vec<ApprovalRecord>,
    pub(crate) enforcement: Vec<EnforcementBoundarySummary>,
    pub(crate) session_boundary: &'static str,
}

/// Response body for `GET .../runs/{run_id}/nodes/{node_id}/references/{*path}`.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct ReferenceFileResponse {
    pub(crate) node_id: String,
    pub(crate) attempt: u32,
    pub(crate) path: String,
    pub(crate) resolved_path: String,
    pub(crate) drifted: bool,
    pub(crate) drift_policy: DriftPolicy,
    pub(crate) content: String,
}

/// Response body for `PUT .../runs/{run_id}/nodes/{node_id}/artifacts/{*path}`.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct ArtifactWriteResponse {
    pub(crate) path: String,
    pub(crate) attempt: u32,
    pub(crate) sha256: String,
    pub(crate) size_bytes: u64,
}

/// Request body carrying only `expected_attempt` (`/start`, `/retry`).
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct AttemptRequest {
    pub(crate) expected_attempt: u32,
}

/// Request body for `POST .../runs/{run_id}/nodes/{node_id}/human-input`.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct HumanInputRequest {
    pub(crate) expected_attempt: u32,
    pub(crate) actor_id: String,
    pub(crate) content: String,
}

/// Request body for `POST .../runs/{run_id}/nodes/{node_id}/complete`.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct CompleteNodeRequest {
    pub(crate) expected_attempt: u32,
    #[serde(default)]
    pub(crate) outcome: String,
    #[serde(default)]
    pub(crate) data: BTreeMap<String, Value>,
    #[serde(default)]
    pub(crate) actor_id: Option<String>,
    #[serde(default)]
    pub(crate) actor_role: Option<String>,
    #[serde(default)]
    pub(crate) summary: String,
}

/// Request body for `POST .../runs/{run_id}/nodes/{node_id}/approve`.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct ApproveNodeRequest {
    pub(crate) expected_attempt: u32,
    pub(crate) expected_candidate_digest: String,
    pub(crate) actor_id: String,
    pub(crate) actor_role: String,
    pub(crate) decision: ApprovalDecision,
    #[serde(default)]
    pub(crate) comment: String,
}

/// Request body for `POST .../runs/{run_id}/nodes/{node_id}/revision`.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct RevisionRequest {
    pub(crate) expected_attempt: u32,
    pub(crate) target_node_id: String,
    pub(crate) reason: String,
    pub(crate) actor_id: String,
}

/// Request body for `PATCH .../runs/{run_id}/nodes/{node_id}/internal-tasks/{task_id}`.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct UpdateInternalTaskRequest {
    pub(crate) expected_attempt: u32,
    pub(crate) status: InternalTaskStatus,
    #[serde(default)]
    pub(crate) waiver_reason: Option<String>,
    #[serde(default)]
    pub(crate) waived_by: Option<String>,
}

/// Request body for `POST .../runs/{run_id}/reconciliations/{item_id}/resolve`.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct ResolveReconciliationRequest {
    pub(crate) actor_id: String,
    #[serde(default)]
    pub(crate) note: String,
}

// ============================================================================
// Managed tasks, execution runner, scope exceptions, merge & trunk integration
// ============================================================================

fn default_true() -> bool {
    true
}

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

/// Request body for `POST /api/icm/workspaces/{workspace}/runs/{run_id}/tasks`.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct CreateManagedTaskRequest {
    #[serde(default)]
    pub(crate) id: Option<String>,
    pub(crate) title: String,
    #[serde(default)]
    pub(crate) body: String,
    #[serde(default)]
    pub(crate) priority: ManagedTaskPriority,
    #[serde(default)]
    pub(crate) severity: engineer_icm::model::ManagedTaskSeverity,
    #[serde(default)]
    pub(crate) order: Option<u32>,
    #[serde(default = "default_true")]
    pub(crate) auto_work: bool,
    #[serde(default)]
    pub(crate) agent_config: engineer_icm::model::ManagedTaskAgentConfig,
    pub(crate) origin_node_id: String,
    #[serde(default)]
    pub(crate) expected_attempt: Option<u32>,
    #[serde(default)]
    pub(crate) executor_node_id: Option<String>,
    #[serde(default)]
    pub(crate) task_group: Option<String>,
    #[serde(default)]
    pub(crate) target_repo: Option<String>,
    #[serde(default)]
    pub(crate) target_paths: Vec<String>,
    #[serde(default)]
    pub(crate) depends_on: Vec<String>,
}

/// Request body for `PATCH /api/icm/workspaces/{workspace}/runs/{run_id}/tasks/{task_id}`.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct UpdateManagedTaskRequest {
    #[serde(default)]
    pub(crate) title: Option<String>,
    #[serde(default)]
    pub(crate) body: Option<String>,
    #[serde(default)]
    pub(crate) status: Option<ManagedTaskStatus>,
    #[serde(default)]
    pub(crate) priority: Option<ManagedTaskPriority>,
    #[serde(default)]
    pub(crate) severity: Option<engineer_icm::model::ManagedTaskSeverity>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub(crate) order: Option<Option<u32>>,
    #[serde(default)]
    pub(crate) auto_work: Option<bool>,
    #[serde(default)]
    pub(crate) agent_config: Option<engineer_icm::model::ManagedTaskAgentConfig>,
    #[serde(default)]
    pub(crate) executor_node_id: Option<String>,
    #[serde(default)]
    pub(crate) task_group: Option<String>,
    #[serde(default)]
    pub(crate) depends_on: Option<Vec<String>>,
}

/// Reconciliation decision for a task marked `ReconciliationRequired` after rewind.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ReconcileTaskAction {
    Retain,
    Rework,
    Cancel,
}

/// Request body for `POST .../runs/{run_id}/tasks/{task_id}/reconcile`.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct ReconcileTaskRequest {
    pub(crate) action: ReconcileTaskAction,
    pub(crate) actor_id: String,
}

/// Request body for `POST .../runs/{run_id}/tasks/{task_id}/revise-scope`.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct ReviseScopeRequest {
    pub(crate) expected_attempt: u32,
    pub(crate) added_paths: Vec<String>,
    pub(crate) actor_id: String,
    pub(crate) actor_role: String,
    pub(crate) reason: String,
}

/// Response body for `POST .../runs/{run_id}/tasks/{task_id}/revise-scope`.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct ReviseScopeResponse {
    pub(crate) task: ManagedTask,
    pub(crate) exception: ScopeExceptionRecord,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) diff: Option<IcmDiffSummary>,
}

/// Request body for `POST .../runs/{run_id}/execution/start`.
#[derive(Debug, Clone, Default, Deserialize)]
pub(crate) struct StartExecutionRequest {
    #[serde(default)]
    pub(crate) node_id: Option<String>,
    #[serde(default)]
    pub(crate) runner: Option<String>,
    #[serde(default)]
    pub(crate) model: Option<String>,
    #[serde(default)]
    pub(crate) thinking_level: Option<String>,
}

/// Request body for `POST .../runs/{run_id}/execution/stop`.
#[derive(Debug, Clone, Default, Deserialize)]
pub(crate) struct StopExecutionRequest {
    #[serde(default)]
    pub(crate) node_id: Option<String>,
}

/// Response body for `POST .../runs/{run_id}/execution/start` and `/stop`.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct ExecutionControlResponse {
    pub(crate) active: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) node_id: Option<String>,
    pub(crate) scheduled_tasks: Vec<String>,
    pub(crate) message: String,
}

/// Request body for `POST .../runs/{run_id}/tasks/{task_id}/execute`.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct ExecuteTaskRequest {
    pub(crate) expected_attempt: u32,
    #[serde(default)]
    pub(crate) runner: Option<String>,
    #[serde(default)]
    pub(crate) model: Option<String>,
    #[serde(default)]
    pub(crate) thinking_level: Option<String>,
}

/// Response body for `GET .../runs/{run_id}/tasks/{task_id}/diff`.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct TaskDiffResponse {
    pub(crate) task_id: String,
    pub(crate) task_exec_attempt: u32,
    pub(crate) executor_attempt: u32,
    #[serde(flatten)]
    pub(crate) diff: IcmDiffSummary,
    pub(crate) scope_exceptions: Vec<ScopeExceptionRecord>,
}

/// Request body for `POST .../runs/{run_id}/tasks/{task_id}/merge`.
///
/// Intentionally carries NO scope-override field: out-of-scope edits must go
/// through governed `/revise-scope` before merge is permitted.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct MergeTaskRequest {
    pub(crate) expected_attempt: u32,
    pub(crate) expected_task_exec_attempt: u32,
    pub(crate) actor_id: String,
    pub(crate) actor_role: String,
    #[serde(default)]
    pub(crate) strategy: Option<MergeStrategy>,
}

/// Response body for `POST .../runs/{run_id}/tasks/{task_id}/merge`.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct MergeTaskResponse {
    pub(crate) task: ManagedTask,
    pub(crate) exec_record: TaskExecRecord,
    pub(crate) trunk: TrunkState,
    pub(crate) node_auto_completed: bool,
    pub(crate) run: RunDetailDto,
}

/// Explicit human-triggered delivery integration mode for a run trunk.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum IntegrateMode {
    Merge,
    PrExport,
}

/// Request body for `POST .../runs/{run_id}/trunks/{repo}/integrate`.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct IntegrateTrunkRequest {
    pub(crate) mode: IntegrateMode,
    #[serde(default)]
    pub(crate) handoff_pr_url: Option<String>,
    pub(crate) actor_id: String,
    #[serde(default)]
    pub(crate) strategy: Option<MergeStrategy>,
}

/// Response body for `POST .../runs/{run_id}/trunks/{repo}/integrate`.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct IntegrateTrunkResponse {
    pub(crate) trunk: TrunkState,
    pub(crate) mode: IntegrateMode,
}
