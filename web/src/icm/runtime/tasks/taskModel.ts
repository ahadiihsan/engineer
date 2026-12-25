import { agentLabel } from "../../../components/AgentIcon";
import { readable } from "../../fields";
import type {
  ManagedTask, ManagedTaskAgentConfig, ManagedTaskPriority, ManagedTaskSeverity, NodeDef, NodeExecution, RunDetailDto,
  TaskExecRecord,
} from "../../types";
import { taskOwner } from "../runActions";
import type { TagTone } from "@/ds/Tag";

export const immutableTaskStates = new Set(["done", "cancelled", "reconciliation_required"]);
/** The last attempt ended without a result, so the task can run again. */
export const stoppedExecStates = new Set(["failed", "interrupted"]);
/** The agent handed in its work, and a person decides on it. */
export const reviewExecStates = new Set(["awaiting_review", "conflict"]);
export const lockingExecStates = new Set(["running", "awaiting_review", "conflict", "merged"]);

export const priorityRank: Record<ManagedTaskPriority, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

export const severityRank: Record<ManagedTaskSeverity, number> = {
  critical: 0,
  major: 1,
  minor: 2,
  trivial: 3,
};

export const PRIORITY_OPTIONS: ReadonlyArray<readonly [ManagedTaskPriority, string]> = [
  ["critical", "Critical"],
  ["high", "High"],
  ["medium", "Medium"],
  ["low", "Low"],
];

export const SEVERITY_OPTIONS: ReadonlyArray<readonly [ManagedTaskSeverity, string]> = [
  ["critical", "Critical"],
  ["major", "Major"],
  ["minor", "Minor"],
  ["trivial", "Trivial"],
];

export function effectiveSeverity(task: ManagedTask): ManagedTaskSeverity {
  return task.meta.severity ?? "minor";
}

export function effectiveAutoWork(task: ManagedTask): boolean {
  return task.meta.auto_work ?? true;
}

export function effectiveAgentConfig(task: ManagedTask): ManagedTaskAgentConfig {
  return task.meta.agent_config ?? { mode: "default" };
}

export function sortTasksBySchedule(tasks: ManagedTask[]): ManagedTask[] {
  return [...tasks].sort((a, b) => {
    const pDiff = (priorityRank[a.meta.priority] ?? 9) - (priorityRank[b.meta.priority] ?? 9);
    if (pDiff !== 0) return pDiff;
    const sDiff = (severityRank[effectiveSeverity(a)] ?? 9) - (severityRank[effectiveSeverity(b)] ?? 9);
    if (sDiff !== 0) return sDiff;
    const oA = a.meta.order ?? Number.MAX_SAFE_INTEGER;
    const oB = b.meta.order ?? Number.MAX_SAFE_INTEGER;
    if (oA !== oB) return oA - oB;
    return a.meta.id.localeCompare(b.meta.id);
  });
}

/** The tasks that a coding step is made of, or null when it is no coding step. */
export function codingTasks(run: RunDetailDto, node: NodeDef, tasks: ManagedTask[]): ManagedTask[] | null {
  if (node.profile !== "execution") return null;
  return tasks.filter((task) => task.meta.status !== "cancelled" && taskOwner(run.workflow, task)?.id === node.id);
}

export function isTaskStopped(task: ManagedTask, record?: TaskExecRecord): boolean {
  return task.meta.status === "in_progress" && Boolean(record && stoppedExecStates.has(record.status));
}

export function isTaskLocked(task: ManagedTask, record?: TaskExecRecord): boolean {
  if (task.meta.status !== "open" && task.meta.status !== "assigned") {
    return !isTaskStopped(task, record);
  }
  return Boolean(record && lockingExecStates.has(record.status));
}

export function taskLockReason(task: ManagedTask, record?: TaskExecRecord): string {
  if (record && lockingExecStates.has(record.status)) {
    return `Locked · ${readable(record.status)}`;
  }
  return `Locked · ${readable(task.meta.status)}`;
}

export function priorityTone(priority: ManagedTaskPriority): TagTone {
  if (priority === "critical") return "fail";
  return priority === "high" ? "strong" : priority === "medium" ? "outline" : "soft";
}

export function severityTone(severity: ManagedTaskSeverity): TagTone {
  if (severity === "critical") return "fail";
  return severity === "major" ? "strong" : "soft";
}

export function taskStatusTone(status: ManagedTask["meta"]["status"]): TagTone {
  if (status === "blocked") return "fail";
  if (status === "in_review" || status === "reconciliation_required") return "strong";
  return status === "in_progress" ? "outline" : "soft";
}

export function execStatusTone(status: TaskExecRecord["status"]): TagTone {
  if (status === "conflict" || status === "failed") return "fail";
  if (status === "awaiting_review" || status === "interrupted") return "strong";
  return status === "running" ? "outline" : "soft";
}

export function formatTimestamp(iso?: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function nodeIdForMermaid(id: string): string {
  return id.replace(/[^a-zA-Z0-9_]/g, "_");
}

export function buildDependencyMermaid(tasks: ManagedTask[]): string {
  const known = new Set(tasks.map((t) => t.meta.id));
  const nodes = tasks.map((t) => {
    const label = t.meta.title.replace(/"/g, "'").slice(0, 32);
    return `  ${nodeIdForMermaid(t.meta.id)}["${t.meta.id}: ${label}"]`;
  });
  const edges = tasks.flatMap((t) =>
    t.meta.depends_on.map((dep) => {
      const from = nodeIdForMermaid(dep);
      const to = nodeIdForMermaid(t.meta.id);
      if (!known.has(dep)) {
        return `  ${from}["${dep} (missing)"] -.-> ${to}`;
      }
      return `  ${from} --> ${to}`;
    }),
  );
  return ["```mermaid", "flowchart LR", ...nodes, ...edges, "```"].join("\n");
}

/** Returns true if adding `taskId -> candidateDepId` introduces a dependency cycle. */
export function wouldCreateCycle(tasks: ManagedTask[], taskId: string, candidateDepId: string): boolean {
  if (taskId === candidateDepId) return true;
  const byId = new Map(tasks.map((t) => [t.meta.id, t]));
  const visited = new Set<string>();
  const stack = [candidateDepId];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || visited.has(cur)) continue;
    if (cur === taskId) return true;
    visited.add(cur);
    const node = byId.get(cur);
    if (!node) continue;
    for (const next of node.meta.depends_on) {
      if (!visited.has(next)) stack.push(next);
    }
  }
  return false;
}

export function getBlockingDeps(task: ManagedTask, byId: ReadonlyMap<string, ManagedTask>): string[] {
  return task.meta.depends_on.filter((depId) => byId.get(depId)?.meta.status !== "done");
}

export function formatAgentSummary(config: ManagedTaskAgentConfig): string {
  if (config.mode !== "custom" || !config.agent) return "Default";
  const parts = [agentLabel(config.agent)];
  if (config.model) parts.push(config.model);
  if (config.thinking_level) parts.push(readable(config.thinking_level));
  return parts.join(" · ");
}

/** A task together with everything its card derives from the run it belongs to. */
export function taskView({ task, run, executions, tasksById }: {
  task: ManagedTask;
  run: RunDetailDto;
  executions: ReadonlyMap<string, NodeExecution>;
  tasksById: ReadonlyMap<string, ManagedTask>;
}) {
  const { meta } = task;
  const record: TaskExecRecord | undefined = run.execution_state.tasks[meta.id];
  const owner = taskOwner(run.workflow, task);
  const execution = owner && executions.get(owner.id);
  const blockingDeps = getBlockingDeps(task, tasksById);
  const stopped = isTaskStopped(task, record);
  const waitingToRun = meta.status === "open" || meta.status === "assigned";
  return {
    task,
    record,
    owner,
    execution,
    blockingDeps,
    stopped,
    waitingToRun,
    originNode: run.workflow.nodes.find(({ id }) => id === meta.origin_node_id),
    executors: run.workflow.nodes.filter(({ profile }) => profile === "execution"),
    locked: isTaskLocked(task, record),
    severity: effectiveSeverity(task),
    autoWork: effectiveAutoWork(task),
    agentConfig: effectiveAgentConfig(task),
    canRun: (waitingToRun || stopped)
      && owner?.profile === "execution"
      && execution?.status === "running"
      && !immutableTaskStates.has(meta.status)
      && !["running", "awaiting_review", "conflict"].includes(record?.status ?? "")
      && blockingDeps.length === 0,
  };
}

export type TaskView = ReturnType<typeof taskView>;
