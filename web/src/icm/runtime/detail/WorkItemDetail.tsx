import { useEffect, useMemo, useState } from "react";
import * as icmApi from "../../api";
import type {
  ActorProfile, IcmWorkItem, NodeDef, NodeExecStatus, NodeExecution, WorkflowDef, WorkflowRefInfo,
} from "../../types";
import { getPrimaryActiveNode, orderedWorkNodes, workItemStatusBadge } from "../board/model";
import { runActivities, sessionsOfStep, useAgentSessions, waitingAgents } from "../agentActivity";
import { RunGraphCanvas } from "../RunGraphCanvas";
import { ActionError, latestExecutions, useRunAction } from "../runActions";
import type { RewindPrompt } from "../step/parityPrompt";
import { isWorkedOn } from "../step/routes";
import { StepView } from "../step/StepView";
import { ManagedTaskPanel } from "../tasks/ManagedTaskPanel";
import { Button } from "@/ds/Button";
import { DialogFrame } from "@/ds/Dialog";
import { Spinner } from "@/ds/Spinner";
import { cx } from "@/ds/cx";
import { NotStartedView } from "./NotStartedView";
import { OverviewView } from "./OverviewView";
import { Reconciliation } from "./Reconciliation";
import { SessionPane } from "./SessionPane";
import { StageTimelineRail } from "./StageRail";
import { TaskDiffPane } from "./TaskDiffPane";
import { attemptSessionId, useSessionPane } from "./useSessionPane";
import { useDrafts } from "./useDrafts";
import { useStageRail } from "./useStageRail";
import { useWorkItemRun } from "./useWorkItemRun";
import { WorkItemHeader, type WorkItemNavigation } from "./WorkItemHeader";

interface WorkItemDetailProps extends WorkItemNavigation {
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
  onClose: () => void;
}

const NEEDS_SOMEONE: ReadonlySet<NodeExecStatus> = new Set(["awaiting_approval", "waiting_human", "running", "ready"]);
const WORTH_OPENING: ReadonlySet<NodeExecStatus> = new Set([...NEEDS_SOMEONE, "failed", "blocked"]);

const nodeTab = (nodeId: string) => `node:${nodeId}`;

/** The tab that is open. Once the run is known it moves to what was asked for, or to the step at work. */
function useOpenTab({ initialView, isLoaded, stageNodes, executions }: {
  initialView: "stage" | "graph" | "tasks";
  isLoaded: boolean;
  stageNodes: NodeDef[];
  executions: ReadonlyMap<string, NodeExecution>;
}) {
  const [tabKey, setTabKey] = useState("overview");
  const [hasLanded, setLanded] = useState(false);
  useEffect(() => {
    if (!isLoaded || hasLanded) return;
    if (initialView === "stage") {
      const active = stageNodes.find(({ id }) => {
        const status = executions.get(id)?.status;
        return status && WORTH_OPENING.has(status);
      });
      setTabKey(active ? nodeTab(active.id) : "overview");
    } else {
      setTabKey(initialView);
    }
    setLanded(true);
  }, [isLoaded, hasLanded, initialView, stageNodes, executions]);
  return { tabKey, setTabKey, landAgain: () => setLanded(false) };
}

export function WorkItemDetail({
  workspaceId, itemId, runId, workItem, appliedWorkflow, appliedWorkflowDef, existingTags = [], change, actors,
  initialView = "stage", initialTaskId = null, onRunStarted, onWorkItemUpdated, onClose, ...navigation
}: WorkItemDetailProps) {
  const { snapshot, error, setError, refresh, setWorkItem } = useWorkItemRun({ workspaceId, itemId, runId, change });
  const [starting, setStarting] = useState(false);
  const [localTags, setLocalTags] = useState<string[] | null>(null);
  const [graphNodeId, setGraphNodeId] = useState<string | null>(null);
  const [highlightTaskId, setHighlightTaskId] = useState(initialTaskId);
  const rail = useStageRail();
  const unsaved = useDrafts();
  const action = useRunAction(refresh);

  const run = snapshot?.run;
  const tasks = snapshot?.tasks ?? [];
  const workflow = run?.workflow ?? appliedWorkflowDef ?? null;
  const executions = useMemo(() => (run ? latestExecutions(run) : new Map<string, NodeExecution>()), [run]);
  const stageNodes = useMemo(() => (workflow ? orderedWorkNodes(workflow) : []), [workflow]);
  const { tabKey, setTabKey, landAgain } = useOpenTab({ initialView, isLoaded: Boolean(run), stageNodes, executions });

  const stageId = tabKey.startsWith("node:") ? tabKey.slice("node:".length) : null;
  const selectedStage = stageNodes.find(({ id }) => id === stageId) ?? null;
  const stageAtWork = stageId ? selectedStage : stageNodes.find(({ id }) => {
    const status = executions.get(id)?.status;
    return status && NEEDS_SOMEONE.has(status);
  }) ?? stageNodes[0] ?? null;
  const selectedExecution = selectedStage ? executions.get(selectedStage.id) : undefined;
  const graphNode = run?.workflow.nodes.find(({ id }) => id === graphNodeId);
  const graphExecution = graphNode && executions.get(graphNode.id);
  const agentSessions = useAgentSessions({ workspaceId, itemId, runId, run });
  const { sessions } = agentSessions;
  const pane = useSessionPane({ run, tasks, executions, stageNode: stageAtWork, agentSessions });
  const activities = run && runActivities({ run, tasks, nodes: stageNodes, executions, sessions });
  const entry = run && {
    work_item: run.work_item, run, workflow: run.workflow, execution_state: run.execution_state, tasks,
    waiting: waitingAgents(sessions),
  };

  async function updateTags(tags: string[]) {
    setLocalTags(tags);
    try {
      const updated = await icmApi.updateWorkItemTags(workspaceId, itemId, tags);
      setLocalTags(updated.tags);
      setWorkItem(updated);
      onWorkItemUpdated?.();
    } catch (err) {
      setLocalTags(null);
      setError(err);
    }
  }

  async function startRun() {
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
      landAgain();
      onRunStarted?.(created.id);
    } catch (err) {
      setError(err);
    } finally {
      setStarting(false);
    }
  }

  function selectTab(key: string) {
    if (key.startsWith("node:")) pane.leaveTask();
    setTabKey(key);
  }

  function openGraphNode(nodeId: string) {
    const node = run?.workflow.nodes.find(({ id }) => id === nodeId);
    if (node && isWorkedOn(node.kind.type) && executions.get(nodeId)?.status !== "pending") setTabKey(nodeTab(nodeId));
    else setGraphNodeId(nodeId);
  }

  function pickSession(session: icmApi.RunSessionSummary) {
    if (session.task_id) {
      pane.show({ kind: "task", taskId: session.task_id });
      setTabKey("tasks");
      setHighlightTaskId(session.task_id);
    } else if (session.node_id) {
      const attempt = session.attempt ?? executions.get(session.node_id)?.attempt ?? 1;
      pane.show({ kind: "session", id: session.id, nodeId: session.node_id, attempt });
      setTabKey(nodeTab(session.node_id));
    }
  }

  /** Leads to the question of the agent that waits in a step, or nowhere when it is on screen. */
  function answerAgentOf(nodeId: string, execution: NodeExecution) {
    const waiting = sessionsOfStep(nodeId, execution, sessions).filter(({ waits_for_person }) => waits_for_person);
    if (waiting.some(({ task_id }) => !task_id)) return pane.isShowingStage ? undefined : () => pane.show({ kind: "stage" });
    return waiting.length > 0 ? () => pickSession(waiting[0]) : undefined;
  }

  /** Opens the session of the step that holds the work, with a question about an earlier step. */
  function askHolder(holder: NodeDef, target: NodeDef, prompt?: RewindPrompt) {
    if (!run) return;
    const attempt = executions.get(holder.id)?.attempt;
    setTabKey(nodeTab(holder.id));
    pane.ask(
      attempt === undefined
        ? { kind: "stage" }
        : { kind: "session", id: attemptSessionId(run, holder.id, attempt), nodeId: holder.id, attempt },
      {
        nodeId: holder.id,
        label: prompt?.label ?? `Ask ${holder.name} to rewind back to ${target.name}`,
        text: prompt?.text ?? `We need to update "${target.name}" (node \`${target.id}\`), which has already completed and passed to this stage. Please review the impact on current work and propose a rewind back to \`${target.id}\` using \`icm_request_revision\` (or tell me if you need more detail on what should change first).`,
      },
    );
  }

  const { diffTask } = pane;
  const hasSession = Boolean(pane.task || diffTask || (stageAtWork && stageAtWork.participant.kind !== "system"));
  const currentNode = entry ? getPrimaryActiveNode(entry, entry.workflow) : null;

  return (
    <DialogFrame
      isOpen
      size="full"
      onOpenChange={(open) => { if (!open && !action.busy) onClose(); }}
      label={run ? `${run.work_item.id} ${run.work_item.title}` : "Work item workspace"}
      className="h-full gap-0 p-0"
    >
      <div className="flex h-full min-h-0 flex-col overflow-hidden bg-surface">
        <WorkItemHeader
          itemId={itemId}
          title={run?.work_item.title ?? workItem?.title ?? "Loading work item…"}
          badge={entry ? workItemStatusBadge(entry) : null}
          isStarted={Boolean(runId)}
          tags={localTags ?? run?.work_item.tags ?? workItem?.tags ?? []}
          existingTags={existingTags}
          onTagsChange={(tags) => void updateTags(tags)}
          navigation={navigation}
          agent={run && hasSession ? {
            isOpen: pane.isSessionOpen,
            onPress: () => (diffTask ? pane.show({ kind: "task", taskId: diffTask.meta.id }) : pane.toggle()),
          } : null}
          onClose={onClose}
        />

        {!runId ? (
          <NotStartedView
            workspaceId={workspaceId}
            objective={workItem?.objective}
            workflow={appliedWorkflow}
            stageNodes={stageNodes}
            rail={rail}
            error={error}
            starting={starting}
            onStart={() => void startRun()}
          />
        ) : !run ? (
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
            <Reconciliation
              workspaceId={workspaceId}
              run={run}
              tasks={tasks}
              actors={actors}
              action={action}
              onOpenTasks={() => selectTab("tasks")}
            />
            <div className="flex min-h-0 flex-1 bg-surface">
              <StageTimelineRail
                stageNodes={stageNodes}
                executions={executions}
                selectedKey={tabKey}
                taskCount={tasks.length}
                activities={activities}
                started
                collapsed={rail.isCollapsed}
                onToggleCollapse={rail.toggle}
                onSelect={selectTab}
              />
              <div className={cx("grid min-h-0 min-w-0 flex-1 grid-cols-1", pane.isVisible && "lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]")}>
                <div className={cx("flex min-h-0 min-w-0 flex-col bg-surface", pane.isVisible && "lg:border-e lg:border-line")}>
                  {tabKey === "overview" && (
                    <OverviewView
                      workspaceId={workspaceId}
                      run={run}
                      stageNodes={stageNodes}
                      executions={executions}
                      currentNode={currentNode && isWorkedOn(currentNode.kind.type) ? currentNode : null}
                      taskCount={tasks.length}
                      onOpen={setTabKey}
                    />
                  )}
                  {selectedStage && selectedExecution && (
                    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                      <StepView
                        layout="page"
                        key={`${run.id}:${selectedStage.id}:${selectedExecution.attempt}`}
                        workspaceId={workspaceId}
                        run={run}
                        node={selectedStage}
                        execution={selectedExecution}
                        actors={actors}
                        refresh={refresh}
                        tasks={tasks}
                        activity={activities?.get(selectedStage.id)}
                        draft={unsaved.drafts[selectedStage.id]}
                        onDraftChange={(change) => unsaved.change(selectedStage.id, change)}
                        onOpenAgent={pane.isShowingStage ? undefined : () => pane.show({ kind: "stage" })}
                        onAnswerAgent={answerAgentOf(selectedStage.id, selectedExecution)}
                        onOpenTasks={() => selectTab("tasks")}
                        onOpenStep={(nodeId) => selectTab(nodeTab(nodeId))}
                        onRequestRewindPrompt={askHolder}
                      />
                    </div>
                  )}
                  {tabKey === "tasks" && (
                    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                      <ManagedTaskPanel
                        workspaceId={workspaceId}
                        run={run}
                        tasks={tasks}
                        executions={executions}
                        actors={actors}
                        refresh={refresh}
                        highlightTaskId={highlightTaskId}
                        currentStep={currentNode && isWorkedOn(currentNode.kind.type)
                          ? { name: currentNode.name, onOpen: () => selectTab(nodeTab(currentNode.id)) } : null}
                        sessions={sessions}
                        onOpenTaskSession={(taskId) => pane.show({ kind: "task", taskId })}
                        onOpenTaskDiff={pane.showDiff}
                      />
                    </div>
                  )}
                  {tabKey === "graph" && (
                    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                      <RunGraphCanvas run={run} executions={executions} selectedId={graphNodeId} onSelect={openGraphNode} />
                    </div>
                  )}
                </div>

                {pane.isVisible && (
                  <aside aria-label={diffTask ? "Task diff" : "Sessions"} className="flex min-h-0 flex-col bg-surface">
                    {diffTask ? (
                      <TaskDiffPane
                        workspaceId={workspaceId}
                        run={run}
                        task={diffTask}
                        executions={executions}
                        actors={actors}
                        refresh={refresh}
                        onShowSession={() => pane.show({ kind: "task", taskId: diffTask.meta.id })}
                        onClose={pane.closeDiff}
                      />
                    ) : (
                      <SessionPane
                        workspaceId={workspaceId}
                        run={run}
                        executions={executions}
                        pane={pane}
                        action={action}
                        onPickSession={pickSession}
                      />
                    )}
                  </aside>
                )}
              </div>
            </div>

            {graphNode && graphExecution && (
              <StepView
                layout="panel"
                key={graphNode.id}
                workspaceId={workspaceId}
                run={run}
                node={graphNode}
                execution={graphExecution}
                actors={actors}
                refresh={refresh}
                onClose={() => setGraphNodeId(null)}
              />
            )}
          </>
        )}
      </div>
    </DialogFrame>
  );
}
