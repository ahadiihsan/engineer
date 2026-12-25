import type { BoardWorkItemEntry, ManagedTask, NodeDef, NodeExecStatus, NodeExecution, TaskExecRecord, WorkflowDef, WorkflowRun } from "../../types";

/**
 * Made-up work for stories and tests. Only the fields the board reads are filled in:
 * the rest of a workflow definition is long and says nothing about how a card looks.
 */

const STEPS = [
  ["planning", "Planning", "Planning"],
  ["backend_dev", "Backend dev", "Execution"],
  ["frontend_dev", "Frontend dev", "Execution"],
  ["qa_review", "QA review", "QA & Sign-off"],
] as const;

export type StepId = (typeof STEPS)[number][0];

function node(id: string, name: string, group: string | null, type: string, depth: number): NodeDef {
  return {
    id,
    name,
    description: "",
    kind: { type },
    board_group: group,
    profile: "cognitive",
    participant: { kind: "agent" },
    outputs: [],
    position_x: 0,
    position_y: depth * 100,
  } as unknown as NodeDef;
}

const NODES: NodeDef[] = [
  node("start", "Start", null, "start", 0),
  ...STEPS.map(([id, name, group], index) => node(id, name, group, "task", index + 1)),
  node("end", "End", null, "end", STEPS.length + 1),
];

export const WORKFLOW: WorkflowDef = {
  id: "delivery",
  scope: "workspace",
  name: "Delivery",
  description: "Plan, build in parallel, verify",
  version: 2,
  nodes: NODES,
  edges: NODES.slice(1).map((to, index) => ({ id: `e${index}`, from: NODES[index].id, to: to.id })),
} as unknown as WorkflowDef;

export const STAGE_NODES: NodeDef[] = NODES.filter((each) => each.kind.type === "task");

function execution(nodeId: string, status: NodeExecStatus): NodeExecution {
  return { node_id: nodeId, attempt: 1, epoch: 1, status, internal_tasks: [], approvals: [] } as unknown as NodeExecution;
}

/** A run in which each named step has the given status; steps left out are still pending. */
export function sampleRun(itemId: string, statuses: Partial<Record<StepId, NodeExecStatus>>, runStatus: WorkflowRun["status"] = "active"): WorkflowRun {
  return {
    id: `run-${itemId}`,
    work_item_id: itemId,
    workflow_id: WORKFLOW.id,
    workflow_scope: "workspace",
    workflow_version: WORKFLOW.version,
    epoch: 1,
    status: runStatus,
    pinned_policies: {},
    executions: [execution("start", "completed"), ...STEPS.map(([id]) => execution(id, statuses[id] ?? "pending"))],
    edge_states: {},
    revisions: [],
    reconciliation_items: [],
    created_at: "2026-01-12T09:00:00Z",
    updated_at: "2026-01-12T09:00:00Z",
  };
}

export function sampleTask(id: string, title: string, status: ManagedTask["meta"]["status"], repo = "api"): ManagedTask {
  return {
    meta: {
      id,
      title,
      status,
      priority: "medium",
      origin_node_id: "planning",
      origin_attempt: 1,
      origin_epoch: 1,
      executor_node_id: repo === "web" ? "frontend_dev" : "backend_dev",
      target_repo: repo,
      target_paths: [],
      depends_on: [],
      scope_exceptions: [],
      created_at: "2026-01-12T09:00:00Z",
      updated_at: "2026-01-12T09:00:00Z",
    },
    body: "",
  };
}

interface SampleEntry {
  id: string;
  title: string;
  type?: string;
  tags?: string[];
  run?: WorkflowRun | null;
  tasks?: ManagedTask[];
  taskRecords?: Record<string, TaskExecRecord["status"]>;
}

export function sampleEntry({ id, title, type = "feature", tags = [], run = null, tasks = [], taskRecords = {} }: SampleEntry): BoardWorkItemEntry {
  const records = Object.fromEntries(
    Object.entries(taskRecords).map(([taskId, status]) => [taskId, { task_id: taskId, status } as unknown as TaskExecRecord]),
  );
  return {
    work_item: {
      id,
      title,
      objective: "",
      work_type: type,
      tags,
      metadata: {},
      active_run_id: run?.id ?? null,
      created_at: "2026-01-12T09:00:00Z",
      updated_at: "2026-01-12T09:00:00Z",
    },
    run,
    workflow: WORKFLOW,
    execution_state: { active: Boolean(run), trunks: {}, tasks: records },
    tasks,
  };
}

const SEARCH_TASKS = [
  sampleTask("T-101", "Index bookings, guests and rooms in one search table", "done"),
  sampleTask("T-102", "Typo-tolerant ranking in the query endpoint", "in_progress"),
  sampleTask("T-103", "Search box with keyboard results", "in_review", "web"),
  sampleTask("T-104", "Empty and error states for search", "open", "web"),
];

export const ENTRIES = {
  notStarted: sampleEntry({ id: "wi-export-csv", title: "Export reports as CSV" }),
  ready: sampleEntry({ id: "wi-sso-login", title: "Single sign-on for the admin console", tags: ["auth", "security", "q1"], run: sampleRun("wi-sso-login", { planning: "ready" }) }),
  running: sampleEntry({
    id: "wi-search-rework",
    title: "Faster search with typo tolerance across bookings, guests and rooms",
    tags: ["search", "performance"],
    run: sampleRun("wi-search-rework", { planning: "completed", backend_dev: "running", frontend_dev: "running" }),
    tasks: SEARCH_TASKS,
    taskRecords: { "T-102": "running", "T-103": "awaiting_review" },
  }),
  needsApproval: sampleEntry({
    id: "wi-onboarding-prd",
    title: "Self-serve onboarding for new properties",
    type: "product",
    tags: ["growth"],
    run: sampleRun("wi-onboarding-prd", { planning: "awaiting_approval" }),
  }),
  blocked: sampleEntry({
    id: "wi-invoice-rounding",
    title: "Invoice totals are off by one cent on split payments",
    type: "issue",
    tags: ["billing"],
    run: sampleRun("wi-invoice-rounding", { planning: "completed", backend_dev: "failed", frontend_dev: "completed" }),
  }),
  completed: sampleEntry({
    id: "wi-dark-mode-charts",
    title: "Charts are unreadable in dark mode",
    type: "issue",
    tags: ["ui"],
    run: sampleRun("wi-dark-mode-charts", { planning: "completed", backend_dev: "completed", frontend_dev: "completed", qa_review: "completed" }, "completed"),
  }),
} satisfies Record<string, BoardWorkItemEntry>;
