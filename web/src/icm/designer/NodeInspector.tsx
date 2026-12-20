import type { ReactNode } from "react";
import { Chip } from "@/components/base/badges/chip";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Switch } from "@/components/base/switch/switch";
import { Textarea } from "@/components/base/textarea/textarea";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { Choice, Lines, readable, Rows } from "../fields";
import type {
  ActorProfile, ContextSource, JoinPolicy, ManagedTaskPolicy, NodeDef,
  ParticipantSpec, PolicyRef, PolicySummary, ResourceResolutionMode, TargetAccessRule, WorkspaceCatalogDto,
} from "../types";
import { nodeLabels, participantLabels } from "./CustomNodes";

const sourceKinds: Array<[ContextSource["kind"], string]> = [
  ["workspace_file", "Workspace file"], ["work_item_file", "Work item file"],
  ["node_artifact", "Node artifact"], ["repo_file", "Repository file"], ["inline_note", "Inline note"],
];

const initialManaged: ManagedTaskPolicy = {
  generates_tasks: false, executes_tasks: false, min_tasks_required: 0, max_parallel_tasks: 1,
  completion_rule: { mode: "all_done" },
};

function newSource(kind: ContextSource["kind"], resolution_mode: ResourceResolutionMode): ContextSource {
  switch (kind) {
    case "node_artifact": return { kind, resolution_mode, node_id: "", path: "" };
    case "repo_file": return { kind, resolution_mode, repo: "", path: "" };
    case "inline_note": return { kind, resolution_mode, name: "", content: "" };
    default: return { kind, resolution_mode, path: "" };
  }
}

function participantFor(kind: ParticipantSpec["kind"]): ParticipantSpec {
  switch (kind) {
    case "agent":
    case "human_agent": return { kind, runner: "" };
    default: return { kind };
  }
}

function NumberField({ label, value, min, onChange }: {
  label: string; value: number; min: number; onChange: (value: number) => void;
}) {
  return <Input label={label} size="small" type="number" value={String(value)}
    onChange={(text) => {
      const number = Number.parseInt(text, 10);
      if (Number.isFinite(number) && number >= min) onChange(number);
    }} />;
}

function Contract({ title, children, initialOpen }: { title: string; children: ReactNode; initialOpen?: boolean }) {
  return (
    <details open={initialOpen} className="rounded-xl border border-separator-border bg-background-primary-default">
      <summary className="cursor-pointer rounded-xl p-3 text-headline-medium outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring">{title}</summary>
      <div className="flex flex-col gap-3 px-3 pb-3">{children}</div>
    </details>
  );
}

function Sources({ label, sources, onChange, nodes }: {
  label: string; sources: ContextSource[]; onChange: (sources: ContextSource[]) => void; nodes: NodeDef[];
}) {
  return (
    <Rows label={label} items={sources} onChange={onChange} create={() => newSource("workspace_file", "live_with_hash_check")}>
      {(source, update) => <>
        <Choice label="Source" value={source.kind} options={sourceKinds}
          onChange={(kind) => update(newSource(kind, source.resolution_mode ?? "live_with_hash_check"))} />
        {source.kind === "node_artifact" && <NodeChoice nodes={nodes} value={source.node_id}
          onChange={(node_id) => update({ ...source, node_id })} />}
        {source.kind === "repo_file" && <Input label="Repository" size="small" value={source.repo}
          onChange={(repo) => update({ ...source, repo })} />}
        {source.kind === "inline_note" ? <>
          <Input label="Note name" size="small" value={source.name} onChange={(name) => update({ ...source, name })} />
          <Textarea label="Content" size="small" value={source.content} onChange={(content) => update({ ...source, content })} />
        </> : <Input label="Path" size="small" value={source.path} onChange={(path) => update({ ...source, path })} />}
        <Choice<ResourceResolutionMode> label="Resolution" value={source.resolution_mode ?? "live_with_hash_check"}
          options={[["live_with_hash_check", "Live with hash check"], ["captured_copy", "Captured copy"]]}
          onChange={(resolution_mode) => update({ ...source, resolution_mode })} />
      </>}
    </Rows>
  );
}

export function NodeChoice({ nodes, value, onChange }: { nodes: NodeDef[]; value: string; onChange: (id: string) => void }) {
  const options: Array<[string, string]> = nodes.map((node) => [node.id, node.name]);
  if (value && !nodes.some((node) => node.id === value)) options.push([value, value]);
  return <Choice label="Source node" value={value || null} options={options} onChange={onChange} />;
}

function PolicyReferences({ policies, refs, onChange }: {
  policies: PolicySummary[]; refs: PolicyRef[]; onChange: (refs: PolicyRef[]) => void;
}) {
  const available = policies.filter((policy) => policy.versions.length);
  const keys = new Map<string, PolicyRef>(available.map(({ scope, id }) => [`${scope}:${id}`, { scope, id }]));
  for (const ref of refs) keys.set(`${ref.scope}:${ref.id}`, ref);
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-body-medium">Context policies</h4>
      {!keys.size && <p className="text-body-2-regular text-text-secondary">No published context policies.</p>}
      {[...keys].map(([key, ref]) => {
        const policy = available.find(({ scope, id }) => scope === ref.scope && id === ref.id);
        const selected = refs.find(({ scope, id }) => scope === ref.scope && id === ref.id);
        const versions = new Set(policy?.versions ?? []);
        if (selected?.version != null) versions.add(selected.version);
        return (
          <div key={key} className="flex flex-col gap-2">
            <Switch size="sm" isSelected={!!selected} onChange={(enabled) =>
              onChange(enabled ? [...refs, ref] : refs.filter((entry) => entry !== selected))
            }>{policy?.name ?? ref.id} ({readable(ref.scope)})</Switch>
            {selected && <Choice label={`${policy?.name ?? ref.id} version`}
              value={selected.version == null ? "latest" : String(selected.version)}
              options={[["latest", "Latest at run start"], ...[...versions].map((version): [string, string] => [String(version), `v${version}`])]}
              onChange={(version) => onChange(refs.map((entry) => entry === selected
                ? { ...selected, version: version === "latest" ? null : Number(version) } : entry))} />}
          </div>
        );
      })}
    </div>
  );
}

export function NodeInspector({ node, nodes, policies, actors, catalog, onChange, onPreview, onRemove }: {
  node: NodeDef; nodes: NodeDef[]; policies: PolicySummary[]; actors: ActorProfile[]; catalog?: WorkspaceCatalogDto | null;
  onChange: (patch: Partial<NodeDef>) => void; onPreview: () => void; onRemove: () => void;
}) {
  const repoOptions: Array<[string, string]> = [
    ["*", "All workspace repositories (*)"],
    ...(catalog?.targets ?? []).map((t): [string, string] => [t.name, `${t.name} (${t.base_branch})`]),
  ];
  const agentOptions: Array<[string, string]> = (catalog?.agents ?? [])
    .filter((a) => a.enabled)
    .map((a): [string, string] => [a.id, a.label]);
  const fade = useScrollFade();
  const { context, participant, task_policy: tasks, governance, automation } = node;
  const managed = tasks.managed_tasks;
  const otherNodes = nodes.filter(({ id }) => id !== node.id);
  const canAssign = participant.kind === "human" || participant.kind === "human_agent";
  const assignees: Array<[string, string]> = [["unassigned", "Unassigned"], ...actors.map(
    ({ id, name }): [string, string] => [`actor:${id}`, name ? `${name} (${id})` : id],
  )];
  if (node.assignee && !actors.some(({ id }) => id === node.assignee)) {
    assignees.push([`actor:${node.assignee}`, node.assignee]);
  }
  const setContext = (patch: Partial<NodeDef["context"]>) => onChange({ context: { ...context, ...patch } });
  const setManaged = (patch: Partial<ManagedTaskPolicy>) => onChange({ task_policy: { ...tasks, managed_tasks: { ...initialManaged, ...managed, ...patch } } });
  const setGovernance = (patch: Partial<NodeDef["governance"]>) => onChange({ governance: { ...governance, ...patch } });
  const join = node.kind.type === "join" ? node.kind.policy : null;
  const setJoin = (policy: JoinPolicy) => onChange({ kind: { type: "join", policy } });
  return (
    <aside aria-label="Node inspector" className="flex min-h-0 w-full flex-col border-s border-separator-border bg-background-full">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-separator-border p-3">
        <div className="min-w-0">
          <h3 className="text-headline-semibold">{nodeLabels[node.kind.type]}</h3>
          <p className="truncate text-caption-1-regular text-text-secondary">{node.id}</p>
        </div>
        <Button size="xs" variant="ghost" onClick={onRemove}>Remove Node</Button>
      </header>
      <div className="relative min-h-0 flex-1">
        <div onScroll={fade.onScroll} className="flex h-full flex-col gap-3 overflow-y-auto p-3">
          <Contract title="Responsibility" initialOpen>
            <Input label="Name" size="small" value={node.name} onChange={(name) => onChange({ name })} />
            <Textarea label="Description" size="small" rows={2} value={node.description} onChange={(description) => onChange({ description })} />
            <Textarea label="Instructions" size="small" rows={4} value={node.instructions} onChange={(instructions) => onChange({ instructions })} />
            <Lines label="Instruction constraints" value={node.instruction_constraints} onChange={(instruction_constraints) => onChange({ instruction_constraints })} />
            <Input label="Board group" size="small" value={node.board_group ?? ""} onChange={(board_group) => onChange({ board_group })} />
            {join && <>
              <Choice<JoinPolicy["mode"]> label="Join mode" value={join.mode}
                options={[["all_activated", "All activated"], ["any", "Any"], ["quorum", "Quorum"]]}
                onChange={(mode) => setJoin(mode === "quorum" ? { mode, count: 1 } : { mode })} />
              {join.mode === "quorum" && <NumberField label="Quorum count" value={join.count} min={1} onChange={(count) => setJoin({ ...join, count })} />}
              {join.mode !== "all_activated" && <Switch size="sm" isSelected={!!join.cancel_remaining}
                onChange={(cancel_remaining) => setJoin({ ...join, cancel_remaining })}>Cancel remaining</Switch>}
            </>}
          </Contract>
          <Contract title="Context">
            <Switch size="sm" isSelected={context.fresh_session} onChange={(fresh_session) => setContext({ fresh_session })}>Fresh session</Switch>
            <Choice<NodeDef["context"]["drift_policy"]> label="Drift policy" value={context.drift_policy}
              options={[["warn_and_continue", "Warn and continue"], ["block_until_refreshed", "Block until refreshed"]]}
              onChange={(drift_policy) => setContext({ drift_policy })} />
            <PolicyReferences policies={policies} refs={context.policy_refs} onChange={(policy_refs) => setContext({ policy_refs })} />
            <Sources label="Mount" sources={context.mount} onChange={(mount) => setContext({ mount })} nodes={otherNodes} />
            <Sources label="Reference" sources={context.reference} onChange={(reference) => setContext({ reference })} nodes={otherNodes} />
            <Lines label="Excluded patterns" value={context.exclude} onChange={(exclude) => setContext({ exclude })} />
            <Rows<TargetAccessRule> label="Target rules" items={node.targets} onChange={(targets) => onChange({ targets })}
              create={() => ({ repo: "", mode: "read_only", allowed_paths: [], excluded_paths: [] })}>
              {(target, update) => <>
                {repoOptions.length > 1 ? (
                  <Choice
                    label="Target repository"
                    value={repoOptions.some(([k]) => k === target.repo) ? target.repo : null}
                    options={repoOptions}
                    placeholder={target.repo || "Select repository"}
                    onChange={(repo) => update({ ...target, repo })}
                  />
                ) : (
                  <Input label="Target repository" size="small" value={target.repo} onChange={(repo) => update({ ...target, repo })} />
                )}
                <Choice<TargetAccessRule["mode"]> label="Access mode" value={target.mode}
                  options={[["read_only", "Read only"], ["read_write", "Read and write"]]}
                  onChange={(mode) => update({ ...target, mode })} />
                <Lines label="Allowed paths" value={target.allowed_paths} onChange={(allowed_paths) => update({ ...target, allowed_paths })} />
                <Lines label="Excluded paths" value={target.excluded_paths} onChange={(excluded_paths) => update({ ...target, excluded_paths })} />
              </>}
            </Rows>
            <Button size="small" variant="secondary" onClick={onPreview}>Preview Context</Button>
          </Contract>
          <Contract title="Participation">
            <Choice label="Participant" value={participant.kind}
              options={Object.entries(participantLabels) as Array<[ParticipantSpec["kind"], string]>}
              onChange={(kind) => onChange({ participant: participantFor(kind), assignee: canAssign && (kind === "human" || kind === "human_agent") ? node.assignee : null })} />
            {participant.kind === "human" && <Input label="Role" size="small" value={participant.role ?? ""}
              onChange={(role) => onChange({ participant: { ...participant, role: role || null } })} />}
            {participant.kind === "human_agent" && <Input label="Human role" size="small" value={participant.human_role ?? ""}
              onChange={(human_role) => onChange({ participant: { ...participant, human_role: human_role || null } })} />}
            {canAssign && <>
              <Chip color="yellow" variant="caption" className="self-start">AdvisoryLocal</Chip>
              <Choice label="Suggested assignee" value={node.assignee ? `actor:${node.assignee}` : "unassigned"} options={assignees}
                onChange={(id) => onChange({ assignee: id === "unassigned" ? null : id.slice("actor:".length) })} />
            </>}
            {(participant.kind === "agent" || participant.kind === "human_agent") && <>
              {agentOptions.length > 0 ? (
                <Choice
                  label="Agent runner"
                  value={agentOptions.some(([k]) => k === participant.runner) ? participant.runner : null}
                  options={agentOptions}
                  placeholder={participant.runner || catalog?.default_runner || "Workspace default"}
                  onChange={(runner) => onChange({ participant: { ...participant, runner } })}
                />
              ) : (
                <Input label="Runner" size="small" value={participant.runner} onChange={(runner) => onChange({ participant: { ...participant, runner } })} />
              )}
              <Input label="Model (optional override)" size="small" placeholder={catalog?.default_model || "Default model"} value={participant.model ?? ""} onChange={(model) => onChange({ participant: { ...participant, model: model || null } })} />
            </>}
          </Contract>
          <Contract title="Execution">
            <Choice<NodeDef["profile"]> label="Profile" value={node.profile}
              options={[["cognitive", "Cognitive"], ["execution", "Execution"], ["automation", "Automation"]]}
              onChange={(profile) => onChange({ profile })} />
            <Switch size="sm" isSelected={node.requires_repo} onChange={(requires_repo) => onChange({ requires_repo })}>Requires repository</Switch>
            {node.profile === "automation" && <>
              <Choice<"none" | "verify_target" | "allowed_command"> label="Automation capability" value={automation?.kind ?? "none"}
                options={[["none", "None"], ["verify_target", "Verify target"], ["allowed_command", "Allowed command"]]}
                onChange={(kind) => onChange({ automation: kind === "verify_target" ? { kind, repo: "" } : kind === "allowed_command" ? { kind, command_id: "" } : null })} />
              {automation?.kind === "verify_target" && <Input label="Verify repository" value={automation.repo} size="small"
                onChange={(repo) => onChange({ automation: { ...automation, repo } })} />}
              {automation?.kind === "allowed_command" && <>
                <Input label="Command ID" value={automation.command_id} size="small"
                  onChange={(command_id) => onChange({ automation: { ...automation, command_id } })} />
                <Lines label="Arguments" value={automation.args ?? []} onChange={(args) => onChange({ automation: { ...automation, args } })} />
              </>}
            </>}
          </Contract>
          <Contract title="Artifacts">
            <Rows label="Inputs" items={node.inputs} onChange={(inputs) => onChange({ inputs })}
              create={() => ({ node_id: "", path: "", required: true, require_approved: false, allow_if_branch_not_taken: false, allow_rejected_evidence: false })}>
              {(input, update) => <>
                <NodeChoice nodes={otherNodes} value={input.node_id} onChange={(node_id) => update({ ...input, node_id })} />
                <Input label="Artifact path" size="small" value={input.path} onChange={(path) => update({ ...input, path })} />
                {([
                  ["required", "Required"], ["require_approved", "Require approved"],
                  ["allow_if_branch_not_taken", "Allow if branch isn't taken"], ["allow_rejected_evidence", "Allow rejected evidence"],
                ] as const).map(([key, label]) =>
                  <Switch key={key} size="sm" isSelected={input[key]} onChange={(value) => update({ ...input, [key]: value })}>{label}</Switch>)}
              </>}
            </Rows>
            <Rows label="Outputs" items={node.outputs} onChange={(outputs) => onChange({ outputs })}
              create={() => ({ path: "", description: "", required: true, non_empty: true })}>
              {(output, update) => <>
                <Input label="Output path" size="small" value={output.path} onChange={(path) => update({ ...output, path })} />
                <Textarea label="Description" size="small" rows={2} value={output.description} onChange={(description) => update({ ...output, description })} />
                <Switch size="sm" isSelected={output.required} onChange={(required) => update({ ...output, required })}>Required</Switch>
                <Switch size="sm" isSelected={output.non_empty} onChange={(non_empty) => update({ ...output, non_empty })}>Must be non-empty</Switch>
              </>}
            </Rows>
          </Contract>
          <Contract title="Tasks">
            <Rows label="Internal tasks" items={tasks.internal_tasks}
              create={() => ({ id: `task-${crypto.randomUUID().slice(0, 8)}`, title: "", required: true, allow_waiver: false })}
              onChange={(internal_tasks) => onChange({ task_policy: { ...tasks, internal_tasks } })}>
              {(task, update) => <>
                <Input label="Task ID" size="small" value={task.id} onChange={(id) => update({ ...task, id })} />
                <Input label="Title" size="small" value={task.title} onChange={(title) => update({ ...task, title })} />
                <Switch size="sm" isSelected={task.required} onChange={(required) => update({ ...task, required })}>Required</Switch>
                <Switch size="sm" isSelected={task.allow_waiver} onChange={(allow_waiver) => update({ ...task, allow_waiver })}>Allow waiver</Switch>
              </>}
            </Rows>
            <Switch size="sm" isSelected={!!managed} onChange={(enabled) => onChange({ task_policy: { ...tasks, managed_tasks: enabled ? initialManaged : null } })}>Managed tasks</Switch>
            {managed && <>
              <Input label="Task group" size="small" value={managed.task_group ?? ""} onChange={(task_group) => setManaged({ task_group: task_group || null })} />
              <Switch size="sm" isSelected={managed.generates_tasks} onChange={(generates_tasks) => setManaged({ generates_tasks })}>Generates tasks</Switch>
              <Switch size="sm" isSelected={managed.executes_tasks} onChange={(executes_tasks) => setManaged({ executes_tasks })}>Executes tasks</Switch>
              <NumberField label="Minimum tasks" value={managed.min_tasks_required} min={0} onChange={(min_tasks_required) => setManaged({ min_tasks_required })} />
              <NumberField label="Maximum parallel tasks" value={managed.max_parallel_tasks} min={1} onChange={(max_parallel_tasks) => setManaged({ max_parallel_tasks })} />
              <Choice<ManagedTaskPolicy["completion_rule"]["mode"]> label="Completion rule" value={managed.completion_rule.mode}
                options={[["all_done", "All done"], ["explicit_complete", "Explicit complete"]]}
                onChange={(mode) => setManaged({ completion_rule: { mode } })} />
              {managed.completion_rule.mode === "all_done" && <Switch size="sm" isSelected={!!managed.completion_rule.allow_zero_done}
                onChange={(allow_zero_done) => setManaged({ completion_rule: { mode: "all_done", allow_zero_done } })}>Allow zero done</Switch>}
            </>}
          </Contract>
          <Contract title="Governance">
            <Switch size="sm" isSelected={governance.approval_required} onChange={(approval_required) => setGovernance({ approval_required })}>Requires approval</Switch>
            <Lines label="Approver roles" value={governance.approver_roles} onChange={(approver_roles) => setGovernance({ approver_roles })} />
            <Switch size="sm" isSelected={governance.allow_unlisted_ancestor_revision}
              onChange={(allow_unlisted_ancestor_revision) => setGovernance({ allow_unlisted_ancestor_revision })}>Allow unlisted ancestor revision</Switch>
          </Contract>
        </div>
        <ScrollFade progress={fade.progress} surfaceClassName="from-background-full" />
      </div>
    </aside>
  );
}
