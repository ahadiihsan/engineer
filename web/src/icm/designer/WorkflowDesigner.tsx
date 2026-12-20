import { useEffect, useRef, useState } from "react";
import { Background, Controls, MiniMap, ReactFlow, type OnNodesChange, type ReactFlowInstance } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { Button } from "@/components/base/buttons/button";
import { Chip } from "@/components/base/badges/chip";
import { Input } from "@/components/base/input/input";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { Textarea } from "@/components/base/textarea/textarea";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import * as icmApi from "../api";
import { Choice, ErrorNotice, readable } from "../fields";
import type { ActorProfile, EdgeDef, NodeDef, NodeKind, PolicyScope, PolicySummary, ValidationResponse, WorkflowDef, WorkflowSummary, WorkspaceCatalogDto } from "../types";
import { ContextPreviewModal } from "./ContextPreviewModal";
import { flowEdge, flowNode, nodeLabels, nodeTypes, type FlowNode } from "./CustomNodes";
import { EdgeConditionModal } from "./EdgeConditionModal";
import { NodeInspector } from "./NodeInspector";

const templates = [
  ["builtin_parity", "Built-in parity"],
  ["product_prd", "Product PRD"],
  ["fullstack_parallel", "Full-stack parallel"],
] as const;

function workflowKey(workflow: { scope: PolicyScope; id: string }) {
  return `${workflow.scope}:${workflow.id}`;
}

function newNode(type: NodeKind["type"], x: number, y: number): NodeDef {
  return {
    id: `${type}-${crypto.randomUUID().slice(0, 8)}`, name: nodeLabels[type],
    description: "", instructions: "", instruction_constraints: [],
    kind: type === "join" ? { type, policy: { mode: "all_activated" } } : { type },
    context: { policy_refs: [], mount: [], reference: [], exclude: [], fresh_session: true, drift_policy: "warn_and_continue" },
    participant: type === "task" || type === "approval" ? { kind: "human" } : { kind: "system" },
    profile: "cognitive", requires_repo: false, targets: [], task_policy: { internal_tasks: [] },
    inputs: [], outputs: [], governance: {
      approval_required: type === "approval", approver_roles: [], allow_unlisted_ancestor_revision: false,
    },
    position_x: x, position_y: y,
  };
}

function NewWorkflowModal({ mode, busy, error, workflows, onClose, onCreate }: {
  mode: "blank" | "template"; busy: boolean; error: string; workflows: WorkflowSummary[];
  onClose: () => void;
  onCreate: (scope: PolicyScope, id: string, name: string, template: string) => void;
}) {
  const [scope, setScope] = useState<PolicyScope>("workspace");
  const [name, setName] = useState("");
  const [id, setId] = useState("");
  const [template, setTemplate] = useState<string>("builtin_parity");
  const label = name.trim() || (mode === "template" ? templates.find(([key]) => key === template)?.[1] ?? "" : "");
  const slug = id.trim() || label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 128);
  const duplicate = workflows.some((workflow) => workflow.scope === scope && workflow.id === slug);
  return (
    <Modal isOpen isDismissable={!busy} onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <ModalHeader title={mode === "blank" ? "New Blank Workflow" : "Install Workflow Template"}
        description={mode === "template" ? "Installs a published version and any required context policies." : undefined} />
      <ModalBody className="flex flex-col gap-3">
        {error && <ErrorNotice message={error} />}
        {mode === "template" && <Choice label="Template" value={template} options={templates} onChange={setTemplate} disabled={busy} />}
        <Choice label="Scope" value={scope} options={[["workspace", "Workspace"], ["global", "Global"]]} onChange={setScope} disabled={busy} />
        <Input label="Workflow name" size="small" value={name} placeholder={label} onChange={setName} isDisabled={busy} />
        <Input label="Workflow ID" size="small" value={id} placeholder={slug} onChange={setId} isDisabled={busy}
          isInvalid={duplicate} hint={duplicate ? "That workflow ID already exists in this scope." : undefined} />
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button disabled={busy || !label || duplicate || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(slug)}
          onClick={() => onCreate(scope, slug, label, template)}>{mode === "blank" ? "Create Draft" : "Install Template"}</Button>
      </ModalFooter>
    </Modal>
  );
}

export function WorkflowDesigner({ workspaceId }: { workspaceId: string }) {
  return <Designer key={workspaceId} workspaceId={workspaceId} />;
}

function Designer({ workspaceId }: { workspaceId: string }) {
  const [workflows, setWorkflows] = useState<WorkflowSummary[]>([]);
  const [policies, setPolicies] = useState<PolicySummary[]>([]);
  const [actors, setActors] = useState<ActorProfile[]>([]);
  const [catalog, setCatalog] = useState<WorkspaceCatalogDto | null>(null);
  const [draft, setDraft] = useState<WorkflowDef | null>(null);
  const [dirty, setDirty] = useState(false);
  const [unsavedNew, setUnsavedNew] = useState(false);
  const [issuesVisible, setIssuesVisible] = useState(true);
  const [validation, setValidation] = useState<ValidationResponse | null>(null);
  const [nodeId, setNodeId] = useState<string | null>(null);
  const [edgeEdit, setEdgeEdit] = useState<EdgeDef | null>(null);
  const [preview, setPreview] = useState<NodeDef | null>(null);
  const [createMode, setCreateMode] = useState<"blank" | "template" | null>(null);
  const [confirm, setConfirm] = useState<(() => void) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const flow = useRef<ReactFlowInstance<FlowNode> | null>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const issueFade = useScrollFade();
  const selectedNode = draft?.nodes.find(({ id }) => id === nodeId);
  const selectedWorkflow = draft && workflows.find((workflow) => workflowKey(workflow) === workflowKey(draft));

  useEffect(() => {
    let active = true;
    Promise.allSettled([
      icmApi.listWorkflows(workspaceId),
      icmApi.listPolicies(workspaceId),
      icmApi.getActors(workspaceId),
      icmApi.getWorkspaceCatalog(workspaceId),
    ]).then(([definitions, contextPolicies, directory, wsCatalog]) => {
      if (!active) return;
      if (definitions.status === "fulfilled") setWorkflows(definitions.value);
      if (contextPolicies.status === "fulfilled") setPolicies(contextPolicies.value);
      if (directory.status === "fulfilled") setActors(directory.value.actors);
      if (wsCatalog.status === "fulfilled") setCatalog(wsCatalog.value);
      const failures = [definitions, contextPolicies, directory].filter((result) => result.status === "rejected");
      if (failures.length) setError(failures.map((result) => String(result.reason)).join("\n"));
    });
    return () => { active = false; };
  }, [workspaceId]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  async function runAction(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function replaceDraft(workflow: WorkflowDef, newDraft = false) {
    setDraft(workflow);
    setDirty(newDraft);
    setUnsavedNew(newDraft);
    setNodeId(null);
    setValidation(null);
  }

  function confirmDiscard(action: () => void) {
    if (dirty) setConfirm(() => action);
    else action();
  }

  function updateDraft(update: (current: WorkflowDef) => WorkflowDef, affectsValidation = true) {
    setDraft((current) => current ? update(current) : current);
    setDirty(true);
    setNotice("");
    if (affectsValidation) setValidation(null);
  }

  async function persist(current: WorkflowDef) {
    const saved = unsavedNew
      ? await icmApi.createWorkflow({ workspace: workspaceId, workflow: current })
      : await icmApi.saveWorkflowDraft(workspaceId, current.scope, current.id, current);
    setDraft(saved);
    setDirty(false);
    setUnsavedNew(false);
    setWorkflows((previous) => [
      ...previous.filter((item) => workflowKey(item) !== workflowKey(saved)),
      {
        id: saved.id, scope: saved.scope, name: saved.name, description: saved.description,
        has_draft: true, latest_version: selectedWorkflow?.latest_version ?? null,
        versions: selectedWorkflow?.versions ?? [], updated_at: saved.updated_at,
      },
    ].sort((a, b) => workflowKey(a).localeCompare(workflowKey(b))));
    return saved;
  }

  async function validate(current: WorkflowDef) {
    const result = await icmApi.validateWorkflow(workspaceId, current.scope, current.id, current);
    setValidation(result);
    setIssuesVisible(true);
    return result.valid;
  }

  function create(scope: PolicyScope, id: string, name: string, template: string) {
    if (createMode === "blank") {
      replaceDraft({ id, scope, name, description: "", version: 0, nodes: [], edges: [] }, true);
      setNotice("");
      setError("");
      setCreateMode(null);
    } else {
      void runAction(async () => {
        const installed = await icmApi.installWorkflowFromTemplate({ workspace: workspaceId, template_id: template, workflow_id: id, name, scope });
        replaceDraft(installed.workflow);
        setCreateMode(null);
        setNotice(`Installed ${name} v${installed.workflow.version}.`);
        const [updatedWorkflows, updatedPolicies] = await Promise.all([icmApi.listWorkflows(workspaceId), icmApi.listPolicies(workspaceId)]);
        setWorkflows(updatedWorkflows);
        setPolicies(updatedPolicies);
      });
    }
  }

  function selectWorkflow(key: string) {
    const summary = workflows.find((item) => workflowKey(item) === key);
    if (!summary || (draft && key === workflowKey(draft))) return;
    confirmDiscard(() => void runAction(async () => {
      const workflow = summary.has_draft
        ? await icmApi.getWorkflowDraft(workspaceId, summary.scope, summary.id)
        : await icmApi.getWorkflowVersion(workspaceId, summary.scope, summary.id, summary.latest_version!);
      replaceDraft(workflow);
    }));
  }

  function addNode(type: NodeKind["type"]) {
    const bounds = canvas.current?.getBoundingClientRect();
    const placement = bounds && flow.current?.screenToFlowPosition({ x: bounds.left + bounds.width / 2 - 80, y: bounds.top + bounds.height / 2 - 50 });
    const node = newNode(type, placement?.x ?? 0, placement?.y ?? 0);
    while (draft?.nodes.some((existing) => Math.abs(existing.position_x - node.position_x) < 160 && Math.abs(existing.position_y - node.position_y) < 104)) {
      node.position_y += 108;
    }
    updateDraft((current) => ({ ...current, nodes: [...current.nodes, node] }));
    setNodeId(node.id);
  }

  const onNodesChange: OnNodesChange<FlowNode> = (changes) => {
    if (busy) return;
    const positions = new Map([...changes].flatMap((change) => change.type === "position" && change.position ? [[change.id, change.position] as const] : []));
    if (!positions.size) return;
    updateDraft((current) => ({
      ...current,
      nodes: current.nodes.map((node) => {
        const position = positions.get(node.id);
        return position ? { ...node, position_x: position.x, position_y: position.y } : node;
      }),
    }), false);
  };

  function autoLayout() {
    if (!draft) return;
    const depth = new Map<string, number>();
    const incoming = new Map<string, number>();
    const adj = new Map<string, string[]>();
    for (const node of draft.nodes) {
      incoming.set(node.id, 0);
      adj.set(node.id, []);
    }
    for (const edge of draft.edges) {
      if (edge.kind !== "forward") continue;
      if (!incoming.has(edge.to) || !adj.has(edge.from)) continue;
      adj.get(edge.from)!.push(edge.to);
      incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);
    }
    const queue = draft.nodes.filter((n) => (incoming.get(n.id) ?? 0) === 0).map((n) => n.id);
    for (const id of queue) depth.set(id, 0);
    for (let i = 0; i < queue.length; i++) {
      const u = queue[i];
      const du = depth.get(u) ?? 0;
      for (const v of adj.get(u) ?? []) {
        depth.set(v, Math.max(depth.get(v) ?? 0, du + 1));
        const rem = (incoming.get(v) ?? 1) - 1;
        incoming.set(v, rem);
        if (rem === 0) queue.push(v);
      }
    }
    const columns = new Map<number, string[]>();
    for (const node of draft.nodes) {
      const col = depth.get(node.id) ?? 0;
      const list = columns.get(col) ?? [];
      list.push(node.id);
      columns.set(col, list);
    }
    const pos = new Map<string, { x: number; y: number }>();
    for (const [col, ids] of columns) {
      const totalH = (ids.length - 1) * 160;
      ids.forEach((id, idx) => {
        pos.set(id, { x: col * 280 + 40, y: 200 - totalH / 2 + idx * 160 });
      });
    }
    updateDraft(
      (current) => ({
        ...current,
        nodes: current.nodes.map((node) => {
          const p = pos.get(node.id);
          return p ? { ...node, position_x: p.x, position_y: p.y } : node;
        }),
      }),
      false,
    );
    window.setTimeout(() => void flow.current?.fitView({ padding: 0.2, duration: 200 }), 30);
  }

  function focusNode(id: string) {
    setNodeId(id);
    const node = flow.current?.getNode(id);
    if (node) void flow.current?.fitView({ nodes: [node], minZoom: 0.8, maxZoom: 1.1, duration: 180 });
  }

  const options: Array<[string, string]> = workflows.map((item) => [workflowKey(item), `${item.name} (${readable(item.scope)})`]);
  if (draft && !selectedWorkflow) options.push([workflowKey(draft), `${draft.name} (${readable(draft.scope)})`]);
  const issues = validation?.issues ?? [];
  const nextVersion = (selectedWorkflow?.latest_version ?? 0) + 1;
  return (
    <div className="flex h-full min-h-0 flex-col bg-background-full text-text-primary">
      <header className="flex flex-wrap items-end gap-2 border-b border-separator-border bg-background-primary-default p-3">
        <Choice label="Workflow" value={draft ? workflowKey(draft) : null} options={options}
          placeholder="Select a workflow" onChange={selectWorkflow} disabled={busy} />
        <Button variant="secondary" size="small" disabled={busy} onClick={() => confirmDiscard(() => { setError(""); setCreateMode("blank"); })}>+ New Blank</Button>
        <Button variant="secondary" size="small" disabled={busy} onClick={() => confirmDiscard(() => { setError(""); setCreateMode("template"); })}>+ From Template</Button>
        <div className="ms-auto flex flex-wrap items-center gap-2">
          {dirty && <Chip variant="caption" color="yellow">Unsaved changes</Chip>}
          <Button variant="secondary" size="small" disabled={busy || !draft || !draft.nodes.length} onClick={autoLayout}>Auto-Layout</Button>
          <Button variant="secondary" size="small" disabled={busy || !draft} onClick={() => {
            if (draft) void runAction(async () => { await validate(draft); });
          }}>Validate</Button>
          <Button variant="secondary" size="small" disabled={busy || !draft || !dirty} onClick={() => {
            if (draft) void runAction(async () => { await persist(draft); setNotice("Draft saved."); });
          }}>Save Draft</Button>
          <Button size="small" disabled={busy || !draft || validation?.valid === false} onClick={() => {
            if (!draft) return;
            void runAction(async () => {
              if (!await validate(draft)) return;
              // A published-only definition still needs a draft before publishing.
              if (dirty || !selectedWorkflow?.has_draft) await persist(draft);
              const published = await icmApi.publishWorkflow(workspaceId, draft.scope, draft.id);
              setDraft(published);
              setNotice(`Published v${published.version}.`);
              setWorkflows(await icmApi.listWorkflows(workspaceId));
            });
          }}>Publish v{nextVersion}</Button>
        </div>
      </header>
      {error && !createMode && <ErrorNotice message={error} />}
      {notice && <p role="status" className="px-3 py-2 text-body-2-regular text-text-secondary">{notice}</p>}
      {validation && issuesVisible && <section aria-label="Validation issues" className="border-b border-separator-border bg-background-primary-default px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <span role="status" className="text-body-medium">{issues.length ? `${issues.length} validation ${issues.length === 1 ? "issue" : "issues"}` : "Workflow is valid"}</span>
          <Button size="xs" variant="ghost" disabled={busy} onClick={() => setIssuesVisible(false)}>Dismiss</Button>
        </div>
        {!!issues.length && <div className="relative">
          <ul onScroll={issueFade.onScroll} className="flex max-h-32 flex-col gap-1 overflow-y-auto">
            {issues.map((issue, index) => {
              const edge = draft?.edges.find(({ id }) => id === issue.edge_id);
              return <li key={index} className="flex items-center gap-2 text-body-2-regular">
                <Chip variant="caption" color={issue.severity === "error" ? "rose" : "yellow"}>{readable(issue.severity)}</Chip>
                {edge || issue.node_id ? <Button size="xs" variant="ghost" disabled={busy} onClick={() => {
                  if (edge) setEdgeEdit(edge);
                  else if (issue.node_id) focusNode(issue.node_id);
                }} className="h-auto whitespace-normal text-start">{issue.message}</Button> : issue.message}
              </li>;
            })}
          </ul>
          <ScrollFade progress={issueFade.progress} surfaceClassName="from-background-primary-default" />
        </div>}
      </section>}
      {draft ? <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside aria-label="Node palette" className="flex w-40 shrink-0 flex-col gap-2 border-e border-separator-border bg-background-full p-3">
          <fieldset disabled={busy} inert={busy} className="flex min-w-0 flex-col gap-2">
            <legend className="mb-2 text-headline-semibold">Nodes</legend>
            {(Object.entries(nodeLabels) as Array<[NodeKind["type"], string]>).map(([type, label]) =>
              <Button key={type} size="small" variant="secondary" onClick={() => addNode(type)}>+ {label}</Button>)}
            <Input label="Workflow name" size="small" value={draft.name} onChange={(name) => updateDraft((current) => ({ ...current, name }))} />
            <Textarea label="Description" size="small" rows={3} value={draft.description}
              onChange={(description) => updateDraft((current) => ({ ...current, description }))} />
          </fieldset>
        </aside>
        <div ref={canvas} className="min-w-0 flex-1 bg-background-secondary-default">
          <ReactFlow<FlowNode> key={workflowKey(draft)} nodeTypes={nodeTypes} fitView minZoom={0.1}
            onInit={(instance) => { flow.current = instance; }}
            nodes={draft.nodes.map((node) => ({
              ...flowNode(node, { invalid: issues.some((issue) => issue.severity === "error" && issue.node_id === node.id) }),
              selected: node.id === nodeId,
            }))}
            edges={draft.edges.map((edge) => flowEdge(edge, undefined, edgeEdit?.id === edge.id, issues.some((issue) => issue.severity === "error" && issue.edge_id === edge.id)))}
            onNodesChange={onNodesChange}
            onNodeClick={(_, node) => setNodeId(node.id)}
            onNodeDoubleClick={(_, node) => focusNode(node.id)}
            onPaneClick={() => setNodeId(null)}
            onEdgeClick={(_, edge) => {
              if (!busy) setEdgeEdit(draft.edges.find(({ id }) => id === edge.id) ?? null);
            }}
            onConnect={({ source, target }) => {
              if (!busy && source && target && source !== target) {
                setEdgeEdit({ id: `edge-${crypto.randomUUID().slice(0, 8)}`, from: source, to: target, kind: "forward", priority: 0, is_default: false });
              }
            }}
            nodesDraggable={!busy} nodesConnectable={!busy} edgesReconnectable={false} deleteKeyCode={null}
            connectionLineStyle={{ stroke: "var(--color-accent-500)" }}
          >
            <Background color="var(--color-separator-border)" gap={20} />
            <MiniMap pannable zoomable className="!bg-background-primary-default !border !border-separator-border !rounded-lg" />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>
        {selectedNode && <div inert={busy} className="flex min-h-0 w-96 max-w-[42%] shrink-0">
          <NodeInspector key={selectedNode.id} node={selectedNode} nodes={draft.nodes} policies={policies} actors={actors} catalog={catalog}
            onChange={(patch) => updateDraft((current) => ({
              ...current, nodes: current.nodes.map((node) => node.id === selectedNode.id ? { ...node, ...patch } : node),
            }))}
            onPreview={() => setPreview(selectedNode)}
            onRemove={() => {
              updateDraft((current) => ({
                ...current,
                nodes: current.nodes.filter((node) => node.id !== selectedNode.id),
                edges: current.edges.filter((edge) => edge.from !== selectedNode.id && edge.to !== selectedNode.id),
              }));
              setNodeId(null);
            }} />
        </div>}
      </div> : <div className="grid min-h-0 flex-1 place-items-center p-4 text-body-regular text-text-secondary">Select a workflow or create a draft.</div>}
      {createMode && <NewWorkflowModal mode={createMode} busy={busy} error={error} workflows={workflows} onClose={() => setCreateMode(null)} onCreate={create} />}
      {confirm && <Modal isOpen onOpenChange={(open) => { if (!open) setConfirm(null); }}>
        <ModalHeader title="Discard unsaved workflow changes?" />
        <ModalFooter>
          <Button variant="secondary" onClick={() => setConfirm(null)}>Keep Editing</Button>
          <Button onClick={() => { setConfirm(null); confirm(); }}>Discard Changes</Button>
        </ModalFooter>
      </Modal>}
      {edgeEdit && draft && <EdgeConditionModal key={edgeEdit.id} edge={edgeEdit} nodes={draft.nodes}
        onClose={() => setEdgeEdit(null)} onRemove={() => {
          if (draft.edges.some(({ id }) => id === edgeEdit.id)) {
            updateDraft((current) => ({ ...current, edges: current.edges.filter(({ id }) => id !== edgeEdit.id) }));
          }
          setEdgeEdit(null);
        }}
        onSave={(edge) => {
          updateDraft((current) => ({
            ...current,
            edges: current.edges.some(({ id }) => id === edge.id)
              ? current.edges.map((old) => old.id === edge.id ? edge : old) : [...current.edges, edge],
          }));
          setEdgeEdit(null);
        }} />}
      {preview && <ContextPreviewModal node={preview} workspaceId={workspaceId} onClose={() => setPreview(null)} />}
    </div>
  );
}
