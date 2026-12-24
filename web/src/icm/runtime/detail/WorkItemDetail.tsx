import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RiArrowLeftSLine, RiArrowRightSLine, RiChat3Line, RiCloseLine } from "@remixicon/react";
import { TagInput } from "../../../components/TagInput";
import * as icmApi from "../../api";
import { readable } from "../../fields";
import type { ActorProfile, IcmWorkItem, ManagedTask, NodeExecution, ReconciliationItem, RunDetailDto, WorkflowDef, WorkflowRefInfo } from "../../types";
import { IcmLiveChatPanel } from "../IcmLiveChatPanel";
import { ManagedTaskPanel, TaskDiffPanel } from "../ManagedTaskPanel";
import { NodeDetailDrawer } from "../NodeDetailDrawer";
import { NodeStatus, RunGraphCanvas } from "../RunGraphCanvas";
import { StageWorkView } from "../StageWorkView";
import { ActionError, ActorFields, latestExecutions, taskOwner, useActor, useRunAction } from "../runActions";
import { Button, IconButton } from "@/ds/Button";
import { ButtonGroup, GroupButton } from "@/ds/ButtonGroup";
import { DialogBody, DialogFooter, DialogFrame, DialogHeader } from "@/ds/Dialog";
import { Spinner } from "@/ds/Spinner";
import { Tag } from "@/ds/Tag";
import { Status } from "@/ds/Status";
import { TextField } from "@/ds/TextField";
import { cx } from "@/ds/cx";
import { getPrimaryActiveNode, orderedWorkNodes, workItemStatusBadge } from "../board/model";
import { StageTimelineRail } from "./StageRail";
import { useStageRail } from "./useStageRail";

export function WorkItemDetail({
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
  const { isCollapsed: railCollapsed, toggle: toggleRail } = useStageRail();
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
    <DialogFrame
      isOpen
      size="full"
      onOpenChange={(open) => { if (!open && !action.busy) onClose(); }}
      label={run ? `${run.work_item.id} ${run.work_item.title}` : "Work item workspace"}
      className="h-full gap-0 p-0"
    >
      <div className="flex h-full min-h-0 flex-col overflow-hidden bg-surface">
        {/* Legacy-style calm breadcrumb header */}
        <header className="flex shrink-0 items-start justify-between gap-2 border-b border-line bg-surface px-3 py-2.5 sm:px-5">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
            {(onPrev || onNext) && (
              <div className="flex shrink-0 items-center gap-1.5" aria-label={positionLabel ? `Work item ${positionLabel}` : "Navigate work items"}>
                <ButtonGroup>
                  <GroupButton
                    icon={RiArrowLeftSLine}
                    isDisabled={!onPrev}
                    label={prevLabel ? `Previous work item: ${prevLabel}` : "Previous work item"}
                    onPress={() => onPrev?.()}
                  />
                  <GroupButton
                    icon={RiArrowRightSLine}
                    isDisabled={!onNext}
                    label={nextLabel ? `Next work item: ${nextLabel}` : "Next work item"}
                    onPress={() => onNext?.()}
                  />
                </ButtonGroup>
              </div>
            )}
            <span className="shrink-0 font-mono text-label text-ink-soft">
              {itemId}
            </span>
            <span aria-hidden className="text-ink-soft">/</span>
            <h2 className="truncate text-title text-ink">
              {run?.work_item.title ?? workItem?.title ?? "Loading work item…"}
            </h2>
            {badge ? (
              <Status state={badge.state}>{badge.label}</Status>
            ) : !runId ? (
              <Status state="idle">Not started</Status>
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
                icon={RiChat3Line}
                aria-pressed={agentOpen && !selectedDiffTask}
                tip={agentOpen && !selectedDiffTask ? "Hide the agent session" : "Show the agent session beside the work"}
                onPress={() => {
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
                Agent
              </Button>
            )}
            <IconButton icon={RiCloseLine} size="small" label="Close work item" onPress={onClose} />
          </div>
        </header>

        {!runId ? (
          <div className="flex min-h-0 flex-1 flex-col bg-surface">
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
                  <div className="flex flex-wrap items-center gap-2 text-caption font-normal text-ink-soft">
                    <span className="rounded-md bg-ground px-2 py-0.5 font-mono text-micro text-ink-soft">
                      {workspaceId}
                    </span>
                    {appliedWorkflow && <span>{appliedWorkflow.name}</span>}
                  </div>

                  <section className="flex flex-col gap-2">
                    <h3 className="text-heading text-ink">Objective</h3>
                    <p className="whitespace-pre-wrap text-body text-ink-soft">
                      {workItem?.objective || "No objective provided."}
                    </p>
                  </section>

                  {stageNodes.length > 0 && (
                    <section className="flex flex-col gap-2.5">
                      <h3 className="text-heading text-ink">Workflow steps</h3>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        {stageNodes.map((node) => (
                          <div
                            key={node.id}
                            className="flex flex-col gap-1.5 rounded-card border border-line bg-surface p-3 opacity-75"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-compact font-semibold text-ink">{node.name}</span>
                              <Tag tone="outline">Pending</Tag>
                            </div>
                            <span className="text-micro font-normal text-ink-soft">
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
            <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-line bg-surface px-5 py-3">
              <span className="text-caption font-normal text-ink-soft">
                {appliedWorkflow
                  ? `Bound to ${appliedWorkflow.name}`
                  : "Assign a workflow to this workspace to start."}
              </span>
              <Button variant="primary" size="small" isDisabled={starting || !appliedWorkflow} onPress={() => void startBoundRun()}>
                {starting ? "Starting…" : "Start work item"}
              </Button>
            </footer>
          </div>
        ) : !snapshot || !run ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6">
            <ActionError error={action.error ?? error} busy={action.busy} refresh={() => void action.reload()} />
            {error ? (
              <Button size="small" variant="secondary" onPress={() => void action.reload()}>Reload work item</Button>
            ) : (
              <Spinner size="medium" label="Loading work item" />
            )}
          </div>
        ) : (
          <>
            <ActionError error={action.error ?? error} busy={action.busy} refresh={() => void action.reload()} />
            {unresolved.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-ink/6 px-4 py-2.5 text-compact font-normal text-ink sm:px-5">
                <span className="font-medium">
                  Run reconciliation required ({unresolved.length})
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {unresolved.slice(0, 2).map((item) => (
                    <Button key={item.id} variant="secondary" size="tiny" isDisabled={action.busy} onPress={() => { setNote(""); setReconciliation(item); }}>
                      Resolve: {item.description.slice(0, 32)}
                    </Button>
                  ))}
                </div>
              </div>
            )}

            <div className="flex min-h-0 flex-1 bg-surface">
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
                <div className={cx("flex min-h-0 min-w-0 flex-col bg-surface", sessionPaneVisible && "lg:border-e lg:border-line")}>

                {/* Overview view */}
                {tabKey === "overview" && (
                <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-6">
                  <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
                    <div className="flex flex-wrap items-center gap-2 text-caption font-normal text-ink-soft">
                      <span className="rounded-md bg-ground px-2 py-0.5 font-mono text-micro text-ink-soft">
                        {workspaceId}
                      </span>
                      <span>{run.workflow.name}</span>
                    </div>

                    <section className="flex flex-col gap-2">
                      <h3 className="text-heading text-ink">Objective</h3>
                      <p className="whitespace-pre-wrap text-body text-ink-soft">
                        {run.work_item.objective || "No objective provided."}
                      </p>
                    </section>

                    <section className="flex flex-col gap-2.5">
                      <h3 className="text-heading text-ink">Workflow progress</h3>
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
                                "flex flex-col gap-1.5 rounded-card border border-line bg-surface p-3 text-start transition-colors duration-150",
                                clickable ? "cursor-pointer hover:border-ink/35 hover:bg-ground/40" : "cursor-not-allowed opacity-60",
                              )}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="truncate text-compact font-semibold text-ink">{node.name}</span>
                                <NodeStatus execution={exec} />
                              </div>
                              <span className="text-micro font-normal text-ink-soft">
                                {node.board_group || "Unassigned"} · {readable(node.profile)}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </section>

                    <div className="flex flex-wrap gap-2">
                      {currentWorkNode && (currentWorkNode.kind.type === "task" || currentWorkNode.kind.type === "approval") && (
                        <Button variant="primary" size="small" onPress={() => setTabKey(`node:${currentWorkNode.id}`)}>
                          Open {currentWorkNode.name}
                        </Button>
                      )}
                      {snapshot.tasks.length > 0 && (
                        <Button size="small" variant="secondary" onPress={() => setTabKey("tasks")}>
                          View tasks ({snapshot.tasks.length})
                        </Button>
                      )}
                      <Button size="small" variant="secondary" onPress={() => setTabKey("graph")}>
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
                <aside aria-label={selectedDiffTask ? "Task diff" : "Sessions"} className="flex min-h-0 flex-col bg-surface">
                  {selectedDiffTask ? (
                    <>
                      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-ground px-4 py-2.5">
                        <div className="min-w-0">
                          <p className="truncate text-compact font-semibold text-ink">
                            Task Diff · {selectedDiffTask.meta.title}
                          </p>
                          <p className="text-micro font-normal text-ink-soft">
                            {selectedDiffTask.meta.id} · {readable(selectedDiffTask.meta.status)}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            size="tiny"
                            variant="secondary"
                            onPress={() => {
                              setSelectedTaskSessionId(selectedDiffTask.meta.id);
                              setSelectedTaskDiffId(null);
                              setSessionView("chat");
                              void loadSessions();
                            }}
                          >
                            {selectedDiffTask.meta.status === "in_progress" ? "Active Session" : "Session"}
                          </Button>
                          <IconButton
                            icon={RiCloseLine}
                            size="tiny"
                            label="Close diff panel"
                            onPress={() => {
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
                  <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-ground px-4 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate text-compact font-semibold text-ink">
                        {sessionView === "history"
                          ? "Session history"
                          : selectedTask
                            ? `${selectedTaskIsLive ? "Active Session" : "Task Session"} · ${selectedTask.meta.title}`
                            : chatTargetHumanOnly
                              ? `Q&A · ${chatTargetNode?.name ?? ""}`
                              : `Session · ${chatTargetNode?.name ?? ""}`}
                      </p>
                      <p className="text-micro font-normal text-ink-soft">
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
                          size="tiny"
                          variant="secondary"
                          onPress={() => {
                            setSelectedTaskDiffId(selectedTask.meta.id);
                            setSelectedTaskSessionId(null);
                          }}
                        >
                          View Diff
                        </Button>
                      )}
                      <Button
                        size="tiny"
                        variant={sessionView === "history" ? "primary" : "secondary"}
                        onPress={() => {
                          setSessionView((v) => v === "history" ? "chat" : "history");
                          void loadSessions();
                        }}
                      >
                        {sessionView === "history" ? "Back to chat" : `History (${sessions.length})`}
                      </Button>
                      <IconButton icon={RiCloseLine} size="tiny" label="Close sessions panel" onPress={() => setAgentOpen(false)} />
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
                                "cursor-pointer rounded-md px-2.5 py-1 text-caption transition-colors",
                                sessionFilter === filter
                                  ? "bg-ink text-surface"
                                  : "bg-ground text-ink-soft hover:text-ink",
                              )}
                            >
                              {filter === "stage" ? "This stage" : filter === "active" ? "Active" : "All"}
                            </button>
                          ))}
                        </div>
                        {activeStageNode && activeStageExec && isResumableStatus(activeStageExec.status) && (
                          <Button
                            size="tiny"
                            variant="secondary"
                            onPress={() => {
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
                          <Spinner size="small" label="Loading sessions" />
                        </div>
                      ) : filteredSessions.length === 0 ? (
                        <div className="flex flex-col items-center gap-2 rounded-card border border-dashed border-line-strong px-4 py-8 text-center">
                          <p className="text-compact text-ink">No sessions recorded yet</p>
                          <p className="max-w-xs text-caption font-normal text-ink-soft">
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
                                    "flex w-full cursor-pointer flex-col gap-1 rounded-card border p-3 text-start transition-colors hover:border-ink/35",
                                    isSelected
                                      ? "border-ink bg-ground/70"
                                      : "border-line bg-surface",
                                  )}
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="truncate text-compact font-semibold text-ink">
                                      {sess.title || stageDef?.name || sess.node_id || sess.id}
                                    </span>
                                    <Tag tone={sess.is_active ? "soft" : "outline"} className="shrink-0">
                                      {sess.is_active ? "Live" : readable(sess.status)}
                                    </Tag>
                                  </div>
                                  <div className="flex flex-wrap items-center gap-1.5 text-micro font-normal text-ink-soft">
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
                            <div className="border-b border-line bg-ground px-3 py-2 text-caption font-normal text-ink-soft">
                              <p>
                                <span className="font-medium text-ink">Read-only task transcript:</span>{" "}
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
                            <div className="border-b border-line bg-ground px-3 py-2 text-caption font-normal text-ink-soft">
                              <p>
                                <span className="font-medium text-ink">Q&amp;A only:</span>{" "}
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
                          <p className="max-w-xs text-compact font-normal text-ink-soft">
                            {chatTargetExec.status === "ready" || chatTargetExec.status === "blocked"
                              ? chatTargetHumanOnly
                                ? `Start "${chatTargetNode.name}" to open a read-only Q&A session bounded to this stage's context.`
                                : `Start "${chatTargetNode.name}" to open a live, context-bounded agent session.`
                              : `No active session for "${chatTargetNode.name}" yet. Check History to view past sessions.`}
                          </p>
                          {(chatTargetExec.status === "ready" || chatTargetExec.status === "blocked") && (
                            <Button
                              variant="primary"
                              size="small"
                              isDisabled={action.busy}
                              onPress={() => void action.perform(() => icmApi.startNode(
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
              <DialogFrame isOpen onOpenChange={(open) => { if (!open && !action.busy) setReconciliation(null); }} size="small">
                <DialogHeader title="Resolve Reconciliation" description={reconciliation.description} />
                <DialogBody className="flex flex-col gap-3">
                  <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
                  <ActorFields actors={actors} actor={actor} disabled={action.busy} />
                  <TextField label="Resolution note" size="small" rows={3} value={note} onChange={setNote} isDisabled={action.busy} />
                </DialogBody>
                <DialogFooter>
                  <Button variant="secondary" isDisabled={action.busy} onPress={() => setReconciliation(null)}>Cancel</Button>
                  <Button
                    variant="primary"
                    isDisabled={action.busy || !actor.actorId.trim()}
                    onPress={async () => {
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
                </DialogFooter>
              </DialogFrame>
            )}
          </>
        )}
      </div>
    </DialogFrame>
  );
}
