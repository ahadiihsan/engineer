import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  RiAddLine,
  RiAlertLine,
  RiArrowDownSLine,
  RiArrowLeftLine,
  RiArrowLeftSLine,
  RiArrowRightLine,
  RiArrowRightSLine,
  RiChat3Line,
  RiCheckLine,
  RiCheckboxBlankLine,
  RiCheckboxFill,
  RiDashboardLine,
  RiErrorWarningLine,
  RiFileList3Line,
  RiFlowChart,
  RiFolder3Line,
  RiGitRepositoryLine,
  RiGlobalLine,
  RiLockLine,
  RiRefreshLine,
  RiSearchLine,
  RiSettings3Line,
  RiSidebarFoldLine,
  RiSidebarUnfoldLine,
  RiStackLine,
  RiTaskLine,
  RiTerminalBoxLine,
} from "@remixicon/react";
import { Chip, type ChipColor } from "@/components/base/badges/chip";
import { Button } from "@/components/base/buttons/button";
import { ButtonGroup, ButtonGroupItem } from "@/components/base/buttons/button-group";
import { CloseButton } from "@/components/base/buttons/close-button";
import { Input } from "@/components/base/input/input";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { Popover, PopoverTrigger } from "@/components/base/popover/popover";
import { Spinner } from "@/components/base/spinner/spinner";
import { Textarea } from "@/components/base/textarea/textarea";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { cx } from "@/utils/cx";
import { TagInput } from "../../components/TagInput";
import type { WorkspaceSummary } from "../../types";
import * as icmApi from "../api";
import { isIcmApiError } from "../api";
import { computeTopologicalDepths, isUngroupedColumn } from "../designer/boardColumns";
import { Choice, ErrorNotice, readable } from "../fields";
import type {
  ActorProfile,
  BlockingRunItem,
  BoardWorkItemEntry,
  IcmWorkItem,
  ManagedTask,
  NodeDef,
  NodeExecution,
  PolicyScope,
  ReconciliationItem,
  RunDetailDto,
  TaskExecRecord,
  WorkflowAssignmentsResponse,
  WorkflowBinding,
  WorkflowDef,
  WorkflowRefInfo,
  WorkflowSummary,
  WorkspaceAssignmentDto,
  WorkspaceBoardResponse,
} from "../types";
import { IcmLiveChatPanel } from "./IcmLiveChatPanel";
import { CreateIcmWorkItemModal, IcmIntakeChatModal } from "./IcmNewWorkItem";
import { ManagedTaskPanel, TaskDiffPanel } from "./ManagedTaskPanel";
import { NodeDetailDrawer } from "./NodeDetailDrawer";
import { NodeStatus, RunGraphCanvas } from "./RunGraphCanvas";
import { StageWorkView } from "./StageWorkView";
import { StatusMark, type State } from "@/ds/Status";
import { ActionError, ActorFields, latestExecutions, taskOwner, useActor, useRunAction } from "./runActions";

function workflowKey(wf: { scope: string; id: string } | null | undefined): string {
  return wf ? `${wf.scope}:${wf.id}` : "__none__";
}

function parseWorkflowKey(key: string): WorkflowBinding | null {
  if (!key || key === "__none__" || key === "__global__") return null;
  const idx = key.indexOf(":");
  if (idx <= 0) return null;
  return {
    scope: key.slice(0, idx) as PolicyScope,
    id: key.slice(idx + 1),
  };
}

function latestExecMap(run: { executions: NodeExecution[] }): Map<string, NodeExecution> {
  const map = new Map<string, NodeExecution>();
  for (const exec of run.executions) {
    const prev = map.get(exec.node_id);
    if (!prev || exec.attempt >= prev.attempt) map.set(exec.node_id, exec);
  }
  return map;
}

function deriveColumnsFromWorkflow(wf: WorkflowDef | null | undefined): string[] {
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
function resolveColumnMark(group: string, index: number, total: number): State {
  const lower = group.toLowerCase();
  if (index === total - 1 || lower.includes("deliver") || lower.includes("done") || lower.includes("sign-off") || lower.includes("approval")) {
    return "done";
  }
  // Everything between the first and the last column is work under way.
  return index === 0 ? "idle" : "started";
}

function workTypeTone(workType: string): { label: string; className: string } {
  const lower = workType.toLowerCase();
  if (lower === "issue" || lower === "bug") {
    return { label: "Issue", className: "bg-status-rose-background text-status-rose-text" };
  }
  if (lower === "product" || lower === "prd") {
    return { label: "PRD", className: "bg-status-purple-background text-status-purple-text" };
  }
  return { label: "Feature", className: "bg-status-blue-background text-status-blue-text" };
}

function taskStateBadge(task: ManagedTask, exec?: TaskExecRecord): { label: string; color: ChipColor } {
  if (task.meta.status === "reconciliation_required") return { label: "Reconcile", color: "yellow" };
  if (task.meta.status === "done") return { label: "Done", color: "lime" };
  if (task.meta.status === "cancelled") return { label: "Cancelled", color: "neutral" };
  if (exec?.status === "running") return { label: "Running", color: "blue" };
  if (exec?.status === "awaiting_review") return { label: "In review", color: "purple" };
  if (exec?.status === "failed" || exec?.status === "conflict") return { label: readable(exec.status), color: "rose" };
  if (task.meta.status === "in_progress") return { label: "In progress", color: "blue" };
  if (task.meta.status === "in_review") return { label: "In review", color: "purple" };
  if (task.meta.status === "blocked") return { label: "Blocked", color: "rose" };
  return { label: "Open", color: "gray" };
}

function workItemStatusBadge(entry: BoardWorkItemEntry): { label: string; color: ChipColor } {
  const { run, workflow } = entry;
  if (!run) return { label: "Not started", color: "neutral" };
  if (run.status === "completed") return { label: "Completed", color: "lime" };
  if (run.status === "failed") return { label: "Failed", color: "rose" };
  if (run.status === "cancelled") return { label: "Cancelled", color: "neutral" };
  if (run.reconciliation_items.some((r) => !r.resolved)) return { label: "Reconcile", color: "yellow" };
  const execs = latestExecMap(run);
  const statuses = [...execs.values()].map((e) => e.status);
  if (statuses.includes("awaiting_approval")) return { label: "Needs approval", color: "yellow" };
  if (statuses.includes("waiting_human")) return { label: "Needs human", color: "yellow" };
  if (statuses.includes("failed") || statuses.includes("blocked")) return { label: "Blocked", color: "rose" };
  if (statuses.includes("running")) return { label: "Running", color: "blue" };
  const activeNode = getPrimaryActiveNode(entry, workflow);
  if (activeNode?.kind.type === "start") return { label: "Start", color: "gray" };
  return { label: "Ready", color: "cyan" };
}

function getPrimaryActiveNode(entry: BoardWorkItemEntry, workflow?: WorkflowDef | null): NodeDef | null {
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

function resolveWorkItemColumn(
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

function resolveTaskColumn(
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

function orderedWorkNodes(wf: WorkflowDef): NodeDef[] {
  const depths = computeTopologicalDepths(wf.nodes, wf.edges);
  return wf.nodes
    .filter((node) => node.kind.type === "task" || node.kind.type === "approval")
    .sort((a, b) => (
      (depths.get(a.id) ?? 0) - (depths.get(b.id) ?? 0)
      || a.position_x - b.position_x
      || a.position_y - b.position_y
    ));
}

function StageTimelineRail({
  stageNodes,
  executions,
  selectedKey,
  taskCount,
  started,
  collapsed,
  onToggleCollapse,
  onSelect,
}: {
  stageNodes: NodeDef[];
  executions: Map<string, NodeExecution>;
  selectedKey: string;
  taskCount: number;
  started: boolean;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onSelect: (key: string) => void;
}) {
  const nonSkippedCount = stageNodes.filter((n) => executions.get(n.id)?.status !== "skipped").length;
  const completedCount = stageNodes.filter((n) => executions.get(n.id)?.status === "completed").length;

  function statusMarker(
    status: string,
    prevStatus: string | null,
    nextStatus: string | null,
    isSelected: boolean,
  ) {
    const completed = status === "completed";
    const skipped = status === "skipped";
    const needsAttention = status === "awaiting_approval" || status === "waiting_human";
    const active = status === "running" || status === "ready" || status === "blocked";
    const failed = status === "failed";
    const topDone = prevStatus === "completed" && (completed || needsAttention || active);
    const botDone = completed && (nextStatus === "completed" || nextStatus === "awaiting_approval" || nextStatus === "waiting_human" || nextStatus === "running");

    return (
      <span className="relative flex w-5 shrink-0 items-center justify-center self-stretch">
        {prevStatus !== null && (
          <span
            aria-hidden
            className={cx(
              "absolute top-0 bottom-1/2 w-[1.5px]",
              topDone ? "bg-text-primary" : "bg-separator-border",
            )}
          />
        )}
        {nextStatus !== null && (
          <span
            aria-hidden
            className={cx(
              "absolute top-1/2 bottom-0 w-[1.5px]",
              botDone ? "bg-text-primary" : "bg-separator-border",
            )}
          />
        )}
        <span
          className={cx(
            "relative z-10 flex size-5 items-center justify-center rounded-full transition-colors duration-150",
            completed
              ? "bg-text-primary text-background-primary-default"
              : needsAttention || active
                ? cx("border-2 border-text-primary bg-background-primary-default", isSelected && "ring-2 ring-text-primary/15")
                : failed
                  ? "border-2 border-text-primary bg-text-primary text-background-primary-default"
                  : skipped
                    ? "border border-dashed border-separator-border-strong bg-background-primary-default"
                    : "border border-separator-border bg-background-secondary-default text-text-tertiary",
          )}
        >
          {completed && <RiCheckLine aria-hidden className="size-3" />}
          {(needsAttention || active) && <span aria-hidden className="size-2 rounded-full bg-text-primary" />}
          {failed && <span aria-hidden className="text-caption-2-semibold leading-none">!</span>}
          {!completed && !needsAttention && !active && !failed && !skipped && (
            <RiLockLine aria-hidden className="size-2.5" />
          )}
        </span>
      </span>
    );
  }

  function statusHint(status: string): string | null {
    switch (status) {
      case "awaiting_approval":
        return "Needs review";
      case "waiting_human":
        return "Needs input";
      case "running":
        return "Running";
      case "failed":
        return "Failed";
      case "skipped":
        return "Skipped";
      default:
        return null;
    }
  }

  return (
    <nav
      aria-label="Work stages"
      className={cx(
        "flex shrink-0 flex-col border-e border-separator-border bg-background-secondary-default/40 transition-[width] duration-150",
        collapsed ? "w-14" : "w-64",
      )}
    >
      {/* Rail header with progress count and collapse toggle */}
      <div
        className={cx(
          "flex h-11 shrink-0 items-center border-b border-separator-border px-2",
          collapsed ? "justify-center" : "justify-between ps-3.5 pe-2",
        )}
      >
        {!collapsed && (
          <div className="flex items-center gap-2">
            <span className="text-caption-1-semibold uppercase tracking-wider text-text-tertiary">
              Stages
            </span>
            {started && nonSkippedCount > 0 && (
              <span className="rounded-md bg-background-primary-default px-1.5 py-0.5 font-mono text-caption-2-medium text-text-secondary tabular-nums">
                {completedCount}/{nonSkippedCount}
              </span>
            )}
          </div>
        )}
        <button
          type="button"
          onClick={onToggleCollapse}
          aria-label={collapsed ? "Expand stage timeline" : "Collapse stage timeline"}
          title={collapsed ? "Expand stage timeline" : "Collapse stage timeline"}
          className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-foreground-icon-secondary transition-colors duration-150 hover:bg-background-secondary-hover hover:text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
        >
          {collapsed ? (
            <RiSidebarUnfoldLine aria-hidden className="size-4" />
          ) : (
            <RiSidebarFoldLine aria-hidden className="size-4" />
          )}
        </button>
      </div>

      {/* Scrollable timeline content */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-2">
        {/* Overview */}
        <button
          type="button"
          onClick={() => onSelect("overview")}
          aria-current={selectedKey === "overview" ? "step" : undefined}
          title={collapsed ? "Overview" : undefined}
          className={cx(
            "flex min-h-9 w-full cursor-pointer items-center rounded-xl border text-start transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
            collapsed ? "justify-center p-2" : "gap-2.5 px-2.5 py-2",
            selectedKey === "overview"
              ? "border-separator-border bg-background-primary-default text-text-primary shadow-2xs"
              : "border-transparent text-text-secondary hover:bg-background-secondary-hover hover:text-text-primary",
          )}
        >
          <RiDashboardLine aria-hidden className="size-4 shrink-0" />
          {!collapsed && <span className="truncate text-body-2-medium">Overview</span>}
        </button>

        {/* Vertical connected stage nodes */}
        {stageNodes.length > 0 && (
          <div className="my-2 border-t border-separator-border pt-2">
            <ul className="flex flex-col">
              {stageNodes.map((node, idx) => {
                const status = started ? (executions.get(node.id)?.status ?? "pending") : "pending";
                const prevStatus = idx > 0
                  ? (started ? (executions.get(stageNodes[idx - 1].id)?.status ?? "pending") : "pending")
                  : null;
                const nextStatus = idx < stageNodes.length - 1
                  ? (started ? (executions.get(stageNodes[idx + 1].id)?.status ?? "pending") : "pending")
                  : null;
                const isSelected = selectedKey === `node:${node.id}`;
                const isPending = !started || status === "pending";
                const isSkipped = status === "skipped";
                const hint = started ? statusHint(status) : null;
                const subline = hint ?? node.board_group ?? null;

                return (
                  <li key={node.id}>
                    <button
                      type="button"
                      disabled={isPending}
                      onClick={() => onSelect(`node:${node.id}`)}
                      aria-current={isSelected ? "step" : undefined}
                      title={collapsed ? `${node.name} (${readable(status)})` : node.name}
                      className={cx(
                        "flex min-h-11 w-full items-center rounded-xl border text-start transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                        collapsed ? "justify-center px-1" : "gap-2.5 px-2.5",
                        isPending
                          ? "cursor-not-allowed border-transparent opacity-60"
                          : isSelected
                            ? "cursor-pointer border-separator-border bg-background-primary-default text-text-primary shadow-2xs"
                            : "cursor-pointer border-transparent text-text-secondary hover:bg-background-secondary-hover hover:text-text-primary",
                      )}
                    >
                      {statusMarker(status, prevStatus, nextStatus, isSelected)}
                      {!collapsed && (
                        <span className="flex min-w-0 flex-1 flex-col py-1.5">
                          <span
                            className={cx(
                              "truncate leading-tight",
                              isSelected ? "text-body-2-semibold text-text-primary" : "text-body-2-medium",
                              isSkipped && "italic text-text-tertiary",
                            )}
                          >
                            {node.name}
                          </span>
                          {subline && (
                            <span
                              className={cx(
                                "mt-0.5 truncate text-caption-2-regular leading-tight",
                                status === "awaiting_approval" || status === "waiting_human" || status === "failed"
                                  ? "font-medium text-text-primary"
                                  : "text-text-tertiary",
                              )}
                            >
                              {subline}
                            </span>
                          )}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {/* Secondary views: Tasks & Graph */}
        <div className="mt-auto flex flex-col gap-0.5 border-t border-separator-border pt-2">
          <button
            type="button"
            disabled={!started}
            onClick={() => onSelect("tasks")}
            aria-current={selectedKey === "tasks" ? "step" : undefined}
            title={collapsed ? `Tasks (${taskCount})` : undefined}
            className={cx(
              "flex min-h-9 w-full items-center rounded-xl border text-start transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
              collapsed ? "justify-center p-2" : "gap-2.5 px-2.5 py-2",
              !started
                ? "cursor-not-allowed border-transparent opacity-50"
                : selectedKey === "tasks"
                  ? "cursor-pointer border-separator-border bg-background-primary-default text-text-primary shadow-2xs"
                  : "cursor-pointer border-transparent text-text-secondary hover:bg-background-secondary-hover hover:text-text-primary",
            )}
          >
            <RiTaskLine aria-hidden className="size-4 shrink-0" />
            {!collapsed && (
              <>
                <span className="flex-1 truncate text-body-2-medium">Tasks</span>
                <span className="rounded-md bg-background-secondary-default px-1.5 py-0.5 font-mono text-caption-2-medium text-text-tertiary tabular-nums">
                  {taskCount}
                </span>
              </>
            )}
          </button>

          {started && (
            <button
              type="button"
              onClick={() => onSelect("graph")}
              aria-current={selectedKey === "graph" ? "step" : undefined}
              title={collapsed ? "Graph" : undefined}
              className={cx(
                "flex min-h-9 w-full cursor-pointer items-center rounded-xl border text-start transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                collapsed ? "justify-center p-2" : "gap-2.5 px-2.5 py-2",
                selectedKey === "graph"
                  ? "border-separator-border bg-background-primary-default text-text-primary shadow-2xs"
                  : "border-transparent text-text-secondary hover:bg-background-secondary-hover hover:text-text-primary",
              )}
            >
              <RiFlowChart aria-hidden className="size-4 shrink-0" />
              {!collapsed && <span className="truncate text-body-2-medium">Graph</span>}
            </button>
          )}
        </div>
      </div>
    </nav>
  );
}

function RunSurface({
  workspaceId,
  itemId,
  runId,
  workItem,
  appliedWorkflow,
  appliedWorkflowDef,
  existingTags = [],
  change,
  actors,
  initialView = "stage",
  initialTaskId = null,
  onRunStarted,
  onWorkItemUpdated,
  onPrev,
  onNext,
  prevLabel,
  nextLabel,
  positionLabel,
  onClose,
}: {
  workspaceId: string;
  itemId: string;
  runId: string | null;
  workItem?: IcmWorkItem;
  appliedWorkflow?: WorkflowRefInfo | null;
  appliedWorkflowDef?: WorkflowDef | null;
  existingTags?: string[];
  change: number;
  actors: ActorProfile[];
  initialView?: "stage" | "graph" | "tasks";
  initialTaskId?: string | null;
  onRunStarted?: (runId: string) => void;
  onWorkItemUpdated?: () => void;
  onPrev?: () => void;
  onNext?: () => void;
  prevLabel?: string;
  nextLabel?: string;
  positionLabel?: string;
  onClose: () => void;
}) {
  const [snapshot, setSnapshot] = useState<{ run: RunDetailDto; tasks: ManagedTask[] } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [starting, setStarting] = useState(false);
  const [localTags, setLocalTags] = useState<string[] | null>(null);
  const [tabKey, setTabKey] = useState<string>("overview");
  const [tabInitialized, setTabInitialized] = useState(false);
  const [agentOpen, setAgentOpen] = useState(false);
  const [railCollapsed, setRailCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem("engineer.icm.stageRailCollapsed") === "1";
    } catch {
      return false;
    }
  });
  const toggleRail = useCallback(() => {
    setRailCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("engineer.icm.stageRailCollapsed", next ? "1" : "0");
      } catch {
        // Ignore storage quota / privacy mode errors.
      }
      return next;
    });
  }, []);
  const [sessionView, setSessionView] = useState<"chat" | "history">("chat");
  const [sessionFilter, setSessionFilter] = useState<"stage" | "active" | "all">("stage");
  const [sessions, setSessions] = useState<icmApi.RunSessionSummary[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [selectedSession, setSelectedSession] = useState<{ id: string; nodeId: string; attempt: number } | null>(null);
  const [selectedTaskSessionId, setSelectedTaskSessionId] = useState<string | null>(null);
  const [selectedTaskDiffId, setSelectedTaskDiffId] = useState<string | null>(null);
  const [rewindPrompt, setRewindPrompt] = useState<{ text: string; label: string; nodeId: string } | null>(null);
  const [graphNodeId, setGraphNodeId] = useState<string | null>(null);
  const [highlightTaskId, setHighlightTaskId] = useState<string | null>(initialTaskId);
  const [reconciliation, setReconciliation] = useState<ReconciliationItem | null>(null);
  const [note, setNote] = useState("");
  const generation = useRef(0);
  const actor = useActor(workspaceId);
  const run = snapshot?.run;
  const executions = useMemo(() => run ? latestExecutions(run) : new Map<string, NodeExecution>(), [run]);
  const displayWorkflow = run?.workflow ?? appliedWorkflowDef ?? null;
  const stageNodes = useMemo(() => displayWorkflow ? orderedWorkNodes(displayWorkflow) : [], [displayWorkflow]);

  const refresh = useCallback(async () => {
    if (!runId) {
      setSnapshot(null);
      setError(null);
      return;
    }
    const request = ++generation.current;
    const query = { work_item_id: itemId };
    try {
      const [loadedRun, tasks] = await Promise.all([
        icmApi.getRun(workspaceId, runId, query),
        icmApi.listTasks(workspaceId, runId, query),
      ]);
      if (request === generation.current) {
        setSnapshot({ run: loadedRun, tasks });
        setError(null);
      }
    } catch (err) {
      if (request === generation.current) {
        setError(err);
        throw err;
      }
    }
  }, [workspaceId, itemId, runId]);

  useEffect(() => {
    void refresh().catch(() => {});
  }, [refresh, change]);
  useEffect(() => () => { generation.current++; }, []);

  // Land on the active stage tab (or Tasks when clicking a task card), matching legacy Board behavior.
  useEffect(() => {
    if (!run || tabInitialized) return;
    if (initialView === "tasks") {
      setTabKey("tasks");
      setHighlightTaskId(initialTaskId);
    } else if (initialView === "graph") {
      setTabKey("graph");
    } else {
      const active = stageNodes.find((n) => {
        const st = executions.get(n.id)?.status;
        return st === "awaiting_approval" || st === "waiting_human" || st === "failed" || st === "blocked" || st === "running" || st === "ready";
      });
      setTabKey(active ? `node:${active.id}` : "overview");
    }
    setTabInitialized(true);
  }, [run, tabInitialized, initialView, initialTaskId, stageNodes, executions]);

  async function handleUpdateTags(nextTags: string[]) {
    setLocalTags(nextTags);
    try {
      const updated = await icmApi.updateWorkItemTags(workspaceId, itemId, nextTags);
      setLocalTags(updated.tags);
      setSnapshot((prev) => prev ? { ...prev, run: { ...prev.run, work_item: updated } } : prev);
      onWorkItemUpdated?.();
    } catch (err) {
      setLocalTags(null);
      setError(err);
    }
  }

  async function startBoundRun() {
    if (!appliedWorkflow) {
      setError(new Error("Assign a workflow to this workspace before starting this work item."));
      return;
    }
    setStarting(true);
    setError(null);
    try {
      const created = await icmApi.createRun(workspaceId, itemId, {
        workflow_id: appliedWorkflow.id,
        workflow_scope: appliedWorkflow.scope,
        workflow_version: appliedWorkflow.latest_version,
      });
      setTabInitialized(false);
      onRunStarted?.(created.id);
    } catch (err) {
      setError(err);
    } finally {
      setStarting(false);
    }
  }

  const action = useRunAction(refresh);
  const unresolved = run?.reconciliation_items.filter((item) => !item.resolved) ?? [];

  const activeStageNode = useMemo(() => {
    if (!stageNodes.length) return null;
    if (tabKey.startsWith("node:")) {
      const id = tabKey.slice(5);
      return stageNodes.find((n) => n.id === id) ?? null;
    }
    return stageNodes.find((n) => {
      const st = executions.get(n.id)?.status;
      return st === "awaiting_approval" || st === "waiting_human" || st === "running" || st === "ready";
    }) ?? stageNodes[0] ?? null;
  }, [stageNodes, tabKey, executions]);

  const loadSessions = useCallback(async () => {
    if (!runId) {
      setSessions([]);
      return;
    }
    setSessionsLoading(true);
    try {
      const list = await icmApi.listRunSessions(workspaceId, runId, { work_item_id: itemId });
      setSessions(list);
    } catch {
      // Keep previous list on transient error.
    } finally {
      setSessionsLoading(false);
    }
  }, [workspaceId, runId, itemId]);

  useEffect(() => {
    if (!agentOpen || !runId) return;
    void loadSessions();
  }, [agentOpen, runId, change, loadSessions]);

  const activeStageExec = activeStageNode ? executions.get(activeStageNode.id) : undefined;
  const isResumableStatus = (st?: string) =>
    st === "running" || st === "waiting_human" || st === "awaiting_approval" || st === "completed" || st === "failed";
  const activeCanShowSessions = Boolean(activeStageNode && activeStageNode.participant.kind !== "system");
  const selectedTask = useMemo(
    () => (selectedTaskSessionId && snapshot ? snapshot.tasks.find((t) => t.meta.id === selectedTaskSessionId) ?? null : null),
    [selectedTaskSessionId, snapshot],
  );
  const selectedTaskRec = selectedTaskSessionId && run ? run.execution_state.tasks[selectedTaskSessionId] : undefined;
  const selectedTaskIsLive = Boolean(selectedTask && (selectedTask.meta.status === "in_progress" || selectedTaskRec?.status === "running"));
  const selectedDiffTask = useMemo(
    () => (selectedTaskDiffId && snapshot ? snapshot.tasks.find((t) => t.meta.id === selectedTaskDiffId) ?? null : null),
    [selectedTaskDiffId, snapshot],
  );
  const selectedDiffOwner = selectedDiffTask && run ? taskOwner(run.workflow, selectedDiffTask) : undefined;
  const selectedDiffExec = selectedDiffOwner ? executions.get(selectedDiffOwner.id) : undefined;
  const chatTargetNode = useMemo(() => {
    if (!run) return activeStageNode;
    if (selectedSession) {
      return run.workflow.nodes.find((n) => n.id === selectedSession.nodeId) ?? activeStageNode;
    }
    return activeStageNode;
  }, [run, selectedSession, activeStageNode]);
  const chatTargetExec = chatTargetNode ? executions.get(chatTargetNode.id) : undefined;
  const sessionPaneVisible = Boolean(agentOpen && (selectedDiffTask || selectedTask || (chatTargetNode && chatTargetExec)));
  const chatTargetAttempt = selectedSession?.attempt ?? chatTargetExec?.attempt ?? 1;
  const chatTargetSessionId = selectedSession?.id ?? (run && chatTargetNode ? `${run.id}:${chatTargetNode.id}:attempt-${chatTargetAttempt}` : "");
  const chatTargetHumanOnly = chatTargetNode?.participant.kind === "human";
  const chatTargetShielded = Boolean(
    chatTargetExec && ["awaiting_approval", "completed", "failed", "cancelled", "superseded"].includes(chatTargetExec.status),
  );
  const activeCanChat = Boolean(
    chatTargetNode
    && chatTargetNode.participant.kind !== "system"
    && (selectedSession !== null || isResumableStatus(chatTargetExec?.status)),
  );
  const filteredSessions = useMemo(() => {
    if (sessionFilter === "active") return sessions.filter((s) => s.is_active);
    if (sessionFilter === "stage" && activeStageNode) {
      return sessions.filter((s) => s.node_id === activeStageNode.id);
    }
    return sessions;
  }, [sessions, sessionFilter, activeStageNode]);

  const selectedStageNode = tabKey.startsWith("node:")
    ? stageNodes.find((n) => n.id === tabKey.slice(5)) ?? null
    : null;
  const selectedStageExec = selectedStageNode ? executions.get(selectedStageNode.id) : undefined;
  const graphNode = graphNodeId ? run?.workflow.nodes.find((n) => n.id === graphNodeId) : undefined;
  const graphNodeExec = graphNodeId ? executions.get(graphNodeId) : undefined;

  const badge = run && snapshot ? workItemStatusBadge({
    work_item: run.work_item,
    run,
    workflow: run.workflow,
    execution_state: run.execution_state,
    tasks: snapshot.tasks,
  }) : null;
  const currentWorkNode = run ? getPrimaryActiveNode({
    work_item: run.work_item,
    run,
    workflow: run.workflow,
    execution_state: run.execution_state,
    tasks: snapshot?.tasks ?? [],
  }, run.workflow) : null;

  return (
    <Modal
      isOpen
      size="full"
      onOpenChange={(open) => { if (!open && !action.busy) onClose(); }}
      aria-label={run ? `${run.work_item.id} ${run.work_item.title}` : "Work item workspace"}
      overlayClassName="p-2 sm:p-4"
      modalClassName="h-[96vh] max-w-[min(1760px,98vw)]"
      className="h-full gap-0 p-0"
    >
      <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background-primary-default">
        {/* Legacy-style calm breadcrumb header */}
        <header className="flex shrink-0 items-start justify-between gap-2 border-b border-separator-border bg-background-primary-default px-3 py-2.5 sm:px-5">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
            {(onPrev || onNext) && (
              <div className="flex shrink-0 items-center gap-1.5" aria-label={positionLabel ? `Work item ${positionLabel}` : "Navigate work items"}>
                <ButtonGroup size="small">
                  <ButtonGroupItem
                    size="small"
                    iconOnly
                    leadingIcon={RiArrowLeftSLine}
                    disabled={!onPrev}
                    aria-label={prevLabel ? `Previous work item: ${prevLabel}` : "Previous work item"}
                    title={prevLabel ? `Previous: ${prevLabel}` : "No previous work item"}
                    onClick={() => onPrev?.()}
                  />
                  <ButtonGroupItem
                    size="small"
                    iconOnly
                    leadingIcon={RiArrowRightSLine}
                    disabled={!onNext}
                    aria-label={nextLabel ? `Next work item: ${nextLabel}` : "Next work item"}
                    title={nextLabel ? `Next: ${nextLabel}` : "No next work item"}
                    onClick={() => onNext?.()}
                  />
                </ButtonGroup>
              </div>
            )}
            <span className="shrink-0 font-mono text-body-medium text-text-secondary">
              {itemId}
            </span>
            <span aria-hidden className="text-text-tertiary">/</span>
            <h2 className="truncate text-title-3-semibold text-text-primary">
              {run?.work_item.title ?? workItem?.title ?? "Loading work item…"}
            </h2>
            {badge ? (
              <Chip variant="caption" color={badge.color}>{badge.label}</Chip>
            ) : !runId ? (
              <Chip variant="caption" color="neutral">Not started</Chip>
            ) : null}
            <div className="basis-full pt-1">
              <TagInput
                tags={localTags ?? run?.work_item.tags ?? workItem?.tags ?? []}
                onChange={(next) => void handleUpdateTags(next)}
                suggestions={existingTags}
                placeholder="Add tag…"
                compact
                className="max-w-md"
              />
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {run && (activeCanShowSessions || Boolean(selectedTask) || Boolean(selectedDiffTask)) && (
              <Button
                variant={agentOpen && !selectedDiffTask ? "primary" : "secondary"}
                size="small"
                leadingIcon={RiTerminalBoxLine}
                onClick={() => {
                  if (selectedDiffTask) {
                    setSelectedTaskSessionId(selectedDiffTask.meta.id);
                    setSelectedTaskDiffId(null);
                    setSessionView("chat");
                    setAgentOpen(true);
                  } else {
                    setAgentOpen((open) => !open);
                  }
                }}
              >
                {agentOpen && !selectedDiffTask ? "Hide sessions" : "Sessions"}
              </Button>
            )}
            <CloseButton size="md" aria-label="Close work item" onClick={onClose} />
          </div>
        </header>

        {!runId ? (
          <div className="flex min-h-0 flex-1 flex-col bg-background-primary-default">
            <div className="flex min-h-0 flex-1">
              <StageTimelineRail
                stageNodes={stageNodes}
                executions={executions}
                selectedKey="overview"
                taskCount={0}
                started={false}
                collapsed={railCollapsed}
                onToggleCollapse={toggleRail}
                onSelect={() => {}}
              />
              <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-6">
                <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
                  {Boolean(error) && <ActionError error={error} busy={starting} refresh={() => void startBoundRun()} />}
                  <div className="flex flex-wrap items-center gap-2 text-caption-1-regular text-text-secondary">
                    <span className="rounded-md bg-background-secondary-default px-2 py-0.5 font-mono text-caption-2-medium text-text-secondary">
                      {workspaceId}
                    </span>
                    {appliedWorkflow && <span>{appliedWorkflow.name}</span>}
                  </div>

                  <section className="flex flex-col gap-2">
                    <h3 className="text-headline-semibold text-text-primary">Objective</h3>
                    <p className="whitespace-pre-wrap text-body-regular text-text-secondary">
                      {workItem?.objective || "No objective provided."}
                    </p>
                  </section>

                  {stageNodes.length > 0 && (
                    <section className="flex flex-col gap-2.5">
                      <h3 className="text-headline-semibold text-text-primary">Workflow steps</h3>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        {stageNodes.map((node) => (
                          <div
                            key={node.id}
                            className="flex flex-col gap-1.5 rounded-xl border border-separator-border bg-background-primary-default p-3 opacity-75"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-body-2-semibold text-text-primary">{node.name}</span>
                              <Chip variant="caption" color="neutral">Pending</Chip>
                            </div>
                            <span className="text-caption-2-regular text-text-tertiary">
                              {node.board_group || "Unassigned"} · {readable(node.profile)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}
                </div>
              </div>
            </div>
            <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-separator-border bg-background-primary-default px-5 py-3">
              <span className="text-caption-1-regular text-text-secondary">
                {appliedWorkflow
                  ? `Bound to ${appliedWorkflow.name}`
                  : "Assign a workflow to this workspace to start."}
              </span>
              <Button size="small" disabled={starting || !appliedWorkflow} onClick={() => void startBoundRun()}>
                {starting ? "Starting…" : "Start work item"}
              </Button>
            </footer>
          </div>
        ) : !snapshot || !run ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6">
            <ActionError error={action.error ?? error} busy={action.busy} refresh={() => void action.reload()} />
            {error ? (
              <Button size="small" variant="secondary" onClick={() => void action.reload()}>Reload work item</Button>
            ) : (
              <Spinner size="md" aria-label="Loading work item" />
            )}
          </div>
        ) : (
          <>
            <ActionError error={action.error ?? error} busy={action.busy} refresh={() => void action.reload()} />
            {unresolved.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-separator-border bg-status-yellow-background px-4 py-2.5 text-body-2-regular text-status-yellow-text sm:px-5">
                <span className="font-medium">
                  Run reconciliation required ({unresolved.length})
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {unresolved.slice(0, 2).map((item) => (
                    <Button key={item.id} variant="secondary" size="xs" disabled={action.busy} onClick={() => { setNote(""); setReconciliation(item); }}>
                      Resolve: {item.description.slice(0, 32)}
                    </Button>
                  ))}
                </div>
              </div>
            )}

            <div className="flex min-h-0 flex-1 bg-background-primary-default">
              {/* Compact collapsible vertical timeline rail */}
              <StageTimelineRail
                stageNodes={stageNodes}
                executions={executions}
                selectedKey={tabKey}
                taskCount={snapshot.tasks.length}
                started
                collapsed={railCollapsed}
                onToggleCollapse={toggleRail}
                onSelect={(nextKey) => {
                  if (nextKey.startsWith("node:")) {
                    setSelectedTaskSessionId(null);
                    setSelectedTaskDiffId(null);
                  }
                  setTabKey(nextKey);
                }}
              />

              <div className={cx("grid min-h-0 min-w-0 flex-1 grid-cols-1", sessionPaneVisible && "lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]")}>
                <div className={cx("flex min-h-0 min-w-0 flex-col bg-background-primary-default", sessionPaneVisible && "lg:border-e lg:border-separator-border")}>

                {/* Overview view */}
                {tabKey === "overview" && (
                <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-6">
                  <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
                    <div className="flex flex-wrap items-center gap-2 text-caption-1-regular text-text-secondary">
                      <span className="rounded-md bg-background-secondary-default px-2 py-0.5 font-mono text-caption-2-medium text-text-secondary">
                        {workspaceId}
                      </span>
                      <span>{run.workflow.name}</span>
                    </div>

                    <section className="flex flex-col gap-2">
                      <h3 className="text-headline-semibold text-text-primary">Objective</h3>
                      <p className="whitespace-pre-wrap text-body-regular text-text-secondary">
                        {run.work_item.objective || "No objective provided."}
                      </p>
                    </section>

                    <section className="flex flex-col gap-2.5">
                      <h3 className="text-headline-semibold text-text-primary">Workflow progress</h3>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        {stageNodes.map((node) => {
                          const exec = executions.get(node.id);
                          const status = exec?.status ?? "pending";
                          const clickable = status !== "pending";
                          return (
                            <button
                              key={node.id}
                              type="button"
                              disabled={!clickable}
                              onClick={() => setTabKey(`node:${node.id}`)}
                              className={cx(
                                "flex flex-col gap-1.5 rounded-xl border border-separator-border bg-background-primary-default p-3 text-start transition-colors duration-150",
                                clickable ? "cursor-pointer hover:border-border-button-hover hover:bg-background-secondary-default/40" : "cursor-not-allowed opacity-60",
                              )}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="truncate text-body-2-semibold text-text-primary">{node.name}</span>
                                <NodeStatus execution={exec} />
                              </div>
                              <span className="text-caption-2-regular text-text-tertiary">
                                {node.board_group || "Unassigned"} · {readable(node.profile)}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </section>

                    <div className="flex flex-wrap gap-2">
                      {currentWorkNode && (currentWorkNode.kind.type === "task" || currentWorkNode.kind.type === "approval") && (
                        <Button size="small" onClick={() => setTabKey(`node:${currentWorkNode.id}`)}>
                          Open {currentWorkNode.name}
                        </Button>
                      )}
                      {snapshot.tasks.length > 0 && (
                        <Button size="small" variant="secondary" onClick={() => setTabKey("tasks")}>
                          View tasks ({snapshot.tasks.length})
                        </Button>
                      )}
                      <Button size="small" variant="secondary" onClick={() => setTabKey("graph")}>
                        View workflow graph
                      </Button>
                    </div>
                  </div>
                </div>
                )}

                {/* Dynamic per-stage view */}
                {selectedStageNode && selectedStageExec && (
                  <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                    <StageWorkView
                      key={`${run.id}:${selectedStageNode.id}:${selectedStageExec.attempt}`}
                      workspaceId={workspaceId}
                      run={run}
                      node={selectedStageNode}
                      execution={selectedStageExec}
                      actors={actors}
                      refresh={refresh}
                      onOpenAgent={() => {
                        setSelectedTaskDiffId(null);
                        setSelectedTaskSessionId(null);
                        setSelectedSession(null);
                        setSessionView("chat");
                        setAgentOpen(true);
                      }}
                      onRequestRewindPrompt={(activeDownstream, targetNode, customPrompt) => {
                        const downExec = executions.get(activeDownstream.id);
                        setSelectedTaskDiffId(null);
                        setSelectedTaskSessionId(null);
                        setTabKey(`node:${activeDownstream.id}`);
                        setSelectedSession(downExec ? {
                          id: `${run.id}:${activeDownstream.id}:attempt-${downExec.attempt}`,
                          nodeId: activeDownstream.id,
                          attempt: downExec.attempt,
                        } : null);
                        setRewindPrompt({
                          nodeId: activeDownstream.id,
                          label: customPrompt?.label ?? `Ask ${activeDownstream.name} to rewind back to ${targetNode.name}`,
                          text: customPrompt?.text ?? `We need to update "${targetNode.name}" (node \`${targetNode.id}\`), which has already completed and passed to this stage. Please review the impact on current work and propose a rewind back to \`${targetNode.id}\` using \`icm_request_revision\` (or tell me if you need more detail on what should change first).`,
                        });
                        setSessionView("chat");
                        setAgentOpen(true);
                      }}
                    />
                  </div>
                )}

                {/* Managed Tasks view */}
                {tabKey === "tasks" && (
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  <ManagedTaskPanel
                    workspaceId={workspaceId}
                    run={run}
                    tasks={snapshot.tasks}
                    executions={executions}
                    actors={actors}
                    refresh={refresh}
                    highlightTaskId={highlightTaskId}
                    onOpenTaskSession={(taskId) => {
                      setSelectedTaskDiffId(null);
                      setSelectedTaskSessionId(taskId);
                      setSelectedSession(null);
                      setSessionView("chat");
                      setAgentOpen(true);
                      void loadSessions();
                    }}
                    onOpenTaskDiff={(taskId) => {
                      setSelectedTaskSessionId(null);
                      setSelectedSession(null);
                      setSelectedTaskDiffId(taskId);
                      setAgentOpen(true);
                    }}
                  />
                </div>
                )}

                {/* Runtime Graph view */}
                {tabKey === "graph" && (
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  <RunGraphCanvas
                    run={run}
                    executions={executions}
                    selectedId={graphNodeId}
                    onSelect={(clickedId) => {
                      const target = run.workflow.nodes.find((n) => n.id === clickedId);
                      if (target && (target.kind.type === "task" || target.kind.type === "approval") && executions.get(clickedId)?.status !== "pending") {
                        setTabKey(`node:${clickedId}`);
                      } else {
                        setGraphNodeId(clickedId);
                      }
                    }}
                  />
                </div>
                )}
                </div>

              {/* Split Right Panel (alternates between Task Diff and Sessions — zero nested modals) */}
              {sessionPaneVisible && (
                <aside aria-label={selectedDiffTask ? "Task diff" : "Sessions"} className="flex min-h-0 flex-col bg-background-primary-default">
                  {selectedDiffTask ? (
                    <>
                      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-separator-border bg-background-secondary-default px-4 py-2.5">
                        <div className="min-w-0">
                          <p className="truncate text-body-2-semibold text-text-primary">
                            Task Diff · {selectedDiffTask.meta.title}
                          </p>
                          <p className="text-caption-2-regular text-text-tertiary">
                            {selectedDiffTask.meta.id} · {readable(selectedDiffTask.meta.status)}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            size="xs"
                            variant="secondary"
                            onClick={() => {
                              setSelectedTaskSessionId(selectedDiffTask.meta.id);
                              setSelectedTaskDiffId(null);
                              setSessionView("chat");
                              void loadSessions();
                            }}
                          >
                            {selectedDiffTask.meta.status === "in_progress" ? "Active Session" : "Session"}
                          </Button>
                          <CloseButton
                            size="xs"
                            aria-label="Close diff panel"
                            onClick={() => {
                              setSelectedTaskDiffId(null);
                              setAgentOpen(false);
                            }}
                          />
                        </div>
                      </div>
                      <TaskDiffPanel
                        key={selectedDiffTask.meta.id}
                        workspaceId={workspaceId}
                        run={run}
                        task={selectedDiffTask}
                        execution={selectedDiffExec}
                        actors={actors}
                        refresh={refresh}
                        onClose={() => {
                          setSelectedTaskDiffId(null);
                          setAgentOpen(false);
                        }}
                      />
                    </>
                  ) : (
                    <>
                  <div className="flex shrink-0 items-center justify-between gap-2 border-b border-separator-border bg-background-secondary-default px-4 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate text-body-2-semibold text-text-primary">
                        {sessionView === "history"
                          ? "Session history"
                          : selectedTask
                            ? `${selectedTaskIsLive ? "Active Session" : "Task Session"} · ${selectedTask.meta.title}`
                            : chatTargetHumanOnly
                              ? `Q&A · ${chatTargetNode?.name ?? ""}`
                              : `Session · ${chatTargetNode?.name ?? ""}`}
                      </p>
                      <p className="text-caption-2-regular text-text-tertiary">
                        {sessionView === "history"
                          ? `${filteredSessions.length} session${filteredSessions.length === 1 ? "" : "s"}`
                          : selectedTask
                            ? `${selectedTask.meta.id} · ${readable(selectedTask.meta.status)}${selectedTaskRec ? ` · Attempt ${selectedTaskRec.task_exec_attempt}` : ""}`
                            : `Attempt ${chatTargetAttempt} · ${chatTargetExec ? readable(chatTargetExec.status) : ""}`}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {selectedTask && selectedTaskRec?.branch && sessionView === "chat" && (
                        <Button
                          size="xs"
                          variant="secondary"
                          onClick={() => {
                            setSelectedTaskDiffId(selectedTask.meta.id);
                            setSelectedTaskSessionId(null);
                          }}
                        >
                          View Diff
                        </Button>
                      )}
                      <Button
                        size="xs"
                        variant={sessionView === "history" ? "primary" : "secondary"}
                        onClick={() => {
                          setSessionView((v) => v === "history" ? "chat" : "history");
                          void loadSessions();
                        }}
                      >
                        {sessionView === "history" ? "Back to chat" : `History (${sessions.length})`}
                      </Button>
                      <CloseButton size="xs" aria-label="Close sessions panel" onClick={() => setAgentOpen(false)} />
                    </div>
                  </div>

                  {sessionView === "history" ? (
                    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1">
                          {(["stage", "active", "all"] as const).map((filter) => (
                            <button
                              key={filter}
                              type="button"
                              onClick={() => setSessionFilter(filter)}
                              className={cx(
                                "cursor-pointer rounded-md px-2.5 py-1 text-caption-1-medium transition-colors",
                                sessionFilter === filter
                                  ? "bg-text-primary text-background-primary-default"
                                  : "bg-background-secondary-default text-text-secondary hover:text-text-primary",
                              )}
                            >
                              {filter === "stage" ? "This stage" : filter === "active" ? "Active" : "All"}
                            </button>
                          ))}
                        </div>
                        {activeStageNode && activeStageExec && isResumableStatus(activeStageExec.status) && (
                          <Button
                            size="xs"
                            variant="secondary"
                            onClick={() => {
                              setSelectedSession(null);
                              setSessionView("chat");
                            }}
                          >
                            {activeStageNode.participant.kind === "human" ? "Open Q&A" : "Current session"}
                          </Button>
                        )}
                      </div>

                      {sessionsLoading ? (
                        <div className="grid place-items-center py-8">
                          <Spinner size="sm" aria-label="Loading sessions" />
                        </div>
                      ) : filteredSessions.length === 0 ? (
                        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-separator-border-strong px-4 py-8 text-center">
                          <p className="text-body-2-medium text-text-primary">No sessions recorded yet</p>
                          <p className="max-w-xs text-caption-1-regular text-text-secondary">
                            {sessionFilter === "stage"
                              ? "No agent or Q&A sessions have been started for this stage yet."
                              : sessionFilter === "active"
                                ? "No sessions are currently running."
                                : "Start a session on any stage to view and resume transcripts here."}
                          </p>
                        </div>
                      ) : (
                        <ul className="flex flex-col gap-1.5">
                          {filteredSessions.map((sess) => {
                            const stageDef = sess.node_id ? run.workflow.nodes.find((n) => n.id === sess.node_id) : undefined;
                            const isSelected = sess.task_id
                              ? selectedTaskSessionId === sess.task_id
                              : !selectedTaskSessionId && chatTargetSessionId === sess.id;
                            return (
                              <li key={sess.id}>
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (sess.task_id) {
                                      setSelectedTaskSessionId(sess.task_id);
                                      setSelectedSession(null);
                                      setTabKey("tasks");
                                      setHighlightTaskId(sess.task_id);
                                      setSessionView("chat");
                                      return;
                                    }
                                    if (!sess.node_id) return;
                                    setSelectedTaskSessionId(null);
                                    setSelectedSession({
                                      id: sess.id,
                                      nodeId: sess.node_id,
                                      attempt: sess.attempt ?? executions.get(sess.node_id)?.attempt ?? 1,
                                    });
                                    setTabKey(`node:${sess.node_id}`);
                                    setSessionView("chat");
                                  }}
                                  className={cx(
                                    "flex w-full cursor-pointer flex-col gap-1 rounded-xl border p-3 text-start transition-colors hover:border-border-button-hover",
                                    isSelected
                                      ? "border-text-primary bg-background-secondary-default/70"
                                      : "border-separator-border bg-background-primary-default",
                                  )}
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="truncate text-body-2-semibold text-text-primary">
                                      {sess.title || stageDef?.name || sess.node_id || sess.id}
                                    </span>
                                    <Chip variant="caption" color={sess.is_active ? "lime" : "neutral"} className="shrink-0">
                                      {sess.is_active ? "Live" : readable(sess.status)}
                                    </Chip>
                                  </div>
                                  <div className="flex flex-wrap items-center gap-1.5 text-caption-2-regular text-text-tertiary">
                                    <span>{stageDef?.name ?? sess.node_id ?? "Run"}</span>
                                    {sess.attempt != null && <span>· Attempt {sess.attempt}</span>}
                                    {sess.task_id && <span>· Task {sess.task_id}</span>}
                                    <span>· {sess.runner}</span>
                                  </div>
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  ) : (
                    <div className="flex min-h-0 flex-1 flex-col">
                      {selectedTask ? (
                        <IcmLiveChatPanel
                          key={`${run.id}:task:${selectedTask.meta.id}:${selectedTaskRec?.task_exec_attempt ?? 0}`}
                          workspace={workspaceId}
                          itemId={run.work_item_id}
                          sessionId={selectedTask.meta.id}
                          wsUrl={icmApi.taskChatWsUrl(workspaceId, run.id, selectedTask.meta.id, run.work_item_id)}
                          readOnly={!selectedTaskIsLive}
                          notice={!selectedTaskIsLive ? (
                            <div className="border-b border-separator-border bg-background-secondary-default px-3 py-2 text-caption-1-regular text-text-secondary">
                              <p>
                                <span className="font-medium text-text-primary">Read-only task transcript:</span>{" "}
                                Showing the recorded execution session for <span className="font-mono">{selectedTask.meta.id}</span>.
                              </p>
                            </div>
                          ) : undefined}
                          onTurnFinished={() => {
                            void action.reload();
                            void loadSessions();
                          }}
                        />
                      ) : activeCanChat && chatTargetNode && chatTargetExec ? (
                        <IcmLiveChatPanel
                          key={`${run.id}:${chatTargetSessionId}`}
                          workspace={workspaceId}
                          itemId={run.work_item_id}
                          sessionId={chatTargetSessionId}
                          wsUrl={icmApi.nodeChatWsUrl(workspaceId, run.id, chatTargetNode.id, {
                            work_item_id: run.work_item_id,
                            attempt: chatTargetAttempt,
                            session_id: selectedSession?.id,
                          })}
                          notice={chatTargetHumanOnly ? (
                            <div className="border-b border-separator-border bg-background-secondary-default px-3 py-2 text-caption-1-regular text-text-secondary">
                              <p>
                                <span className="font-medium text-text-primary">Q&amp;A only:</span>{" "}
                                This stage is owned by a human. The agent cannot edit artifacts — ask questions or draft ideas here.
                              </p>
                            </div>
                          ) : undefined}
                          pendingPrompt={rewindPrompt && rewindPrompt.nodeId === chatTargetNode.id ? {
                            text: rewindPrompt.text,
                            label: rewindPrompt.label,
                            onDismiss: () => setRewindPrompt(null),
                          } : null}
                          suggestions={chatTargetShielded ? [] : [
                            { label: `Start ${chatTargetNode.name}`, prompt: chatTargetHumanOnly
                              ? `Help me work through "${chatTargetNode.name}" using the mounted context. Ask clarifying questions and suggest points I can write into the artifact.`
                              : `Inspect the mounted context and begin work on "${chatTargetNode.name}". Produce the required output artifacts and let me know when ready.` },
                          ]}
                          onTurnFinished={() => {
                            void action.reload();
                            void loadSessions();
                          }}
                        />
                      ) : chatTargetNode && chatTargetExec ? (
                        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
                          <p className="max-w-xs text-body-2-regular text-text-secondary">
                            {chatTargetExec.status === "ready" || chatTargetExec.status === "blocked"
                              ? chatTargetHumanOnly
                                ? `Start "${chatTargetNode.name}" to open a read-only Q&A session bounded to this stage's context.`
                                : `Start "${chatTargetNode.name}" to open a live, context-bounded agent session.`
                              : `No active session for "${chatTargetNode.name}" yet. Check History to view past sessions.`}
                          </p>
                          {(chatTargetExec.status === "ready" || chatTargetExec.status === "blocked") && (
                            <Button
                              size="small"
                              disabled={action.busy}
                              onClick={() => void action.perform(() => icmApi.startNode(
                                workspaceId,
                                run.id,
                                chatTargetNode.id,
                                { expected_attempt: chatTargetExec.attempt },
                                { work_item_id: run.work_item_id, attempt: chatTargetExec.attempt },
                              ))}
                            >
                              Start {chatTargetNode.name}
                            </Button>
                          )}
                        </div>
                      ) : null}
                    </div>
                  )}
                    </>
                  )}
                </aside>
              )}
              </div>
            </div>

            {graphNode && graphNodeExec && (
              <NodeDetailDrawer
                key={graphNode.id}
                workspaceId={workspaceId}
                run={run}
                node={graphNode}
                execution={graphNodeExec}
                actors={actors}
                refresh={refresh}
                onClose={() => setGraphNodeId(null)}
              />
            )}

            {reconciliation && (
              <Modal isOpen onOpenChange={(open) => { if (!open && !action.busy) setReconciliation(null); }}>
                <ModalHeader title="Resolve Reconciliation" description={reconciliation.description} />
                <ModalBody className="flex flex-col gap-3">
                  <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
                  <ActorFields actors={actors} actor={actor} disabled={action.busy} />
                  <Textarea label="Resolution note" size="small" rows={3} value={note} onChange={setNote} isDisabled={action.busy} />
                </ModalBody>
                <ModalFooter>
                  <Button variant="secondary" disabled={action.busy} onClick={() => setReconciliation(null)}>Cancel</Button>
                  <Button
                    disabled={action.busy || !actor.actorId.trim()}
                    onClick={async () => {
                      const ok = await action.perform(() => icmApi.resolveReconciliation(
                        workspaceId,
                        run.id,
                        reconciliation.id,
                        { actor_id: actor.actorId.trim(), note: note.trim() },
                        { work_item_id: itemId },
                      ));
                      if (ok) setReconciliation(null);
                    }}
                  >
                    Resolve
                  </Button>
                </ModalFooter>
              </Modal>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

function WorkflowAssignmentsModal({
  assignments,
  onUpdated,
  onOpenDesigner,
  onClose,
}: {
  assignments: WorkflowAssignmentsResponse;
  onUpdated: (next: WorkflowAssignmentsResponse) => void;
  onOpenDesigner?: () => void;
  onClose: () => void;
}) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [blockers, setBlockers] = useState<BlockingRunItem[]>([]);
  const [pendingGlobal, setPendingGlobal] = useState<string | null>(null);
  const [workspaceOptions, setWorkspaceOptions] = useState<Record<string, WorkflowSummary[]>>({});

  useEffect(() => {
    let active = true;
    Promise.all(
      assignments.workspaces.map(async (ws) => {
        try {
          const list = await icmApi.listWorkflows(ws.workspace_id);
          return [ws.workspace_id, list.filter((w) => w.versions.length > 0)] as const;
        } catch {
          return [ws.workspace_id, []] as const;
        }
      }),
    ).then((entries) => {
      if (!active) return;
      setWorkspaceOptions(Object.fromEntries(entries));
    });
    return () => { active = false; };
  }, [assignments.workspaces]);

  async function applyGlobal(nextKey: string) {
    setBusyKey("global");
    setError("");
    setBlockers([]);
    try {
      const binding = parseWorkflowKey(nextKey);
      const next = await icmApi.setGlobalWorkflow(binding);
      onUpdated(next);
      setPendingGlobal(null);
    } catch (err) {
      if (isIcmApiError(err) && err.blockingItems?.length) {
        setError(err.message);
        setBlockers(err.blockingItems);
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
      setPendingGlobal(null);
    } finally {
      setBusyKey(null);
    }
  }

  async function applyWorkspace(workspaceId: string, nextKey: string) {
    setBusyKey(workspaceId);
    setError("");
    setBlockers([]);
    try {
      const binding = nextKey === "__global__" ? null : parseWorkflowKey(nextKey);
      const next = await icmApi.setWorkspaceWorkflow(workspaceId, binding);
      onUpdated(next);
    } catch (err) {
      if (isIcmApiError(err) && err.blockingItems?.length) {
        setError(err.message);
        setBlockers(err.blockingItems);
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBusyKey(null);
    }
  }

  const currentGlobalKey = workflowKey(assignments.global_workflow);
  const globalInheritedCount = assignments.workspaces.filter((w) => w.uses_global).length;

  return (
    <Modal isOpen onOpenChange={(open) => { if (!open && !busyKey) onClose(); }}>
      <ModalHeader
        title="Workflow assignments"
        description="Assign the single global workflow or override individual workspaces."
      />
      <ModalBody className="flex max-h-[70vh] flex-col gap-5 overflow-y-auto">
        {error && (
          <div className="flex flex-col gap-2 rounded-xl border border-border-error-default bg-notification-error-background p-3.5 text-notification-error-foreground">
            <div className="flex items-start gap-2">
              <RiErrorWarningLine aria-hidden className="mt-0.5 size-4 shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="text-body-2-semibold">Workflow change blocked</p>
                <p className="mt-0.5 text-caption-1-regular">{error}</p>
              </div>
            </div>
            {blockers.length > 0 && (
              <ul className="mt-1 flex flex-col gap-1.5 border-t border-border-error-default/30 pt-2">
                {blockers.map((b) => (
                  <li key={`${b.workspace_id}:${b.run_id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-background-primary-default/80 px-2.5 py-1.5 text-caption-1-regular text-text-primary">
                    <div className="min-w-0">
                      <span className="font-mono text-text-secondary">{b.workspace_id}</span>
                      <span aria-hidden className="mx-1.5 text-text-tertiary">·</span>
                      <span className="font-medium">{b.title}</span>
                    </div>
                    <Chip variant="caption" color="yellow">
                      {b.active_nodes.join(", ")}
                    </Chip>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* Single Global Workflow */}
        <section className="flex flex-col gap-2.5 rounded-xl border border-separator-border bg-background-secondary-default/60 p-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5">
                <RiGlobalLine aria-hidden className="size-4 text-foreground-icon-secondary" />
                <h3 className="text-body-2-semibold text-text-primary">Global default workflow</h3>
              </div>
              <p className="mt-0.5 text-caption-1-regular text-text-secondary">
                Applies to {globalInheritedCount} {globalInheritedCount === 1 ? "workspace" : "workspaces"} inheriting global. Only one workflow can be active globally.
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="min-w-0 flex-1">
              <Choice
                label="Active global workflow"
                value={pendingGlobal ?? currentGlobalKey}
                options={[
                  ["__none__", "None"],
                  ...assignments.global_options.map((wf): [string, string] => [
                    workflowKey(wf),
                    `${wf.name} (v${wf.latest_version})`,
                  ]),
                ]}
                onChange={(val) => setPendingGlobal(val === currentGlobalKey ? null : val)}
                disabled={Boolean(busyKey)}
              />
            </div>
            {pendingGlobal && pendingGlobal !== currentGlobalKey && (
              <Button
                size="small"
                variant="primary"
                disabled={Boolean(busyKey)}
                onClick={() => void applyGlobal(pendingGlobal)}
              >
                {busyKey === "global" ? "Changing…" : "Change global"}
              </Button>
            )}
          </div>

          <div className="flex items-start gap-2 rounded-lg border border-separator-border bg-status-yellow-background px-3 py-2 text-caption-1-regular text-status-yellow-text">
            <RiAlertLine aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            <span>
              Changing the global workflow affects every workspace without an override. The change is blocked if any affected work item is not in <strong>Start</strong> or <strong>End</strong> state.
            </span>
          </div>
        </section>

        {/* Per-workspace override list */}
        <section className="flex flex-col gap-2">
          <h3 className="text-body-2-semibold text-text-primary">Workspaces</h3>
          <div className="flex flex-col divide-y divide-separator-border rounded-xl border border-separator-border bg-background-primary-default">
            {assignments.workspaces.map((ws) => {
              const options = workspaceOptions[ws.workspace_id] ?? [];
              const selectedVal = ws.uses_global ? "__global__" : workflowKey(ws.workflow_override);
              const blockerCount = ws.blocking_items.length;
              return (
                <div key={ws.workspace_id} className="flex flex-col gap-2.5 p-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-body-2-semibold text-text-primary">{ws.workspace_id}</span>
                      {blockerCount > 0 ? (
                        <Chip variant="caption" color="yellow" className="tabular-nums">
                          {blockerCount} in flight
                        </Chip>
                      ) : (
                        <Chip variant="caption" color="lime">Can switch</Chip>
                      )}
                    </div>
                    <p className="text-caption-1-regular text-text-secondary">
                      {ws.uses_global
                        ? `Inherits global (${assignments.global_workflow?.name ?? "None"})`
                        : `Override: ${ws.effective_workflow?.name ?? ws.workflow_override?.id ?? "Unknown"}`}
                    </p>
                  </div>

                  <div className="w-full shrink-0 sm:w-56">
                    <Choice
                      label=""
                      value={selectedVal}
                      options={[
                        ["__global__", `Use global (${assignments.global_workflow?.name ?? "None"})`],
                        ...options.map((wf): [string, string] => [
                          workflowKey(wf),
                          `${wf.name} (${readable(wf.scope)})`,
                        ]),
                      ]}
                      onChange={(next) => {
                        if (next !== selectedVal) void applyWorkspace(ws.workspace_id, next);
                      }}
                      disabled={Boolean(busyKey)}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </ModalBody>
      <ModalFooter className={onOpenDesigner ? "justify-between" : undefined}>
        {onOpenDesigner && (
          <Button
            variant="secondary"
            leadingIcon={RiFlowChart}
            disabled={Boolean(busyKey)}
            onClick={() => {
              onClose();
              onOpenDesigner();
            }}
          >
            Open Workflow Designer
          </Button>
        )}
        <Button variant="secondary" disabled={Boolean(busyKey)} onClick={onClose}>Done</Button>
      </ModalFooter>
    </Modal>
  );
}

function WorkspaceGroupPicker({
  workspaces,
  selectedIds,
  activeWfKey,
  onToggle,
  onSwitchGroup,
}: {
  workspaces: WorkspaceAssignmentDto[];
  selectedIds: string[];
  activeWfKey: string | null;
  onToggle: (wsId: string) => void;
  onSwitchGroup: (wsId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const label = selectedIds.length === 0
    ? "Select workspaces"
    : selectedIds.length === 1
      ? selectedIds[0]
      : `${selectedIds.length} workspaces`;

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-lg bg-background-secondary-default px-2.5 text-body-2-medium text-text-primary transition-colors duration-150 hover:bg-background-secondary-hover active:bg-background-primary-active outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
      >
        <RiFolder3Line aria-hidden className="size-4 text-foreground-icon-secondary" />
        <span>{label}</span>
        <RiArrowDownSLine aria-hidden className="size-4 text-foreground-icon-tertiary" />
      </button>

      {open && (
        <div
          role="listbox"
          aria-multiselectable="true"
          className="absolute start-0 top-11 z-30 flex w-80 flex-col gap-1 rounded-xl border border-separator-border bg-background-primary-default p-1.5 shadow-lg"
        >
          <p className="px-2.5 pt-1.5 pb-1 text-caption-2-semibold uppercase tracking-wide text-text-tertiary">
            Multi-select workspaces on same workflow
          </p>
          {workspaces.map((ws) => {
            const wsWfKey = workflowKey(ws.effective_workflow);
            const selected = selectedIds.includes(ws.workspace_id);
            const matchesGroup = !activeWfKey || wsWfKey === activeWfKey;
            const wfName = ws.effective_workflow?.name ?? "No workflow";

            return (
              <div
                key={ws.workspace_id}
                className={cx(
                  "flex items-center justify-between gap-2 rounded-lg px-2 py-2 transition-colors duration-150",
                  selected ? "bg-background-secondary-default" : "hover:bg-background-secondary-default/60",
                )}
              >
                <button
                  type="button"
                  role="option"
                  aria-selected={selected}
                  disabled={!matchesGroup}
                  onClick={() => onToggle(ws.workspace_id)}
                  className={cx(
                    "flex min-w-0 flex-1 items-center gap-2.5 text-start outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                    matchesGroup ? "cursor-pointer" : "cursor-not-allowed opacity-55",
                  )}
                >
                  {selected ? (
                    <RiCheckboxFill aria-hidden className="size-4 shrink-0 text-text-primary" />
                  ) : (
                    <RiCheckboxBlankLine aria-hidden className="size-4 shrink-0 text-foreground-icon-tertiary" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-body-2-semibold text-text-primary">{ws.workspace_id}</span>
                      {ws.uses_global && (
                        <Chip variant="caption" color="neutral" className="px-1.5 py-0">Global</Chip>
                      )}
                    </div>
                    <span className="block truncate text-caption-1-regular text-text-secondary">
                      {wfName}
                    </span>
                  </div>
                </button>

                {!matchesGroup && (
                  <Button
                    size="xs"
                    variant="secondary"
                    onClick={() => {
                      onSwitchGroup(ws.workspace_id);
                      setOpen(false);
                    }}
                  >
                    Switch
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface GroupedTaskEntry {
  workspaceId: string;
  entry: BoardWorkItemEntry;
  task: ManagedTask;
}

const SELECTED_RUN_WORKSPACES_KEY = "engineer.icm.selectedRunWorkspaces";

function readPersistedRunWorkspaces(fallbackWorkspaceId: string): string[] {
  try {
    const raw = window.localStorage.getItem(SELECTED_RUN_WORKSPACES_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const ids = [...new Set(parsed.filter((v): v is string => typeof v === "string" && v.trim().length > 0))];
        if (ids.length > 0) return ids;
      }
    }
  } catch {
    // Ignore storage read or parse errors.
  }
  return fallbackWorkspaceId ? [fallbackWorkspaceId] : [];
}

export function RunBoardView({ workspaceId, workspaces, onOpenDesigner }: {
  workspaceId: string;
  workspaces: WorkspaceSummary[];
  onOpenDesigner?: () => void;
}) {
  const [assignments, setAssignments] = useState<WorkflowAssignmentsResponse | null>(null);
  const [selectedWsIds, setSelectedWsIds] = useState<string[]>(() => readPersistedRunWorkspaces(workspaceId));

  useEffect(() => {
    try {
      if (!selectedWsIds.length) {
        if (assignments && assignments.workspaces.length === 0) {
          window.localStorage.removeItem(SELECTED_RUN_WORKSPACES_KEY);
        }
        return;
      }
      window.localStorage.setItem(SELECTED_RUN_WORKSPACES_KEY, JSON.stringify(selectedWsIds));
    } catch {
      // Ignore storage quota or privacy-mode errors.
    }
  }, [selectedWsIds, assignments]);
  const [boards, setBoards] = useState<Record<string, WorkspaceBoardResponse>>({});
  const [actorsByWs, setActorsByWs] = useState<Record<string, ActorProfile[]>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [change, setChange] = useState(0);
  const [assignmentsOpen, setAssignmentsOpen] = useState(false);
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [newMenuStep, setNewMenuStep] = useState<"root" | "workspace">("root");
  const [createFor, setCreateFor] = useState<string | null>(null);
  const [intakeFor, setIntakeFor] = useState<string | null>(null);
  const [activeRun, setActiveRun] = useState<{
    workspaceId: string;
    itemId: string;
    runId: string | null;
    workItem?: IcmWorkItem;
    initialView: "stage" | "graph" | "tasks";
    initialTaskId: string | null;
  } | null>(null);
  const boardScrollFade = useScrollFade();

  const loadAll = useCallback(async () => {
    try {
      const nextAssignments = await icmApi.getWorkflowAssignments();
      setAssignments(nextAssignments);
      setSelectedWsIds((prev) => {
        const valid = prev.filter((id) => nextAssignments.workspaces.some((w) => w.workspace_id === id));
        if (valid.length > 0) {
          const anchor = nextAssignments.workspaces.find((w) => w.workspace_id === valid[0]);
          const anchorKey = workflowKey(anchor?.effective_workflow);
          return valid.filter((id) => {
            const ws = nextAssignments.workspaces.find((w) => w.workspace_id === id);
            return workflowKey(ws?.effective_workflow) === anchorKey;
          });
        }
        const preferred = nextAssignments.workspaces.find((w) => w.workspace_id === workspaceId)
          ?? nextAssignments.workspaces[0];
        return preferred ? [preferred.workspace_id] : [];
      });
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll, change]);

  // Fetch boards + actors for selected workspaces
  const hasRegisteredWorkspace = workspaces.length > 0 || Boolean(assignments?.workspaces.length);
  useEffect(() => {
    if (!selectedWsIds.length || !hasRegisteredWorkspace) return;
    let active = true;
    Promise.all(
      selectedWsIds.map(async (wsId) => {
        const [board, dir] = await Promise.all([
          icmApi.getWorkspaceBoard(wsId),
          icmApi.getActors(wsId).catch(() => ({ actors: [] as ActorProfile[] })),
        ]);
        return [wsId, board, dir.actors] as const;
      }),
    ).then(
      (results) => {
        if (!active) return;
        setBoards((prev) => {
          const next = { ...prev };
          for (const [wsId, board] of results) next[wsId] = board;
          return next;
        });
        setActorsByWs((prev) => {
          const next = { ...prev };
          for (const [wsId, , actors] of results) next[wsId] = actors;
          return next;
        });
      },
      (err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      },
    );
    return () => { active = false; };
  }, [selectedWsIds, change, hasRegisteredWorkspace]);

  // Subscribe to SSE refreshes for selected workspaces
  useEffect(() => {
    if (!selectedWsIds.length) return;
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setChange((v) => v + 1), 220);
    };
    const sources = selectedWsIds.map((wsId) => {
      const qs = new URLSearchParams({ workspace: wsId, icm: "true" });
      const ev = new EventSource(`/api/events?${qs}`);
      ev.onmessage = schedule;
      return ev;
    });
    return () => {
      window.clearTimeout(timer);
      sources.forEach((ev) => ev.close());
    };
  }, [selectedWsIds]);

  const activeAnchorWs = useMemo(() => {
    if (!assignments) return undefined;
    return assignments.workspaces.find((w) => selectedWsIds.includes(w.workspace_id));
  }, [assignments, selectedWsIds]);

  const activeWfInfo = activeAnchorWs?.effective_workflow ?? null;
  const activeWfKey = activeAnchorWs ? workflowKey(activeAnchorWs.effective_workflow) : null;
  const activeWfDef = useMemo(() => {
    for (const wsId of selectedWsIds) {
      const def = boards[wsId]?.workflow_def;
      if (def) return def;
    }
    return null;
  }, [selectedWsIds, boards]);

  const boardColumns = useMemo(() => {
    const derived = deriveColumnsFromWorkflow(activeWfDef);
    if (derived.length > 0) return derived;
    return ["Start", "Active", "Done"];
  }, [activeWfDef]);

  const allEntries = useMemo(() => {
    const list: Array<{ workspaceId: string; entry: BoardWorkItemEntry }> = [];
    const q = search.trim().toLowerCase();
    for (const wsId of selectedWsIds) {
      const board = boards[wsId];
      if (!board) continue;
      for (const entry of board.items) {
        if (q) {
          const hay = [
            wsId,
            entry.work_item.id,
            entry.work_item.title,
            entry.work_item.work_type,
            ...entry.tasks.map((t) => `${t.meta.id} ${t.meta.title} ${t.meta.target_repo ?? ""}`),
          ].join(" ").toLowerCase();
          if (!hay.includes(q)) continue;
        }
        list.push({ workspaceId: wsId, entry });
      }
    }
    return list;
  }, [selectedWsIds, boards, search]);

  const itemsByCol = useMemo(() => {
    const map = new Map<string, Array<{ workspaceId: string; entry: BoardWorkItemEntry; activeNode: NodeDef | null }>>();
    const tasksMap = new Map<string, GroupedTaskEntry[]>();
    for (const col of boardColumns) {
      map.set(col, []);
      tasksMap.set(col, []);
    }
    for (const { workspaceId: wsId, entry } of allEntries) {
      const resolved = resolveWorkItemColumn(entry, boardColumns, activeWfDef);
      if (entry.tasks.length > 0) {
        const activeCol = resolved.column;
        const activeTaskCols = new Set<string>();
        // Show managed task cards in their executor/origin column while the work item is still
        // in that column or the task is not yet done/cancelled. Once a work item advances past
        // Execution with all tasks done, hide the stale duplicate cards and show a task badge
        // on the parent work item card in its current column (matching legacy Board).
        for (const task of entry.tasks) {
          const col = resolveTaskColumn(task, entry, boardColumns, activeWfDef);
          const isFinished = task.meta.status === "done" || task.meta.status === "cancelled";
          if (!isFinished || col === activeCol) {
            tasksMap.get(col)?.push({ workspaceId: wsId, entry, task });
            activeTaskCols.add(col);
          }
        }
        // Keep the parent work item card visible if its active node is NOT solely executing those tasks
        const hasTaskInSameCol = activeTaskCols.has(activeCol);
        if (!hasTaskInSameCol || entry.run?.status === "completed") {
          map.get(activeCol)?.push({ workspaceId: wsId, entry, activeNode: resolved.activeNode });
        }
      } else {
        map.get(resolved.column)?.push({ workspaceId: wsId, entry, activeNode: resolved.activeNode });
      }
    }
    return { map, tasksMap };
  }, [allEntries, boardColumns, activeWfDef]);

  function toggleWorkspace(wsId: string) {
    setSelectedWsIds((prev) => {
      if (prev.includes(wsId)) {
        return prev.length > 1 ? prev.filter((id) => id !== wsId) : prev;
      }
      return [...prev, wsId];
    });
  }

  function switchGroup(wsId: string) {
    setSelectedWsIds([wsId]);
    setActiveRun(null);
  }

  const allWorkspacesEmpty = workspaces.length === 0 && !assignments?.workspaces.length;
  if (allWorkspacesEmpty) {
    return <p className="grid flex-1 place-items-center p-6 text-body-regular text-text-secondary">Add a workspace to use ICM Runs.</p>;
  }

  const isMultiWs = selectedWsIds.length > 1;
  const primaryWsId = selectedWsIds[0] ?? workspaceId;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background-full text-text-primary">
      {/* Toolbar — matches Board view single topbar */}
      <header className="flex min-h-14 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-separator-border bg-background-primary-default px-3 py-2.5 sm:px-4">
        <div className="flex flex-wrap items-center gap-2">
          {assignments && (
            <WorkspaceGroupPicker
              workspaces={assignments.workspaces}
              selectedIds={selectedWsIds}
              activeWfKey={activeWfKey}
              onToggle={toggleWorkspace}
              onSwitchGroup={switchGroup}
            />
          )}

          <span aria-hidden className="mx-1 hidden h-6 border-s border-separator-border sm:block" />

          <button
            type="button"
            onClick={() => setAssignmentsOpen(true)}
            className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-lg border border-border-button-default bg-background-primary-default px-2.5 text-body-2-medium text-text-primary transition-colors duration-150 hover:border-border-button-hover hover:bg-background-secondary-hover outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
          >
            <RiStackLine aria-hidden className="size-4 text-foreground-icon-secondary" />
            <span>{activeWfInfo ? activeWfInfo.name : "No workflow assigned"}</span>
            {activeAnchorWs?.uses_global && (
              <Chip variant="caption" color="neutral" className="rounded-full px-1.5 py-0">Global</Chip>
            )}
            <RiSettings3Line aria-hidden className="size-3.5 text-foreground-icon-tertiary" />
          </button>

          {isMultiWs && (
            <span className="font-mono text-caption-1-medium text-text-tertiary">
              {selectedWsIds.join(", ")}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex h-10 w-60 min-w-0 items-center gap-1.5 rounded-control border border-line-strong bg-ground px-1.5 transition-[border-color,box-shadow,background-color] duration-150 ease-out hover:border-ink/35 focus-within:border-ink focus-within:bg-surface focus-within:shadow-halo">
            <span aria-hidden className="inline-flex size-8 shrink-0 items-center justify-center text-foreground-icon-tertiary">
              <RiSearchLine className="size-4" />
            </span>
            <input
              type="search"
              aria-label="Filter runs and tasks"
              placeholder="Search items or tasks…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && search) {
                  e.preventDefault();
                  setSearch("");
                }
              }}
              className="h-8 min-w-0 flex-1 bg-transparent px-0.5 text-body-regular text-text-primary placeholder:text-text-placeholder outline-none"
            />
          </div>
          <Button
            size="small"
            variant="secondary"
            leadingIcon={RiRefreshLine}
            aria-label="Refresh runs board"
            className="h-10 rounded-lg px-2.5 text-body-2-medium"
            onClick={() => setChange((v) => v + 1)}
          >
            Refresh
          </Button>
          <PopoverTrigger
            isOpen={newMenuOpen}
            onOpenChange={(open) => {
              setNewMenuOpen(open);
              if (!open) setNewMenuStep("root");
            }}
          >
            <Button
              size="small"
              leadingIcon={RiAddLine}
              disabled={!primaryWsId}
              aria-label="New Work Item"
              className="h-10 rounded-lg px-3 text-body-2-medium"
            >
              New Work Item
            </Button>
            <Popover placement="bottom end" className="w-64 p-1.5">
              {newMenuStep === "root" ? (
                <div className="flex flex-col gap-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setNewMenuOpen(false);
                      setCreateFor(primaryWsId);
                    }}
                    className="flex w-full cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2 text-start outline-none transition-colors duration-150 hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                  >
                    <RiAddLine aria-hidden className="mt-0.5 size-4 shrink-0 text-foreground-icon-secondary" />
                    <span className="flex flex-col">
                      <span className="text-body-2-medium text-text-primary">Manual input</span>
                      <span className="text-caption-2-regular text-text-secondary">Create one work item directly</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (selectedWsIds.length > 1) {
                        setNewMenuStep("workspace");
                      } else {
                        setNewMenuOpen(false);
                        setIntakeFor(primaryWsId);
                      }
                    }}
                    className="flex w-full cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2 text-start outline-none transition-colors duration-150 hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                  >
                    <RiChat3Line aria-hidden className="mt-0.5 size-4 shrink-0 text-accent-600" />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="text-body-2-medium text-text-primary">Assisted by agent</span>
                      <span className="text-caption-2-regular text-text-secondary">Break down a PRD into atomic items</span>
                    </span>
                    {selectedWsIds.length > 1 && (
                      <RiArrowRightLine aria-hidden className="mt-1 size-3.5 shrink-0 text-foreground-icon-tertiary" />
                    )}
                  </button>
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center gap-1 px-1 pt-0.5">
                    <button
                      type="button"
                      aria-label="Back"
                      onClick={() => setNewMenuStep("root")}
                      className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-foreground-icon-secondary outline-none hover:bg-background-secondary-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                    >
                      <RiArrowLeftLine aria-hidden className="size-3.5" />
                    </button>
                    <span className="text-caption-1-semibold text-text-secondary">Choose workspace</span>
                  </div>
                  <ul className="flex max-h-60 flex-col gap-0.5 overflow-y-auto">
                    {selectedWsIds.map((wsId) => (
                      <li key={wsId}>
                        <button
                          type="button"
                          onClick={() => {
                            setNewMenuOpen(false);
                            setNewMenuStep("root");
                            setIntakeFor(wsId);
                          }}
                          className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-start text-body-2-medium text-text-primary outline-none transition-colors duration-150 hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                        >
                          <RiFolder3Line aria-hidden className="size-3.5 shrink-0 text-foreground-icon-tertiary" />
                          <span className="truncate">{wsId}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </Popover>
          </PopoverTrigger>
        </div>
      </header>

      {error && (
        <div className="border-b border-separator-border px-4 py-2">
          <ErrorNotice message={error} />
        </div>
      )}

      {/* Board Columns */}
      {loading ? (
        <div className="grid flex-1 place-items-center p-6">
          <Spinner size="md" aria-label="Loading workflow board" />
        </div>
      ) : (
        <div className="relative min-h-0 flex-1">
          <div
            onScroll={boardScrollFade.onScroll}
            className="flex h-full items-stretch gap-3 overflow-x-auto p-3 sm:p-4"
          >
            {boardColumns.map((col, colIdx) => {
              const colItems = itemsByCol.map.get(col) ?? [];
              const colTasks = itemsByCol.tasksMap.get(col) ?? [];
              const colCount = colItems.length + colTasks.length;
              const mark = resolveColumnMark(col, colIdx, boardColumns.length);

              // Group child tasks by workspace + work_item.id matching main Board view
              const taskGroups = new Map<string, { workspaceId: string; entry: BoardWorkItemEntry; tasks: ManagedTask[] }>();
              for (const row of colTasks) {
                const gk = `${row.workspaceId}:${row.entry.work_item.id}`;
                const group = taskGroups.get(gk) ?? { workspaceId: row.workspaceId, entry: row.entry, tasks: [] };
                group.tasks.push(row.task);
                taskGroups.set(gk, group);
              }

              return (
                <section
                  key={col}
                  aria-label={`${col} column`}
                  style={{ animationDelay: `${colIdx * 50}ms` }}
                  className="flex w-72 shrink-0 flex-col overflow-hidden rounded-panel border border-line bg-ground motion-safe:animate-rise-in lg:min-w-64 lg:flex-1"
                >
                  <header className="flex shrink-0 items-center justify-between gap-2 border-b border-separator-border px-3.5 py-2.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <StatusMark state={mark} />
                      <h2 className="truncate text-heading text-ink">{col}</h2>
                    </div>
                    <span className="rounded-full bg-ink/7 px-2 py-0.5 text-caption text-ink-soft tabular-nums">
                      {colCount}
                    </span>
                  </header>

                  <div className="flex flex-1 flex-col gap-2.5 overflow-y-auto p-2.5">
                    {/* Work item cards */}
                    {colItems.map(({ workspaceId: wsId, entry, activeNode }) => {
                      const badge = workItemStatusBadge(entry);
                      const typeInfo = workTypeTone(entry.work_item.work_type);
                      return (
                        <button
                          key={`${wsId}:${entry.work_item.id}`}
                          type="button"
                          onClick={() => {
                            setActiveRun({
                              workspaceId: wsId,
                              itemId: entry.work_item.id,
                              runId: entry.run?.id ?? null,
                              workItem: entry.work_item,
                              initialView: "stage",
                              initialTaskId: null,
                            });
                          }}
                          className="group flex cursor-pointer flex-col gap-2 rounded-card border border-line bg-surface p-3.5 text-start shadow-rest transition-[border-color,box-shadow,translate] duration-200 ease-swift hover:border-ink/25 hover:shadow-lift motion-safe:hover:-translate-y-0.5 motion-safe:active:translate-y-0 active:shadow-rest outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                        >
                          <span className="flex w-full min-w-0 items-center justify-between gap-2">
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span className={cx("shrink-0 rounded-md px-1.5 py-0.5 text-caption-2-semibold", typeInfo.className)}>
                                {typeInfo.label}
                              </span>
                              <span className="truncate font-mono text-caption-1-medium text-text-secondary">
                                {entry.work_item.id}
                              </span>
                            </span>
                            <Chip variant="caption" color={badge.color} className="shrink-0">
                              {badge.label}
                            </Chip>
                          </span>

                          <span className="block text-body-medium text-text-primary">
                            {entry.work_item.title}
                          </span>

                          <span className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                            <span className="flex flex-wrap items-center gap-1.5">
                              {isMultiWs && (
                                <span className="rounded-md bg-background-secondary-default px-1.5 py-0.5 text-caption-2-medium text-text-secondary">
                                  {wsId}
                                </span>
                              )}
                              {entry.tasks.length > 0 && (
                                <span className="inline-flex items-center gap-1 rounded-md bg-background-secondary-default px-1.5 py-0.5 font-mono text-caption-2-medium text-text-secondary tabular-nums">
                                  <RiTaskLine aria-hidden className="size-3 text-foreground-icon-tertiary" />
                                  {entry.tasks.filter((t) => t.meta.status === "done").length}/{entry.tasks.length}
                                </span>
                              )}
                              {entry.work_item.tags.slice(0, 2).map((tag) => (
                                <span key={tag} className="rounded-md border border-separator-border px-1.5 py-0.5 text-caption-2-medium text-text-tertiary">
                                  {tag}
                                </span>
                              ))}
                            </span>
                            {activeNode && (
                              <span className="ms-auto inline-flex items-center gap-1 text-caption-2-medium text-text-tertiary">
                                <StatusMark state={mark} />
                                {activeNode.name}
                              </span>
                            )}
                          </span>
                        </button>
                      );
                    })}

                    {/* Grouped Managed Task cards matching main Board ticket groups */}
                    {[...taskGroups.values()].map((group) => {
                      const totalTasks = group.entry.tasks.length;
                      const typeInfo = workTypeTone(group.entry.work_item.work_type);
                      return (
                        <div
                          key={`tasks:${group.workspaceId}:${group.entry.work_item.id}`}
                          className="flex flex-col gap-1.5 rounded-xl border border-separator-border bg-background-tertiary-default/45 p-1.5"
                        >
                          <button
                            type="button"
                            onClick={() => {
                              if (!group.entry.run) return;
                              setActiveRun({
                                workspaceId: group.workspaceId,
                                itemId: group.entry.work_item.id,
                                runId: group.entry.run.id,
                                initialView: "stage",
                                initialTaskId: null,
                              });
                            }}
                            className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-start transition-colors duration-150 hover:bg-background-primary-default/70 outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span className={cx("shrink-0 rounded px-1 py-0.5 text-caption-2-semibold", typeInfo.className)}>
                                {typeInfo.label}
                              </span>
                              <span className="shrink-0 font-mono text-caption-1-medium text-text-secondary">
                                {group.entry.work_item.id}
                              </span>
                              <span aria-hidden className="text-text-tertiary">·</span>
                              <span className="truncate text-body-2-semibold text-text-primary">
                                {group.entry.work_item.title}
                              </span>
                            </span>
                            <span className="shrink-0 rounded-md bg-background-primary-default/80 px-2 py-0.5 font-mono text-caption-1-medium text-text-tertiary tabular-nums">
                              {group.tasks.length}/{totalTasks}
                            </span>
                          </button>

                          <div className="flex flex-col gap-1.5">
                            {group.tasks.map((task) => {
                              const rec = group.entry.execution_state.tasks[task.meta.id];
                              const st = taskStateBadge(task, rec);
                              return (
                                <button
                                  key={task.meta.id}
                                  type="button"
                                  onClick={() => {
                                    if (!group.entry.run) return;
                                    setActiveRun({
                                      workspaceId: group.workspaceId,
                                      itemId: group.entry.work_item.id,
                                      runId: group.entry.run.id,
                                      initialView: "tasks",
                                      initialTaskId: task.meta.id,
                                    });
                                  }}
                                  className="flex cursor-pointer flex-col gap-2 rounded-control border border-line bg-surface p-3 text-start shadow-rest transition-[border-color,box-shadow,translate] duration-200 ease-swift hover:border-ink/25 hover:shadow-lift motion-safe:hover:-translate-y-0.5 motion-safe:active:translate-y-0 active:shadow-rest outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                                >
                                  <span className="flex w-full min-w-0 items-center justify-between gap-2">
                                    <span className="inline-flex min-w-0 items-center gap-1 font-mono text-caption-1-medium text-text-secondary">
                                      <RiTaskLine aria-hidden className="size-3.5 shrink-0 text-foreground-icon-tertiary" />
                                      <span className="truncate">{task.meta.id}</span>
                                    </span>
                                    <Chip variant="caption" color={st.color} className="shrink-0">
                                      {st.label}
                                    </Chip>
                                  </span>
                                  <span className="block text-body-medium text-text-primary">
                                    {task.meta.title}
                                  </span>
                                  <span className="flex items-center justify-between gap-2 text-caption-1-medium text-text-tertiary">
                                    <span className="inline-flex min-w-0 items-center gap-1.5">
                                      <RiGitRepositoryLine aria-hidden className="size-3.5 shrink-0 text-foreground-icon-tertiary" />
                                      <span className="truncate">{task.meta.target_repo ?? group.workspaceId}</span>
                                    </span>
                                    {isMultiWs && task.meta.target_repo && task.meta.target_repo !== group.workspaceId && (
                                      <span className="shrink-0 text-caption-2-medium text-text-tertiary">
                                        {group.workspaceId}
                                      </span>
                                    )}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}

                    {colCount === 0 && (
                      <div className="relative isolate flex flex-col items-center justify-center gap-2.5 overflow-hidden rounded-card border border-dashed border-line-strong px-4 py-9 text-center">
                        <div aria-hidden className="absolute inset-0 -z-10 bg-plane" />
                        <span className="inline-flex size-9 items-center justify-center rounded-control border border-line bg-surface text-ink-soft shadow-rest">
                          <RiFileList3Line aria-hidden className="size-4.5" />
                        </span>
                        <p className="text-caption text-ink-soft">No work items</p>
                      </div>
                    )}
                  </div>
                </section>
              );
            })}
          </div>
          <ScrollFade progress={boardScrollFade.progress} surfaceClassName="from-background-full" />
        </div>
      )}

      {activeRun && (() => {
        const navIdx = allEntries.findIndex(
          (row) => row.workspaceId === activeRun.workspaceId && row.entry.work_item.id === activeRun.itemId,
        );
        const prevRow = navIdx > 0 ? allEntries[navIdx - 1] : undefined;
        const nextRow = navIdx >= 0 && navIdx < allEntries.length - 1 ? allEntries[navIdx + 1] : undefined;
        const goToRow = (row: { workspaceId: string; entry: BoardWorkItemEntry }) => {
          setActiveRun({
            workspaceId: row.workspaceId,
            itemId: row.entry.work_item.id,
            runId: row.entry.run?.id ?? null,
            workItem: row.entry.work_item,
            initialView: "stage",
            initialTaskId: null,
          });
        };
        return (
          <RunSurface
            key={`${activeRun.workspaceId}:${activeRun.itemId}:${activeRun.runId ?? "new"}`}
            workspaceId={activeRun.workspaceId}
            itemId={activeRun.itemId}
            runId={activeRun.runId}
            workItem={activeRun.workItem}
            appliedWorkflow={boards[activeRun.workspaceId]?.effective_workflow ?? activeWfInfo}
            appliedWorkflowDef={boards[activeRun.workspaceId]?.workflow_def ?? activeWfDef}
            existingTags={[...new Set(allEntries.flatMap(({ entry }) => entry.work_item.tags ?? []))]}
            change={change}
            actors={actorsByWs[activeRun.workspaceId] ?? []}
            initialView={activeRun.initialView}
            initialTaskId={activeRun.initialTaskId}
            onRunStarted={(newRunId) => {
              setActiveRun((prev) => prev ? { ...prev, runId: newRunId, initialView: "stage" } : prev);
              setChange((v) => v + 1);
            }}
            onWorkItemUpdated={() => setChange((v) => v + 1)}
            onPrev={prevRow ? () => goToRow(prevRow) : undefined}
            onNext={nextRow ? () => goToRow(nextRow) : undefined}
            prevLabel={prevRow ? `${prevRow.entry.work_item.id} — ${prevRow.entry.work_item.title}` : undefined}
            nextLabel={nextRow ? `${nextRow.entry.work_item.id} — ${nextRow.entry.work_item.title}` : undefined}
            positionLabel={navIdx >= 0 ? `${navIdx + 1} of ${allEntries.length}` : undefined}
            onClose={() => setActiveRun(null)}
          />
        );
      })()}

      {assignmentsOpen && assignments && (
        <WorkflowAssignmentsModal
          assignments={assignments}
          onUpdated={(next) => {
            setAssignments(next);
            setChange((v) => v + 1);
          }}
          onOpenDesigner={onOpenDesigner}
          onClose={() => setAssignmentsOpen(false)}
        />
      )}

      {createFor && (
        <CreateIcmWorkItemModal
          isOpen
          workspaces={selectedWsIds.length > 0 ? selectedWsIds : [createFor]}
          defaultWorkspaceId={createFor}
          appliedWorkflow={activeWfInfo}
          existingTags={[...new Set(allEntries.flatMap(({ entry }) => entry.work_item.tags ?? []))]}
          onCreated={() => setChange((v) => v + 1)}
          onClose={() => {
            setCreateFor(null);
            setChange((v) => v + 1);
          }}
        />
      )}

      {intakeFor && (
        <IcmIntakeChatModal
          isOpen
          workspaceId={intakeFor}
          appliedWorkflow={activeWfInfo}
          onCreated={() => setChange((v) => v + 1)}
          onClose={() => {
            setIntakeFor(null);
            setChange((v) => v + 1);
          }}
        />
      )}
    </div>
  );
}
