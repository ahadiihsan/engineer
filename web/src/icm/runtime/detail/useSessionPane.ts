import { useCallback, useEffect, useState } from "react";
import * as icmApi from "../../api";
import type { ManagedTask, NodeDef, NodeExecStatus, NodeExecution, RunDetailDto } from "../../types";

/** What the pane beside the work shows. "stage" follows the step that is selected. */
export type SessionTarget =
  | { kind: "stage" }
  | { kind: "session"; id: string; nodeId: string; attempt: number }
  | { kind: "task"; taskId: string }
  | { kind: "diff"; taskId: string };

export type SessionFilter = "stage" | "active" | "all";

export interface StagePrompt {
  nodeId: string;
  label: string;
  text: string;
}

const SESSION_STATUSES: ReadonlySet<NodeExecStatus> = new Set([
  "running", "waiting_human", "awaiting_approval", "completed", "failed",
]);

export function hasOwnSession(status: NodeExecStatus | undefined): boolean {
  return status !== undefined && SESSION_STATUSES.has(status);
}

export function attemptSessionId(run: RunDetailDto, nodeId: string, attempt: number): string {
  return `${run.id}:${nodeId}:attempt-${attempt}`;
}

function useRunSessions(workspaceId: string, itemId: string, runId: string | null) {
  const [sessions, setSessions] = useState<icmApi.RunSessionSummary[]>([]);
  const [isLoading, setLoading] = useState(false);
  const load = useCallback(async () => {
    if (!runId) {
      setSessions([]);
      return;
    }
    setLoading(true);
    try {
      setSessions(await icmApi.listRunSessions(workspaceId, runId, { work_item_id: itemId }));
    } catch {
      // Keep the previous list on a transient error.
    } finally {
      setLoading(false);
    }
  }, [workspaceId, runId, itemId]);
  return { sessions, isLoading, load };
}

/** The pane beside the work: a step's session, a task's session, a task's changes, or the history. */
export function useSessionPane({ workspaceId, itemId, runId, run, tasks, executions, stageNode, change }: {
  workspaceId: string;
  itemId: string;
  runId: string | null;
  run: RunDetailDto | undefined;
  tasks: ManagedTask[];
  executions: ReadonlyMap<string, NodeExecution>;
  /** The step selected on the page, else the one being worked on. */
  stageNode: NodeDef | null;
  change: number;
}) {
  const [isOpen, setOpen] = useState(false);
  const [view, setView] = useState<"chat" | "history">("chat");
  const [filter, setFilter] = useState<SessionFilter>("stage");
  const [target, setTarget] = useState<SessionTarget>({ kind: "stage" });
  const [prompt, setPrompt] = useState<StagePrompt | null>(null);
  const { sessions, isLoading, load } = useRunSessions(workspaceId, itemId, runId);

  useEffect(() => {
    if (isOpen && runId) void load();
  }, [isOpen, runId, change, load]);

  const findTask = (kind: "task" | "diff") =>
    (target.kind === kind ? tasks.find(({ meta }) => meta.id === target.taskId) : undefined) ?? null;
  const task = findTask("task");
  const diffTask = findTask("diff");
  const picked = target.kind === "session" ? target : null;
  const node = (picked && run?.workflow.nodes.find(({ id }) => id === picked.nodeId)) ?? stageNode;
  const execution = node ? executions.get(node.id) : undefined;
  const attempt = picked?.attempt ?? execution?.attempt ?? 1;

  function show(next: SessionTarget) {
    setTarget(next);
    setView("chat");
    setOpen(true);
  }

  return {
    isVisible: isOpen && Boolean(diffTask || task || (node && execution)),
    isSessionOpen: isOpen && !diffTask,
    view,
    filter,
    setFilter,
    task,
    diffTask,
    sessions: sessions.filter((session) =>
      filter === "active" ? session.is_active : filter === "all" || !stageNode || session.node_id === stageNode.id),
    sessionCount: sessions.length,
    isLoading,
    stageNode,
    /** The step whose session is shown when no task is, and which of its sessions. */
    stage: node && execution && run ? {
      node,
      execution,
      attempt,
      sessionId: picked?.id ?? attemptSessionId(run, node.id, attempt),
      pickedSessionId: picked?.id,
      canChat: node.participant.kind !== "system" && (picked !== null || hasOwnSession(execution.status)),
      prompt: prompt?.nodeId === node.id ? prompt : null,
    } : null,
    show,
    showDiff: (taskId: string) => {
      setTarget({ kind: "diff", taskId });
      setOpen(true);
    },
    showStageSession: () => {
      if (target.kind === "session") setTarget({ kind: "stage" });
      setView("chat");
    },
    ask: (next: SessionTarget, question: StagePrompt) => {
      setPrompt(question);
      show(next);
    },
    dismissPrompt: () => setPrompt(null),
    /** Leaves a task behind when a step is selected. A session picked from the history stays. */
    leaveTask: () => setTarget((prev) => (prev.kind === "session" ? prev : { kind: "stage" })),
    toggle: () => setOpen((open) => !open),
    toggleHistory: () => {
      setView((prev) => (prev === "history" ? "chat" : "history"));
      void load();
    },
    close: () => setOpen(false),
    closeDiff: () => {
      setTarget({ kind: "stage" });
      setOpen(false);
    },
    reload: load,
  };
}

export type SessionPaneState = ReturnType<typeof useSessionPane>;
