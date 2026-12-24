import { useEffect, useState } from "react";
import { Button } from "@/components/base/buttons/button";
import { Chip } from "@/components/base/badges/chip";
import { Input } from "@/components/base/input/input";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { Spinner } from "@/components/base/spinner/spinner";
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from "@/components/base/table/table";
import { Tab, TabList, TabPanel, Tabs } from "@/components/base/tabs/tabs";
import { Textarea } from "@/components/base/textarea/textarea";
import { useThemeMode } from "@/components/application/theme/theme-toggle";
import { MarkdownEditor } from "../../components/MarkdownEditor";
import { RichMarkdown } from "../../components/RichMarkdown";
import * as icmApi from "../api";
import { BoundaryBadge, ContextBoundaries, ContextRules } from "../designer/ContextPreviewModal";
import { Choice, ErrorNotice, readable } from "../fields";
import type {
  ActorProfile, InternalTask, InternalTaskStatus, NodeContextResponse, NodeDef,
  NodeExecution, ReferenceFileResponse, RunDetailDto, RunLookupQuery,
} from "../types";
import { ActionError, ActorFields, approverRole, useActor, useRunAction } from "./runActions";
import { IcmLiveChatPanel } from "./IcmLiveChatPanel";
import { NodeStatus } from "./RunGraphCanvas";

type NodeServices = {
  workspaceId: string;
  runId: string;
  nodeId: string;
  query: RunLookupQuery & { attempt: number; work_item_id: string };
  action: ReturnType<typeof useRunAction>;
};
type Actor = ReturnType<typeof useActor>;

function DriftWarning({ drift, blocked, onRefresh, busy }: {
  drift: string[]; blocked: boolean; onRefresh: () => void; busy: boolean;
}) {
  if (!drift.length) return null;
  return <section role="status" className="flex flex-col gap-2 rounded-xl bg-status-yellow-background p-3 text-body-2-regular text-status-yellow-text">
    <h3 className="text-body-medium">Context drift</h3>
    <ul className="list-disc ps-5">{drift.map((entry) => <li key={entry} className="break-all">{entry}</li>)}</ul>
    {blocked && <p>This attempt blocks reads of drifted files. Restore the pinned file content, then check again.</p>}
    <Button variant="secondary" size="xs" className="self-start" disabled={busy} onClick={onRefresh}>Check Context Again</Button>
  </section>;
}

function InputsAndContext({ context, services, onRefresh, canRead }: {
  context: NodeContextResponse; services: NodeServices; onRefresh: () => void; canRead: boolean;
}) {
  const [reference, setReference] = useState<ReferenceFileResponse | null>(null);
  const [readError, setReadError] = useState<unknown>(null);
  const [reading, setReading] = useState(false);
  const { workspaceId, runId, nodeId, query, action } = services;

  async function readReference(path: string) {
    setReadError(null);
    setReading(true);
    try {
      setReference(await icmApi.getReferenceFile(workspaceId, runId, nodeId, path, query));
    } catch (err) {
      setReadError(err);
    } finally {
      setReading(false);
    }
  }
  return (
    <div className="flex flex-col gap-4">
      <DriftWarning drift={context.context_drift} blocked={context.context_snapshot.drift_policy === "block_until_refreshed"}
        busy={action.busy} onRefresh={onRefresh} />
      <section className="flex flex-col gap-2">
        <h3 className="text-headline-semibold">Input Artifacts</h3>
        {context.input_statuses.length ? (
          <Table aria-label="Input resolution" size="sm">
            <TableHeader>
              <TableColumn isRowHeader>Artifact</TableColumn>
              <TableColumn>Status</TableColumn>
              <TableColumn>Producer attempt</TableColumn>
            </TableHeader>
            <TableBody items={context.input_statuses.map((input, index) => ({ ...input, id: index }))}>
              {(input) => <TableRow id={input.id}>
                <TableCell><div className="break-all">{input.node_id} / {input.path}</div><p className="text-text-secondary">{input.message}</p></TableCell>
                <TableCell><Chip variant="caption" color={input.status === "resolved" ? "lime" : input.required ? "yellow" : "neutral"}>{readable(input.status)}</Chip></TableCell>
                <TableCell>{input.producer_attempt == null ? "—" : `${input.producer_attempt} · Epoch ${input.producer_epoch ?? "—"}`}</TableCell>
              </TableRow>}
            </TableBody>
          </Table>
        ) : <p className="text-body-2-regular text-text-secondary">No input artifacts reported.</p>}
      </section>
      {context.instructions && <section className="flex flex-col gap-2">
        <h3 className="text-headline-semibold">Instructions</h3>
        <p className="whitespace-pre-wrap text-body-2-regular">{context.instructions}</p>
      </section>}
      {!!context.instruction_constraints.length && <section className="flex flex-col gap-2">
        <h3 className="text-headline-semibold">Instruction Constraints</h3>
        <ul className="list-disc ps-5 text-body-2-regular">
          {context.instruction_constraints.map((text, index) => <li key={index}>{text}</li>)}
        </ul>
      </section>}
      <section className="flex flex-col gap-2">
        <h3 className="text-headline-semibold">Mounted Files</h3>
        {!context.context_snapshot.mounted_files.length && <p className="text-body-2-regular text-text-secondary">None resolved</p>}
        {context.context_snapshot.mounted_files.map((file) => <div key={file.logical_source} className="flex flex-wrap items-center gap-2 text-body-2-regular">
          <span className="break-all">{file.logical_source}</span> <BoundaryBadge level={file.enforcement} />
        </div>)}
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="text-headline-semibold">Reference Files</h3>
        {!context.context_snapshot.reference_files.length && <p className="text-body-2-regular text-text-secondary">None resolved</p>}
        {context.context_snapshot.reference_files.length > 0 && !canRead && (
          <p className="text-body-2-regular text-text-secondary">Start the node to pin its reference files for this attempt.</p>
        )}
        <ActionError error={readError} busy={action.busy} refresh={() => {
          setReadError(null);
          onRefresh();
        }} />
        {context.context_snapshot.reference_files.map((file) => <div key={file.logical_source} className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="small" disabled={!canRead || reading}
            onClick={() => void readReference(file.logical_source)} className="h-auto break-all whitespace-normal text-start">
            Read {file.logical_source}
          </Button>
          <BoundaryBadge level={file.enforcement} />
        </div>)}
      </section>
      <ContextRules snapshot={context.context_snapshot} />
      <section className="flex flex-col gap-2">
        <h3 className="text-headline-semibold">Context Boundaries</h3>
        <ContextBoundaries boundaries={context.enforcement} />
      </section>
      {reference && <Modal isOpen onOpenChange={(open) => { if (!open) setReference(null); }} size="xl">
        <ModalHeader title={reference.path} description={reference.drifted ? "This file changed after the context was resolved." : reference.resolved_path} />
        <ModalBody><pre className="whitespace-pre-wrap break-all font-mono text-caption-1-regular">{reference.content}</pre></ModalBody>
        <ModalFooter><Button variant="secondary" onClick={() => setReference(null)}>Close</Button></ModalFooter>
      </Modal>}
    </div>
  );
}

function ArtifactEditor({ path, exists, editable, services }: {
  path: string; exists: boolean; editable: boolean; services: NodeServices;
}) {
  const { workspaceId, runId, nodeId, query, action } = services;
  const theme = useThemeMode();
  const [loading, setLoading] = useState(exists);
  const [content, setContent] = useState("");
  const [saved, setSaved] = useState("");
  const [error, setError] = useState("");
  const [initialExists] = useState(exists);
  const { work_item_id, attempt } = query;

  useEffect(() => {
    if (!initialExists) return;
    let active = true;
    icmApi.getArtifact(workspaceId, runId, nodeId, path, { work_item_id, attempt }).then(
      (text) => { if (active) { setContent(text); setSaved(text); setLoading(false); } },
      (err: unknown) => { if (active) { setError(String(err)); setLoading(false); } },
    );
    return () => { active = false; };
  }, [workspaceId, runId, nodeId, path, initialExists, work_item_id, attempt]);

  if (loading) return <Spinner aria-label="Loading artifact" size="sm" />;
  if (error) return <ErrorNotice message={error} />;
  return <>
    <MarkdownEditor label={path} value={content} onChange={setContent} theme={theme}
      disabled={!editable || action.busy} />
    <Button variant="secondary" size="small" className="self-start" disabled={!editable || action.busy || (exists && saved === content)}
      onClick={async () => {
        const success = await action.perform(() => icmApi.putArtifact(workspaceId, runId, nodeId, path, content, query.attempt,
          { workItemId: query.work_item_id, actorKind: "human" }));
        if (success) setSaved(content);
      }}>Save Artifact</Button>
  </>;
}

function Collaboration({ services, context, node, execution, actor, actors }: {
  services: NodeServices; context: NodeContextResponse | null; node: NodeDef; execution: NodeExecution;
  actor: Actor; actors: ActorProfile[];
}) {
  const { action, workspaceId, runId, nodeId, query } = services;
  const [humanInput, setHumanInput] = useState("");
  const [artifact, setArtifact] = useState<string | null>(null);
  const [waive, setWaive] = useState<InternalTask | null>(null);
  const [reason, setReason] = useState("");
  const theme = useThemeMode();
  const mutable = ["ready", "blocked", "running", "waiting_human", "awaiting_approval"].includes(execution.status);
  const paths = [...new Set([...node.outputs.map(({ path }) => path), ...context?.artifacts ?? []])];
  const currentPath = artifact ?? paths[0];

  function update(task: InternalTask, status: InternalTaskStatus, waiver?: { waiver_reason: string; waived_by: string }) {
    return action.perform(() => icmApi.updateInternalTask(workspaceId, runId, nodeId, task.id, {
      expected_attempt: query.attempt, status, ...waiver,
    }, query));
  }

  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-2">
        <h3 className="text-headline-semibold">Internal Checklist</h3>
        {!execution.internal_tasks.length && <p className="text-body-2-regular text-text-secondary">No internal tasks.</p>}
        {execution.internal_tasks.map((task) => <div key={task.id} className="flex flex-col gap-2 rounded-xl border border-separator-border p-3">
          <div className="flex flex-wrap items-center gap-2 text-body-medium">
            {task.title} {task.required && <Chip variant="caption" color="neutral">Required</Chip>}
          </div>
          <Choice<InternalTaskStatus> label={`Status · ${task.title}`} value={task.status} disabled={!mutable || action.busy}
            options={[
              ["pending", "Pending"], ["in_progress", "In progress"], ["done", "Done"],
              ...(!task.required || task.allow_waiver || task.status === "skipped" ? [["skipped", task.required ? "Waive" : "Skip"]] as const : []),
            ]}
            onChange={(status) => {
              if (status === "skipped" && task.required) {
                if (task.allow_waiver) { setReason(""); setWaive(task); }
              } else void update(task, status);
            }} />
          {task.status === "skipped" && task.waiver_reason && <p className="text-body-2-regular text-text-secondary">{task.waiver_reason} · {task.waived_by}</p>}
        </div>)}
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="text-headline-semibold">Collaboration</h3>
        <RichMarkdown content={context?.decisions ?? ""} theme={theme} emptyMessage="No decisions recorded." stripLeadingH1={false} />
        {node.participant.kind === "human_agent" && execution.status === "waiting_human" && <>
          <ActorFields actors={actors} actor={actor} disabled={action.busy} />
          <Textarea label="Human input" size="small" rows={4} value={humanInput} onChange={setHumanInput} />
          <Button size="small" className="self-start" disabled={action.busy || !actor.actorId.trim() || !humanInput.trim()}
            onClick={async () => {
              const ok = await action.perform(() => icmApi.submitHumanInput(workspaceId, runId, nodeId, {
                expected_attempt: query.attempt, actor_id: actor.actorId.trim(), content: humanInput.trim(),
              }, query));
              if (ok) setHumanInput("");
            }}>Submit Human Input</Button>
        </>}
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="text-headline-semibold">Output Artifacts</h3>
        {!paths.length && <p className="text-body-2-regular text-text-secondary">No output artifacts defined or recorded.</p>}
        {!!paths.length && <Choice label="Artifact" value={currentPath} options={paths.map((path) => [path, path])}
          onChange={setArtifact} disabled={action.busy} />}
        {currentPath && context && <ArtifactEditor key={currentPath} path={currentPath} exists={context.artifacts.includes(currentPath)}
          editable={mutable && node.participant.kind !== "agent" && execution.status !== "awaiting_approval"} services={services} />}
      </section>
      {waive && <Modal isOpen onOpenChange={(open) => { if (!open && !action.busy) setWaive(null); }}>
        <ModalHeader title={`Waive ${waive.title}`} />
        <ModalBody className="flex flex-col gap-3">
          <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
          <ActorFields actors={actors} actor={actor} disabled={action.busy} />
          <Textarea label="Waiver reason" size="small" rows={3} value={reason} onChange={setReason} />
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" disabled={action.busy} onClick={() => setWaive(null)}>Cancel</Button>
          <Button disabled={action.busy || !reason.trim() || !actor.actorId.trim()} onClick={async () => {
            if (await update(waive, "skipped", { waiver_reason: reason.trim(), waived_by: actor.actorId.trim() })) setWaive(null);
          }}>Waive Task</Button>
        </ModalFooter>
      </Modal>}
    </div>
  );
}

function revisionTargets(run: RunDetailDto, node: NodeDef) {
  const targets = new Set(run.workflow.edges.filter((edge) => edge.kind === "revision" && edge.from === node.id).map((edge) => edge.to));
  if (node.governance.allow_unlisted_ancestor_revision) {
    const visited = new Set([node.id]);
    const queue = [node.id];
    for (let index = 0; index < queue.length; index++) {
      for (const edge of run.workflow.edges) {
        if (edge.kind !== "forward" || edge.to !== queue[index] || visited.has(edge.from)) continue;
        targets.add(edge.from);
        visited.add(edge.from);
        queue.push(edge.from);
      }
    }
  }
  return run.workflow.nodes.filter(({ id }) => targets.has(id));
}

function Governance({ run, node, execution, context, actor, actors, services }: {
  run: RunDetailDto; node: NodeDef; execution: NodeExecution; context: NodeContextResponse | null;
  actor: Actor; actors: ActorProfile[]; services: NodeServices;
}) {
  const { action, workspaceId, runId, nodeId, query } = services;
  const [outcome, setOutcome] = useState("");
  const [data, setData] = useState("");
  const [summary, setSummary] = useState("");
  const [comment, setComment] = useState("");
  const [reason, setReason] = useState("");
  const [targetId, setTargetId] = useState<string | null>(null);
  const [revising, setRevising] = useState(false);
  const [formError, setFormError] = useState("");
  const [autoPreview, setAutoPreview] = useState<string | null>(null);
  const result = execution.result;
  const digest = result?.candidate_digest || context?.candidate_digest;
  const canApprove = execution.status === "awaiting_approval";
  const isAutomation = node.profile === "automation" && !!node.automation;
  const stamp = { actor_id: actor.actorId.trim(), actor_role: actor.role.trim() };
  const decider = {
    actor_id: stamp.actor_id,
    actor_role: approverRole(actor.role, actors.find(({ id }) => id === stamp.actor_id), node.governance.approver_roles),
  };
  const deciderKnown = Boolean(decider.actor_id) && (Boolean(decider.actor_role) || !node.governance.approver_roles.length);
  const allowed = revisionTargets(run, node);

  function complete(presetOutcome?: string) {
    let resultData = {};
    try {
      if (data.trim()) {
        resultData = JSON.parse(data);
        if (!resultData || typeof resultData !== "object" || Array.isArray(resultData)) throw new Error();
      }
    } catch {
      setFormError("Result data must be a JSON object.");
      return;
    }
    setFormError("");
    void action.perform(() => icmApi.completeNode(workspaceId, runId, nodeId, {
      expected_attempt: query.attempt, outcome: (presetOutcome ?? outcome).trim() || "done", data: resultData, summary: summary.trim(),
      actor_id: stamp.actor_id || null, actor_role: stamp.actor_role || null,
    }, query));
  }

  async function runAutomation() {
    setFormError("");
    setAutoPreview(null);
    await action.perform(async () => {
      const res = await icmApi.runNodeAutomation(workspaceId, runId, nodeId, {
        expected_attempt: query.attempt,
        actor_id: stamp.actor_id || null,
        actor_role: stamp.actor_role || null,
      }, query);
      setAutoPreview(res.output_preview);
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <ActorFields actors={actors} actor={actor} showRole roles={node.governance.approver_roles} disabled={action.busy} />
      {result && <section className="flex flex-col gap-2 rounded-xl border border-separator-border p-3">
        <h3 className="text-headline-semibold">Recorded Result</h3>
        <p className="text-body-2-regular">Outcome: {result.outcome || "—"}</p>
        {result.summary && <p className="whitespace-pre-wrap text-body-2-regular">{result.summary}</p>}
        <pre className="whitespace-pre-wrap break-all font-mono text-caption-1-regular">{JSON.stringify(result.data, null, 2)}</pre>
      </section>}
      {digest && <p className="break-all text-body-2-regular">Candidate digest: <code>{digest}</code></p>}
      {!!execution.approvals.length && <ul className="flex flex-col gap-2 text-body-2-regular">
        {execution.approvals.map((approval, index) => <li key={index} className="flex flex-wrap items-center gap-2">
          <BoundaryBadge level={approval.authority_enforcement} />
          <span>{readable(approval.decision.decision)} · {approval.actor_id} ({approval.actor_role})</span>
          {approval.comment && <span className="text-text-secondary">{approval.comment}</span>}
        </li>)}
      </ul>}
      {execution.status === "running" && <>
        {isAutomation && (
          <div className="flex flex-col gap-2 rounded-xl border border-separator-border bg-background-secondary-default p-3">
            <p className="text-body-2-regular text-text-secondary">
              Ready to run configured automation capability ({node.automation?.kind === "verify_target" ? `verify ${node.automation.repo}` : node.automation?.command_id}).
            </p>
            <Button size="small" className="self-start" disabled={action.busy} onClick={() => void runAutomation()}>
              Run Automation
            </Button>
          </div>
        )}
        {autoPreview && (
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-xl border border-separator-border bg-background-secondary-default p-3 font-mono text-caption-1-regular">
            {autoPreview}
          </pre>
        )}
        <Textarea label="Completion summary (optional)" size="small" rows={2} placeholder="Brief note on what was completed…" value={summary} onChange={setSummary} />
        <details className="rounded-xl border border-separator-border p-2.5">
          <summary className="cursor-pointer text-caption-1-semibold text-text-secondary">Advanced outcome &amp; structured data</summary>
          <div className="mt-2 flex flex-col gap-2">
            <Input label="Outcome key" size="small" placeholder="done (or bypass, pass, fail…)" value={outcome} onChange={setOutcome} />
            <Textarea label="Structured result data (JSON object)" size="small" rows={3} placeholder="{}" value={data} onChange={setData} />
          </div>
        </details>
        {formError && <ErrorNotice message={formError} />}
      </>}
      {canApprove && <p className="text-body-2-regular text-text-secondary">
        Approve this step from its stage page, where the submitted documents are shown.
      </p>}
      {canApprove && <Textarea label="Approval comment" size="small" rows={2} value={comment} onChange={setComment} />}
      <div className="flex flex-wrap gap-2">
        {(execution.status === "ready" || execution.status === "blocked") && <Button size="small" disabled={action.busy} onClick={() => {
          void action.perform(() => icmApi.startNode(workspaceId, runId, nodeId, { expected_attempt: query.attempt }, query));
        }}>Start Node</Button>}
        {execution.status === "running" && <Button size="small" disabled={action.busy} onClick={() => complete()}>Complete Node</Button>}
        {execution.status === "running" && node.id === "triage" && (
          <Button size="small" variant="secondary" disabled={action.busy} onClick={() => complete("bypass")}>
            Fast-Track (Bypass)
          </Button>
        )}
        {canApprove && <Button variant="secondary" size="small" disabled={action.busy || !digest || !deciderKnown} onClick={() => {
          if (digest) void action.perform(() => icmApi.approveNode(workspaceId, runId, nodeId, {
            ...decider, expected_attempt: query.attempt, expected_candidate_digest: digest, decision: { decision: "rejected" }, comment,
          }, query));
        }}>Reject</Button>}
        {(execution.status === "failed" || execution.status === "blocked") && <Button variant="secondary" size="small" disabled={action.busy}
          onClick={() => void action.perform(() => icmApi.retryNode(workspaceId, runId, nodeId, { expected_attempt: query.attempt }, query))}>Retry</Button>}
        {!!allowed.length && <Button variant="secondary" size="small" disabled={action.busy} onClick={() => setRevising(true)}>Request Revision</Button>}
      </div>
      {revising && <Modal isOpen onOpenChange={(open) => { if (!open && !action.busy) setRevising(false); }}>
        <ModalHeader title="Request Revision" description="Rewinding starts a new epoch and supersedes affected node attempts." />
        <ModalBody className="flex flex-col gap-3">
          <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
          <Choice label="Rewind target" value={targetId} options={allowed.map(({ id, name }) => [id, name])} onChange={setTargetId} />
          <ActorFields actors={actors} actor={actor} showRole={canApprove} roles={node.governance.approver_roles} disabled={action.busy} />
          <Textarea label="Revision reason" size="small" rows={3} value={reason} onChange={setReason} />
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" disabled={action.busy} onClick={() => setRevising(false)}>Cancel</Button>
          <Button disabled={action.busy || !targetId || !reason.trim() || !stamp.actor_id || (canApprove && (!digest || !deciderKnown))}
            onClick={async () => {
              if (!targetId) return;
              const ok = await action.perform(() => canApprove && digest
                ? icmApi.approveNode(workspaceId, runId, nodeId, {
                    ...decider, expected_attempt: query.attempt, expected_candidate_digest: digest,
                    decision: { decision: "revision_requested", target_node_id: targetId, reason: reason.trim() },
                    comment,
                  }, query)
                : icmApi.requestRevision(workspaceId, runId, nodeId, {
                    expected_attempt: query.attempt, actor_id: stamp.actor_id, target_node_id: targetId, reason: reason.trim(),
                  }, query));
              if (ok) setRevising(false);
            }}>Request Revision</Button>
        </ModalFooter>
      </Modal>}
    </div>
  );
}

export function NodeDetailDrawer({
  workspaceId,
  run,
  node,
  execution,
  actors,
  refresh,
  onClose,
  embedded = false,
  hideChatTab = false,
}: {
  workspaceId: string; run: RunDetailDto; node: NodeDef; execution: NodeExecution;
  actors: ActorProfile[]; refresh: () => Promise<void>; onClose: () => void;
  embedded?: boolean; hideChatTab?: boolean;
}) {
  const [context, setContext] = useState<NodeContextResponse | null>(null);
  const [contextError, setContextError] = useState<unknown>(null);
  const actor = useActor(workspaceId, node.assignee,
    node.governance.approver_roles.length ? "" : node.participant.kind === "human" ? node.participant.role ?? "" : node.participant.kind === "human_agent" ? node.participant.human_role ?? "" : "");
  const action = useRunAction(refresh);

  useEffect(() => {
    let active = true;
    icmApi.getNodeContext(workspaceId, run.id, node.id, { work_item_id: run.work_item_id, attempt: execution.attempt }).then(
      (result) => { if (active) { setContext(result); setContextError(null); } },
      (err: unknown) => { if (active) setContextError(err); },
    );
    return () => { active = false; };
  }, [workspaceId, run, node.id, execution.attempt]);

  const current = context?.attempt === execution.attempt ? context : null;
  const services = {
    workspaceId, runId: run.id, nodeId: node.id,
    query: { work_item_id: run.work_item_id, attempt: execution.attempt },
    action,
  };
  const pinned = node.context.policy_refs.flatMap((policy) => {
    const matches = Object.values(run.pinned_policies)
      .filter((pin) => pin.scope === policy.scope && pin.id === policy.id)
      .sort((a, b) => b.version - a.version);
    const match = policy.version == null ? matches[0] : matches.find(({ version }) => version === policy.version);
    return match ? [match] : [];
  });
  const drift = run.context_drift[node.id] ?? [];
  const hasAgent = !hideChatTab && node.participant.kind !== "system";
  const canChat = hasAgent && ["running", "waiting_human", "awaiting_approval", "completed", "failed"].includes(execution.status);
  const defaultTab = embedded
    ? (execution.status === "awaiting_approval" ? "governance" : "work")
    : (canChat ? "chat" : execution.status === "awaiting_approval" ? "governance" : "work");

  const headerContent = (
    <div className="shrink-0 border-b border-separator-border bg-background-primary-default px-5 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h3 className="truncate text-headline-semibold text-text-primary">{node.name}</h3>
          <NodeStatus execution={execution} />
          <Chip variant="caption" color="soft">{readable(node.profile)}</Chip>
          {(execution.status === "ready" || execution.status === "blocked") && (
            <Button size="xs" disabled={action.busy} onClick={() => {
              void action.perform(() => icmApi.startNode(workspaceId, run.id, node.id, { expected_attempt: execution.attempt }, services.query));
            }}>Start Node</Button>
          )}
        </div>
        <span className="font-mono text-caption-2-medium text-text-tertiary">
          Attempt {execution.attempt} · Epoch {execution.epoch}
        </span>
      </div>
      {node.description && (
        <p className="mt-1 text-caption-1-regular text-text-secondary">{node.description}</p>
      )}
      {!!pinned.length && (
        <ul className="mt-2 flex flex-wrap gap-1">
          {pinned.map((policy) => (
            <li key={`${policy.scope}:${policy.id}:${policy.version}`}>
              <Chip variant="caption" color="neutral">{readable(policy.scope)} · {policy.id} v{policy.version}</Chip>
            </li>
          ))}
        </ul>
      )}
      {(execution.blocked_reason || execution.revision_reason || execution.cancel_reason) && (
        <div className="mt-2 flex flex-col gap-1 rounded-xl bg-status-yellow-background p-2 text-body-2-regular text-status-yellow-text">
          {execution.blocked_reason && <p>Blocked: {execution.blocked_reason}</p>}
          {execution.revision_reason && <p>Revision: {execution.revision_reason}</p>}
          {execution.cancel_reason && <p>{readable(execution.cancel_reason)}</p>}
        </div>
      )}
      <ActionError error={action.error ?? contextError} busy={action.busy} refresh={() => void action.reload()} />
    </div>
  );

  const tabsBody = (
    <Tabs defaultSelectedKey={defaultTab} className="flex min-h-0 flex-1 flex-col">
      <TabList aria-label="Node details" wrap={false} className="shrink-0 border-b border-separator-border px-4">
        {hasAgent && <Tab id="chat">Agent Chat</Tab>}
        <Tab id="work">Work &amp; Artifacts</Tab>
        <Tab id="governance">Actions &amp; Approval</Tab>
        <Tab id="context">Context &amp; Inputs</Tab>
      </TabList>
      {hasAgent && (
        <TabPanel id="chat" shouldForceMount className="flex min-h-0 flex-1 flex-col inert:hidden">
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-3">
            {canChat ? (
              <IcmLiveChatPanel
                key={`${run.id}:${node.id}:${execution.attempt}`}
                workspace={workspaceId}
                itemId={run.work_item_id}
                sessionId={`${run.id}:${node.id}:attempt-${execution.attempt}`}
                wsUrl={icmApi.nodeChatWsUrl(workspaceId, run.id, node.id, {
                  work_item_id: run.work_item_id,
                  attempt: execution.attempt,
                })}
                suggestions={[
                  { label: "Start work on this node", prompt: `Inspect the mounted context and begin work on "${node.name}". Produce the required output artifacts and let me know when ready.` },
                  { label: "Summarize mounted context", prompt: "Summarize what context and upstream artifacts are mounted for this node, and flag any gaps or open questions." },
                ]}
                onTurnFinished={() => void action.reload()}
              />
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
                <p className="text-body-2-regular text-text-secondary">
                  Start this node to launch a fresh, context-bounded agent session.
                </p>
                {(execution.status === "ready" || execution.status === "blocked") && (
                  <Button size="small" disabled={action.busy} onClick={() => {
                    void action.perform(() => icmApi.startNode(workspaceId, run.id, node.id, { expected_attempt: execution.attempt }, services.query));
                  }}>Start Node &amp; Open Chat</Button>
                )}
              </div>
            )}
          </div>
        </TabPanel>
      )}
      <TabPanel id="context" className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4">
          {current ? <InputsAndContext key={execution.attempt} context={current} services={services}
            canRead={!!execution.started_at || execution.status === "blocked"}
            onRefresh={() => void action.reload()} /> : <>
            <DriftWarning drift={drift} blocked={node.context.drift_policy === "block_until_refreshed"}
              onRefresh={() => void action.reload()} busy={action.busy} />
            {!contextError && <Spinner size="sm" aria-label="Loading node context" />}
            {!!contextError && <Button variant="secondary" size="small" onClick={() => void action.reload()}>Refresh Context</Button>}
          </>}
        </div>
      </TabPanel>
      <TabPanel id="work" shouldForceMount className="flex min-h-0 flex-1 flex-col inert:hidden">
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-4">
          <Collaboration key={execution.attempt} services={services} context={current} node={node} execution={execution}
            actor={actor} actors={actors} />
        </div>
      </TabPanel>
      <TabPanel id="governance" shouldForceMount className="flex min-h-0 flex-1 flex-col inert:hidden">
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-4">
          <Governance key={execution.attempt} run={run} node={node} execution={execution} context={current}
            actor={actor} actors={actors} services={services} />
        </div>
      </TabPanel>
    </Tabs>
  );

  if (embedded) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-background-primary-default">
        {headerContent}
        {tabsBody}
      </div>
    );
  }

  return (
    <Modal isOpen onOpenChange={(open) => { if (!open && !action.busy) onClose(); }} size="xl"
      overlayClassName="items-stretch justify-end p-0 sm:p-0"
      className="h-full gap-0 rounded-none border-y-0 border-e-0 py-0">
      <ModalHeader title={node.name} className="border-b border-separator-border py-3" description={node.description || undefined}>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <NodeStatus execution={execution} />
          <Chip variant="caption" color="soft">{readable(node.profile)}</Chip>
          {(execution.status === "ready" || execution.status === "blocked") && (
            <Button size="xs" disabled={action.busy} onClick={() => {
              void action.perform(() => icmApi.startNode(workspaceId, run.id, node.id, { expected_attempt: execution.attempt }, services.query));
            }}>Start Node</Button>
          )}
        </div>
        <details className="mt-2 text-caption-1-regular text-text-secondary">
          <summary className="cursor-pointer select-none">Audit &amp; Provenance (Attempt {execution.attempt} · Epoch {execution.epoch})</summary>
          <div className="mt-1.5 flex flex-col gap-1">
            <p className="break-all">{run.workflow.name} · {readable(run.workflow_scope)} v{run.workflow_version}</p>
            {!!pinned.length && <ul className="flex flex-wrap gap-1">
              {pinned.map((policy) => <li key={`${policy.scope}:${policy.id}:${policy.version}`}>
                <Chip variant="caption" color="neutral">{readable(policy.scope)} · {policy.id} v{policy.version}</Chip>
              </li>)}
            </ul>}
          </div>
        </details>
        {(execution.blocked_reason || execution.revision_reason || execution.cancel_reason) &&
          <div className="mt-2 flex flex-col gap-1 rounded-xl bg-status-yellow-background p-2 text-body-2-regular text-status-yellow-text">
            {execution.blocked_reason && <p>Blocked: {execution.blocked_reason}</p>}
            {execution.revision_reason && <p>Revision: {execution.revision_reason}</p>}
            {execution.cancel_reason && <p>{readable(execution.cancel_reason)}</p>}
          </div>}
        <ActionError error={action.error ?? contextError} busy={action.busy} refresh={() => void action.reload()} />
      </ModalHeader>
      {tabsBody}
    </Modal>
  );
}
