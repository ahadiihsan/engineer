import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/base/buttons/button";
import { Chip } from "@/components/base/badges/chip";
import { Input } from "@/components/base/input/input";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { Spinner } from "@/components/base/spinner/spinner";
import { Tab, TabList, TabPanel, Tabs } from "@/components/base/tabs/tabs";
import { Textarea } from "@/components/base/textarea/textarea";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import * as icmApi from "../api";
import { Choice, ErrorNotice, readable } from "../fields";
import type { ActorProfile, IcmWorkItem, ManagedTask, NodeDef, NodeExecution, ReconciliationItem, RunDetailDto, WorkflowSummary } from "../types";
import { ManagedTaskPanel, TaskBadges } from "./ManagedTaskPanel";
import { NodeDetailDrawer } from "./NodeDetailDrawer";
import { NodeStatus, RunGraphCanvas } from "./RunGraphCanvas";
import { ActionError, ActorFields, latestExecutions, taskOwner, useActor, useRunAction } from "./runActions";

function RunStartModal({ workspaceId, existingItem, onItem, onRefresh, onClose }: {
  workspaceId: string; existingItem?: IcmWorkItem; onItem: (item: IcmWorkItem) => void; onRefresh: () => void; onClose: () => void;
}) {
  const [items, setItems] = useState<WorkflowSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [workflowKey, setWorkflowKey] = useState<string | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [title, setTitle] = useState(existingItem?.title ?? "");
  const [objective, setObjective] = useState("");
  const [workType, setWorkType] = useState("");
  const [item, setItem] = useState(existingItem);
  const action = useRunAction(async () => onRefresh());
  const key = (workflow: WorkflowSummary) => `${workflow.scope}:${workflow.id}`;
  const workflow = items.find((entry) => key(entry) === workflowKey);

  useEffect(() => {
    let active = true;
    icmApi.listWorkflows(workspaceId).then(
      (list) => { if (active) { setItems(list.filter(({ versions }) => versions.length)); setLoading(false); } },
      (err: unknown) => { if (active) { setLoadError(String(err)); setLoading(false); } },
    );
    return () => { active = false; };
  }, [workspaceId]);

  async function start() {
    if (!workflow || !version) return;
    let current = item;
    const ok = await action.perform(async () => {
      if (!current) {
        current = await icmApi.createWorkItem(workspaceId, {
          title: title.trim(), objective: objective.trim(), work_type: workType.trim() || undefined,
        });
        setItem(current);
        onItem(current);
      }
      const run = await icmApi.createRun(workspaceId, current.id, {
        workflow_id: workflow.id, workflow_scope: workflow.scope, workflow_version: Number(version),
      });
      onItem(run.work_item);
    });
    if (ok) onClose();
  }

  return (
    <Modal isOpen onOpenChange={(open) => { if (!open && !action.busy) onClose(); }}>
      <ModalHeader title={existingItem ? "Start Run" : "New Work Item & Start Run"} description={item?.title} />
      <ModalBody className="flex flex-col gap-3">
        <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
        {loadError && <ErrorNotice message={loadError} />}
        {!item && <>
          <Input label="Title" size="small" value={title} onChange={setTitle} isDisabled={action.busy} />
          <Textarea label="Objective" size="small" rows={3} value={objective} onChange={setObjective} isDisabled={action.busy} />
          <Input label="Work type" size="small" value={workType} onChange={setWorkType} isDisabled={action.busy} />
        </>}
        {loading ? <Spinner size="sm" aria-label="Loading published workflows" /> : items.length ? <>
          <Choice label="Published workflow" value={workflowKey} options={items.map((entry) => [key(entry), `${entry.name} (${readable(entry.scope)})`])}
            onChange={(id) => {
              setWorkflowKey(id);
              setVersion(String(items.find((entry) => key(entry) === id)?.latest_version ?? ""));
            }} disabled={action.busy} />
          {workflow && <Choice label="Published version" value={version}
            options={workflow.versions.map((number) => [String(number), `v${number}`])}
            onChange={setVersion} disabled={action.busy} />}
        </> : !loadError && <p className="text-body-2-regular text-text-secondary">Publish a workflow in Workflow Designer to start a run.</p>}
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" disabled={action.busy} onClick={onClose}>Close</Button>
        <Button disabled={action.busy || (!item && !title.trim()) || !workflow || !version} onClick={() => void start()}>
          {item ? "Start Run" : "Create & Start Run"}
        </Button>
      </ModalFooter>
    </Modal>
  );
}

function BoardProjection({ run, tasks, executions, onNode, onTask }: {
  run: RunDetailDto; tasks: ManagedTask[]; executions: ReadonlyMap<string, NodeExecution>;
  onNode: (id: string) => void; onTask: (id: string) => void;
}) {
  const fade = useScrollFade();
  const columns = new Map<string, { nodes: NodeDef[]; tasks: ManagedTask[] }>();
  const groupName = (node: NodeDef) => node.board_group?.trim() || node.name;
  for (const node of run.workflow.nodes) {
    // Structural control nodes (start, decision, split, join, end) belong on the graph, not as empty board columns.
    if (node.kind.type !== "task" && node.kind.type !== "approval") continue;
    const group = groupName(node);
    if (!columns.has(group)) columns.set(group, { nodes: [], tasks: [] });
    if (["ready", "blocked", "running", "waiting_human", "awaiting_approval", "failed"].includes(executions.get(node.id)?.status ?? "")) {
      columns.get(group)?.nodes.push(node);
    }
  }
  for (const task of tasks) {
    const node = taskOwner(run.workflow, task) ?? run.workflow.nodes.find(({ id }) => id === task.meta.origin_node_id);
    const group = node ? groupName(node) : "Unassigned";
    if (!columns.has(group)) columns.set(group, { nodes: [], tasks: [] });
    columns.get(group)?.tasks.push(task);
  }
  return (
    <div className="relative min-h-0 flex-1">
      <div onScroll={fade.onScroll} className="flex h-full items-start gap-3 overflow-auto p-3">
        {[...columns].map(([group, column]) => <section key={group}
          className="flex w-64 shrink-0 flex-col gap-2 rounded-3xl border border-separator-border bg-background-secondary-default p-3">
          <h3 className="wrap-break-word text-headline-semibold">{group}</h3>
          {!column.nodes.length && !column.tasks.length && <p className="text-body-2-regular text-text-secondary">No active work</p>}
          {column.nodes.map((node) => {
            const execution = executions.get(node.id);
            return <Button key={node.id} variant="secondary" onClick={() => onNode(node.id)}
              className="h-auto w-full flex-col items-start gap-1 whitespace-normal p-3 text-start">
              <span className="wrap-break-word">{node.name}</span>
              <div className="flex flex-wrap gap-1">
                <NodeStatus execution={execution} />
                {execution && <Chip variant="caption" color="soft">Attempt {execution.attempt}</Chip>}
              </div>
            </Button>;
          })}
          {column.tasks.map((task) => <Button key={task.meta.id} variant="secondary" onClick={() => onTask(task.meta.id)}
            className="h-auto w-full flex-col items-start gap-1 whitespace-normal p-3 text-start">
            <span className="wrap-break-word">{task.meta.title}</span>
            <TaskBadges task={task} record={run.execution_state.tasks[task.meta.id]} />
          </Button>)}
        </section>)}
      </div>
      <ScrollFade progress={fade.progress} surfaceClassName="from-background-full" />
    </div>
  );
}

function RunSurface({ workspaceId, itemId, runId, change, actors }: {
  workspaceId: string; itemId: string; runId: string; change: number; actors: ActorProfile[];
}) {
  const [snapshot, setSnapshot] = useState<{ run: RunDetailDto; tasks: ManagedTask[] } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [nodeId, setNodeId] = useState<string | null>(null);
  const [view, setView] = useState("graph");
  const [highlightTaskId, setHighlightTaskId] = useState<string | null>(null);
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
      const [run, tasks] = await Promise.all([icmApi.getRun(workspaceId, runId, query), icmApi.listTasks(workspaceId, runId, query)]);
      if (request === generation.current) {
        setSnapshot({ run, tasks });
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

  const action = useRunAction(refresh);
  if (!snapshot || !run) return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-4">
      <ActionError error={action.error ?? error} busy={action.busy} refresh={() => void action.reload()} />
      {error ? <Button size="small" variant="secondary" onClick={() => void action.reload()}>Reload Run</Button>
        : <Spinner size="md" aria-label="Loading run" />}
    </div>
  );

  const execution = nodeId ? executions.get(nodeId) : undefined;
  const node = run.workflow.nodes.find(({ id }) => id === nodeId);
  const unresolved = run.reconciliation_items.filter((item) => !item.resolved);
  return (
    <section aria-label="Selected run" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex flex-wrap items-start justify-between gap-2 border-b border-separator-border bg-background-primary-default px-4 py-3">
        <div className="min-w-0">
          <h2 className="wrap-break-word text-title-3-semibold">{run.work_item.title}</h2>
          <p className="text-body-2-regular text-text-secondary">{run.workflow.name} · v{run.workflow_version} · Epoch {run.epoch}</p>
        </div>
        <div className="flex items-center gap-2">
          <Chip variant="caption" color={run.status === "completed" ? "lime" : run.status === "failed" ? "rose" : "neutral"}>{readable(run.status)}</Chip>
          <Button size="small" variant="secondary" disabled={action.busy} onClick={() => void action.reload()}>Refresh</Button>
        </div>
      </header>
      <ActionError error={action.error ?? error} busy={action.busy} refresh={() => void action.reload()} />
      {!!unresolved.length && <details open className="border-b border-separator-border bg-status-yellow-background p-3 text-status-yellow-text">
        <summary className="cursor-pointer text-body-medium">Run reconciliation required ({unresolved.length})</summary>
        <ReconciliationList items={unresolved} busy={action.busy} onResolve={(item) => { setNote(""); setReconciliation(item); }} />
      </details>}
      <Tabs selectedKey={view} onSelectionChange={(key) => setView(String(key))} className="flex min-h-0 flex-1 flex-col">
        <TabList aria-label="Run view" wrap className="shrink-0 border-b border-separator-border px-3">
          <Tab id="graph">Runtime Graph</Tab>
          <Tab id="board">Board Projection</Tab>
          <Tab id="tasks">Managed Tasks</Tab>
        </TabList>
        <TabPanel id="graph" className="flex min-h-0 flex-1 flex-col">
          <RunGraphCanvas run={run} executions={executions} selectedId={nodeId} onSelect={setNodeId} />
        </TabPanel>
        <TabPanel id="board" className="flex min-h-0 flex-1 flex-col">
          <BoardProjection run={run} tasks={snapshot.tasks} executions={executions} onNode={setNodeId}
            onTask={(id) => { setHighlightTaskId(id); setView("tasks"); }} />
        </TabPanel>
        <TabPanel id="tasks" className="flex min-h-0 flex-1 flex-col">
          <ManagedTaskPanel workspaceId={workspaceId} run={run} tasks={snapshot.tasks} executions={executions}
            actors={actors} refresh={refresh} highlightTaskId={highlightTaskId} />
        </TabPanel>
      </Tabs>
      {node && execution && <NodeDetailDrawer key={node.id} workspaceId={workspaceId} run={run} node={node}
        execution={execution} actors={actors} refresh={refresh} onClose={() => setNodeId(null)} />}
      {reconciliation && <Modal isOpen onOpenChange={(open) => { if (!open && !action.busy) setReconciliation(null); }}>
        <ModalHeader title="Resolve Reconciliation" description={reconciliation.description} />
        <ModalBody className="flex flex-col gap-3">
          <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
          <ActorFields actors={actors} actor={actor} disabled={action.busy} />
          <Textarea label="Resolution note" size="small" rows={3} value={note} onChange={setNote} isDisabled={action.busy} />
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" disabled={action.busy} onClick={() => setReconciliation(null)}>Cancel</Button>
          <Button disabled={action.busy || !actor.actorId.trim()} onClick={async () => {
            const ok = await action.perform(() => icmApi.resolveReconciliation(workspaceId, run.id, reconciliation.id, {
              actor_id: actor.actorId.trim(), note: note.trim(),
            }, { work_item_id: itemId }));
            if (ok) setReconciliation(null);
          }}>Resolve</Button>
        </ModalFooter>
      </Modal>}
    </section>
  );
}

function ReconciliationList({ items, busy, onResolve }: {
  items: ReconciliationItem[]; busy: boolean; onResolve: (item: ReconciliationItem) => void;
}) {
  const fade = useScrollFade();
  return <div className="relative">
    <ul onScroll={fade.onScroll} className="flex max-h-28 flex-col gap-2 overflow-auto p-2 text-body-2-regular">
      {items.map((item) => <li key={item.id} className="flex flex-wrap items-center gap-2">
        <span>{item.description}</span>
        <Button variant="secondary" size="xs" disabled={busy} onClick={() => onResolve(item)}>Resolve</Button>
      </li>)}
    </ul>
    <ScrollFade progress={fade.progress} surfaceClassName="from-status-yellow-background" />
  </div>;
}

export function RunBoardView({ workspaceId }: { workspaceId: string }) {
  return <WorkspaceRuns key={workspaceId} workspaceId={workspaceId} />;
}

function WorkspaceRuns({ workspaceId }: { workspaceId: string }) {
  const [items, setItems] = useState<IcmWorkItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [create, setCreate] = useState<"new" | "existing" | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [actors, setActors] = useState<ActorProfile[]>([]);
  const [change, setChange] = useState(0);
  const fade = useScrollFade();
  const selected = items.find(({ id }) => id === selectedId);
  const itemRevision = useRef(0);

  useEffect(() => {
    const url = new URLSearchParams({ workspace: workspaceId, icm: "true" });
    const events = new EventSource(`/api/events?${url}`);
    let timer: number | undefined;
    function scheduleRefresh() {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setChange((value) => value + 1), 150);
    }
    events.onmessage = scheduleRefresh;
    events.onopen = scheduleRefresh;
    return () => {
      window.clearTimeout(timer);
      events.close();
    };
  }, [workspaceId]);

  useEffect(() => {
    const request = ++itemRevision.current;
    let active = true;
    icmApi.listWorkItems(workspaceId).then(
      (result) => {
        if (!active || request !== itemRevision.current) return;
        setItems(result);
        setSelectedId((id) => result.some((item) => item.id === id) ? id : (result[0]?.id ?? null));
        setError("");
        setLoading(false);
      },
      (err: unknown) => {
        if (!active || request !== itemRevision.current) return;
        setError(String(err));
        setLoading(false);
      },
    );
    return () => { active = false; };
  }, [workspaceId, change]);

  useEffect(() => {
    let active = true;
    icmApi.getActors(workspaceId).then(
      (directory) => { if (active) setActors(directory.actors); },
      () => {}, // Actor IDs remain available for manual entry.
    );
    return () => { active = false; };
  }, [workspaceId]);

  function showItem(item: IcmWorkItem) {
    itemRevision.current++;
    setItems((old) => [item, ...old.filter(({ id }) => id !== item.id)]);
    setSelectedId(item.id);
  }
  return (
    <div className="flex h-full min-h-0 bg-background-full text-text-primary">
      <aside aria-label="ICM work items" className="flex w-56 shrink-0 flex-col border-e border-separator-border bg-background-primary-default">
        <header className="flex flex-col gap-2 border-b border-separator-border p-3">
          <h2 className="text-headline-semibold">Work Items</h2>
          <Button size="small" onClick={() => setCreate("new")} className="h-auto whitespace-normal">+ New Work Item &amp; Start Run</Button>
        </header>
        <div className="relative min-h-0 flex-1">
          <div onScroll={fade.onScroll} className="flex h-full flex-col gap-2 overflow-y-auto p-3">
            {error && <>
              <ErrorNotice message={error} />
              <Button size="small" variant="secondary" onClick={() => setChange((value) => value + 1)}>Retry</Button>
            </>}
            {loading && <Spinner size="sm" aria-label="Loading ICM work items" />}
            {!loading && !error && !items.length && <p className="text-body-2-regular text-text-secondary">No ICM work items yet.</p>}
            {items.map((item) => <Button key={item.id} size="small" variant={item.id === selectedId ? "secondary" : "ghost"}
              aria-pressed={item.id === selectedId} className="h-auto min-w-0 justify-start py-2 text-start"
              onClick={() => setSelectedId(item.id)}><span className="truncate">{item.title}</span></Button>)}
          </div>
          <ScrollFade progress={fade.progress} />
        </div>
      </aside>
      {selected?.active_run_id ? <RunSurface key={`${selected.id}:${selected.active_run_id}`} workspaceId={workspaceId}
        itemId={selected.id} runId={selected.active_run_id} change={change} actors={actors} />
        : <section className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 p-4 text-center">
          {selected ? <>
            <h2 className="text-title-3-semibold">{selected.title}</h2>
            <p className="text-body-2-regular text-text-secondary">No run has started for this work item.</p>
            <Button size="small" onClick={() => setCreate("existing")}>Start Run</Button>
          </> : <p className="text-body-regular text-text-secondary">Select or create an ICM work item.</p>}
        </section>}
      {create && <RunStartModal workspaceId={workspaceId} existingItem={create === "existing" ? selected : undefined}
        onItem={showItem} onRefresh={() => setChange((value) => value + 1)} onClose={() => { setCreate(null); setChange((version) => version + 1); }} />}
    </div>
  );
}
