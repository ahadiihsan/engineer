import type { MergeStrategy } from "../types";

export type { MergeStrategy };

// ============================================================================
// Actor Directory & Participants (crates/engineer-icm/src/model/actor.rs)
// ============================================================================

export type AuthorityEnforcement = "advisory_local";

export interface ActorProfile {
  id: string;
  name: string;
  roles: string[];
  description: string;
}

export interface ActorDirectory {
  enforcement: AuthorityEnforcement;
  actors: ActorProfile[];
}

export type ParticipantSpec =
  | { kind: "human"; role?: string | null }
  | { kind: "agent"; runner: string; model?: string | null; thinking_level?: string | null }
  | {
      kind: "human_agent";
      runner: string;
      model?: string | null;
      thinking_level?: string | null;
      human_role?: string | null;
    }
  | { kind: "system" };

// ============================================================================
// Condition Expressions (crates/engineer-icm/src/model/condition.rs)
// ============================================================================

export type ConditionOp =
  | "eq"
  | "neq"
  | "in"
  | "not_in"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "contains"
  | "exists"
  | "not_exists";

export type ConditionExpr =
  | { type: "always" }
  | { type: "compare"; field: string; op: ConditionOp; value?: unknown }
  | { type: "artifact_exists"; node_id: string; path: string }
  | { type: "all"; conditions: ConditionExpr[] }
  | { type: "any"; conditions: ConditionExpr[] }
  | { type: "not"; condition: ConditionExpr };

// ============================================================================
// Context Policies & Snapshots (crates/engineer-icm/src/model/policy.rs)
// ============================================================================

export type PolicyScope = "global" | "workspace";

export interface PolicyRef {
  scope: PolicyScope;
  id: string;
  version?: number | null;
}

export type ResourceResolutionMode = "live_with_hash_check" | "captured_copy";

export type DriftPolicy = "warn_and_continue" | "block_until_refreshed";

export type ContextSource =
  | {
      kind: "work_item_file";
      path: string;
      resolution_mode?: ResourceResolutionMode;
    }
  | {
      kind: "node_artifact";
      node_id: string;
      path: string;
      resolution_mode?: ResourceResolutionMode;
    }
  | {
      kind: "repo_file";
      repo: string;
      path: string;
      resolution_mode?: ResourceResolutionMode;
    }
  | {
      kind: "workspace_file";
      path: string;
      resolution_mode?: ResourceResolutionMode;
    }
  | {
      kind: "inline_note";
      name: string;
      content: string;
      resolution_mode?: ResourceResolutionMode;
    };

export type TargetAccessMode = "read_only" | "read_write";

export interface TargetAccessRule {
  repo: string;
  mode: TargetAccessMode;
  allowed_paths: string[];
  excluded_paths: string[];
}

export interface ContextPolicyDef {
  id: string;
  scope: PolicyScope;
  name: string;
  description: string;
  version: number;
  mount: ContextSource[];
  reference: ContextSource[];
  exclude: string[];
  hard_exclude: string[];
  targets: TargetAccessRule[];
  instruction_constraints: string[];
  updated_at?: string | null;
}

export type EnforcementLevel = "enforced" | "advisory";

export type InputResolutionStatus =
  | "resolved"
  | "missing_required"
  | "missing_optional"
  | "excluded_by_policy"
  | "superseded"
  | "producer_not_activated"
  | "unapproved"
  | "rejected_producer";

export interface ResolvedInput {
  node_id: string;
  path: string;
  required: boolean;
  status: InputResolutionStatus;
  producer_attempt?: number | null;
  producer_epoch?: number | null;
  resolved_path?: string | null;
  sha256?: string | null;
  message?: string | null;
}

export interface ResolvedFile {
  logical_source: string;
  resolved_path: string;
  resolution_mode: ResourceResolutionMode;
  captured_path?: string | null;
  sha256: string;
  size_bytes: number;
  enforcement: EnforcementLevel;
}

export interface ResolvedTarget {
  repo: string;
  mode: TargetAccessMode;
  allowed_paths: string[];
  excluded_paths: string[];
  clamped_by_profile: boolean;
  enforcement: EnforcementLevel;
}

export interface ContextSnapshot {
  node_id: string;
  attempt: number;
  epoch: number;
  fresh_session: boolean;
  session_isolation: EnforcementLevel;
  drift_policy: DriftPolicy;
  artifact_write_enforcement: EnforcementLevel;
  reference_allowlist_enforcement: EnforcementLevel;
  fs_isolation_enforcement: EnforcementLevel;
  policy_keys: string[];
  mounted_files: ResolvedFile[];
  reference_files: ResolvedFile[];
  excluded_paths: string[];
  hard_excluded_paths: string[];
  targets: ResolvedTarget[];
  instruction_constraints: string[];
  inputs: ResolvedInput[];
  resolved_at: string;
}

// ============================================================================
// Nodes & Contracts (crates/engineer-icm/src/model/node.rs)
// ============================================================================

export type JoinPolicy =
  | { mode: "all_activated" }
  | { mode: "any"; cancel_remaining?: boolean }
  | { mode: "quorum"; count: number; cancel_remaining?: boolean };

export type NodeKind =
  | { type: "start" }
  | { type: "end" }
  | { type: "task" }
  | { type: "decision" }
  | { type: "split" }
  | { type: "join"; policy: JoinPolicy }
  | { type: "approval" };

export type ExecutionProfile = "cognitive" | "execution" | "automation";

export type AutomationCapability =
  | { kind: "verify_target"; repo: string }
  | { kind: "allowed_command"; command_id: string; args?: string[] };

export interface ArtifactRef {
  node_id: string;
  path: string;
  required: boolean;
  require_approved: boolean;
  allow_if_branch_not_taken: boolean;
  allow_rejected_evidence: boolean;
}

export interface ArtifactContract {
  path: string;
  required: boolean;
  non_empty: boolean;
  description: string;
}

export interface InternalTaskTemplate {
  id: string;
  title: string;
  required: boolean;
  allow_waiver: boolean;
}

export type ManagedTaskCompletionRule =
  | { mode: "all_done"; allow_zero_done?: boolean }
  | { mode: "explicit_complete" };

export interface ManagedTaskPolicy {
  task_group?: string | null;
  generates_tasks: boolean;
  executes_tasks: boolean;
  min_tasks_required: number;
  max_parallel_tasks: number;
  completion_rule: ManagedTaskCompletionRule;
}

export interface TaskPolicy {
  internal_tasks: InternalTaskTemplate[];
  managed_tasks?: ManagedTaskPolicy | null;
}

export interface GovernanceSpec {
  approval_required: boolean;
  approver_roles: string[];
  allow_unlisted_ancestor_revision: boolean;
}

export interface NodeContextSpec {
  policy_refs: PolicyRef[];
  mount: ContextSource[];
  reference: ContextSource[];
  exclude: string[];
  fresh_session: boolean;
  drift_policy: DriftPolicy;
}

export interface NodeDef {
  id: string;
  name: string;
  description: string;
  instructions: string;
  instruction_constraints: string[];
  kind: NodeKind;
  context: NodeContextSpec;
  participant: ParticipantSpec;
  profile: ExecutionProfile;
  requires_repo: boolean;
  targets: TargetAccessRule[];
  automation?: AutomationCapability | null;
  task_policy: TaskPolicy;
  inputs: ArtifactRef[];
  outputs: ArtifactContract[];
  governance: GovernanceSpec;
  board_group?: string | null;
  assignee?: string | null;
  position_x: number;
  position_y: number;
}

// ============================================================================
// Workflow Definitions (crates/engineer-icm/src/model/workflow.rs)
// ============================================================================

export type EdgeKind = "forward" | "revision";

export interface EdgeDef {
  id: string;
  from: string;
  to: string;
  kind: EdgeKind;
  label?: string | null;
  priority: number;
  is_default: boolean;
  condition?: ConditionExpr | null;
}

export interface PinnedPolicyRef {
  scope: PolicyScope;
  id: string;
  version: number;
}

export interface WorkflowDef {
  id: string;
  scope: PolicyScope;
  name: string;
  description: string;
  version: number;
  nodes: NodeDef[];
  edges: EdgeDef[];
  updated_at?: string | null;
}

// ============================================================================
// Store Summaries (crates/engineer-icm/src/store/definitions.rs)
// ============================================================================

export interface WorkflowSummary {
  id: string;
  scope: PolicyScope;
  name: string;
  description: string;
  has_draft: boolean;
  latest_version: number | null;
  versions: number[];
  run_count?: number;
  updated_at?: string | null;
}

export interface PolicySummary {
  id: string;
  scope: PolicyScope;
  name: string;
  description: string;
  has_draft: boolean;
  latest_version: number | null;
  versions: number[];
  updated_at?: string | null;
}

// ============================================================================
// Validation (crates/engineer-icm/src/validate.rs)
// ============================================================================

export type IssueSeverity = "error" | "warning";

export interface ValidationIssue {
  severity: IssueSeverity;
  code: string;
  node_id?: string | null;
  edge_id?: string | null;
  message: string;
}

// ============================================================================
// Work Items, Runs & Governance (crates/engineer-icm/src/model/run.rs)
// ============================================================================

export interface IcmWorkItem {
  id: string;
  title: string;
  objective: string;
  work_type: string;
  tags: string[];
  metadata: Record<string, unknown>;
  active_run_id?: string | null;
  created_at: string;
  updated_at: string;
}

export type RunStatus =
  | "active"
  | "waiting_human"
  | "completed"
  | "failed"
  | "cancelled";

export type NodeExecStatus =
  | "pending"
  | "ready"
  | "blocked"
  | "running"
  | "waiting_human"
  | "awaiting_approval"
  | "completed"
  | "failed"
  | "skipped"
  | "superseded"
  | "cancelled";

export type CancelReason =
  | "join_satisfied"
  | "explicit_waiver"
  | "user_cancelled"
  | "superseded";

export type EdgeState = "pending" | "activated" | "not_taken";

export type GovernanceState =
  | "not_required"
  | "pending"
  | "approved"
  | "rejected"
  | "revision_requested";

export interface NodeResult {
  outcome: string;
  data: Record<string, unknown>;
  artifact_digests: Record<string, string>;
  candidate_digest: string;
  actor_id?: string | null;
  actor_role?: string | null;
  summary: string;
  completed_at: string;
}

export type ApprovalDecision =
  | { decision: "approved" }
  | { decision: "rejected" }
  | { decision: "revision_requested"; target_node_id: string; reason: string };

export interface ApprovalRecord {
  attempt: number;
  candidate_digest: string;
  authority_enforcement: AuthorityEnforcement;
  actor_id: string;
  actor_role: string;
  decision: ApprovalDecision;
  comment: string;
  decided_at: string;
}

export interface RevisionRecord {
  epoch: number;
  from_node_id: string;
  from_attempt: number;
  target_node_id: string;
  new_attempt: number;
  reason: string;
  actor_id: string;
  requested_at: string;
}

export interface ReconciliationItem {
  id: string;
  epoch: number;
  kind: string;
  /** The task whose merged work this is about, and the repository it is in. */
  task_id?: string | null;
  repo?: string | null;
  description: string;
  resolved: boolean;
  resolution_note?: string | null;
  resolved_by?: string | null;
}

export interface NodeExecution {
  node_id: string;
  attempt: number;
  epoch: number;
  status: NodeExecStatus;
  cancel_reason?: CancelReason | null;
  blocked_reason?: string | null;
  governance_state: GovernanceState;
  internal_tasks: InternalTask[];
  result?: NodeResult | null;
  approvals: ApprovalRecord[];
  revision_reason?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
}

export interface WorkflowRun {
  id: string;
  work_item_id: string;
  workflow_id: string;
  workflow_scope: PolicyScope;
  workflow_version: number;
  epoch: number;
  status: RunStatus;
  pinned_policies: Record<string, PinnedPolicyRef>;
  executions: NodeExecution[];
  edge_states: Record<string, EdgeState>;
  revisions: RevisionRecord[];
  reconciliation_items: ReconciliationItem[];
  created_at: string;
  updated_at: string;
}

// ============================================================================
// Managed Tasks, Internal Tasks & Runner State (model/task.rs)
// ============================================================================

export type ManagedTaskPriority = "critical" | "high" | "medium" | "low";

export type ManagedTaskStatus =
  | "open"
  | "assigned"
  | "in_progress"
  | "in_review"
  | "blocked"
  | "done"
  | "cancelled"
  | "reconciliation_required";

export interface ScopeExceptionRecord {
  actor_id: string;
  actor_role: string;
  reason: string;
  added_paths: string[];
  approved_at: string;
}

export type ManagedTaskSeverity = "critical" | "major" | "minor" | "trivial";

export type ManagedTaskAgentMode = "default" | "custom";

export interface ManagedTaskAgentConfig {
  mode: ManagedTaskAgentMode;
  agent?: string | null;
  model?: string | null;
  thinking_level?: string | null;
}

export interface TaskDiffStats {
  files_changed: number;
  additions: number;
  deletions: number;
}

export interface ManagedTaskMeta {
  id: string;
  title: string;
  status: ManagedTaskStatus;
  priority: ManagedTaskPriority;
  severity?: ManagedTaskSeverity;
  order?: number | null;
  auto_work?: boolean;
  agent_config?: ManagedTaskAgentConfig;
  origin_node_id: string;
  origin_attempt: number;
  origin_epoch: number;
  executor_node_id?: string | null;
  task_group?: string | null;
  target_repo?: string | null;
  target_paths: string[];
  depends_on: string[];
  retained_in_epoch?: number | null;
  scope_exceptions: ScopeExceptionRecord[];
  created_at: string;
  updated_at: string;
}

export interface ManagedTask {
  meta: ManagedTaskMeta;
  body: string;
}

export type InternalTaskStatus = "pending" | "in_progress" | "done" | "skipped";

export interface InternalTask {
  id: string;
  title: string;
  required: boolean;
  allow_waiver: boolean;
  status: InternalTaskStatus;
  waiver_reason?: string | null;
  waived_by?: string | null;
  updated_at?: string | null;
}

export type TaskExecStatus =
  | "idle"
  | "running"
  | "interrupted"
  | "awaiting_review"
  | "conflict"
  | "failed"
  | "merged";

export interface TaskExecRecord {
  task_id: string;
  status: TaskExecStatus;
  task_exec_attempt: number;
  executor_attempt: number;
  executor_node_id?: string | null;
  repo?: string | null;
  branch?: string | null;
  worktree_path?: string | null;
  dirty_worktree: boolean;
  existing_commits: string[];
  scope_violations: string[];
  diff_stats?: TaskDiffStats | null;
  last_error?: string | null;
  updated_at?: string | null;
}

export interface TrunkState {
  repo: string;
  base_branch: string;
  trunk_branch: string;
  merged_tasks: string[];
  integrated: boolean;
  handoff_pr_url?: string | null;
  verification?: TrunkVerification | null;
}

/** The result of the last check of a trunk. */
export interface TrunkVerification {
  commit: string;
  outcome: "passed" | "failed" | "no_command";
  exit_code?: number | null;
  /** The end of what the command printed. */
  output?: string | null;
  checked_at: string;
}

/** What the last check of a trunk says about the code that is on it now. */
export type TrunkCheck = "not_checked" | "no_command" | "running" | "passed" | "failed" | "outdated";

export interface RunExecutionState {
  active: boolean;
  trunks: Record<string, TrunkState>;
  tasks: Record<string, TaskExecRecord>;
}

// ============================================================================
// Git Diff & Worktree (crates/engineer-server/src/icm/git.rs)
// ============================================================================

export interface IcmDiffSummary {
  trunk_branch: string;
  task_branch: string;
  additions: number;
  deletions: number;
  files_changed: number;
  changed_files: string[];
  scope_violations: string[];
  diff_text: string;
}

export interface WorktreeInspection {
  exists: boolean;
  dirty_worktree: boolean;
  existing_commits: string[];
}

// ============================================================================
// Server DTOs (crates/engineer-server/src/icm/dto.rs)
// ============================================================================

export interface SaveWorkflowBody {
  workspace: string;
  workflow: WorkflowDef;
}

export interface InstallTemplateBody {
  workspace: string;
  template_id: string;
  scope?: PolicyScope | null;
  workflow_id?: string | null;
  name?: string | null;
  description?: string | null;
}

export interface InstallTemplateResponse {
  workflow: WorkflowDef;
  installed_policies: string[];
  reused_policies: string[];
}

export interface ValidationResponse {
  valid: boolean;
  issues: ValidationIssue[];
}

export interface SavePolicyBody {
  workspace: string;
  policy: ContextPolicyDef;
}

export interface PolicyPreviewRequest {
  workspace: string;
  node: NodeDef;
  policy_refs?: PolicyRef[];
  inline_policies?: ContextPolicyDef[];
  work_item_id?: string | null;
  run_id?: string | null;
  session_isolation?: EnforcementLevel | null;
}

export type EnforcementBoundaryLevel =
  | "enforced"
  | "advisory"
  | "advisory_local";

export interface EnforcementBoundarySummary {
  boundary: string;
  level: EnforcementBoundaryLevel;
  label: string;
  description: string;
}

export interface PolicyPreviewResponse {
  is_preview: boolean;
  preview_note: string;
  snapshot: ContextSnapshot;
  enforcement: EnforcementBoundarySummary[];
}

export interface RunLookupQuery {
  work_item_id?: string;
  attempt?: number;
}

export interface ArtifactWriteQuery {
  work_item_id?: string;
  expected_attempt?: number;
}

export interface CreateWorkItemRequest {
  id?: string | null;
  title: string;
  objective?: string;
  work_type?: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
}

export interface CreateRunRequest {
  id?: string | null;
  workflow_id: string;
  workflow_scope?: PolicyScope | null;
  workflow_version?: number | null;
}

export interface RunDetailDto extends WorkflowRun {
  work_item: IcmWorkItem;
  workflow: WorkflowDef;
  context_drift: Record<string, string[]>;
  execution_state: RunExecutionState;
  /** How the check of each trunk stands, by repository. */
  trunk_checks: Record<string, TrunkCheck>;
  /** Whether the workspace only integrates code that passed its check. */
  requires_passing_check: boolean;
}

export type SessionBoundary =
  | "enforced_fresh_session"
  | "advisory_external_session";

export interface NodeContextResponse {
  node_id: string;
  attempt: number;
  epoch: number;
  status: NodeExecStatus;
  governance_state: GovernanceState;
  cancel_reason?: CancelReason | null;
  blocked_reason?: string | null;
  instructions: string;
  instruction_constraints: string[];
  context_snapshot: ContextSnapshot;
  input_statuses: ResolvedInput[];
  context_drift: string[];
  candidate_digest?: string | null;
  /** The documents changed after they were submitted for approval. */
  submission_changed: boolean;
  decisions: string;
  internal_tasks: InternalTask[];
  managed_tasks: ManagedTask[];
  artifacts: string[];
  result?: NodeResult | null;
  approvals: ApprovalRecord[];
  enforcement: EnforcementBoundarySummary[];
  session_boundary: SessionBoundary;
}

export interface ReferenceFileResponse {
  node_id: string;
  attempt: number;
  path: string;
  resolved_path: string;
  drifted: boolean;
  drift_policy: DriftPolicy;
  content: string;
}

export interface ArtifactWriteResponse {
  path: string;
  attempt: number;
  sha256: string;
  size_bytes: number;
}

export interface AttemptRequest {
  expected_attempt: number;
}

export interface HumanInputRequest {
  expected_attempt: number;
  actor_id: string;
  content: string;
}

export interface CompleteNodeRequest {
  expected_attempt: number;
  outcome?: string;
  data?: Record<string, unknown>;
  actor_id?: string | null;
  actor_role?: string | null;
  summary?: string;
}

export interface ApproveNodeRequest {
  expected_attempt: number;
  expected_candidate_digest: string;
  actor_id: string;
  actor_role: string;
  decision: ApprovalDecision;
  comment?: string;
}

export interface RevisionRequest {
  expected_attempt: number;
  target_node_id: string;
  reason: string;
  actor_id: string;
}

export interface UpdateInternalTaskRequest {
  expected_attempt: number;
  status: InternalTaskStatus;
  waiver_reason?: string | null;
  waived_by?: string | null;
}

export interface ResolveReconciliationRequest {
  actor_id: string;
  note?: string;
}

export interface CreateManagedTaskRequest {
  id?: string | null;
  title: string;
  body?: string;
  priority?: ManagedTaskPriority;
  severity?: ManagedTaskSeverity;
  order?: number | null;
  auto_work?: boolean;
  agent_config?: ManagedTaskAgentConfig;
  origin_node_id: string;
  expected_attempt?: number | null;
  executor_node_id?: string | null;
  task_group?: string | null;
  target_repo?: string | null;
  target_paths?: string[];
  depends_on?: string[];
}

export interface UpdateManagedTaskRequest {
  title?: string | null;
  body?: string | null;
  status?: ManagedTaskStatus | null;
  priority?: ManagedTaskPriority | null;
  severity?: ManagedTaskSeverity | null;
  order?: number | null;
  auto_work?: boolean | null;
  agent_config?: ManagedTaskAgentConfig | null;
  executor_node_id?: string | null;
  task_group?: string | null;
  depends_on?: string[] | null;
}

export type ReconcileTaskAction = "retain" | "rework" | "cancel";

export interface ReconcileTaskRequest {
  action: ReconcileTaskAction;
  actor_id: string;
}

export interface ReviseScopeRequest {
  expected_attempt: number;
  added_paths: string[];
  actor_id: string;
  actor_role: string;
  reason: string;
}

export interface ReviseScopeResponse {
  task: ManagedTask;
  exception: ScopeExceptionRecord;
  diff?: IcmDiffSummary | null;
}

export interface StartExecutionRequest {
  node_id?: string | null;
  runner?: string | null;
  model?: string | null;
  thinking_level?: string | null;
}

export interface StopExecutionRequest {
  node_id?: string | null;
}

export interface ExecutionControlResponse {
  active: boolean;
  node_id?: string | null;
  scheduled_tasks: string[];
  message: string;
}

export interface ExecuteTaskRequest {
  expected_attempt: number;
  runner?: string | null;
  model?: string | null;
  thinking_level?: string | null;
}

export interface TaskDiffResponse extends IcmDiffSummary {
  task_id: string;
  task_exec_attempt: number;
  executor_attempt: number;
  scope_exceptions: ScopeExceptionRecord[];
}

export interface MergeTaskRequest {
  expected_attempt: number;
  expected_task_exec_attempt: number;
  actor_id: string;
  actor_role: string;
  strategy?: MergeStrategy | null;
}

export interface MergeTaskResponse {
  task: ManagedTask;
  exec_record: TaskExecRecord;
  trunk: TrunkState;
  node_auto_completed: boolean;
  run: RunDetailDto;
}

export type IntegrateMode = "merge" | "pr_export";

export interface IntegrateTrunkRequest {
  mode: IntegrateMode;
  handoff_pr_url?: string | null;
  actor_id: string;
  strategy?: MergeStrategy | null;
}

export interface IntegrateTrunkResponse {
  trunk: TrunkState;
  mode: IntegrateMode;
}

// ============================================================================
// Workspace Catalog & Automation Execution (handlers_runtime_ext.rs)
// ============================================================================

export interface CatalogTargetDto {
  name: string;
  path: string;
  base_branch: string;
  has_verify_cmd: boolean;
}

export interface CatalogAgentDto {
  id: string;
  label: string;
  enabled: boolean;
  default_model?: string | null;
  default_thinking_level?: string | null;
}

export interface CatalogResourceDto {
  id: string;
  name: string;
  path: string;
  status: string;
}

export interface WorkspaceCatalogDto {
  workspace: string;
  default_runner: string;
  default_model?: string | null;
  targets: CatalogTargetDto[];
  agents: CatalogAgentDto[];
  context_resources: CatalogResourceDto[];
}

export interface RunAutomationRequest {
  expected_attempt: number;
  actor_id?: string | null;
  actor_role?: string | null;
}

export interface RunAutomationResponse {
  exit_code: number;
  succeeded: boolean;
  artifact_path: string;
  output_preview: string;
  run: RunDetailDto;
}

export interface WorkflowBinding {
  scope: PolicyScope;
  id: string;
}

export interface WorkflowRefInfo {
  scope: PolicyScope;
  id: string;
  name: string;
  latest_version: number;
}

export interface BlockingRunItem {
  workspace_id: string;
  work_item_id: string;
  title: string;
  run_id: string;
  run_status: RunStatus;
  active_nodes: string[];
}

export interface WorkspaceAssignmentDto {
  workspace_id: string;
  uses_global: boolean;
  workflow_override?: WorkflowBinding | null;
  effective_workflow?: WorkflowRefInfo | null;
  active_run_count: number;
  blocking_items: BlockingRunItem[];
}

export interface WorkflowAssignmentsResponse {
  global_workflow?: WorkflowRefInfo | null;
  workspaces: WorkspaceAssignmentDto[];
  global_options: WorkflowRefInfo[];
}

export interface BoardWorkItemEntry {
  work_item: IcmWorkItem;
  run?: WorkflowRun | null;
  workflow?: WorkflowDef | null;
  execution_state: RunExecutionState;
  tasks: ManagedTask[];
  /** The agents of the run that stand still until a person answers them. */
  waiting?: { node_id: string; task_id?: string | null }[];
}

export interface WorkspaceBoardResponse {
  workspace_id: string;
  effective_workflow?: WorkflowRefInfo | null;
  workflow_def?: WorkflowDef | null;
  items: BoardWorkItemEntry[];
}
