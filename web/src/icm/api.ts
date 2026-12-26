import type {
  ActorDirectory,
  ApproveNodeRequest,
  ArtifactWriteResponse,
  AttemptRequest,
  CompleteNodeRequest,
  ContextPolicyDef,
  CreateManagedTaskRequest,
  CreateRunRequest,
  CreateWorkItemRequest,
  ExecuteTaskRequest,
  ExecutionControlResponse,
  HumanInputRequest,
  IcmWorkItem,
  InstallTemplateBody,
  InstallTemplateResponse,
  IntegrateTrunkRequest,
  IntegrateTrunkResponse,
  ManagedTask,
  MergeTaskRequest,
  MergeTaskResponse,
  NodeContextResponse,
  PolicyPreviewRequest,
  PolicyPreviewResponse,
  PolicyScope,
  PolicySummary,
  ReconcileTaskRequest,
  ReferenceFileResponse,
  ResolveReconciliationRequest,
  ReviseScopeRequest,
  ReviseScopeResponse,
  RevisionRequest,
  RunDetailDto,
  RunLookupQuery,
  SavePolicyBody,
  SaveWorkflowBody,
  StartExecutionRequest,
  StopExecutionRequest,
  TaskDiffResponse,
  TaskExecRecord,
  UpdateInternalTaskRequest,
  UpdateManagedTaskRequest,
  ValidationResponse,
  WorkflowDef,
  WorkflowSummary,
} from "./types";

const EXPECTED_ATTEMPT_HEADER = "x-icm-expected-attempt";

/**
 * Typed HTTP error returned by ICM API endpoints.
 *
 * UI components can inspect `isConflict` (`409 Conflict` for stale attempt,
 * candidate digest mismatch, input block, or scope violation) to offer a
 * one-click refresh, and `isForbidden` (`403 Forbidden`) for access errors.
 */
export class IcmApiError extends Error {
  readonly status: number;
  readonly isConflict: boolean;
  readonly isForbidden: boolean;
  readonly blockingItems?: import("./types").BlockingRunItem[];

  constructor(status: number, message: string, blockingItems?: import("./types").BlockingRunItem[]) {
    super(message);
    this.name = "IcmApiError";
    this.status = status;
    this.isConflict = status === 409;
    this.isForbidden = status === 403;
    this.blockingItems = blockingItems;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function isIcmApiError(error: unknown): error is IcmApiError {
  return error instanceof IcmApiError;
}

function enc(segment: string): string {
  return encodeURIComponent(segment);
}

function encPath(relativePath: string): string {
  return relativePath
    .split("/")
    .filter((segment) => segment.length > 0)
    .map(encodeURIComponent)
    .join("/");
}

function buildQuery(
  params: Record<string, string | number | undefined | null>,
): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      qs.set(key, String(value));
    }
  }
  const encoded = qs.toString();
  return encoded ? `?${encoded}` : "";
}

function runLookupQs(query?: RunLookupQuery): string {
  return buildQuery({
    work_item_id: query?.work_item_id,
    attempt: query?.attempt,
  });
}

async function toIcmApiError(res: Response): Promise<IcmApiError> {
  let message = `${res.status} ${res.statusText || "Request failed"}`;
  let blockingItems: import("./types").BlockingRunItem[] | undefined;
  try {
    const text = await res.text();
    if (text) {
      try {
        const parsed = JSON.parse(text) as {
          error?: unknown;
          message?: unknown;
          blocking_items?: import("./types").BlockingRunItem[];
        };
        if (typeof parsed.error === "string" && parsed.error.trim()) {
          message = parsed.error;
        } else if (typeof parsed.message === "string" && parsed.message.trim()) {
          message = parsed.message;
        } else {
          message = text;
        }
        if (Array.isArray(parsed.blocking_items)) {
          blockingItems = parsed.blocking_items;
        }
      } catch {
        message = text;
      }
    }
  } catch {
    // Keep fallback status text when reading response body fails.
  }
  return new IcmApiError(res.status, message, blockingItems);
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    throw await toIcmApiError(res);
  }
  return (await res.json()) as T;
}

function jsonInit(method: string, body?: unknown): RequestInit {
  const headers: Record<string, string> = {};
  if (body !== undefined) {
    headers["content-type"] = "application/json";
  }
  return {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  };
}

// ============================================================================
// Workflow Definitions, Templates, Policies, Preview & Actors
// ============================================================================

export function listWorkflows(workspace: string, includeUsage = false): Promise<WorkflowSummary[]> {
  return requestJson<WorkflowSummary[]>(
    `/api/icm/workflows${buildQuery({ workspace, include_usage: includeUsage ? "true" : undefined })}`,
  );
}

export function createWorkflow(body: SaveWorkflowBody): Promise<WorkflowDef> {
  return requestJson<WorkflowDef>("/api/icm/workflows", jsonInit("POST", body));
}

export function installWorkflowFromTemplate(
  body: InstallTemplateBody,
): Promise<InstallTemplateResponse> {
  return requestJson<InstallTemplateResponse>(
    "/api/icm/workflows/from-template",
    jsonInit("POST", body),
  );
}

export function getWorkflowDraft(
  workspace: string,
  scope: PolicyScope,
  id: string,
): Promise<WorkflowDef> {
  return requestJson<WorkflowDef>(
    `/api/icm/workflows/${enc(scope)}/${enc(id)}/draft${buildQuery({ workspace })}`,
  );
}

export function saveWorkflowDraft(
  workspace: string,
  scope: PolicyScope,
  id: string,
  workflow: WorkflowDef,
): Promise<WorkflowDef> {
  return requestJson<WorkflowDef>(
    `/api/icm/workflows/${enc(scope)}/${enc(id)}/draft${buildQuery({ workspace })}`,
    jsonInit("PUT", workflow),
  );
}

export function validateWorkflow(
  workspace: string,
  scope: PolicyScope,
  id: string,
  workflow?: WorkflowDef,
): Promise<ValidationResponse> {
  return requestJson<ValidationResponse>(
    `/api/icm/workflows/${enc(scope)}/${enc(id)}/validate${buildQuery({ workspace })}`,
    jsonInit("POST", workflow),
  );
}

export function publishWorkflow(
  workspace: string,
  scope: PolicyScope,
  id: string,
): Promise<WorkflowDef> {
  return requestJson<WorkflowDef>(
    `/api/icm/workflows/${enc(scope)}/${enc(id)}/publish${buildQuery({ workspace })}`,
    jsonInit("POST"),
  );
}

export function getWorkflowVersion(
  workspace: string,
  scope: PolicyScope,
  id: string,
  version: number,
): Promise<WorkflowDef> {
  return requestJson<WorkflowDef>(
    `/api/icm/workflows/${enc(scope)}/${enc(id)}/versions/${enc(String(version))}${buildQuery({ workspace })}`,
  );
}

export function listPolicies(workspace: string): Promise<PolicySummary[]> {
  return requestJson<PolicySummary[]>(
    `/api/icm/policies${buildQuery({ workspace })}`,
  );
}

export function createPolicy(body: SavePolicyBody): Promise<ContextPolicyDef> {
  return requestJson<ContextPolicyDef>(
    "/api/icm/policies",
    jsonInit("POST", body),
  );
}

export function getPolicyDraft(
  workspace: string,
  scope: PolicyScope,
  id: string,
): Promise<ContextPolicyDef> {
  return requestJson<ContextPolicyDef>(
    `/api/icm/policies/${enc(scope)}/${enc(id)}/draft${buildQuery({ workspace })}`,
  );
}

export function savePolicyDraft(
  workspace: string,
  scope: PolicyScope,
  id: string,
  policy: ContextPolicyDef,
): Promise<ContextPolicyDef> {
  return requestJson<ContextPolicyDef>(
    `/api/icm/policies/${enc(scope)}/${enc(id)}/draft${buildQuery({ workspace })}`,
    jsonInit("PUT", policy),
  );
}

export function publishPolicy(
  workspace: string,
  scope: PolicyScope,
  id: string,
): Promise<ContextPolicyDef> {
  return requestJson<ContextPolicyDef>(
    `/api/icm/policies/${enc(scope)}/${enc(id)}/publish${buildQuery({ workspace })}`,
    jsonInit("POST"),
  );
}

export function previewPolicy(
  body: PolicyPreviewRequest,
): Promise<PolicyPreviewResponse> {
  return requestJson<PolicyPreviewResponse>(
    "/api/icm/policies/preview",
    jsonInit("POST", body),
  );
}

export function getActors(workspace: string): Promise<ActorDirectory> {
  return requestJson<ActorDirectory>(
    `/api/icm/workspaces/${enc(workspace)}/actors`,
  );
}

export function saveActors(
  workspace: string,
  directory: ActorDirectory,
): Promise<ActorDirectory> {
  return requestJson<ActorDirectory>(
    `/api/icm/workspaces/${enc(workspace)}/actors`,
    jsonInit("PUT", directory),
  );
}

// ============================================================================
// Work Items, Runs, Node Context, References, Artifacts & Governance
// ============================================================================

export function listWorkItems(workspace: string): Promise<IcmWorkItem[]> {
  return requestJson<IcmWorkItem[]>(
    `/api/icm/workspaces/${enc(workspace)}/work-items`,
  );
}

export function createWorkItem(
  workspace: string,
  body: CreateWorkItemRequest,
): Promise<IcmWorkItem> {
  return requestJson<IcmWorkItem>(
    `/api/icm/workspaces/${enc(workspace)}/work-items`,
    jsonInit("POST", body),
  );
}

export function createRun(
  workspace: string,
  workItemId: string,
  body: CreateRunRequest,
): Promise<RunDetailDto> {
  return requestJson<RunDetailDto>(
    `/api/icm/workspaces/${enc(workspace)}/work-items/${enc(workItemId)}/runs`,
    jsonInit("POST", body),
  );
}

export function getRun(
  workspace: string,
  runId: string,
  query?: RunLookupQuery,
): Promise<RunDetailDto> {
  return requestJson<RunDetailDto>(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}${runLookupQs(query)}`,
  );
}

export function getNodeContext(
  workspace: string,
  runId: string,
  nodeId: string,
  query?: RunLookupQuery,
): Promise<NodeContextResponse> {
  return requestJson<NodeContextResponse>(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/nodes/${enc(nodeId)}/context${runLookupQs(query)}`,
  );
}

export function getReferenceFile(
  workspace: string,
  runId: string,
  nodeId: string,
  path: string,
  query?: RunLookupQuery,
): Promise<ReferenceFileResponse> {
  return requestJson<ReferenceFileResponse>(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/nodes/${enc(nodeId)}/references/${encPath(path)}${runLookupQs(query)}`,
  );
}

export function startNode(
  workspace: string,
  runId: string,
  nodeId: string,
  body: AttemptRequest,
  query?: RunLookupQuery,
): Promise<NodeContextResponse> {
  return requestJson<NodeContextResponse>(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/nodes/${enc(nodeId)}/start${runLookupQs(query)}`,
    jsonInit("POST", body),
  );
}

export async function getArtifact(
  workspace: string,
  runId: string,
  nodeId: string,
  path: string,
  query?: RunLookupQuery,
): Promise<string> {
  const res = await fetch(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/nodes/${enc(nodeId)}/artifacts/${encPath(path)}${runLookupQs(query)}`,
  );
  if (!res.ok) {
    throw await toIcmApiError(res);
  }
  return res.text();
}

export function putArtifact(
  workspace: string,
  runId: string,
  nodeId: string,
  path: string,
  content: BodyInit,
  expectedAttempt: number,
  options?: { workItemId?: string; contentType?: string; actorKind?: "human" | "agent" },
): Promise<ArtifactWriteResponse> {
  const qs = buildQuery({
    work_item_id: options?.workItemId,
    expected_attempt: expectedAttempt,
    actor_kind: options?.actorKind,
  });
  const headers: Record<string, string> = {
    [EXPECTED_ATTEMPT_HEADER]: String(expectedAttempt),
  };
  if (options?.contentType) {
    headers["content-type"] = options.contentType;
  } else if (typeof content === "string") {
    headers["content-type"] = "text/plain; charset=utf-8";
  }
  return requestJson<ArtifactWriteResponse>(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/nodes/${enc(nodeId)}/artifacts/${encPath(path)}${qs}`,
    {
      method: "PUT",
      headers,
      body: content,
    },
  );
}

export function submitHumanInput(
  workspace: string,
  runId: string,
  nodeId: string,
  body: HumanInputRequest,
  query?: RunLookupQuery,
): Promise<NodeContextResponse> {
  return requestJson<NodeContextResponse>(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/nodes/${enc(nodeId)}/human-input${runLookupQs(query)}`,
    jsonInit("POST", body),
  );
}

export function completeNode(
  workspace: string,
  runId: string,
  nodeId: string,
  body: CompleteNodeRequest,
  query?: RunLookupQuery,
): Promise<RunDetailDto> {
  return requestJson<RunDetailDto>(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/nodes/${enc(nodeId)}/complete${runLookupQs(query)}`,
    jsonInit("POST", body),
  );
}

export function approveNode(
  workspace: string,
  runId: string,
  nodeId: string,
  body: ApproveNodeRequest,
  query?: RunLookupQuery,
): Promise<RunDetailDto> {
  return requestJson<RunDetailDto>(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/nodes/${enc(nodeId)}/approve${runLookupQs(query)}`,
    jsonInit("POST", body),
  );
}

export function retryNode(
  workspace: string,
  runId: string,
  nodeId: string,
  body: AttemptRequest,
  query?: RunLookupQuery,
): Promise<RunDetailDto> {
  return requestJson<RunDetailDto>(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/nodes/${enc(nodeId)}/retry${runLookupQs(query)}`,
    jsonInit("POST", body),
  );
}

export function reopenNode(
  workspace: string,
  runId: string,
  nodeId: string,
  body: AttemptRequest,
  query?: RunLookupQuery,
): Promise<RunDetailDto> {
  return requestJson<RunDetailDto>(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/nodes/${enc(nodeId)}/reopen${runLookupQs(query)}`,
    jsonInit("POST", body),
  );
}

export interface RunSessionSummary {
  id: string;
  node_id?: string | null;
  attempt?: number | null;
  task_id?: string | null;
  runner: string;
  model?: string | null;
  title?: string | null;
  created_at: string;
  status: string;
  /** The session is open. Its agent may still have nothing to do. */
  is_active: boolean;
  is_working: boolean;
  /** The agent asked for a permission or an answer, and goes on once a person gives it. */
  waits_for_person: boolean;
  archived: boolean;
  empty: boolean;
}

export function listRunSessions(
  workspace: string,
  runId: string,
  query?: RunLookupQuery,
): Promise<RunSessionSummary[]> {
  return requestJson<RunSessionSummary[]>(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/sessions${runLookupQs(query)}`,
  );
}

export function requestRevision(
  workspace: string,
  runId: string,
  nodeId: string,
  body: RevisionRequest,
  query?: RunLookupQuery,
): Promise<RunDetailDto> {
  return requestJson<RunDetailDto>(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/nodes/${enc(nodeId)}/revision${runLookupQs(query)}`,
    jsonInit("POST", body),
  );
}

export function updateInternalTask(
  workspace: string,
  runId: string,
  nodeId: string,
  taskId: string,
  body: UpdateInternalTaskRequest,
  query?: RunLookupQuery,
): Promise<NodeContextResponse> {
  return requestJson<NodeContextResponse>(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/nodes/${enc(nodeId)}/internal-tasks/${enc(taskId)}${runLookupQs(query)}`,
    jsonInit("PATCH", body),
  );
}

export function resolveReconciliation(
  workspace: string,
  runId: string,
  itemId: string,
  body: ResolveReconciliationRequest,
  query?: RunLookupQuery,
): Promise<RunDetailDto> {
  return requestJson<RunDetailDto>(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/reconciliations/${enc(itemId)}/resolve${runLookupQs(query)}`,
    jsonInit("POST", body),
  );
}

// ============================================================================
// Managed Tasks, Execution Runner, Scope Revision, Merge & Trunk Delivery
// ============================================================================

export function listTasks(
  workspace: string,
  runId: string,
  query?: RunLookupQuery,
): Promise<ManagedTask[]> {
  return requestJson<ManagedTask[]>(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/tasks${runLookupQs(query)}`,
  );
}

export function createTask(
  workspace: string,
  runId: string,
  body: CreateManagedTaskRequest,
  query?: RunLookupQuery,
): Promise<ManagedTask> {
  return requestJson<ManagedTask>(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/tasks${runLookupQs(query)}`,
    jsonInit("POST", body),
  );
}

export function updateTask(
  workspace: string,
  runId: string,
  taskId: string,
  body: UpdateManagedTaskRequest,
  query?: RunLookupQuery,
): Promise<ManagedTask> {
  return requestJson<ManagedTask>(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/tasks/${enc(taskId)}${runLookupQs(query)}`,
    jsonInit("PATCH", body),
  );
}

export function reconcileTask(
  workspace: string,
  runId: string,
  taskId: string,
  body: ReconcileTaskRequest,
  query?: RunLookupQuery,
): Promise<ManagedTask> {
  return requestJson<ManagedTask>(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/tasks/${enc(taskId)}/reconcile${runLookupQs(query)}`,
    jsonInit("POST", body),
  );
}

export function reviseTaskScope(
  workspace: string,
  runId: string,
  taskId: string,
  body: ReviseScopeRequest,
  query?: RunLookupQuery,
): Promise<ReviseScopeResponse> {
  return requestJson<ReviseScopeResponse>(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/tasks/${enc(taskId)}/revise-scope${runLookupQs(query)}`,
    jsonInit("POST", body),
  );
}

export function startExecution(
  workspace: string,
  runId: string,
  body?: StartExecutionRequest,
  query?: RunLookupQuery,
): Promise<ExecutionControlResponse> {
  return requestJson<ExecutionControlResponse>(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/execution/start${runLookupQs(query)}`,
    jsonInit("POST", body ?? {}),
  );
}

export function stopExecution(
  workspace: string,
  runId: string,
  body?: StopExecutionRequest,
  query?: RunLookupQuery,
): Promise<ExecutionControlResponse> {
  return requestJson<ExecutionControlResponse>(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/execution/stop${runLookupQs(query)}`,
    jsonInit("POST", body ?? {}),
  );
}

export function executeTask(
  workspace: string,
  runId: string,
  taskId: string,
  body: ExecuteTaskRequest,
  query?: RunLookupQuery,
): Promise<TaskExecRecord> {
  return requestJson<TaskExecRecord>(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/tasks/${enc(taskId)}/execute${runLookupQs(query)}`,
    jsonInit("POST", body),
  );
}

export function getTaskDiff(
  workspace: string,
  runId: string,
  taskId: string,
  query?: RunLookupQuery,
): Promise<TaskDiffResponse> {
  return requestJson<TaskDiffResponse>(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/tasks/${enc(taskId)}/diff${runLookupQs(query)}`,
  );
}

export function mergeTask(
  workspace: string,
  runId: string,
  taskId: string,
  body: MergeTaskRequest,
  query?: RunLookupQuery,
): Promise<MergeTaskResponse> {
  return requestJson<MergeTaskResponse>(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/tasks/${enc(taskId)}/merge${runLookupQs(query)}`,
    jsonInit("POST", body),
  );
}

/** Starts the check of the code on a trunk. The answer comes before the result does. */
export function checkTrunk(workspace: string, runId: string, repo: string, query?: RunLookupQuery): Promise<RunDetailDto> {
  return requestJson<RunDetailDto>(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/trunks/${enc(repo)}/check${runLookupQs(query)}`,
    { method: "POST" },
  );
}

export function integrateTrunk(
  workspace: string,
  runId: string,
  repo: string,
  body: IntegrateTrunkRequest,
  query?: RunLookupQuery,
): Promise<IntegrateTrunkResponse> {
  return requestJson<IntegrateTrunkResponse>(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/trunks/${enc(repo)}/integrate${runLookupQs(query)}`,
    jsonInit("POST", body),
  );
}

// ============================================================================
// Workspace Catalog, Live Node/Task Chat WS & Automation Runner
// ============================================================================

export function getWorkspaceCatalog(workspace: string): Promise<import("./types").WorkspaceCatalogDto> {
  return requestJson<import("./types").WorkspaceCatalogDto>(
    `/api/icm/workspaces/${enc(workspace)}/catalog`,
  );
}

export function runNodeAutomation(
  workspace: string,
  runId: string,
  nodeId: string,
  body: import("./types").RunAutomationRequest,
  query?: RunLookupQuery,
): Promise<import("./types").RunAutomationResponse> {
  return requestJson<import("./types").RunAutomationResponse>(
    `/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/nodes/${enc(nodeId)}/run-automation${runLookupQs(query)}`,
    jsonInit("POST", body),
  );
}

export function nodeChatWsUrl(
  workspace: string,
  runId: string,
  nodeId: string,
  params: { work_item_id: string; attempt: number; session_id?: string; runner?: string; model?: string },
): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const qs = buildQuery({
    work_item_id: params.work_item_id,
    attempt: params.attempt,
    session_id: params.session_id,
    runner: params.runner,
    model: params.model,
  });
  return `${proto}//${window.location.host}/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/nodes/${enc(nodeId)}/chat${qs}`;
}

export function taskChatWsUrl(
  workspace: string,
  runId: string,
  taskId: string,
  workItemId: string,
): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const qs = buildQuery({ work_item_id: workItemId });
  return `${proto}//${window.location.host}/api/icm/workspaces/${enc(workspace)}/runs/${enc(runId)}/tasks/${enc(taskId)}/chat${qs}`;
}

export function getWorkflowAssignments(): Promise<import("./types").WorkflowAssignmentsResponse> {
  return requestJson<import("./types").WorkflowAssignmentsResponse>("/api/icm/workflow-assignments");
}

export function setGlobalWorkflow(
  workflow: import("./types").WorkflowBinding | null,
): Promise<import("./types").WorkflowAssignmentsResponse> {
  return requestJson<import("./types").WorkflowAssignmentsResponse>(
    "/api/icm/workflow-assignments/global",
    jsonInit("PUT", { workflow }),
  );
}

export function setWorkspaceWorkflow(
  workspace: string,
  workflow: import("./types").WorkflowBinding | null,
): Promise<import("./types").WorkflowAssignmentsResponse> {
  return requestJson<import("./types").WorkflowAssignmentsResponse>(
    `/api/icm/workspaces/${enc(workspace)}/workflow-assignment`,
    jsonInit("PUT", { workflow }),
  );
}

export function getWorkspaceBoard(
  workspace: string,
): Promise<import("./types").WorkspaceBoardResponse> {
  return requestJson<import("./types").WorkspaceBoardResponse>(
    `/api/icm/workspaces/${enc(workspace)}/board`,
  );
}

export function intakeChatWsUrl(
  workspace: string,
  params?: { session_id?: string; runner?: string; model?: string },
): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const qs = buildQuery({
    session_id: params?.session_id,
    runner: params?.runner,
    model: params?.model,
  });
  return `${proto}//${window.location.host}/api/icm/workspaces/${enc(workspace)}/intake/chat${qs}`;
}

export interface BatchIcmWorkItemInput {
  id?: string;
  title: string;
  objective: string;
  work_type: "feature" | "issue" | "product";
  tags?: string[];
  start_run?: boolean;
}

export function batchCreateWorkItems(
  workspace: string,
  items: BatchIcmWorkItemInput[],
): Promise<{ items: Array<{ work_item: IcmWorkItem; run_id?: string | null }> }> {
  return requestJson(
    `/api/icm/workspaces/${enc(workspace)}/work-items/batch`,
    jsonInit("POST", { items }),
  );
}

export function updateWorkItemTags(
  workspace: string,
  workItemId: string,
  tags: string[],
): Promise<IcmWorkItem> {
  return requestJson<IcmWorkItem>(
    `/api/icm/workspaces/${enc(workspace)}/work-items/${enc(workItemId)}`,
    jsonInit("PATCH", { tags }),
  );
}
