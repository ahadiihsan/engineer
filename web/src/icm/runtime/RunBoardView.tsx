import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  RiArrowDownSLine,
  RiCheckboxBlankLine,
  RiCheckboxFill,
  RiErrorWarningLine,
  RiFileList3Line,
  RiGitRepositoryLine,
  RiGlobalLine,
  RiFolder3Line,
  RiRefreshLine,
  RiSearchLine,
  RiSettings3Line,
  RiStackLine,
  RiTaskLine,
  RiAlertLine,
  RiAddLine,
} from "@remixicon/react";
import { Chip, type ChipColor } from "@/components/base/badges/chip";
import { Button } from "@/components/base/buttons/button";
import { CloseButton } from "@/components/base/buttons/close-button";
import { Input } from "@/components/base/input/input";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { Spinner } from "@/components/base/spinner/spinner";
import { Tab, TabList, TabPanel, Tabs } from "@/components/base/tabs/tabs";
import { Textarea } from "@/components/base/textarea/textarea";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { cx } from "@/utils/cx";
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
import { ManagedTaskPanel } from "./ManagedTaskPanel";
import { NodeDetailDrawer } from "./NodeDetailDrawer";
import { NodeStatus, RunGraphCanvas } from "./RunGraphCanvas";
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

function resolveColumnDotColor(group: string, index: number, total: number): string {
  const lower = group.toLowerCase();
  if (index === total - 1 || lower.includes("deliver") || lower.includes("done") || lower.includes("sign-off") || lower.includes("approval")) {
    return "bg-notification-success-foreground";
  }
  if (lower.includes("verif") || lower.includes("review") || lower.includes("qa")) {
    return "bg-status-yellow-text";
  }
  if (lower.includes("exec") || lower.includes("dev") || lower.includes("progress")) {
    return "bg-accent-500";
  }
  return "bg-text-tertiary";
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

function RunStartModal({
  workspaceId,
  defaultWorkflow,
  existingItem,
  onItem,
  onRefresh,
  onClose,
}: {
  workspaceId: string;
  defaultWorkflow?: WorkflowRefInfo | null;
  existingItem?: IcmWorkItem;
  onItem: (item: IcmWorkItem) => void;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const [items, setItems] = useState<WorkflowSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [wfKey, setWfKey] = useState<string | null>(
    defaultWorkflow ? workflowKey(defaultWorkflow) : null,
  );
  const [version, setVersion] = useState<string | null>(
    defaultWorkflow ? String(defaultWorkflow.latest_version) : null,
  );
  const [title, setTitle] = useState(existingItem?.title ?? "");
  const [objective, setObjective] = useState("");
  const [workType, setWorkType] = useState("feature");
  const [item, setItem] = useState(existingItem);
  const action = useRunAction(async () => onRefresh());
  const key = (workflow: WorkflowSummary) => `${workflow.scope}:${workflow.id}`;
  const workflow = items.find((entry) => key(entry) === wfKey);

  useEffect(() => {
    let active = true;
    icmApi.listWorkflows(workspaceId).then(
      (list) => {
        if (!active) return;
        const published = list.filter(({ versions }) => versions.length);
        setItems(published);
        if (!wfKey && published.length) {
          const preferred = (defaultWorkflow && published.find((w) => w.scope === defaultWorkflow.scope && w.id === defaultWorkflow.id))
            ?? published[0];
          setWfKey(key(preferred));
          setVersion(String(preferred.latest_version));
        }
        setLoading(false);
      },
      (err: unknown) => {
        if (active) {
          setLoadError(String(err));
          setLoading(false);
        }
      },
    );
    return () => { active = false; };
  }, [workspaceId, defaultWorkflow, wfKey]);

  async function start() {
    if (!workflow || !version) return;
    let current = item;
    const ok = await action.perform(async () => {
      if (!current) {
        current = await icmApi.createWorkItem(workspaceId, {
          title: title.trim(),
          objective: objective.trim(),
          work_type: workType.trim() || "feature",
        });
        setItem(current);
        onItem(current);
      }
      const run = await icmApi.createRun(workspaceId, current.id, {
        workflow_id: workflow.id,
        workflow_scope: workflow.scope,
        workflow_version: Number(version),
      });
      onItem(run.work_item);
    });
    if (ok) onClose();
  }

  return (
    <Modal isOpen onOpenChange={(open) => { if (!open && !action.busy) onClose(); }}>
      <ModalHeader
        title={existingItem ? "Start run" : "New work item & start run"}
        description={item?.title ?? `Workspace: ${workspaceId}`}
      />
      <ModalBody className="flex flex-col gap-3">
        <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
        {loadError && <ErrorNotice message={loadError} />}
        {!item && (
          <>
            <Input label="Title" size="small" value={title} onChange={setTitle} isDisabled={action.busy} />
            <Textarea label="Objective" size="small" rows={3} value={objective} onChange={setObjective} isDisabled={action.busy} />
            <Choice
              label="Work type"
              value={workType}
              options={[
                ["feature", "Feature"],
                ["issue", "Issue"],
                ["product", "Product / PRD"],
              ]}
              onChange={setWorkType}
              disabled={action.busy}
            />
          </>
        )}
        {loading ? <Spinner size="sm" aria-label="Loading published workflows" /> : items.length ? (
          <>
            <Choice
              label="Published workflow"
              value={wfKey}
              options={items.map((entry) => [key(entry), `${entry.name} (${readable(entry.scope)})`])}
              onChange={(id) => {
                setWfKey(id);
                setVersion(String(items.find((entry) => key(entry) === id)?.latest_version ?? ""));
              }}
              disabled={action.busy}
            />
            {workflow && (
              <Choice
                label="Published version"
                value={version}
                options={workflow.versions.map((number) => [String(number), `v${number}`])}
                onChange={setVersion}
                disabled={action.busy}
              />
            )}
          </>
        ) : !loadError && (
          <p className="text-body-2-regular text-text-secondary">
            Publish a workflow in Workflow Designer to start a run.
          </p>
        )}
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" disabled={action.busy} onClick={onClose}>Close</Button>
        <Button disabled={action.busy || (!item && !title.trim()) || !workflow || !version} onClick={() => void start()}>
          {item ? "Start run" : "Create & start run"}
        </Button>
      </ModalFooter>
    </Modal>
  );
}

function RunSurface({
  workspaceId,
  itemId,
  runId,
  change,
  actors,
  initialView = "graph",
  initialTaskId = null,
  onClose,
}: {
  workspaceId: string;
  itemId: string;
  runId: string;
  change: number;
  actors: ActorProfile[];
  initialView?: "graph" | "tasks";
  initialTaskId?: string | null;
  onClose: () => void;
}) {
  const [snapshot, setSnapshot] = useState<{ run: RunDetailDto; tasks: ManagedTask[] } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [nodeId, setNodeId] = useState<string | null>(null);
  const [view, setView] = useState<string>(initialView);
  const [highlightTaskId, setHighlightTaskId] = useState<string | null>(initialTaskId);
  const [reconciliation, setReconciliation] = useState<ReconciliationItem | null>(null);
  const [note, setNote] = useState("");
  const generation = useRef(0);
  const actor = useActor(workspaceId);
  const run = snapshot?.run;
  const executions = useMemo(() => run ? latestExecutions(run) : new Map<string, NodeExecution>(), [run]);

  const refresh = useCallback(async () => {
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

  useEffect(() => {
    setView(initialView);
    setHighlightTaskId(initialTaskId);
  }, [initialView, initialTaskId, runId]);

  const action = useRunAction(refresh);
  const execution = nodeId ? executions.get(nodeId) : undefined;
  const node = run?.workflow.nodes.find(({ id }) => id === nodeId);
  const unresolved = run?.reconciliation_items.filter((item) => !item.resolved) ?? [];

  return (
    <div
      role="dialog"
      aria-label={run ? `Run details for ${run.work_item.title}` : "Run details"}
      className="fixed inset-y-0 end-0 z-40 flex w-[760px] max-w-[calc(100%-32px)] flex-col border-s border-separator-border bg-background-primary-default shadow-xl xl:w-[920px]"
    >
      <header className="flex shrink-0 items-start justify-between gap-3 border-b border-separator-border px-5 py-3.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="rounded-md bg-background-secondary-default px-2 py-0.5 font-mono text-caption-2-medium text-text-secondary">
              {workspaceId}
            </span>
            {run && (
              <span className="font-mono text-caption-2-medium text-text-tertiary">
                {run.work_item.id}
              </span>
            )}
          </div>
          <h2 className="mt-1 truncate text-title-3-semibold text-text-primary">
            {run?.work_item.title ?? "Loading run…"}
          </h2>
          {run && (
            <p className="text-caption-1-regular text-text-secondary">
              {run.workflow.name} · v{run.workflow_version} · Epoch {run.epoch}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {run && (
            <Chip
              variant="caption"
              color={run.status === "completed" ? "lime" : run.status === "failed" ? "rose" : "neutral"}
            >
              {readable(run.status)}
            </Chip>
          )}
          <Button size="small" variant="secondary" disabled={action.busy} onClick={() => void action.reload()}>
            Refresh
          </Button>
          <CloseButton aria-label="Close run drawer" onClick={onClose} />
        </div>
      </header>

      {!snapshot || !run ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6">
          <ActionError error={action.error ?? error} busy={action.busy} refresh={() => void action.reload()} />
          {error ? (
            <Button size="small" variant="secondary" onClick={() => void action.reload()}>Reload run</Button>
          ) : (
            <Spinner size="md" aria-label="Loading run" />
          )}
        </div>
      ) : (
        <>
          <ActionError error={action.error ?? error} busy={action.busy} refresh={() => void action.reload()} />
          {unresolved.length > 0 && (
            <details open className="border-b border-separator-border bg-status-yellow-background px-4 py-2.5 text-status-yellow-text">
              <summary className="cursor-pointer text-body-2-semibold">
                Run reconciliation required ({unresolved.length})
              </summary>
              <ul className="mt-2 flex flex-col gap-1.5 text-caption-1-regular">
                {unresolved.map((item) => (
                  <li key={item.id} className="flex flex-wrap items-center gap-2">
                    <span>{item.description}</span>
                    <Button variant="secondary" size="xs" disabled={action.busy} onClick={() => { setNote(""); setReconciliation(item); }}>
                      Resolve
                    </Button>
                  </li>
                ))}
              </ul>
            </details>
          )}
          <Tabs selectedKey={view} onSelectionChange={(key) => setView(String(key))} className="flex min-h-0 flex-1 flex-col">
            <TabList aria-label="Run detail view" wrap={false} className="shrink-0 border-b border-separator-border px-4">
              <Tab id="graph">Runtime Graph</Tab>
              <Tab id="tasks" count={snapshot.tasks.length || undefined}>Managed Tasks</Tab>
            </TabList>
            <TabPanel id="graph" className="flex min-h-0 flex-1 flex-col">
              <RunGraphCanvas run={run} executions={executions} selectedId={nodeId} onSelect={setNodeId} />
            </TabPanel>
            <TabPanel id="tasks" className="flex min-h-0 flex-1 flex-col">
              <ManagedTaskPanel
                workspaceId={workspaceId}
                run={run}
                tasks={snapshot.tasks}
                executions={executions}
                actors={actors}
                refresh={refresh}
                highlightTaskId={highlightTaskId}
              />
            </TabPanel>
          </Tabs>
          {node && execution && (
            <NodeDetailDrawer
              key={node.id}
              workspaceId={workspaceId}
              run={run}
              node={node}
              execution={execution}
              actors={actors}
              refresh={refresh}
              onClose={() => setNodeId(null)}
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
  );
}

function WorkflowAssignmentsModal({
  assignments,
  onUpdated,
  onClose,
}: {
  assignments: WorkflowAssignmentsResponse;
  onUpdated: (next: WorkflowAssignmentsResponse) => void;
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
      <ModalFooter>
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
        className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg border border-border-button-default bg-background-primary-default px-3 text-body-2-medium text-text-primary shadow-2xs transition-colors duration-150 hover:border-border-button-hover hover:bg-background-secondary-default outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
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

export function RunBoardView({ workspaceId, workspaces }: {
  workspaceId: string;
  workspaces: WorkspaceSummary[];
}) {
  const [assignments, setAssignments] = useState<WorkflowAssignmentsResponse | null>(null);
  const [selectedWsIds, setSelectedWsIds] = useState<string[]>(() => (workspaceId ? [workspaceId] : []));
  const [boards, setBoards] = useState<Record<string, WorkspaceBoardResponse>>({});
  const [actorsByWs, setActorsByWs] = useState<Record<string, ActorProfile[]>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [change, setChange] = useState(0);
  const [assignmentsOpen, setAssignmentsOpen] = useState(false);
  const [createFor, setCreateFor] = useState<string | null>(null);
  const [activeRun, setActiveRun] = useState<{
    workspaceId: string;
    itemId: string;
    runId: string;
    initialView: "graph" | "tasks";
    initialTaskId: string | null;
  } | null>(null);
  const [startExisting, setStartExisting] = useState<{ workspaceId: string; item: IcmWorkItem } | null>(null);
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
  useEffect(() => {
    if (!selectedWsIds.length) return;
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
  }, [selectedWsIds, change]);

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
        // Place each managed task grouped under its parent work item in its executor/origin column
        for (const task of entry.tasks) {
          const col = resolveTaskColumn(task, entry, boardColumns, activeWfDef);
          tasksMap.get(col)?.push({ workspaceId: wsId, entry, task });
        }
        // Keep the parent work item card visible if its active node is NOT solely executing those tasks
        const activeCol = resolved.column;
        const hasTaskInSameCol = entry.tasks.some(
          (t) => resolveTaskColumn(t, entry, boardColumns, activeWfDef) === activeCol,
        );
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
      {/* Toolbar */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-separator-border bg-background-primary-default px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          {assignments && (
            <WorkspaceGroupPicker
              workspaces={assignments.workspaces}
              selectedIds={selectedWsIds}
              activeWfKey={activeWfKey}
              onToggle={toggleWorkspace}
              onSwitchGroup={switchGroup}
            />
          )}

          <button
            type="button"
            onClick={() => setAssignmentsOpen(true)}
            className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg border border-separator-border bg-background-secondary-default px-3 text-body-2-medium text-text-primary transition-colors duration-150 hover:border-border-button-hover hover:bg-background-secondary-hover outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
          >
            <RiStackLine aria-hidden className="size-4 text-foreground-icon-secondary" />
            <span>{activeWfInfo ? activeWfInfo.name : "No workflow assigned"}</span>
            {activeAnchorWs?.uses_global && (
              <Chip variant="caption" color="neutral" className="rounded-full px-1.5 py-0">Global</Chip>
            )}
            <RiSettings3Line aria-hidden className="size-3.5 text-foreground-icon-tertiary" />
          </button>

          {isMultiWs && (
            <span className="text-caption-1-medium text-text-tertiary">
              {selectedWsIds.join(", ")}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-56">
            <RiSearchLine aria-hidden className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-foreground-icon-tertiary" />
            <input
              type="search"
              aria-label="Filter runs and tasks"
              placeholder="Search items or tasks…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-9 w-full rounded-lg border border-border-button-default bg-background-primary-default ps-8 pe-3 text-body-2-regular text-text-primary placeholder:text-text-tertiary outline-none focus:border-border-button-active focus:ring-2 focus:ring-border-focus-ring"
            />
          </div>
          <Button
            size="small"
            variant="secondary"
            leadingIcon={RiRefreshLine}
            aria-label="Refresh runs board"
            onClick={() => setChange((v) => v + 1)}
          >
            Refresh
          </Button>
          <Button
            size="small"
            leadingIcon={RiAddLine}
            disabled={!primaryWsId}
            onClick={() => setCreateFor(primaryWsId)}
          >
            New work item
          </Button>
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
              const dot = resolveColumnDotColor(col, colIdx, boardColumns.length);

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
                  className="flex w-72 shrink-0 flex-col overflow-hidden rounded-2xl border border-separator-border bg-background-secondary-default lg:min-w-64 lg:flex-1"
                >
                  <header className="flex shrink-0 items-center justify-between gap-2 border-b border-separator-border px-3.5 py-2.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <span aria-hidden className={cx("size-2 shrink-0 rounded-full", dot)} />
                      <h2 className="truncate text-headline-semibold text-text-primary">{col}</h2>
                    </div>
                    <span className="rounded-md border border-separator-border bg-background-primary-default px-2 py-0.5 font-mono text-caption-1-medium text-text-secondary tabular-nums">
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
                            if (entry.run) {
                              setActiveRun({
                                workspaceId: wsId,
                                itemId: entry.work_item.id,
                                runId: entry.run.id,
                                initialView: "graph",
                                initialTaskId: null,
                              });
                            } else {
                              setStartExisting({ workspaceId: wsId, item: entry.work_item });
                            }
                          }}
                          className="group flex cursor-pointer flex-col gap-2 rounded-xl border border-separator-border bg-background-primary-default p-3.5 text-start shadow-2xs transition-colors duration-150 hover:border-border-button-hover outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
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
                              {entry.work_item.tags.slice(0, 2).map((tag) => (
                                <span key={tag} className="rounded-md border border-separator-border px-1.5 py-0.5 text-caption-2-medium text-text-tertiary">
                                  {tag}
                                </span>
                              ))}
                            </span>
                            {activeNode && (
                              <span className="ms-auto inline-flex items-center gap-1 text-caption-2-medium text-text-tertiary">
                                <span aria-hidden className={cx("size-1.5 rounded-full", dot)} />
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
                                initialView: "graph",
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
                                  className="flex cursor-pointer flex-col gap-2 rounded-lg border border-separator-border bg-background-primary-default p-3 text-start shadow-2xs transition-colors duration-150 hover:border-border-button-hover outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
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
                      <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-separator-border-strong px-4 py-8 text-center">
                        <RiFileList3Line aria-hidden className="size-5 text-foreground-icon-tertiary" />
                        <p className="text-caption-1-medium text-text-tertiary">No work items</p>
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

      {activeRun && (
        <RunSurface
          key={`${activeRun.workspaceId}:${activeRun.runId}`}
          workspaceId={activeRun.workspaceId}
          itemId={activeRun.itemId}
          runId={activeRun.runId}
          change={change}
          actors={actorsByWs[activeRun.workspaceId] ?? []}
          initialView={activeRun.initialView}
          initialTaskId={activeRun.initialTaskId}
          onClose={() => setActiveRun(null)}
        />
      )}

      {assignmentsOpen && assignments && (
        <WorkflowAssignmentsModal
          assignments={assignments}
          onUpdated={(next) => {
            setAssignments(next);
            setChange((v) => v + 1);
          }}
          onClose={() => setAssignmentsOpen(false)}
        />
      )}

      {createFor && (
        <RunStartModal
          workspaceId={createFor}
          defaultWorkflow={activeWfInfo}
          onItem={() => setChange((v) => v + 1)}
          onRefresh={() => setChange((v) => v + 1)}
          onClose={() => {
            setCreateFor(null);
            setChange((v) => v + 1);
          }}
        />
      )}

      {startExisting && (
        <RunStartModal
          workspaceId={startExisting.workspaceId}
          defaultWorkflow={activeWfInfo}
          existingItem={startExisting.item}
          onItem={() => setChange((v) => v + 1)}
          onRefresh={() => setChange((v) => v + 1)}
          onClose={() => {
            setStartExisting(null);
            setChange((v) => v + 1);
          }}
        />
      )}
    </div>
  );
}
