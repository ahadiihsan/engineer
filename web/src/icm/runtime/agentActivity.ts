import { useCallback, useEffect, useRef, useState } from "react";
import type { State } from "@/ds/Status";
import * as icmApi from "../api";
import type { ManagedTask, NodeDef, NodeExecution, RunDetailDto } from "../types";
import { codingTasks, reviewExecStates } from "./tasks/taskModel";

type Session = icmApi.RunSessionSummary;

/** What goes on in a running step. A step runs from its start on, also while no agent does. */
export type AgentActivity = "waits" | "review" | "works" | "idle";

export const ACTIVITY: Record<AgentActivity, { label: string; state: State }> = {
  waits: { label: "Needs your permission", state: "attention" },
  review: { label: "Work to review", state: "attention" },
  works: { label: "Agent working", state: "live" },
  idle: { label: "Agent not working", state: "idle" },
};

export const needsReader = (activity: AgentActivity | undefined): boolean =>
  activity !== undefined && ACTIVITY[activity].state === "attention";

function activityOf(sessions: readonly Session[]): AgentActivity {
  if (sessions.some((session) => session.waits_for_person)) return "waits";
  return sessions.some((session) => session.is_working) ? "works" : "idle";
}

/** The sessions that belong to a step as it is now: its own, and those of its tasks. */
export function sessionsOfStep(nodeId: string, execution: NodeExecution, sessions: readonly Session[]): Session[] {
  return sessions.filter(({ node_id, task_id, attempt }) => node_id === nodeId && (task_id || attempt === execution.attempt));
}

/** Null when there is nothing to report: the step is not running, or a person works on it. */
export function stepActivity(node: NodeDef, execution: NodeExecution | undefined, sessions: readonly Session[]): AgentActivity | null {
  if (!execution) return null;
  const activity = activityOf(sessionsOfStep(node.id, execution, sessions));
  // Whatever the step is at: an agent that waits goes on only once a person answers.
  if (activity === "waits") return activity;
  if (execution.status !== "running" || !["agent", "human_agent"].includes(node.participant.kind)) return null;
  // Where a person writes too, an agent that does nothing is nothing to report.
  return activity === "idle" && node.participant.kind === "human_agent" ? null : activity;
}

export function taskActivity(taskId: string, sessions: readonly Session[]): AgentActivity {
  return activityOf(sessions.filter(({ task_id }) => task_id === taskId));
}

/** The agents that wait for a person, as the board gets them from the server. */
export function waitingAgents(sessions: readonly Session[]): { node_id: string; task_id?: string | null }[] {
  return sessions.flatMap(({ node_id, task_id, waits_for_person }) => (waits_for_person && node_id ? [{ node_id, task_id }] : []));
}

/** What goes on in every running step, first what only a person can move on. */
export function runActivities({ run, tasks, nodes, executions, sessions }: {
  run: RunDetailDto;
  tasks: ManagedTask[];
  nodes: NodeDef[];
  executions: ReadonlyMap<string, NodeExecution>;
  sessions: readonly Session[];
}): ReadonlyMap<string, AgentActivity> {
  return new Map(nodes.flatMap((node): [string, AgentActivity][] => {
    const activity = stepActivity(node, executions.get(node.id), sessions);
    if (!activity) return [];
    const hasReview = codingTasks(run, node, tasks)?.some(({ meta }) =>
      reviewExecStates.has(run.execution_state.tasks[meta.id]?.status ?? ""));
    return [[node.id, hasReview && activity !== "waits" ? "review" : activity]];
  }));
}

const CHECK_AGAIN_MS = 4_000;
const NO_SESSIONS: readonly Session[] = [];
const isSame = (a: readonly Session[], b: readonly Session[]) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The sessions of a run, looked up again every few seconds while the run is open: an agent that
 * asks for a permission changes no file, so nothing else tells the page about it.
 */
export function useAgentSessions({ workspaceId, itemId, runId, run }: {
  workspaceId: string;
  itemId: string;
  runId: string | null;
  run: RunDetailDto | undefined;
}) {
  const [known, setKnown] = useState<readonly Session[] | null>(null);
  const lastLook = useRef(0);
  const lastAnswer = useRef(0);
  const isOpen = run?.status === "active" || run?.status === "waiting_human";
  const changedAt = run?.updated_at;

  const reload = useCallback(async () => {
    if (!runId) return;
    const look = ++lastLook.current;
    // Until the next look works, the last answer stands.
    const next = await icmApi.listRunSessions(workspaceId, runId, { work_item_id: itemId }).catch(() => null);
    // A slow answer does not replace a newer one.
    if (look < lastAnswer.current) return;
    lastAnswer.current = look;
    setKnown((prev) => (prev && (!next || isSame(prev, next)) ? prev : next ?? NO_SESSIONS));
  }, [workspaceId, itemId, runId]);

  useEffect(() => { void reload(); }, [reload, changedAt]);
  useEffect(() => {
    if (!isOpen) return;
    const timer = window.setInterval(() => { if (!document.hidden) void reload(); }, CHECK_AGAIN_MS);
    return () => window.clearInterval(timer);
  }, [isOpen, reload]);

  return { sessions: known ?? NO_SESSIONS, isLoading: runId !== null && !known, reload };
}

export type AgentSessions = ReturnType<typeof useAgentSessions>;
