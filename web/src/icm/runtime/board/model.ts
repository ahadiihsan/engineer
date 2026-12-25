import { computeTopologicalDepths, isUngroupedColumn } from "../../designer/boardColumns";
import { readable } from "../../fields";
import type { BoardWorkItemEntry, ManagedTask, NodeDef, NodeExecution, PolicyScope, TaskExecRecord, WorkflowBinding, WorkflowDef } from "../../types";
import { type State } from "@/ds/Status";
import { taskOwner } from "../runActions";

export function workflowKey(wf: { scope: string; id: string } | null | undefined): string {
  return wf ? `${wf.scope}:${wf.id}` : "__none__";
}

export function parseWorkflowKey(key: string): WorkflowBinding | null {
  if (!key || key === "__none__" || key === "__global__") return null;
  const idx = key.indexOf(":");
  if (idx <= 0) return null;
  return {
    scope: key.slice(0, idx) as PolicyScope,
    id: key.slice(idx + 1),
  };
}

export function latestExecMap(run: { executions: NodeExecution[] }): Map<string, NodeExecution> {
  const map = new Map<string, NodeExecution>();
  for (const exec of run.executions) {
    const prev = map.get(exec.node_id);
    if (!prev || exec.attempt >= prev.attempt) map.set(exec.node_id, exec);
  }
  return map;
}

export function deriveColumnsFromWorkflow(wf: WorkflowDef | null | undefined): string[] {
  if (!wf) return [];
  const depths = computeTopologicalDepths(wf.nodes, wf.edges);
  const sorted = [...wf.nodes].sort((a, b) => (
    (depths.get(a.id) ?? 0) - (depths.get(b.id) ?? 0)
    || a.position_x - b.position_x
    || a.position_y - b.position_y
  ));
  const seen = new Set<string>();
  const cols: string[] = [];
  for (const node of sorted) {
    const group = node.board_group?.trim();
    if (!group || isUngroupedColumn(group) || seen.has(group)) continue;
    seen.add(group);
    cols.push(group);
  }
  return cols;
}

/** Where a column stands in the flow, as one of the design system's state marks: told apart by shape, not colour. */
export function resolveColumnMark(group: string, index: number, total: number): State {
  const lower = group.toLowerCase();
  if (index === total - 1 || lower.includes("deliver") || lower.includes("done") || lower.includes("sign-off") || lower.includes("approval")) {
    return "done";
  }
  // Everything between the first and the last column is work under way.
  return index === 0 ? "idle" : "started";
}

/** What kind of work it is, in one word. */
export function workTypeLabel(workType: string): string {
  const lower = workType.toLowerCase();
  if (lower === "issue" || lower === "bug") return "Issue";
  if (lower === "product" || lower === "prd") return "PRD";
  return "Feature";
}

/** A state in words, with the mark that goes with it. */
export interface StateBadge {
  label: string;
  state: State;
}

export function taskStateBadge(task: ManagedTask, exec?: TaskExecRecord): StateBadge {
  if (task.meta.status === "reconciliation_required") return { label: "Reconcile", state: "attention" };
  if (task.meta.status === "done") return { label: "Done", state: "done" };
  if (task.meta.status === "cancelled") return { label: "Cancelled", state: "idle" };
  if (exec?.status === "running") return { label: "Running", state: "live" };
  if (exec?.status === "awaiting_review") return { label: "In review", state: "attention" };
  if (exec?.status === "failed" || exec?.status === "conflict") return { label: readable(exec.status), state: "failed" };
  if (task.meta.status === "in_progress") return { label: "In progress", state: "started" };
  if (task.meta.status === "in_review") return { label: "In review", state: "attention" };
  if (task.meta.status === "blocked") return { label: "Blocked", state: "failed" };
  return { label: "Open", state: "idle" };
}

export function workItemStatusBadge(entry: BoardWorkItemEntry): StateBadge {
  const { run, workflow } = entry;
  if (!run) return { label: "Not started", state: "idle" };
  if (run.status === "completed") return { label: "Completed", state: "done" };
  if (run.status === "failed") return { label: "Failed", state: "failed" };
  if (run.status === "cancelled") return { label: "Cancelled", state: "idle" };
  if (run.reconciliation_items.some((r) => !r.resolved)) return { label: "Reconcile", state: "attention" };
  const statuses = [...latestExecMap(run).values()].map((e) => e.status);
  if (statuses.includes("awaiting_approval")) return { label: "Needs approval", state: "attention" };
  if (statuses.includes("waiting_human")) return { label: "Needs you", state: "attention" };
  if (statuses.includes("failed") || statuses.includes("blocked")) return { label: "Blocked", state: "failed" };
  if (statuses.includes("running")) return { label: "Running", state: "live" };
  const activeNode = getPrimaryActiveNode(entry, workflow);
  if (activeNode?.kind.type === "start") return { label: "Start", state: "idle" };
  return { label: "Ready", state: "started" };
}

export function getPrimaryActiveNode(entry: BoardWorkItemEntry, workflow?: WorkflowDef | null): NodeDef | null {
  const { run } = entry;
  if (!run || !workflow) return null;
  const execs = latestExecMap(run);
  const priorityStatuses = ["awaiting_approval", "waiting_human", "failed", "blocked", "running", "ready"];
  for (const st of priorityStatuses) {
    for (const node of workflow.nodes) {
      if (execs.get(node.id)?.status === st) return node;
    }
  }
  if (run.status === "completed") {
    return workflow.nodes.find((n) => n.kind.type === "end") ?? workflow.nodes[workflow.nodes.length - 1] ?? null;
  }
  return workflow.nodes.find((n) => n.kind.type === "start") ?? null;
}

export function resolveWorkItemColumn(
  entry: BoardWorkItemEntry,
  boardColumns: string[],
  fallbackWorkflow?: WorkflowDef | null,
): { column: string; activeNode: NodeDef | null; activeNodes: NodeDef[] } {
  const firstCol = boardColumns[0] ?? "Unassigned";
  const lastCol = boardColumns[boardColumns.length - 1] ?? firstCol;
  const wf = entry.workflow ?? fallbackWorkflow;
  if (!entry.run || !wf) {
    return { column: firstCol, activeNode: null, activeNodes: [] };
  }
  if (entry.run.status === "completed") {
    return { column: lastCol, activeNode: wf.nodes.find((n) => n.kind.type === "end") ?? null, activeNodes: [] };
  }
  const execs = latestExecMap(entry.run);
  const activeNodes = wf.nodes.filter((node) => {
    const st = execs.get(node.id)?.status;
    return st === "awaiting_approval" || st === "waiting_human" || st === "failed" || st === "blocked" || st === "running" || st === "ready";
  });
  const primary = getPrimaryActiveNode(entry, wf);
  if (!primary) return { column: firstCol, activeNode: null, activeNodes };
  if (primary.kind.type === "start") return { column: firstCol, activeNode: primary, activeNodes };
  if (primary.kind.type === "end") return { column: lastCol, activeNode: primary, activeNodes };
  const direct = primary.board_group?.trim();
  if (direct && boardColumns.includes(direct)) return { column: direct, activeNode: primary, activeNodes };
  // Walk backward/forward to nearest named board column
  for (const node of activeNodes) {
    const g = node.board_group?.trim();
    if (g && boardColumns.includes(g)) return { column: g, activeNode: node, activeNodes };
  }
  return { column: firstCol, activeNode: primary, activeNodes };
}

export function resolveTaskColumn(
  task: ManagedTask,
  entry: BoardWorkItemEntry,
  boardColumns: string[],
  fallbackWorkflow?: WorkflowDef | null,
): string {
  const wf = entry.workflow ?? fallbackWorkflow;
  if (!wf) return boardColumns[0] ?? "Unassigned";
  const owner = taskOwner(wf, task) ?? wf.nodes.find((n) => n.id === task.meta.origin_node_id);
  const group = owner?.board_group?.trim();
  if (group && boardColumns.includes(group)) return group;
  return resolveWorkItemColumn(entry, boardColumns, fallbackWorkflow).column;
}

export function orderedWorkNodes(wf: WorkflowDef): NodeDef[] {
  const depths = computeTopologicalDepths(wf.nodes, wf.edges);
  return wf.nodes
    .filter((node) => node.kind.type === "task" || node.kind.type === "approval")
    .sort((a, b) => (
      (depths.get(a.id) ?? 0) - (depths.get(b.id) ?? 0)
      || a.position_x - b.position_x
      || a.position_y - b.position_y
    ));
}

/** How far one step of a work item has got, for the strip on its card. */
export type StepProgress = "done" | "current" | "failed" | "ahead";

const CURRENT_STATUSES: readonly string[] = ["ready", "running", "waiting_human", "awaiting_approval"];

/** The steps of a work item in order, each as done, being worked on, failed or still ahead. */
export function stepProgress(entry: BoardWorkItemEntry): StepProgress[] {
  const { run, workflow } = entry;
  if (!run || !workflow) return [];
  const latest = latestExecMap(run);
  return orderedWorkNodes(workflow)
    .filter((node) => latest.get(node.id)?.status !== "skipped")
    .map((node) => {
      const status = latest.get(node.id)?.status ?? "pending";
      if (status === "completed") return "done";
      if (status === "failed" || status === "blocked") return "failed";
      return CURRENT_STATUSES.includes(status) ? "current" : "ahead";
    });
}
