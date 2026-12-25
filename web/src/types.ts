export type Stage =
  | "triage"
  | "brief"
  | "spec"
  | "design"
  | "tickets"
  | "dev"
  | "verification"
  | "delivery";

export type Gate =
  | "pending"
  | "awaiting_approval"
  | "passed"
  | "rewind_required"
  | "bypassed";

export type WorkType = "FEATURE" | "ISSUE";

export type NavigationLayout = "topbar" | "sidebar";

export interface TargetStatus {
  name: string;
  path: string;
  base_branch: string;
  current_branch?: string | null;
  verify_cmd: string | null;
  exists: boolean;
}

export type MergeStrategy = "squash" | "rebase_ff" | "merge";

export interface AgentProfile {
  agent: string;
  model?: string | null;
  thinking_level?: string | null;
}

export interface DevExecutionConfig {
  default_agent: AgentProfile;
  max_parallel_tasks: number;
  merge_strategy: MergeStrategy;
}

export interface WorkspaceSummary {
  id: string;
  artifacts_dir: string;
  active: boolean;
  targets: TargetStatus[];
  github_projects: { title: string; url: string }[];
  dev_execution?: DevExecutionConfig;
}

export interface GitHubAssignee {
  login: string;
  avatar_url?: string | null;
}

export type PullRequestState = "draft" | "open" | "merged" | "closed";

export interface PullRequestSummary {
  repo: string;
  number: number;
  url: string;
  title: string;
  state: PullRequestState;
  conflict: boolean;
}

export interface PullRequest extends PullRequestSummary {
  head_branch: string;
  base_branch: string;
  author: string;
  check_status?: string | null;
}

export interface WorkspacePullRequests {
  branches: { repo: string; branch: string }[];
  pull_requests: PullRequest[];
  errors: string[];
}

export interface PullRequestListing<T> {
  items: T[];
  omitted: number;
}

export interface PullRequestCommit {
  sha: string;
  short_sha: string;
  headline: string;
  author: string;
  committed_at: string;
  url: string;
}

export interface PullRequestCheck {
  name: string;
  state: "success" | "failure" | "pending" | "neutral";
  url: string | null;
}

export interface PullRequestConversationEntry {
  author: string;
  body: string;
  created_at: string;
  url: string;
  review_state: string | null;
  inline_comments: PullRequestListing<{
    path: string;
    line: number | null;
    body: string;
    url: string;
  }>;
}

export interface PullRequestFile extends DiffFile {
  previous_path: string | null;
}

export interface PullRequestDetail extends PullRequest {
  body: string;
  created_at: string;
  merged_at: string | null;
  closed_at: string | null;
  merged_by: string | null;
  review_decision: string | null;
  labels: string[];
  additions: number;
  deletions: number;
  commits: PullRequestListing<PullRequestCommit>;
  checks: PullRequestListing<PullRequestCheck>;
  conversation: PullRequestListing<PullRequestConversationEntry>;
  files: PullRequestListing<PullRequestFile>;
}

export interface WorkItemAttachment {
  id: string;
  filename: string;
  mime_type: string;
  size: number;
  is_image: boolean;
}

export interface WorkspaceFileItem {
  work_item_id: string;
  work_item_title: string;
  archived: boolean;
  id: string;
  filename: string;
  relative_path: string;
  mime_type: string;
  size: number;
  is_image: boolean;
  modified_at: string | null;
  url: string;
}

export interface WorkspaceFilesResponse {
  workspace: string;
  artifacts_dir: string;
  total_size: number;
  files: WorkspaceFileItem[];
}

export type ResourceSourceKind =
  | "uploaded"
  | "workspace_file"
  | "directory_file"
  | "attachment";

export type ResourceVectorStatus =
  | "unindexed"
  | "indexing"
  | "synced"
  | "stale"
  | "missing"
  | "error";

export type VectorLogAction =
  | "sync"
  | "remove"
  | "unlink"
  | "prune_missing"
  | "model_rebuild";

export type EmbeddingBackend = "fastembed" | "qwen3" | "open_ai_compat";

export interface ActiveModelInfo {
  backend: EmbeddingBackend;
  model: string;
  dimensions: number;
}

export interface EmbeddingPreset {
  id: string;
  label: string;
  backend: EmbeddingBackend;
  dimensions: number;
  max_tokens: number;
  download_size_bytes: number;
  description: string;
  language_note: string;
  dimension_options: number[];
  downloaded: boolean;
  cache_bytes: number;
}

export interface EmbeddingDownloadState {
  status: "idle" | "downloading" | "ready" | "error";
  preset_id: string | null;
  error: string | null;
  started_at: string | null;
  finished_at: string | null;
  downloaded_bytes: number;
  total_bytes: number;
}

export interface EmbeddingDeviceInfo {
  cpu_cores: number | null;
  memory_bytes: number | null;
  summary: string;
  recommended_preset_id: string;
}

export interface CloudEmbeddingEndpoint {
  id: string;
  label: string;
  base_url: string;
  model: string;
  dimensions: number | null;
  max_tokens: number | null;
  query_prefix: string | null;
  document_prefix: string | null;
  api_key_env: string | null;
  has_api_key: boolean;
}

export interface EmbeddingConfigDto {
  enabled: boolean;
  backend: EmbeddingBackend;
  model: string | null;
  dimensions: number | null;
  max_tokens: number | null;
  query_prefix: string | null;
  document_prefix: string | null;
  cache_dir: string | null;
  base_url: string | null;
  api_key_env: string | null;
  has_api_key: boolean;
}

export interface EmbeddingSettingsResponse {
  config: EmbeddingConfigDto;
  presets: EmbeddingPreset[];
  download: EmbeddingDownloadState;
  cache_dir: string;
  ready: boolean;
  setup_message: string | null;
  device: EmbeddingDeviceInfo;
  cloud_endpoints: CloudEmbeddingEndpoint[];
  active_cloud_endpoint: string | null;
}

export interface ResourceEntry {
  id: string;
  source_kind: ResourceSourceKind;
  target_id?: string | null;
  path: string;
  display_name: string;
  mime_type: string;
  size_bytes: number;
  mtime_ms?: number | null;
  sha256?: string | null;
  indexed_sha256?: string | null;
  chunk_count: number;
  status: ResourceVectorStatus;
  last_indexed_at?: string | null;
  last_error?: string | null;
  added_by: "user_ui" | "file_manager" | "mcp";
  added_at: string;
}

export interface ResourceStatusCounts {
  total: number;
  synced: number;
  unindexed: number;
  stale: number;
  missing: number;
  indexing: number;
  error: number;
}

export interface VectorLogRun {
  started_at: string;
  finished_at: string;
  action: VectorLogAction;
  status: string;
  files_processed: number;
  files_removed: number;
  files_failed: number;
  chunks_written: number;
  chunks_removed: number;
  error?: string | null;
}

export interface ContextResourcesResponse {
  workspace: string;
  resources_dir: string;
  active_model: ActiveModelInfo;
  configured_model: ActiveModelInfo;
  embeddings_enabled: boolean;
  embedding_ready: boolean;
  embedding_setup_message: string | null;
  model_mismatch: boolean;
  sync_in_progress: boolean;
  last_sync_at: string | null;
  last_sync_duration_ms: number | null;
  counts: ResourceStatusCounts;
  entries: ResourceEntry[];
  recent_runs: VectorLogRun[];
}

export interface DirectoryRoot {
  target_id: string;
  name: string;
  path: string;
  exists: boolean;
}

export interface DirectoryEntry {
  name: string;
  path: string;
  target_id: string;
  is_dir: boolean;
  size: number;
  modified_at: string | null;
  in_context: boolean;
  resource_id: string | null;
  context_status: ResourceVectorStatus | null;
}

export interface DirectoryListResponse {
  workspace: string;
  roots: DirectoryRoot[];
  target_id: string | null;
  path: string;
  entries: DirectoryEntry[];
}

export interface DirectoryFilePreview {
  target_id: string;
  path: string;
  filename: string;
  mime_type: string;
  size: number;
  modified_at: string | null;
  content: string;
  truncated: boolean;
  in_context: boolean;
  resource_id: string | null;
  context_status: ResourceVectorStatus | null;
}

export interface WorkspaceDiffHunk {
  header: string;
  lines: string[];
}

export interface WorkspaceDiffFile {
  target_id: string;
  path: string;
  status: string;
  additions: number;
  deletions: number;
  hunks: WorkspaceDiffHunk[];
}

export interface WorkspaceDiffResponse {
  workspace: string;
  files_changed: number;
  total_additions: number;
  total_deletions: number;
  files: WorkspaceDiffFile[];
}

export interface MentionFileItem {
  target: string;
  /** Relative path for files/dirs; `<repo>#<number>` for GitHub issues. */
  path: string;
  kind: "file" | "dir" | "gh-issue";
  /** Issue title for `gh-issue` suggestions. */
  title?: string;
}

export interface MentionFilesResponse {
  files: MentionFileItem[];
}

export interface MentionIssuesResponse {
  issues: MentionFileItem[];
}

export interface WorkItemSummary {
  id: string;
  workspace?: string;
  title: string;
  type: WorkType;
  stage: Stage;
  gate: Gate;
  rewind_target: Stage | null;
  active_ticket: string | null;
  archived: boolean;
  draft: boolean;
  tags?: string[];
  github_linked: boolean;
  github_issue_state?: string;
  github_issue_type?: string;
  github_assignees?: GitHubAssignee[];
  pull_requests?: PullRequestSummary[];
  sequence_active?: boolean;
  artifacts: string[];
  attachments?: WorkItemAttachment[];
  tickets: string[];
  ticket_errors?: string[];
}

export interface ContextManifest {
  work_item_id: string;
  stage: Stage;
  gate: Gate;
  active_ticket: string | null;
  mounted_files: string[];
  reference_files?: string[];
  excluded_contexts: string[];
  prompt_source: "embedded" | { ejected: string };
  prompt: string;
}

export interface ReadmeView {
  meta: {
    id: string;
    title: string;
    type: WorkType;
    stage: Stage;
    gate: Gate;
    rewind_target: Stage | null;
    active_ticket: string | null;
    pull_requests?: PullRequest[];
  };
  description: string;
  explanation: string;
  artifact_index: string[];
  revision_log: string[];
}

export type SessionMode = "terminal" | "chat";

export interface SessionRecord {
  id: string;
  stage: Stage | null;
  ticket?: string;
  runner: string;
  created_at: string;
  status: "running" | "closed";
  log_file: string;
  mode?: SessionMode;
  title?: string | null;
  title_source?: string | null;
  agent_session_id?: string | null;
  purpose?: string | null;
  archived?: boolean;
  empty?: boolean;
  active_turn?: boolean;
}

export interface ProposedWorkItem {
  id: string;
  kind: WorkType;
  title: string;
  description: string;
  tags?: string[];
  depends_on?: string[];
  suggested_mode?: "draft" | "brief";
}

export type ChatApprovalLevel = "ask" | "auto_edits" | "auto";

export interface ChatModelOption {
  id: string;
  name: string;
  efforts?: EffortOption[];
}

export interface EffortOption {
  value: string;
  label?: string;
  order?: number;
}

export interface ChatAttachmentRef {
  id: string;
  filename: string;
  mime_type: string;
  is_image: boolean;
  url: string;
  path?: string;
}

export type ChatPromptMode = "queue" | "steer";

export interface ChatQueuedPrompt {
  id: string;
  text: string;
  attachments: ChatAttachmentRef[];
  order: number;
  mode?: ChatPromptMode;
}

export type ChatCitationKind = "resource" | "code";

export interface ChatCitation {
  id: number;
  citation_marker?: string;
  symbol?: string;
  kind: ChatCitationKind;
  title: string;
  excerpt?: string;
  resource_id?: string;
  source_kind?: ResourceSourceKind;
  target_id?: string;
  path?: string;
  start_line?: number;
  end_line?: number;
  score?: number;
  resolvable: boolean;
}

export interface ChatQuestion {
  title: string;
  options: string[];
}

export type ChatBlock =
  | { type: "prompt_delivery"; mode: ChatPromptMode }
  | { type: "questions"; questions: ChatQuestion[]; text: string }
  | { type: "activity"; activity: import("./utils/chatActivity").Activity }
  | { type: "text"; text: string; citations?: ChatCitation[] }
  | { type: "reasoning"; text: string }
  | { type: "tool_call"; call_id: string; name: string; input: unknown }
  | {
      type: "tool_result";
      call_id: string;
      name: string;
      output: string;
      is_error: boolean;
      images?: ChatAttachmentRef[];
    }
  | { type: "image"; attachment: ChatAttachmentRef }
  | {
      type: "file_changes";
      files_changed: number;
      total_additions: number;
      total_deletions: number;
      files: TurnFileChange[];
    };

export interface TurnFileChange {
  target_id: string;
  path: string;
  status: string;
  additions: number;
  deletions: number;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  blocks: ChatBlock[];
  created_at: string;
}

export interface ApprovalQuestionOption {
  label: string;
  description: string;
}

export interface ApprovalQuestion {
  id: string;
  header: string;
  question: string;
  multi_select: boolean;
  options: ApprovalQuestionOption[];
}

export interface PendingApproval {
  request_id: string;
  kind: "permission" | "question";
  tool_name: string;
  summary: string;
  input: unknown;
  questions: ApprovalQuestion[];
}

export type TicketStatus = "ready" | "in_progress" | "verification" | "done";

export type TicketPriority = "urgent" | "high" | "medium" | "low";
export type TicketSeverity = "critical" | "major" | "minor" | "trivial";
export type TaskAgentMode = "default" | "custom";

export interface TaskAgentConfig {
  mode: TaskAgentMode;
  agent?: string | null;
  model?: string | null;
  thinking_level?: string | null;
}

export type ExecState =
  | "idle"
  | "queued"
  | "running"
  | "awaiting_review"
  | "needs_commit"
  | "conflict"
  | "merged"
  | "failed"
  | "interrupted";

export interface DiffStats {
  files_changed: number;
  additions: number;
  deletions: number;
}

export interface TicketExecutionState {
  exec_state: ExecState;
  work_branch?: string | null;
  worktree_path?: string | null;
  session_id?: string | null;
  last_error?: string | null;
  diff_stats?: DiffStats | null;
}

export interface WorkItemExecutionState {
  sequence_active: boolean;
  work_trunks: Record<string, string>;
  tickets: Record<string, TicketExecutionState>;
}

export interface DiffHunk {
  header: string;
  lines: string[];
}

export interface DiffFile {
  path: string;
  status: string;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
}

export interface TaskDiffResponse {
  trunk_branch: string;
  task_branch: string;
  total_additions: number;
  total_deletions: number;
  files_changed: number;
  uncommitted_changes: boolean;
  commits: string[];
  files: DiffFile[];
}

export interface TicketCard {
  id: string;
  workspace?: string;
  file: string;
  parent_id: string;
  parent_title: string;
  title: string;
  status: TicketStatus;
  board_stage: Stage;
  target_repo: string;
  target_paths: string[];
  depends_on?: string[];
  priority?: TicketPriority;
  severity?: TicketSeverity;
  order?: number | null;
  auto_work?: boolean;
  agent_config?: TaskAgentConfig;
  exec_state?: ExecState;
  has_worktree?: boolean;
  work_branch?: string | null;
  session_id?: string | null;
  last_error?: string | null;
  diff_stats?: DiffStats | null;
}

export type DbType = "postgres" | "mysql" | "sqlite";
export type SslMode = "disable" | "prefer" | "require" | "verify-ca" | "verify-full";
export type DbEnvironment = string;

export interface DbCredentialView {
  id: string;
  name: string;
  db_type: DbType;
  host: string;
  port: number | null;
  database: string;
  username: string;
  ssl_mode: SslMode;
  environment: DbEnvironment;
  projects: string[];
  extra_params: string | null;
  has_password: boolean;
  created_at: string;
  updated_at: string;
}

export interface SqlMcpSettings {
  enabled: boolean;
  mcp_internal: boolean;
  enable_write_operations: boolean;
  credentials: DbCredentialView[];
}

export interface GcloudSettings {
  enabled: boolean;
  read_only: boolean;
}

export interface GcloudStatus {
  installed: boolean;
  authenticated: boolean;
  active_account: string | null;
  needs_reauth: boolean;
  has_adc: boolean;
  error: string | null;
}

export interface AgentSetting {
  id: string;
  label: string;
  binary: string;
  available: boolean;
  path: string | null;
  enabled: boolean;
  default_model?: string | null;
  default_thinking_level?: string | null;
}

export interface WorkspaceMetrics {
  id: string;
  active: boolean;
  targets_count: number;
  missing_targets_count: number;
  work_items_total: number;
  drafts_count: number;
  archived_count: number;
  awaiting_approval_count: number;
  rewind_required_count: number;
  tickets_total: number;
  tickets_done: number;
  tickets_in_progress: number;
  tickets_awaiting_review: number;
  tickets_blocked: number;
  sessions_total: number;
  sessions_running: number;
  files_changed: number;
  additions: number;
  deletions: number;
}

export interface RunnerMetrics {
  runner: string;
  total_sessions: number;
  running_sessions: number;
  chat_sessions: number;
  terminal_sessions: number;
}

export interface DashboardSession {
  id: string;
  workspace: string;
  work_item_id: string;
  work_item_title: string;
  stage: Stage | null;
  ticket: string | null;
  runner: string;
  mode: SessionMode;
  status: "running" | "closed";
  created_at: string;
}

export interface AiUsageTotals {
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  reasoning_tokens: number;
  total_tokens: number;
  estimated_cost_usd: number;
  total_sessions: number;
  total_messages: number;
  total_tool_calls: number;
  has_estimated_sessions: boolean;
}

export interface DailyUsagePoint {
  date: string;
  sessions: number;
  tokens: number;
  cost_usd: number;
}

export interface RunnerUsage {
  runner: string;
  sessions: number;
  messages: number;
  tool_calls: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  reasoning_tokens: number;
  total_tokens: number;
  cost_usd: number;
}

export interface SessionUsageRow {
  session_id: string;
  workspace: string;
  work_item_id: string;
  work_item_title: string;
  runner: string;
  mode: SessionMode;
  model: string | null;
  messages: number;
  tool_calls: number;
  total_tokens: number;
  cost_usd: number;
  is_estimated: boolean;
  created_at: string;
}

export interface AiUsageSummary {
  totals: AiUsageTotals;
  daily: DailyUsagePoint[];
  by_runner: RunnerUsage[];
  top_sessions: SessionUsageRow[];
}

export interface AgentQuotaWindow {
  label: string;
  used_percent: number;
  remaining_percent: number;
  resets_at: string | null;
}

export interface AgentLimit {
  id: string;
  label: string;
  available: boolean;
  enabled: boolean;
  status: "ok" | "unavailable" | "error" | "unsupported";
  plan: string | null;
  windows: AgentQuotaWindow[];
  note: string | null;
}

export interface AgentLimitsResponse {
  fetched_at: string;
  agents: AgentLimit[];
}

export interface DashboardAttention {
  key: string;
  kind: "gate" | "rewind" | "blocked" | "review";
  title: string;
  subtitle: string;
  badge: string;
  workspace: string;
  item_id: string;
}

export interface DashboardSummary {
  workspaces: WorkspaceMetrics[];
  runners: RunnerMetrics[];
  recent_sessions: DashboardSession[];
  ai_usage: AiUsageSummary;
  features_count: number;
  issues_count: number;
  delivered_count: number;
  tickets_running: number;
  tickets_merged: number;
  stage_counts: Record<string, number>;
  attention_queue: DashboardAttention[];
}

export interface GitBranchInfo {
  name: string;
  is_current: boolean;
  worktree_path: string | null;
}

export interface GitWorktreeInfo {
  path: string;
  branch: string | null;
  is_main: boolean;
}

export interface WorkspaceGitStatus {
  is_repo: boolean;
  target_name: string;
  path: string;
  base_branch: string;
  current_branch: string | null;
  dirty: boolean;
  branches: GitBranchInfo[];
  worktrees: GitWorktreeInfo[];
}

export const STAGES: Stage[] = [
  "triage",
  "brief",
  "spec",
  "design",
  "tickets",
  "dev",
  "verification",
  "delivery",
];
