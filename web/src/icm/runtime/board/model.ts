import { computeTopologicalDepths } from "../../designer/boardColumns";
import { readable } from "../../fields";
import type { BoardWorkItemEntry, ManagedTask, NodeDef, NodeExecution, PolicyScope, TaskExecRecord, WorkflowBinding, WorkflowDef } from "../../types";
import { type State } from "@/ds/Status";
import { ACTIVITY } from "../agentActivity";
import { hasCodeToIntegrate } from "../tasks/trunkChecks";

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

export function inFlowOrder(wf: WorkflowDef): NodeDef[] {
  const depths = computeTopologicalDepths(wf.nodes, wf.edges);
  return [...wf.nodes].sort((a, b) => (
    (depths.get(a.id) ?? 0) - (depths.get(b.id) ?? 0)
    || a.position_x - b.position_x
    || a.position_y - b.position_y
  ));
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

/** An agent that waits stands still until someone answers it, so that comes first. */
const AGENT_WAITS: StateBadge = { label: ACTIVITY.waits.label, state: "attention" };

export function taskStateBadge(task: ManagedTask, exec?: TaskExecRecord, waiting: BoardWorkItemEntry["waiting"] = []): StateBadge {
  if (waiting.some(({ task_id }) => task_id === task.meta.id)) return AGENT_WAITS;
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
  if (entry.waiting?.length) return AGENT_WAITS;
  if (run.status === "completed") {
    return hasCodeToIntegrate(entry.execution_state)
      ? { label: "Code to integrate", state: "started" }
      : { label: "Completed", state: "done" };
  }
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

export function orderedWorkNodes(wf: WorkflowDef): NodeDef[] {
  return inFlowOrder(wf).filter((node) => node.kind.type === "task" || node.kind.type === "approval");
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
