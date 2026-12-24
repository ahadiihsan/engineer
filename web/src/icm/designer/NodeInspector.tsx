import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button as AriaButton } from "react-aria-components";
import {
  RiAddLine,
  RiArrowDownSLine,
  RiArrowLeftLine,
  RiArrowRightLine,
  RiArrowRightSLine,
  RiCheckboxMultipleLine,
  RiCheckLine,
  RiCpuLine,
  RiDeleteBinLine,
  RiErrorWarningLine,
  RiEyeOffLine,
  RiFileTextLine,
  RiFolderOpenLine,
  RiGitBranchLine,
  RiGitForkLine,
  RiGitMergeLine,
  RiInformationLine,
  RiLightbulbLine,
  RiLinksLine,
  RiSearchLine,
  RiSettings4Line,
  RiShieldCheckLine,
  RiStackLine,
  RiTeamLine,
} from "@remixicon/react";
import { Chip } from "@/components/base/badges/chip";
import { Button } from "@/components/base/buttons/button";
import { CloseButton } from "@/components/base/buttons/close-button";
import { Input } from "@/components/base/input/input";
import { Popover, PopoverFooter, PopoverHeader, PopoverTrigger } from "@/components/base/popover/popover";
import { Select, SelectItem } from "@/components/base/select/select";
import { Switch } from "@/components/base/switch/switch";
import { Tab, TabList, Tabs } from "@/components/base/tabs/tabs";
import { Textarea } from "@/components/base/textarea/textarea";
import { Tooltip, TooltipTrigger } from "@/components/base/tooltip/tooltip";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { cx } from "@/utils/cx";
import { AgentSelector, DEFAULT_CHAT_RUNNERS } from "../../components/AgentSelector";
import { useAgentModels } from "../../components/AgentSettings";
import { ModelSelector } from "../../components/ModelSelector";
import { Choice, Lines, readable, Rows } from "../fields";
import type {
  ActorProfile,
  ConditionExpr,
  ContextSource,
  EdgeDef,
  JoinPolicy,
  ManagedTaskPolicy,
  NodeDef,
  NodeKind,
  ParticipantSpec,
  PolicyRef,
  PolicySummary,
  ResourceResolutionMode,
  TargetAccessRule,
  WorkspaceCatalogDto,
} from "../types";
import { KindIcon, kindTileClass, nodeLabels, nodeSubtitles, participantLabels } from "./CustomNodes";
import { isUngroupedColumn, UNGROUPED_COLUMN } from "./boardColumns";

const sourceKinds: Array<readonly [ContextSource["kind"], string, string]> = [
  ["workspace_file", "Workspace file", "File inside the workspace directory."],
  ["work_item_file", "Work item file", "Artifact belonging to the current work item (brief, spec, etc.)."],
  ["node_artifact", "Node artifact", "Output produced by an earlier node in this run."],
  ["repo_file", "Repository file", "File inside a target git repository."],
  ["inline_note", "Inline note", "Short text written directly in this workflow step."],
];

const participantOptions: Array<readonly [ParticipantSpec["kind"], string, string]> = [
  ["human", "Human", "Waits for a person to perform or review this step."],
  ["agent", "Agent", "Runs autonomously using the selected coding agent runner."],
  ["human_agent", "Human + Agent", "Pairs an agent runner with human collaboration and oversight."],
  ["system", "System", "Automatic routing nodes only (Start, End, Decision, Split, Join)."],
];

const initialManaged: ManagedTaskPolicy = {
  generates_tasks: false,
  executes_tasks: false,
  min_tasks_required: 0,
  max_parallel_tasks: 1,
  completion_rule: { mode: "all_done" },
};

const fieldClass = "border border-border-button-default bg-background-primary-default shadow-none ring-1";
const textareaFieldClass = cx(fieldClass, "py-2");

const instructionExamples = {
  task: `Review the incoming brief and draft an implementation plan.\n\n1. Inspect the affected modules and current conventions.\n2. Break the change into small, testable steps.\n3. List risks, open questions, and verification commands.\n4. Write the plan to the declared output artifact.`,
  approval: `Check that the spec covers scope, acceptance criteria, and edge cases.\n\n- Confirm no unresolved blockers remain.\n- Verify security and migration impacts are called out.\n- Approve to continue, or reject with specific revision notes.`,
  default: `Describe the goal for this step, what to inspect, and the expected output artifact.`,
} as const;

function InfoTip({ text, label = "More information" }: { text: string; label?: string }) {
  return (
    <TooltipTrigger delay={100}>
      <AriaButton
        type="button"
        aria-label={label}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
        className="inline-flex size-4 shrink-0 cursor-help items-center justify-center rounded-full text-foreground-icon-tertiary transition-colors duration-150 hover:text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
      >
        <RiInformationLine aria-hidden className="size-3.5" />
      </AriaButton>
      <Tooltip showArrow placement="top" className="max-w-[290px] leading-relaxed">
        {text}
      </Tooltip>
    </TooltipTrigger>
  );
}

function TipLabel({ text, tip }: { text: string; tip: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span>{text}</span>
      <InfoTip text={tip} label={`About ${text}`} />
    </span>
  );
}

function SwitchWithTip({
  isSelected,
  onChange,
  label,
  tip,
  description,
}: {
  isSelected: boolean;
  onChange: (value: boolean) => void;
  label: string;
  tip?: string;
  description?: string;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex items-center gap-1.5">
        <Switch size="sm" isSelected={isSelected} onChange={onChange}>
          {label}
        </Switch>
        {tip && <InfoTip text={tip} label={`About ${label}`} />}
      </div>
      {description && (
        <p className="ps-9 text-caption-2-regular text-text-tertiary">{description}</p>
      )}
    </div>
  );
}

function InstructionExampleButton({
  kind,
  currentValue,
  onInsert,
}: {
  kind: NodeDef["kind"]["type"];
  currentValue: string;
  onInsert: (example: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const example = kind === "approval"
    ? instructionExamples.approval
    : kind === "task"
      ? instructionExamples.task
      : instructionExamples.default;

  return (
    <PopoverTrigger isOpen={open} onOpenChange={setOpen}>
      <AriaButton
        type="button"
        className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-caption-1-medium text-accent-600 transition-colors duration-150 hover:bg-accent-50 outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
      >
        <RiLightbulbLine aria-hidden className="size-3.5 shrink-0" />
        Example
      </AriaButton>
      <Popover showArrow placement="top end" className="w-[360px]" aria-label="Instruction example">
        <PopoverHeader
          title="Example instruction"
          description="Instructions explain what to do at this step. Put hard rules or do-nots in Instruction constraints below."
        />
        <pre className="whitespace-pre-wrap rounded-xl border border-separator-border bg-background-secondary-default/70 p-3 font-sans text-caption-1-regular leading-relaxed text-text-primary">
          {example}
        </pre>
        <PopoverFooter>
          <Button size="xs" variant="ghost" onClick={() => setOpen(false)}>
            Close
          </Button>
          <Button
            size="xs"
            variant="secondary"
            onClick={() => {
              onInsert(currentValue.trim() ? `${currentValue.trimEnd()}\n\n${example}` : example);
              setOpen(false);
            }}
          >
            {currentValue.trim() ? "Append example" : "Use example"}
          </Button>
        </PopoverFooter>
      </Popover>
    </PopoverTrigger>
  );
}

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

function NumberField({ label, tip, value, min, onChange }: {
  label: string; tip?: string; value: number; min: number; onChange: (value: number) => void;
}) {
  return (
    <Input
      label={tip ? <TipLabel text={label} tip={tip} /> : label}
      size="small"
      type="number"
      fieldClassName={fieldClass}
      value={String(value)}
      onChange={(text) => {
        const number = Number.parseInt(text, 10);
        if (Number.isFinite(number) && number >= min) onChange(number);
      }}
    />
  );
}

const AccordionContext = createContext<{
  openId: string | null;
  toggle: (id: string) => void;
} | null>(null);

function Section({
  sectionId,
  title,
  description,
  children,
}: {
  sectionId?: string;
  title: string;
  description?: string;
  icon?: typeof RiFileTextLine;
  badge?: string | number | null;
  initialOpen?: boolean;
  children: ReactNode;
}) {
  const accordion = useContext(AccordionContext);
  const id = sectionId ?? title;
  if (accordion && accordion.openId !== id) return null;

  return (
    <section
      aria-label={title}
      className="flex flex-col gap-3.5 px-5 py-4"
    >
      {description && (
        <p className="text-caption-1-regular leading-relaxed text-text-secondary">
          {description}
        </p>
      )}
      {children}
    </section>
  );
}

export function getUpstreamNodes(nodeId: string, nodes: NodeDef[], edges: EdgeDef[]): NodeDef[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const visited = new Set<string>([nodeId]);
  const queue: string[] = [nodeId];
  const upstream: NodeDef[] = [];

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const edge of edges) {
      if (edge.kind !== "forward" || edge.to !== current) continue;
      if (visited.has(edge.from)) continue;
      visited.add(edge.from);
      const source = byId.get(edge.from);
      if (source) {
        upstream.push(source);
        queue.push(source.id);
      }
    }
  }
  return upstream;
}

export function UpstreamArtifactPicker({
  upstreamNodes,
  allNodes,
  nodeId,
  path,
  onChange,
  pathLabel = "Artifact path",
  emptyMessage,
}: {
  upstreamNodes: NodeDef[];
  allNodes: NodeDef[];
  nodeId: string;
  path: string;
  onChange: (next: { node_id: string; path: string }) => void;
  pathLabel?: string;
  emptyMessage?: string;
}) {
  const upstreamWithOutputs = upstreamNodes.filter((n) => n.outputs.some((o) => o.path.trim()));
  const nodeOptions: Array<readonly [string, string, string]> = upstreamWithOutputs.map((n) => {
    const paths = n.outputs.map((o) => o.path.trim()).filter(Boolean);
    const preview = paths.length === 1
      ? `1 output: ${paths[0]}`
      : `${paths.length} outputs: ${paths.slice(0, 2).join(", ")}${paths.length > 2 ? "…" : ""}`;
    return [n.id, n.name, preview];
  });

  if (nodeId && !upstreamWithOutputs.some((n) => n.id === nodeId)) {
    const existing = allNodes.find((n) => n.id === nodeId);
    const isUpstream = upstreamNodes.some((n) => n.id === nodeId);
    const note = !existing
      ? "Missing node reference."
      : isUpstream
        ? "This previous step does not declare any outputs yet."
        : "Not a previous step connected by a forward edge.";
    nodeOptions.push([nodeId, existing?.name ?? nodeId, note]);
  }

  const selectedProducer = allNodes.find((n) => n.id === nodeId);
  const declaredOutputs = (selectedProducer?.outputs ?? []).filter((o) => o.path.trim());
  const pathOptions: Array<readonly [string, string, string]> = declaredOutputs.map((o) => [
    o.path.trim(),
    o.path.trim(),
    o.description.trim() || (o.required ? "Required output" : "Optional output"),
  ]);

  if (path && !pathOptions.some(([id]) => id === path)) {
    pathOptions.push([path, path, "No longer declared by the selected step."]);
  }

  if (upstreamWithOutputs.length === 0 && !nodeId) {
    return (
      <p className="rounded-xl border border-dashed border-separator-border px-3 py-2.5 text-caption-1-regular text-text-secondary sm:col-span-2">
        {emptyMessage ?? (upstreamNodes.length === 0
          ? "Connect a previous step with outputs first. External files belong under Context → Mount or Reference."
          : "None of the previous steps declare outputs yet. Add an Output on an earlier step, or load external files under Context → Mount or Reference.")}
      </p>
    );
  }

  return (
    <>
      <Choice
        label={
          <TipLabel
            text="Source node"
            tip="Only previous steps connected by forward edges that declare Outputs are selectable."
          />
        }
        value={nodeId || null}
        placeholder="Select previous step"
        options={nodeOptions}
        onChange={(nextNodeId) => {
          const producer = allNodes.find((n) => n.id === nextNodeId);
          const outputs = (producer?.outputs ?? []).map((o) => o.path.trim()).filter(Boolean);
          const nextPath = outputs.length === 1
            ? outputs[0]
            : outputs.includes(path)
              ? path
              : "";
          onChange({ node_id: nextNodeId, path: nextPath });
        }}
      />
      <Choice
        label={
          <TipLabel
            text={pathLabel}
            tip="Derived strictly from the selected previous step's declared Outputs. For files outside the workflow, use Context → Mount or Reference."
          />
        }
        value={path || null}
        placeholder={nodeId ? (pathOptions.length ? "Select declared output" : "No outputs declared on this step") : "Select a source node first"}
        disabled={!nodeId || pathOptions.length === 0}
        options={pathOptions}
        onChange={(nextPath) => onChange({ node_id: nodeId, path: nextPath })}
      />
    </>
  );
}

function UpstreamInputsField({
  upstreamNodes,
  allNodes,
  inputs,
  onChange,
}: {
  upstreamNodes: NodeDef[];
  allNodes: NodeDef[];
  inputs: NodeDef["inputs"];
  onChange: (inputs: NodeDef["inputs"]) => void;
}) {
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());
  const upstreamWithOutputs = upstreamNodes.filter((n) => n.outputs.some((o) => o.path.trim()));
  const availableKeySet = new Set(
    upstreamWithOutputs.flatMap((n) => n.outputs.map((o) => o.path.trim()).filter(Boolean).map((p) => `${n.id}::${p}`)),
  );
  const staleInputs = inputs.filter((inp) => !availableKeySet.has(`${inp.node_id}::${inp.path.trim()}`));

  function toggleKey(key: string) {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleArtifact(nodeId: string, path: string, checked: boolean) {
    if (checked) {
      onChange([
        ...inputs,
        {
          node_id: nodeId,
          path,
          required: true,
          require_approved: false,
          allow_if_branch_not_taken: false,
          allow_rejected_evidence: false,
        },
      ]);
    } else {
      onChange(inputs.filter((inp) => !(inp.node_id === nodeId && inp.path.trim() === path)));
    }
  }

  function updateArtifact(nodeId: string, path: string, patch: Partial<NodeDef["inputs"][number]>) {
    onChange(inputs.map((inp) => (
      inp.node_id === nodeId && inp.path.trim() === path ? { ...inp, ...patch } : inp
    )));
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <h4 className="text-body-2-medium text-text-primary">Inputs</h4>
          <InfoTip
            label="About Inputs"
            text="Check outputs declared on previous steps to require or consume them here. For external files outside the workflow, use Context → Mount or Reference."
          />
        </div>
        <p className="mt-0.5 text-caption-1-regular text-text-tertiary">
          Toggle outputs from previous steps. Use Context for external files outside the workflow.
        </p>
      </div>

      {upstreamWithOutputs.length === 0 ? (
        <p className="rounded-xl border border-dashed border-separator-border px-3 py-2.5 text-caption-1-regular text-text-secondary">
          {upstreamNodes.length === 0
            ? "No previous steps connected yet. Connect an earlier step with declared Outputs, or add external files under Context → Mount or Reference."
            : "None of the previous steps declare Outputs yet. Add an Output on an earlier step so it appears here, or add external files under Context → Mount or Reference."}
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {upstreamWithOutputs.map((producer) => {
            const outputs = producer.outputs.filter((o) => o.path.trim());
            return (
              <div key={producer.id} className="overflow-hidden rounded-xl border border-separator-border bg-background-primary-default">
                <div className="border-b border-separator-border bg-background-secondary-default/45 px-3 py-1.5 text-caption-2-semibold uppercase tracking-wide text-text-tertiary">
                  From {producer.name}
                </div>
                <div className="flex flex-col divide-y divide-separator-border">
                  {outputs.map((out) => {
                    const outPath = out.path.trim();
                    const key = `${producer.id}::${outPath}`;
                    const selected = inputs.find((inp) => inp.node_id === producer.id && inp.path.trim() === outPath);
                    const expanded = Boolean(selected) && expandedKeys.has(key);
                    return (
                      <div key={key} className="flex flex-col">
                        <div className="flex items-start gap-2.5 px-3 py-2.5">
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={Boolean(selected)}
                            aria-label={`Use ${outPath} from ${producer.name}`}
                            onClick={() => toggleArtifact(producer.id, outPath, !selected)}
                            className={cx(
                              "mt-0.5 grid size-4 shrink-0 cursor-pointer place-items-center rounded border transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                              selected
                                ? "border-accent-600 bg-accent-600 text-surface"
                                : "border-border-button-default bg-background-primary-default hover:border-border-button-hover",
                            )}
                          >
                            {selected && <RiCheckLine aria-hidden className="size-3" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleArtifact(producer.id, outPath, !selected)}
                            className="min-w-0 flex-1 cursor-pointer text-start outline-none"
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate font-mono text-caption-1-semibold text-text-primary">
                                {outPath}
                              </span>
                              {selected && (
                                <Chip variant="caption" color={selected.required ? "neutral" : "soft"} className="rounded-full px-1.5 py-0">
                                  {selected.required ? "Required" : "Optional"}
                                </Chip>
                              )}
                            </div>
                            {out.description.trim() && (
                              <span className="mt-0.5 block text-caption-1-regular text-text-secondary">
                                {out.description.trim()}
                              </span>
                            )}
                          </button>
                          {selected && (
                            <button
                              type="button"
                              aria-expanded={expanded}
                              onClick={() => toggleKey(key)}
                              className="shrink-0 cursor-pointer rounded-md px-1.5 py-1 text-caption-2-medium text-text-secondary hover:bg-background-secondary-default hover:text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                            >
                              {expanded ? "Hide" : "Options"}
                            </button>
                          )}
                        </div>
                        {selected && expanded && (
                          <div className="flex flex-col gap-2 border-t border-separator-border bg-background-secondary-default/35 px-3 py-2.5 ps-9">
                            <SwitchWithTip
                              isSelected={selected.required}
                              onChange={(required) => updateArtifact(producer.id, outPath, { required })}
                              label="Required"
                              tip="Blocks this step if the artifact is missing."
                            />
                            <SwitchWithTip
                              isSelected={selected.require_approved}
                              onChange={(require_approved) => updateArtifact(producer.id, outPath, { require_approved })}
                              label="Require approved"
                              tip="Blocks this step unless the producing node has been approved."
                            />
                            <SwitchWithTip
                              isSelected={selected.allow_if_branch_not_taken}
                              onChange={(allow_if_branch_not_taken) => updateArtifact(producer.id, outPath, { allow_if_branch_not_taken })}
                              label="Allow if branch isn't taken"
                              tip="Don't block this step when the upstream producer sat on an untaken conditional branch."
                            />
                            <SwitchWithTip
                              isSelected={selected.allow_rejected_evidence}
                              onChange={(allow_rejected_evidence) => updateArtifact(producer.id, outPath, { allow_rejected_evidence })}
                              label="Allow rejected evidence"
                              tip="Permit reading an artifact from a rejected producer as reference evidence."
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {staleInputs.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {staleInputs.map((inp, index) => {
            const producerName = allNodes.find((n) => n.id === inp.node_id)?.name ?? inp.node_id;
            return (
              <div
                key={`stale-${inp.node_id}-${inp.path}-${index}`}
                className="flex items-center justify-between gap-2 rounded-xl border border-border-error-default/40 bg-notification-error-background/40 px-3 py-2"
              >
                <div className="min-w-0">
                  <span className="block truncate font-mono text-caption-1-semibold text-text-primary">
                    {inp.path || "(empty path)"}
                  </span>
                  <span className="block truncate text-caption-2-regular text-text-secondary">
                    {producerName} · no longer declared upstream
                  </span>
                </div>
                <button
                  type="button"
                  aria-label={`Remove stale input ${inp.path}`}
                  onClick={() => onChange(inputs.filter((candidate) => candidate !== inp))}
                  className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-foreground-icon-secondary hover:bg-notification-error-background hover:text-text-error-primary"
                >
                  <RiDeleteBinLine aria-hidden className="size-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Sources({
  label,
  tip,
  description,
  addLabel,
  sources,
  onChange,
  upstreamNodes,
  allNodes,
}: {
  label: string;
  tip: string;
  description: string;
  addLabel: string;
  sources: ContextSource[];
  onChange: (sources: ContextSource[]) => void;
  upstreamNodes: NodeDef[];
  allNodes: NodeDef[];
}) {
  return (
    <Rows
      label={label}
      labelExtra={<InfoTip text={tip} label={`About ${label}`} />}
      description={description}
      addLabel={addLabel}
      itemLabel={(source, index) => (
        source.kind === "inline_note"
          ? (source.name.trim() || `Inline note #${index + 1}`)
          : (source.path.trim() || `${label} #${index + 1}`)
      )}
      items={sources}
      onChange={onChange}
      create={() => newSource("workspace_file", "live_with_hash_check")}
    >
      {(source, update) => (
        <>
          <Choice
            label={<TipLabel text="Source" tip="Where Engineer loads this file or note from: workspace, work item, an upstream node's artifact, a target repo, or inline text." />}
            value={source.kind}
            options={sourceKinds}
            onChange={(kind) => update(newSource(kind, source.resolution_mode ?? "live_with_hash_check"))}
          />
          {source.kind === "node_artifact" ? (
            <UpstreamArtifactPicker
              upstreamNodes={upstreamNodes}
              allNodes={allNodes}
              nodeId={source.node_id}
              path={source.path}
              pathLabel="Path"
              onChange={({ node_id, path }) => update({ ...source, node_id, path })}
            />
          ) : (
            <>
              {source.kind === "repo_file" && (
                <Input
                  label="Repository"
                  size="small"
                  fieldClassName={fieldClass}
                  value={source.repo}
                  onChange={(repo) => update({ ...source, repo })}
                />
              )}
              {source.kind === "inline_note" ? (
                <>
                  <Input
                    label="Note name"
                    size="small"
                    fieldClassName={fieldClass}
                    value={source.name}
                    onChange={(name) => update({ ...source, name })}
                  />
                  <Textarea
                    label="Content"
                    size="small"
                    fieldClassName={textareaFieldClass}
                    value={source.content}
                    onChange={(content) => update({ ...source, content })}
                  />
                </>
              ) : (
                <Input
                  label="Path"
                  size="small"
                  fieldClassName={fieldClass}
                  value={source.path}
                  onChange={(path) => update({ ...source, path })}
                />
              )}
            </>
          )}
          <Choice<ResourceResolutionMode>
            label={<TipLabel text="Resolution" tip="Controls whether this source tracks live edits or freezes a copy when the step begins." />}
            value={source.resolution_mode ?? "live_with_hash_check"}
            options={[
              ["live_with_hash_check", "Live with hash check", "Tracks the file hash so Drift policy detects changes mid-step."],
              ["captured_copy", "Captured copy", "Snapshots file contents at step start; unaffected by later edits."],
            ]}
            onChange={(resolution_mode) => update({ ...source, resolution_mode })}
          />
        </>
      )}
    </Rows>
  );
}

export function NodeChoice({ nodes, value, onChange }: { nodes: NodeDef[]; value: string; onChange: (id: string) => void }) {
  const options: Array<[string, string]> = nodes.map((node) => [node.id, node.name]);
  if (value && !nodes.some((node) => node.id === value)) options.push([value, value]);
  return <Choice label="Source node" value={value || null} options={options} onChange={onChange} />;
}

const POLICY_PICKER_PAGE_SIZE = 100;

function PolicyReferences({ policies, refs, onChange }: {
  policies: PolicySummary[]; refs: PolicyRef[]; onChange: (refs: PolicyRef[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [scopeFilter, setScopeFilter] = useState<"all" | PolicySummary["scope"]>("all");
  const [visibleLimit, setVisibleLimit] = useState(POLICY_PICKER_PAGE_SIZE);
  const searchRef = useRef<HTMLInputElement>(null);

  const available = useMemo(
    () => policies.filter((policy) => policy.versions.length > 0),
    [policies],
  );

  const policyMap = useMemo(() => {
    const map = new Map<string, PolicySummary>();
    for (const policy of available) {
      map.set(`${policy.scope}:${policy.id}`, policy);
    }
    return map;
  }, [available]);

  const attachedKeys = useMemo(
    () => new Set(refs.map((ref) => `${ref.scope}:${ref.id}`)),
    [refs],
  );

  const scopeCounts = useMemo(() => {
    let global = 0;
    let workspace = 0;
    for (const policy of available) {
      if (policy.scope === "global") global += 1;
      else workspace += 1;
    }
    return { all: available.length, global, workspace };
  }, [available]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return available.filter((policy) => {
      if (scopeFilter !== "all" && policy.scope !== scopeFilter) return false;
      if (!needle) return true;
      return (
        policy.name.toLocaleLowerCase().includes(needle)
        || policy.id.toLocaleLowerCase().includes(needle)
        || policy.description.toLocaleLowerCase().includes(needle)
      );
    });
  }, [available, scopeFilter, query]);

  const shownPolicies = useMemo(
    () => filtered.slice(0, visibleLimit),
    [filtered, visibleLimit],
  );
  const remainingCount = filtered.length - shownPolicies.length;

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => searchRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (!next) {
      setQuery("");
      setScopeFilter("all");
      setVisibleLimit(POLICY_PICKER_PAGE_SIZE);
    }
  }

  function togglePolicy(policy: PolicySummary) {
    const key = `${policy.scope}:${policy.id}`;
    if (attachedKeys.has(key)) {
      onChange(refs.filter((entry) => `${entry.scope}:${entry.id}` !== key));
      return;
    }
    onChange([...refs, { scope: policy.scope, id: policy.id, version: null }]);
  }

  const scopeOptions: Array<{ id: "all" | PolicySummary["scope"]; label: string; count: number }> = [
    { id: "all", label: "All", count: scopeCounts.all },
    { id: "global", label: "Global", count: scopeCounts.global },
    { id: "workspace", label: "Workspace", count: scopeCounts.workspace },
  ];

  return (
    <div className="flex flex-col gap-2">
      <div>
        <div className="flex items-center gap-1.5">
          <h4 className="text-body-2-medium text-text-primary">Context policies</h4>
          {refs.length > 0 && (
            <span className="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-background-secondary-default px-1.5 text-caption-2-semibold text-text-secondary tabular-nums">
              {refs.length}
            </span>
          )}
          <InfoTip
            label="About Context policies"
            text="Reusable bundles of mounts, references, excludes, hard-excludes, target rules, and instruction constraints. When attached, they merge automatically with this step's own settings below (Mount wins over Reference for the same path; policy hard-excludes cannot be overridden)."
          />
        </div>
        <p className="mt-0.5 text-caption-1-regular text-text-tertiary">
          Reusable bundles merged with this step’s local mounts, references, excludes, target rules, and constraints.
        </p>
      </div>

      {refs.length === 0 && available.length > 0 && (
        <p className="text-caption-1-regular text-text-tertiary">
          No policies attached. This step uses only its local context rules below.
        </p>
      )}

      {refs.length > 0 && (
        <div className="flex flex-col gap-2">
          {refs.map((ref) => {
            const key = `${ref.scope}:${ref.id}`;
            const policy = policyMap.get(key);
            const displayName = policy?.name ?? ref.id;
            const versionSet = new Set(policy?.versions ?? []);
            if (ref.version != null) versionSet.add(ref.version);
            const sortedVersions = [...versionSet].sort((a, b) => b - a);
            const latestVersion = policy?.latest_version ?? sortedVersions[0] ?? null;
            return (
              <div
                key={key}
                className="flex flex-col gap-2 rounded-xl border border-separator-border bg-background-secondary-default/40 px-3 py-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-body-2-medium text-text-primary">{displayName}</span>
                      <Chip
                        variant="caption"
                        color={ref.scope === "global" ? "blue" : "neutral"}
                        className="rounded-full px-1.5 py-0"
                      >
                        {readable(ref.scope)}
                      </Chip>
                      {!policy && (
                        <Chip variant="caption" color="yellow" className="rounded-full px-1.5 py-0">
                          Unavailable
                        </Chip>
                      )}
                    </div>
                    {!policy && (
                      <p className="mt-0.5 text-caption-2-regular text-status-yellow-text">
                        No longer published or accessible. Remove it or re-publish the policy.
                      </p>
                    )}
                  </div>
                  <CloseButton
                    size="2xs"
                    aria-label={`Remove ${displayName}`}
                    onClick={() => onChange(refs.filter((entry) => `${entry.scope}:${entry.id}` !== key))}
                  />
                </div>
                <Choice
                  label={
                    <TipLabel
                      text="Version"
                      tip="Latest at run start picks the newest published version when a run begins. Pin a version for reproducible runs."
                    />
                  }
                  value={ref.version == null ? "latest" : String(ref.version)}
                  options={[
                    ["latest", latestVersion != null ? `Latest at run start (v${latestVersion})` : "Latest at run start"],
                    ...sortedVersions.map((version): [string, string] => [String(version), `v${version}`]),
                  ]}
                  onChange={(version) => onChange(refs.map((entry) => (
                    `${entry.scope}:${entry.id}` === key
                      ? { ...ref, version: version === "latest" ? null : Number(version) }
                      : entry
                  )))}
                />
              </div>
            );
          })}
        </div>
      )}

      {available.length === 0 ? (
        <p className="rounded-xl border border-dashed border-separator-border px-3 py-2.5 text-caption-1-regular text-text-secondary">
          No published context policies yet.
        </p>
      ) : (
        <PopoverTrigger isOpen={open} onOpenChange={handleOpenChange}>
          <AriaButton
            type="button"
            className="flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-dashed border-border-button-default bg-background-secondary-default/40 px-3 text-body-2-medium text-text-secondary transition-colors duration-150 hover:border-border-button-hover hover:bg-background-secondary-default hover:text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
          >
            <RiAddLine aria-hidden className="size-4 shrink-0" />
            <span>Attach policy</span>
          </AriaButton>
          <Popover
            placement="bottom end"
            shouldFlip
            containerPadding={16}
            className="w-[380px] max-w-[calc(100vw-32px)] overflow-hidden"
            dialogClassName="p-0"
            aria-label="Attach context policy"
          >
            <div className="flex items-start justify-between gap-2 px-3.5 pt-3 pb-2">
              <div className="min-w-0">
                <div className="text-body-2-semibold text-text-primary">Attach context policy</div>
                <p className="mt-0.5 text-caption-1-regular text-text-tertiary tabular-nums">
                  {refs.length} attached · {available.length} available
                </p>
              </div>
              <CloseButton size="2xs" aria-label="Close policy picker" onClick={() => handleOpenChange(false)} />
            </div>

            <div className="flex flex-col gap-2 px-3 pb-2.5">
              <div className="flex h-8 items-center gap-2 rounded-lg border border-border-button-default bg-background-secondary-default/60 px-2.5 transition-colors duration-150 focus-within:border-border-button-active focus-within:bg-background-primary-default">
                <RiSearchLine aria-hidden className="size-3.5 shrink-0 text-foreground-icon-tertiary" />
                <input
                  ref={searchRef}
                  type="text"
                  value={query}
                  aria-label="Search context policies"
                  placeholder="Search policies…"
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setVisibleLimit(POLICY_PICKER_PAGE_SIZE);
                  }}
                  className="min-w-0 flex-1 bg-transparent text-body-2-regular text-text-primary outline-none placeholder:text-text-tertiary"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery("");
                      setVisibleLimit(POLICY_PICKER_PAGE_SIZE);
                      searchRef.current?.focus();
                    }}
                    className="cursor-pointer rounded px-1 text-caption-2-medium text-text-tertiary hover:text-text-primary"
                  >
                    Clear
                  </button>
                )}
              </div>

              <div role="group" aria-label="Filter policies by scope" className="flex items-center gap-1.5">
                {scopeOptions.map((option) => {
                  const active = scopeFilter === option.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        setScopeFilter(option.id);
                        setVisibleLimit(POLICY_PICKER_PAGE_SIZE);
                      }}
                      className={cx(
                        "inline-flex h-6.5 cursor-pointer items-center gap-1 rounded-md border px-2 text-caption-1-medium whitespace-nowrap transition-[background-color,border-color,color] duration-150 outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                        active
                          ? "border-text-primary bg-text-primary text-background-primary-default"
                          : "border-border-button-default bg-background-primary-default text-text-secondary hover:border-border-button-hover hover:bg-background-primary-hover hover:text-text-primary",
                      )}
                    >
                      <span>{option.label}</span>
                      <span
                        className={cx(
                          "text-caption-2-regular tabular-nums",
                          active ? "text-background-primary-default/75" : "text-text-tertiary",
                        )}
                      >
                        {option.count}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="max-h-64 overflow-y-auto border-t border-separator-border p-1.5">
              {shownPolicies.length > 0 ? (
                <div className="flex flex-col gap-0.5">
                  {shownPolicies.map((policy) => {
                    const key = `${policy.scope}:${policy.id}`;
                    const attached = attachedKeys.has(key);
                    const latest = policy.latest_version ?? policy.versions[policy.versions.length - 1] ?? null;
                    return (
                      <button
                        key={key}
                        type="button"
                        role="checkbox"
                        aria-checked={attached}
                        onClick={() => togglePolicy(policy)}
                        className={cx(
                          "flex w-full cursor-pointer items-start gap-2.5 rounded-xl px-2.5 py-2 text-start transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                          attached ? "bg-background-secondary-default/80 hover:bg-background-secondary-default" : "hover:bg-background-secondary-default/60",
                        )}
                      >
                        <span
                          aria-hidden
                          className={cx(
                            "mt-0.5 grid size-4 shrink-0 place-items-center rounded border transition-colors duration-150",
                            attached
                              ? "border-accent-600 bg-accent-600 text-surface"
                              : "border-border-button-default bg-background-primary-default",
                          )}
                        >
                          {attached && <RiCheckLine className="size-3" />}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-body-2-medium text-text-primary">{policy.name}</span>
                            <Chip
                              variant="caption"
                              color={policy.scope === "global" ? "blue" : "neutral"}
                              className="shrink-0 rounded-full px-1.5 py-0"
                            >
                              {readable(policy.scope)}
                            </Chip>
                            {latest != null && (
                              <span className="shrink-0 text-caption-2-medium text-text-tertiary tabular-nums">
                                v{latest}
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 truncate text-caption-1-regular text-text-secondary">
                            {policy.description.trim() || policy.id}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                  {remainingCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setVisibleLimit((prev) => prev + POLICY_PICKER_PAGE_SIZE)}
                      className="mt-0.5 w-full cursor-pointer rounded-lg px-2.5 py-1.5 text-center text-caption-1-medium text-accent-600 transition-colors duration-150 hover:bg-accent-50 outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                    >
                      Show {Math.min(remainingCount, POLICY_PICKER_PAGE_SIZE)} more ({remainingCount} remaining)
                    </button>
                  )}
                </div>
              ) : (
                <div className="flex flex-col items-center gap-2 px-3 py-6 text-center">
                  <p className="text-body-2-regular text-text-secondary">No matching policies</p>
                  <button
                    type="button"
                    onClick={() => {
                      setQuery("");
                      setScopeFilter("all");
                      setVisibleLimit(POLICY_PICKER_PAGE_SIZE);
                      searchRef.current?.focus();
                    }}
                    className="cursor-pointer rounded-md px-2 py-1 text-caption-1-medium text-accent-600 transition-colors duration-150 hover:bg-accent-50 outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                  >
                    Clear filters
                  </button>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-separator-border px-3.5 py-2.5">
              <span className="text-caption-2-regular text-text-tertiary">Changes apply immediately</span>
              <Button size="small" variant="secondary" onClick={() => handleOpenChange(false)}>
                Done
              </Button>
            </div>
          </Popover>
        </PopoverTrigger>
      )}
    </div>
  );
}

const routingHelp = {
  start: "No work runs inside Start. When a run begins, it automatically moves from here to the connected next step.",
  end: "No work runs inside End. Reaching this node finishes this path of the workflow.",
  decision: "Exclusive router (if / else). Checks outgoing branches by priority and follows only the first match — or Default if none match. Fails if no branch matches.",
  split: "Parallel fan-out (fork). Activates every matching outgoing branch at the same time. Pair it with a Join later to wait for them.",
  join: "Synchronization barrier (merge). Holds execution until incoming parallel branches satisfy the Merge rule below.",
  approval: "Human gate. Pauses the run here until an approver approves, requests revision, or rejects.",
} as const;

const detailsDescriptions: Record<NodeKind["type"], string> = {
  start: "Optional label, notes, and where Start appears on the editor canvas.",
  end: "Optional label, notes, and board column for this exit point.",
  decision: "Name, notes, and board column. Configure routing rules on each outgoing branch below.",
  split: "Name, notes, and board column. Configure parallel branches below.",
  join: "Name, notes, and board column. Configure synchronization in Merge rule below.",
  approval: "Name, review instructions, guardrails, and board column for this approval gate.",
  task: "Name, instructions, guardrails, and board column for this work step.",
};

function summarizeCondition(expr: ConditionExpr | null | undefined, isDefault: boolean, kind: EdgeDef["kind"]): string {
  if (kind === "revision") return "Revision rewind target";
  if (isDefault) return "Fallback when no other branch matches";
  if (!expr || expr.type === "always") return "Always runs";
  switch (expr.type) {
    case "compare": {
      if (expr.op === "exists") return `${expr.field} exists`;
      if (expr.op === "not_exists") return `${expr.field} missing`;
      const val = typeof expr.value === "string" ? `"${expr.value}"` : JSON.stringify(expr.value);
      return `${expr.field} ${expr.op} ${val ?? ""}`.trim();
    }
    case "artifact_exists":
      return `Artifact: ${expr.path}`;
    case "all":
      return `All of ${expr.conditions.length} rules`;
    case "any":
      return `Any of ${expr.conditions.length} rules`;
    case "not":
      return `Not (${summarizeCondition(expr.condition, false, "forward")})`;
  }
}

function EdgeRow({
  edge,
  outgoing,
  nodes,
  orderBadge,
  showCondition,
  onClick,
}: {
  edge: EdgeDef;
  outgoing: boolean;
  nodes: NodeDef[];
  orderBadge?: string;
  showCondition?: boolean;
  onClick: () => void;
}) {
  const adjacent = outgoing ? edge.to : edge.from;
  const name = nodes.find(({ id }) => id === adjacent)?.name ?? adjacent;
  const DirectionIcon = outgoing ? RiArrowRightLine : RiArrowLeftLine;
  const conditionText = showCondition ? summarizeCondition(edge.condition, edge.is_default, edge.kind) : null;

  return (
    <button
      type="button"
      onClick={onClick}
      className="group/conn flex w-full cursor-pointer items-center gap-2.5 rounded-xl border border-separator-border bg-background-primary-default px-3 py-2 text-start transition-colors duration-150 hover:border-border-button-hover hover:bg-background-secondary-default outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
    >
      <span
        aria-hidden
        className="grid size-6 shrink-0 place-items-center rounded-md bg-background-secondary-default text-foreground-icon-secondary"
      >
        <DirectionIcon className="size-3.5" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          {orderBadge && (
            <span className="inline-flex h-4.5 min-w-5 shrink-0 items-center justify-center rounded-md bg-background-secondary-default px-1.5 text-caption-2-semibold text-text-secondary tabular-nums">
              {orderBadge}
            </span>
          )}
          <span className="text-caption-1-medium text-text-tertiary">
            {outgoing ? "To" : "From"}
          </span>
          <span className="truncate text-body-2-medium text-text-primary">{name}</span>
          {edge.kind === "revision" && (
            <Chip variant="caption" color="orange" className="rounded-full px-1.5 py-0.5">
              Revision
            </Chip>
          )}
          {edge.is_default && edge.kind === "forward" && (
            <Chip variant="caption" color="neutral" className="rounded-full px-1.5 py-0.5">
              Default
            </Chip>
          )}
        </div>
        {(edge.label || conditionText) && (
          <span className="mt-0.5 block truncate text-caption-1-regular text-text-secondary">
            {edge.label ? (conditionText ? `${edge.label} · ${conditionText}` : edge.label) : conditionText}
          </span>
        )}
      </div>
      <RiArrowRightSLine aria-hidden className="size-4 shrink-0 text-foreground-icon-tertiary opacity-60 transition-opacity duration-150 group-hover/conn:opacity-100" />
    </button>
  );
}

const UNGROUPED_VALUE = "__ungrouped__";
const NEW_COLUMN_VALUE = "__new_column__";

function BoardColumnField({
  value,
  boardGroups,
  onChange,
  onAddBoardGroup,
}: {
  value: string | null | undefined;
  boardGroups: string[];
  onChange: (next: string | null) => void;
  onAddBoardGroup?: (name: string) => void;
}) {
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [error, setError] = useState("");

  const currentGroup = value?.trim() || "";
  const namedGroups = boardGroups.filter((group) => !isUngroupedColumn(group));
  if (currentGroup && !namedGroups.includes(currentGroup)) {
    namedGroups.push(currentGroup);
  }

  function cancelCreate() {
    setCreating(false);
    setNewName("");
    setError("");
  }

  function commitCreate() {
    const trimmed = newName.trim();
    if (!trimmed) {
      setError("Enter a column name.");
      return;
    }
    if (isUngroupedColumn(trimmed)) {
      setError(`"${UNGROUPED_COLUMN}" is reserved.`);
      return;
    }
    const existing = namedGroups.find((group) => group === trimmed);
    if (existing) {
      onChange(existing);
      cancelCreate();
      return;
    }
    onAddBoardGroup?.(trimmed);
    cancelCreate();
  }

  return (
    <div className="flex flex-col gap-2">
      <Select
        label={
          <TipLabel
            text="Board column"
            tip="Groups this step into a column on the editor canvas and the Runs board. Choose No group to keep it ungrouped (marked not visible)."
          />
        }
        size="sm"
        className="min-w-0"
        triggerClassName="w-full"
        selectedKey={currentGroup || UNGROUPED_VALUE}
        onSelectionChange={(key) => {
          if (key === NEW_COLUMN_VALUE) {
            setCreating(true);
            setNewName("");
            setError("");
            return;
          }
          onChange(key === UNGROUPED_VALUE ? null : String(key));
        }}
      >
        <SelectItem id={UNGROUPED_VALUE} textValue={`${UNGROUPED_COLUMN} (not visible)`}>
          <span className="inline-flex items-center gap-1.5">
            <RiEyeOffLine aria-hidden className="size-3.5 shrink-0 text-foreground-icon-tertiary" />
            {UNGROUPED_COLUMN} (not visible)
          </span>
        </SelectItem>
        {namedGroups.map((group) => (
          <SelectItem key={group} id={group} textValue={group}>
            {group}
          </SelectItem>
        ))}
        {onAddBoardGroup && (
          <SelectItem id={NEW_COLUMN_VALUE} textValue="New column" className="text-accent-600">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <RiAddLine aria-hidden className="size-3.5 shrink-0" />
              New column…
            </span>
          </SelectItem>
        )}
      </Select>
      {creating && (
        <div className="flex items-start gap-2 rounded-xl border border-separator-border bg-background-secondary-default/65 p-2.5">
          <Input
            autoFocus
            size="small"
            className="min-w-0 flex-1"
            fieldClassName={fieldClass}
            aria-label="New column name"
            placeholder="e.g., Discovery"
            value={newName}
            isInvalid={Boolean(error)}
            errorMessage={error || undefined}
            onChange={(next) => {
              setNewName(next);
              if (error) setError("");
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commitCreate();
              } else if (event.key === "Escape") {
                event.preventDefault();
                cancelCreate();
              }
            }}
          />
          <Button size="small" onClick={commitCreate}>
            Add
          </Button>
          <Button size="small" variant="ghost" onClick={cancelCreate}>
            Cancel
          </Button>
        </div>
      )}
    </div>
  );
}

const NEW_ROLE_VALUE = "__new_role__";
const DEFAULT_ROLE_SUGGESTIONS = ["pm", "tech_lead", "qa_lead"] as const;

function ApproverRolesField({
  value,
  actors,
  nodes,
  onChange,
}: {
  value: string[];
  actors: ActorProfile[];
  nodes: NodeDef[];
  onChange: (next: string[]) => void;
}) {
  const [creating, setCreating] = useState(false);
  const [newRole, setNewRole] = useState("");
  const [error, setError] = useState("");

  const roleCatalog = useMemo(() => {
    const map = new Map<string, { actorCount: number; source: string }>();
    const ensure = (role: string, source: string) => {
      const trimmed = role.trim();
      if (!trimmed) return;
      if (!map.has(trimmed)) {
        map.set(trimmed, { actorCount: 0, source });
      }
    };

    for (const actor of actors) {
      for (const role of actor.roles) {
        const trimmed = role.trim();
        if (!trimmed) continue;
        const entry = map.get(trimmed) ?? { actorCount: 0, source: "Actor directory" };
        entry.actorCount += 1;
        map.set(trimmed, entry);
      }
    }
    for (const node of nodes) {
      for (const role of node.governance.approver_roles) {
        ensure(role, "Used in workflow");
      }
    }
    for (const role of DEFAULT_ROLE_SUGGESTIONS) {
      ensure(role, "Common role");
    }
    return map;
  }, [actors, nodes]);

  const selectedSet = new Set(value.map((r) => r.trim()).filter(Boolean));
  const availableRoles = Array.from(roleCatalog.entries())
    .filter(([role]) => !selectedSet.has(role))
    .sort(([a, ma], [b, mb]) => {
      if ((ma.actorCount > 0) !== (mb.actorCount > 0)) return ma.actorCount > 0 ? -1 : 1;
      return a.localeCompare(b);
    });

  function addRole(role: string) {
    const trimmed = role.trim();
    if (!trimmed) return;
    if (selectedSet.has(trimmed)) return;
    onChange([...value, trimmed]);
  }

  function removeRole(role: string) {
    onChange(value.filter((item) => item !== role));
  }

  function cancelCreate() {
    setCreating(false);
    setNewRole("");
    setError("");
  }

  function commitCreate() {
    const trimmed = newRole.trim();
    if (!trimmed) {
      setError("Enter a role name.");
      return;
    }
    if (selectedSet.has(trimmed)) {
      cancelCreate();
      return;
    }
    addRole(trimmed);
    cancelCreate();
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <TipLabel
          text="Who can approve"
          tip="Only actors holding one of these roles can approve or reject this gate. Leave empty to allow any reviewer."
        />
        {value.length > 0 && (
          <span className="text-caption-2-medium text-text-tertiary tabular-nums">
            {value.length} {value.length === 1 ? "role" : "roles"}
          </span>
        )}
      </div>

      {value.length > 0 ? (
        <ul className="flex flex-col gap-1.5">
          {value.map((role) => {
            const meta = roleCatalog.get(role.trim());
            const actorCount = meta?.actorCount ?? 0;
            return (
              <li
                key={role}
                className="flex items-center justify-between gap-2 rounded-xl border border-separator-border bg-background-primary-default px-3 py-2"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-body-2-medium text-text-primary">{role}</span>
                  <span className="shrink-0 text-caption-2-regular text-text-tertiary">
                    {actorCount > 0
                      ? `${actorCount} ${actorCount === 1 ? "actor" : "actors"}`
                      : meta?.source ?? "Custom role"}
                  </span>
                </div>
                <button
                  type="button"
                  aria-label={`Remove role ${role}`}
                  onClick={() => removeRole(role)}
                  className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-foreground-icon-tertiary transition-colors duration-150 hover:bg-notification-error-background hover:text-text-error-primary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                >
                  <RiDeleteBinLine aria-hidden className="size-3.5" />
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="rounded-xl border border-dashed border-separator-border px-3 py-2.5 text-caption-1-regular text-text-secondary">
          No role restriction yet. Any authorized reviewer can approve this step.
        </p>
      )}

      <Select
        aria-label="Add approver role"
        placeholder="Add role from list…"
        size="sm"
        className="min-w-0"
        triggerClassName="w-full"
        selectedKey={null}
        onSelectionChange={(key) => {
          if (key === NEW_ROLE_VALUE) {
            setCreating(true);
            setNewRole("");
            setError("");
            return;
          }
          addRole(String(key));
        }}
      >
        {availableRoles.map(([role, meta]) => (
          <SelectItem key={role} id={role} textValue={role}>
            <div className="flex w-full items-center justify-between gap-3">
              <span className="truncate">{role}</span>
              <span className="shrink-0 text-caption-2-regular text-text-tertiary">
                {meta.actorCount > 0
                  ? `${meta.actorCount} ${meta.actorCount === 1 ? "actor" : "actors"}`
                  : meta.source}
              </span>
            </div>
          </SelectItem>
        ))}
        <SelectItem id={NEW_ROLE_VALUE} textValue="New role" className="text-accent-600">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <RiAddLine aria-hidden className="size-3.5 shrink-0" />
            New role…
          </span>
        </SelectItem>
      </Select>

      {creating && (
        <div className="flex items-start gap-2 rounded-xl border border-separator-border bg-background-secondary-default/65 p-2.5">
          <Input
            autoFocus
            size="small"
            className="min-w-0 flex-1"
            fieldClassName={fieldClass}
            aria-label="New approver role name"
            placeholder="e.g., security_lead"
            value={newRole}
            isInvalid={Boolean(error)}
            errorMessage={error || undefined}
            onChange={(next) => {
              setNewRole(next);
              if (error) setError("");
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commitCreate();
              } else if (event.key === "Escape") {
                event.preventDefault();
                cancelCreate();
              }
            }}
          />
          <Button size="small" onClick={commitCreate}>
            Add
          </Button>
          <Button size="small" variant="ghost" onClick={cancelCreate}>
            Cancel
          </Button>
        </div>
      )}
    </div>
  );
}

function AgentAndModelField({
  participant,
  catalog,
  onChange,
}: {
  participant: Extract<ParticipantSpec, { kind: "agent" | "human_agent" }>;
  catalog?: WorkspaceCatalogDto | null;
  onChange: (next: ParticipantSpec) => void;
}) {
  const enabledRunners = (catalog?.agents ?? [])
    .filter((agent) => agent.enabled)
    .map((agent) => agent.id);
  const availableRunners = enabledRunners.length > 0 ? [...enabledRunners] : [...DEFAULT_CHAT_RUNNERS];
  if (catalog?.default_runner && !availableRunners.includes(catalog.default_runner)) {
    availableRunners.unshift(catalog.default_runner);
  }
  const effectiveRunner = participant.runner || catalog?.default_runner || availableRunners[0] || "claude";
  if (participant.runner && !availableRunners.includes(participant.runner)) {
    availableRunners.unshift(participant.runner);
  }
  const { models, loadingModels } = useAgentModels(effectiveRunner, true);
  const isDefaultRunner = !participant.runner;
  const defaultModelLabel = effectiveRunner === catalog?.default_runner && catalog?.default_model
    ? `Default (${catalog.default_model})`
    : "Runner default";

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-body-2-medium text-text-primary">
        <TipLabel
          text="Agent & model"
          tip="Select the coding agent runner and optional model override using the same selector as the chat composer."
        />
      </span>
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-separator-border bg-background-secondary-default/45 p-2">
        <AgentSelector
          currentRunner={effectiveRunner}
          availableRunners={availableRunners}
          onChangeRunner={(runner) => onChange({ ...participant, runner, model: null, thinking_level: null })}
        />
        <ModelSelector
          currentModel={participant.model ?? null}
          availableModels={models}
          thinkingLevel={participant.thinking_level ?? null}
          loading={loadingModels}
          defaultLabel={defaultModelLabel}
          placement="top start"
          triggerClassName="max-w-full"
          onChangeModel={(model) => onChange({ ...participant, model })}
          onChangeThinkingLevel={(thinking_level) => onChange({ ...participant, thinking_level })}
          onSelectDefault={() => onChange({ ...participant, model: null, thinking_level: null })}
        />
      </div>
      <p className="text-caption-2-regular text-text-tertiary">
        {isDefaultRunner
          ? `Using workspace default runner (${effectiveRunner}). Pick an agent or model to override.`
          : participant.model
            ? "Overrides this runner’s default model for this step."
            : "Uses this runner’s default model."}
      </p>
    </div>
  );
}

const managedRoleOptions = [
  {
    id: "none",
    title: "None",
    description: "No sub-tasks created or executed here.",
  },
  {
    id: "create",
    title: "Creates tasks",
    description: "Breaks work into sub-tasks for a later step.",
  },
  {
    id: "run",
    title: "Runs tasks",
    description: "Executes queued sub-tasks in worktrees.",
  },
  {
    id: "both",
    title: "Creates & runs",
    description: "Creates and executes sub-tasks in this step.",
  },
] as const;

type ManagedRole = (typeof managedRoleOptions)[number]["id"];

function getManagedRole(managed: ManagedTaskPolicy | null | undefined): ManagedRole {
  if (!managed) return "none";
  if (managed.generates_tasks && managed.executes_tasks) return "both";
  if (managed.generates_tasks) return "create";
  if (managed.executes_tasks) return "run";
  return "run";
}

function getManagedBadge(tasks: NodeDef["task_policy"]): string | number | null {
  const checklistCount = tasks.internal_tasks.length;
  const role = getManagedRole(tasks.managed_tasks);
  const roleLabel = role === "create"
    ? "Creates"
    : role === "run"
      ? "Runs"
      : role === "both"
        ? "Creates & runs"
        : null;
  if (checklistCount > 0 && roleLabel) return `${checklistCount} · ${roleLabel}`;
  if (roleLabel) return roleLabel;
  return checklistCount > 0 ? checklistCount : null;
}

function InternalTaskRow({
  task,
  update,
}: {
  task: NodeDef["task_policy"]["internal_tasks"][number];
  update: (next: NodeDef["task_policy"]["internal_tasks"][number]) => void;
}) {
  const [editingId, setEditingId] = useState(false);
  return (
    <div className="flex flex-col gap-2.5">
      <Input
        label="Title"
        size="small"
        fieldClassName={fieldClass}
        placeholder="e.g., Verify rollback steps"
        value={task.title}
        onChange={(title) => update({ ...task, title })}
      />
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <SwitchWithTip
          isSelected={task.required}
          onChange={(required) => update({ ...task, required })}
          label="Required"
          tip="Must be completed (or waived if allowed) before finishing this step."
        />
        <SwitchWithTip
          isSelected={task.allow_waiver}
          onChange={(allow_waiver) => update({ ...task, allow_waiver })}
          label="Allow waiver"
          tip="Allows completing this step by waiving this item with a written reason."
        />
      </div>
      {editingId ? (
        <div className="flex items-end gap-2 pt-0.5">
          <Input
            label="Task ID"
            size="small"
            className="min-w-0 flex-1"
            fieldClassName={cx(fieldClass, "font-mono")}
            value={task.id}
            onChange={(id) => update({ ...task, id })}
          />
          <Button size="xs" variant="ghost" onClick={() => setEditingId(false)}>
            Done
          </Button>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2 pt-0.5 text-caption-2-regular text-text-tertiary">
          <span className="truncate font-mono">ID: {task.id}</span>
          <button
            type="button"
            onClick={() => setEditingId(true)}
            className="shrink-0 cursor-pointer text-caption-2-medium text-text-secondary hover:text-text-primary hover:underline outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
          >
            Edit ID
          </button>
        </div>
      )}
    </div>
  );
}

function TasksSection({
  tasks,
  allNodes,
  currentNodeId,
  onChange,
}: {
  tasks: NodeDef["task_policy"];
  allNodes: NodeDef[];
  currentNodeId: string;
  onChange: (next: NodeDef["task_policy"]) => void;
}) {
  const managed = tasks.managed_tasks;
  const role = getManagedRole(managed);
  const badge = getManagedBadge(tasks);
  const showsCreate = role === "create" || role === "both";
  const showsRun = role === "run" || role === "both";

  const existingGroups = [...new Set(
    allNodes
      .filter((candidate) => candidate.id !== currentNodeId)
      .map((candidate) => candidate.task_policy.managed_tasks?.task_group?.trim())
      .filter((group): group is string => Boolean(group)),
  )].sort();

  function setRole(nextRole: ManagedRole) {
    if (nextRole === "none") {
      onChange({ ...tasks, managed_tasks: null });
      return;
    }
    const base = managed ?? initialManaged;
    if (nextRole === "create") {
      onChange({
        ...tasks,
        managed_tasks: {
          ...base,
          generates_tasks: true,
          executes_tasks: false,
          min_tasks_required: base.min_tasks_required > 0 ? base.min_tasks_required : 1,
          completion_rule: managed?.generates_tasks && !managed.executes_tasks
            ? base.completion_rule
            : { mode: "explicit_complete" },
        },
      });
    } else if (nextRole === "run") {
      onChange({
        ...tasks,
        managed_tasks: {
          ...base,
          generates_tasks: false,
          executes_tasks: true,
          min_tasks_required: 0,
          max_parallel_tasks: base.max_parallel_tasks >= 1 ? base.max_parallel_tasks : 1,
          completion_rule: managed?.executes_tasks && !managed.generates_tasks
            ? base.completion_rule
            : { mode: "all_done", allow_zero_done: false },
        },
      });
    } else {
      onChange({
        ...tasks,
        managed_tasks: {
          ...base,
          generates_tasks: true,
          executes_tasks: true,
          min_tasks_required: base.min_tasks_required > 0 ? base.min_tasks_required : 1,
          max_parallel_tasks: base.max_parallel_tasks >= 1 ? base.max_parallel_tasks : 1,
        },
      });
    }
  }

  function updateManaged(patch: Partial<ManagedTaskPolicy>) {
    onChange({
      ...tasks,
      managed_tasks: { ...initialManaged, ...managed, ...patch },
    });
  }

  return (
    <Section
      title="Tasks"
      description="Configure either a fixed checklist inside this step, or how this step creates and runs sub-tasks across the workflow."
      icon={RiCheckboxMultipleLine}
      badge={badge}
    >
      {/* 1. Dynamic sub-tasks (Managed tasks) */}
      <div className="flex flex-col gap-2.5 rounded-xl border border-separator-border bg-background-secondary-default/30 p-3.5">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <h4 className="text-body-2-medium text-text-primary">Sub-tasks (Managed tasks)</h4>
            <InfoTip
              label="About Sub-tasks"
              text="Use this when one step breaks work into multiple tickets (Creates tasks) and another step executes them in isolated worktrees (Runs tasks)."
            />
          </div>
          <p className="mt-0.5 text-caption-1-regular text-text-tertiary">
            Choose whether this step breaks work into sub-tasks, executes them, or both.
          </p>
        </div>

        <div role="radiogroup" aria-label="Managed task role" className="grid grid-cols-2 gap-2">
          {managedRoleOptions.map((option) => {
            const active = role === option.id;
            return (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setRole(option.id)}
                className={cx(
                  "flex cursor-pointer flex-col gap-0.5 rounded-xl border p-2.5 text-start transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                  active
                    ? "border-accent-600 bg-accent-50/60"
                    : "border-separator-border bg-background-primary-default hover:border-border-button-hover",
                )}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className={cx("text-caption-1-semibold", active ? "text-text-primary" : "text-text-secondary")}>
                    {option.title}
                  </span>
                  {active && <RiCheckLine aria-hidden className="size-3.5 shrink-0 text-accent-600" />}
                </div>
                <span className="text-caption-2-regular leading-snug text-text-tertiary">
                  {option.description}
                </span>
              </button>
            );
          })}
        </div>

        {managed && (
          <div className="flex flex-col gap-3 border-t border-separator-border pt-3">
            <div className="flex flex-col gap-1.5">
              <Input
                label={
                  <TipLabel
                    text="Task group (optional)"
                    tip="Scopes tasks to a named group (e.g., backend or frontend) so parallel execution steps only pick up their own tasks. Leave blank to include all tasks."
                  />
                }
                size="small"
                fieldClassName={fieldClass}
                placeholder="All tasks (or e.g., backend)"
                value={managed.task_group ?? ""}
                onChange={(task_group) => updateManaged({ task_group: task_group.trim() || null })}
              />
              {existingGroups.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-caption-2-regular text-text-tertiary">Existing:</span>
                  {existingGroups.map((group) => {
                    const selected = managed.task_group?.trim() === group;
                    return (
                      <button
                        key={group}
                        type="button"
                        onClick={() => updateManaged({ task_group: selected ? null : group })}
                        className={cx(
                          "cursor-pointer rounded-full border px-2 py-0.5 text-caption-2-medium transition-colors duration-150",
                          selected
                            ? "border-accent-600 bg-accent-50 text-accent-600"
                            : "border-separator-border bg-background-primary-default text-text-secondary hover:border-border-button-hover hover:text-text-primary",
                        )}
                      >
                        {group}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className={cx("grid gap-3", showsCreate && showsRun ? "grid-cols-2" : "grid-cols-1")}>
              {showsCreate && (
                <NumberField
                  label="Minimum tasks"
                  tip="Minimum number of sub-tasks this step must create before it can finish."
                  value={managed.min_tasks_required}
                  min={0}
                  onChange={(min_tasks_required) => updateManaged({ min_tasks_required })}
                />
              )}
              {showsRun && (
                <NumberField
                  label="Max parallel tasks"
                  tip="How many sub-tasks can execute concurrently in isolated worktrees."
                  value={managed.max_parallel_tasks}
                  min={1}
                  onChange={(max_parallel_tasks) => updateManaged({ max_parallel_tasks })}
                />
              )}
            </div>

            <Choice<ManagedTaskPolicy["completion_rule"]["mode"]>
              label={<TipLabel text="When is this step done?" tip="Controls how this step decides its managed task work is complete." />}
              value={managed.completion_rule.mode}
              options={[
                ["all_done", "All done", "Completes automatically once every task in scope finishes."],
                ["explicit_complete", "Explicit complete", "Waits until the step is explicitly marked complete."],
              ]}
              onChange={(mode) => updateManaged({ completion_rule: mode === "all_done" ? { mode, allow_zero_done: false } : { mode } })}
            />
            {showsRun && managed.completion_rule.mode === "all_done" && (
              <SwitchWithTip
                isSelected={!!managed.completion_rule.allow_zero_done}
                onChange={(allow_zero_done) => updateManaged({ completion_rule: { mode: "all_done", allow_zero_done } })}
                label="Allow zero done"
                tip="When off, All done requires at least 1 completed task before this step can finish."
              />
            )}
          </div>
        )}
      </div>

      {/* 2. Static checklist (Internal tasks) */}
      <Rows
        label="Checklist (Internal tasks)"
        addLabel="Add checklist item"
        itemLabel={(task, index) => task.title.trim() || `Item #${index + 1}`}
        labelExtra={
          <InfoTip
            label="About Checklist items"
            text="Fixed items tracked right inside this step (e.g., verify tests, confirm migration). Separate from dynamic sub-tasks above."
          />
        }
        description="Fixed items to check off before this step completes."
        items={tasks.internal_tasks}
        create={() => ({ id: `task-${crypto.randomUUID().slice(0, 8)}`, title: "", required: true, allow_waiver: false })}
        onChange={(internal_tasks) => onChange({ ...tasks, internal_tasks })}
      >
        {(task, update) => <InternalTaskRow task={task} update={update} />}
      </Rows>
    </Section>
  );
}

export function NodeInspector({
  node,
  nodes,
  edges,
  policies,
  actors,
  catalog,
  boardGroups,
  onAddBoardGroup,
  onChange,
  onPreview,
  onRemove,
  onClose,
  onEditEdge,
}: {
  node: NodeDef;
  nodes: NodeDef[];
  edges: EdgeDef[];
  policies: PolicySummary[];
  actors: ActorProfile[];
  catalog?: WorkspaceCatalogDto | null;
  boardGroups?: string[];
  onAddBoardGroup?: (name: string) => void;
  onChange: (patch: Partial<NodeDef>) => void;
  onPreview: () => void;
  onRemove: () => void;
  onClose: () => void;
  onEditEdge: (edge: EdgeDef) => void;
}) {
  const repoOptions: Array<[string, string]> = [
    ["*", "All workspace repositories (*)"],
    ...(catalog?.targets ?? []).map((t): [string, string] => [t.name, `${t.name} (${t.base_branch})`]),
  ];
  const fade = useScrollFade();
  const { context, participant, task_policy: tasks, governance, automation } = node;
  const upstreamNodes = getUpstreamNodes(node.id, nodes, edges);
  const canAssign = participant.kind === "human" || participant.kind === "human_agent";
  const assignees: Array<[string, string]> = [
    ["unassigned", "Unassigned"],
    ...actors.map(({ id, name }): [string, string] => [`actor:${id}`, name ? `${name} (${id})` : id]),
  ];
  if (node.assignee && !actors.some(({ id }) => id === node.assignee)) {
    assignees.push([`actor:${node.assignee}`, node.assignee]);
  }
  const setContext = (patch: Partial<NodeDef["context"]>) => onChange({ context: { ...context, ...patch } });
  const setGovernance = (patch: Partial<NodeDef["governance"]>) => onChange({ governance: { ...governance, ...patch } });
  const join = node.kind.type === "join" ? node.kind.policy : null;
  const setJoin = (policy: JoinPolicy) => onChange({ kind: { type: "join", policy } });
  const kind = node.kind.type;
  const isStart = kind === "start";
  const isEnd = kind === "end";
  const isDecision = kind === "decision";
  const isSplit = kind === "split";
  const isJoin = kind === "join";
  const isRouting = isStart || isEnd || isDecision || isSplit || isJoin;
  const help = kind === "task" ? null : routingHelp[kind];
  const incomingEdges = edges.filter((edge) => edge.to === node.id);
  const outgoingEdges = edges.filter((edge) => edge.from === node.id);
  const orderedDecisionBranches = [...outgoingEdges]
    .filter((edge) => edge.kind === "forward")
    .sort((a, b) => {
      if (a.is_default !== b.is_default) return a.is_default ? 1 : -1;
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.id.localeCompare(b.id);
    });
  const decisionHasDefault = orderedDecisionBranches.some((edge) => edge.is_default);
  const incomingForwardCount = incomingEdges.filter((edge) => edge.kind === "forward").length;
  const connections = isStart
    ? outgoingEdges
    : isEnd
      ? incomingEdges
      : edges.filter((edge) => edge.from === node.id || edge.to === node.id);
  const columnName = node.board_group?.trim() || "";
  const typeLabel = kind === "task" ? `${nodeLabels[kind]} · ${readable(node.profile)}` : nodeSubtitles[kind];

  const contextCount = context.policy_refs.length + context.mount.length + context.reference.length + node.targets.length;
  const artifactCount = node.inputs.length + node.outputs.length;
  const taskBadge = node.task_policy.internal_tasks.length > 0
    ? node.task_policy.internal_tasks.length
    : (node.task_policy.managed_tasks?.generates_tasks || node.task_policy.managed_tasks?.executes_tasks)
      ? "•"
      : undefined;

  const tabs: Array<{ id: string; label: string; count?: number | string }> = isDecision
    ? [
        { id: "Details", label: "Details" },
        { id: "Branches", label: "Branches", count: orderedDecisionBranches.length || undefined },
        { id: "Incoming", label: "Incoming", count: incomingEdges.length || undefined },
      ]
    : isSplit
      ? [
          { id: "Details", label: "Details" },
          { id: "Parallel branches", label: "Parallel", count: outgoingEdges.length || undefined },
          { id: "Incoming", label: "Incoming", count: incomingEdges.length || undefined },
        ]
      : isJoin
        ? [
            { id: "Details", label: "Details" },
            { id: "Merge rule", label: "Merge rule" },
            { id: "Waiting for", label: "Waiting", count: incomingEdges.length || undefined },
            { id: "After merge", label: "After merge", count: outgoingEdges.length || undefined },
          ]
        : isStart
          ? [
              { id: "Details", label: "Details" },
              { id: "Next steps", label: "Next steps", count: outgoingEdges.length || undefined },
            ]
          : isEnd
            ? [
                { id: "Details", label: "Details" },
                { id: "Incoming", label: "Incoming", count: incomingEdges.length || undefined },
              ]
            : [
                { id: "Details", label: "Details" },
                { id: "Connections", label: "Links", count: connections.length || undefined },
                { id: "Context", label: "Context", count: contextCount || undefined },
                { id: "Participation", label: "Actor" },
                { id: "Execution", label: "Run" },
                { id: "Artifacts", label: "Files", count: artifactCount || undefined },
                { id: "Tasks", label: "Tasks", count: taskBadge },
                { id: "Governance", label: "Review", count: governance.approval_required ? "Gate" : undefined },
              ];

  const scrollBodyRef = useRef<HTMLDivElement>(null);
  const [openSection, setOpenSection] = useState<string>("Details");
  const activeTab = tabs.some((tab) => tab.id === openSection) ? openSection : "Details";
  const accordionValue = useMemo(
    () => ({
      openId: activeTab,
      toggle: (id: string) => setOpenSection(id),
    }),
    [activeTab],
  );

  const boardColumnSelect = boardGroups ? (
    <BoardColumnField
      value={node.board_group}
      boardGroups={boardGroups}
      onChange={(board_group) => onChange({ board_group })}
      onAddBoardGroup={onAddBoardGroup}
    />
  ) : null;

  const behaviorFields = (
    <>
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1 text-body-2-medium text-text-primary">
            Instructions
            <InfoTip
              label="About Instructions"
              text="The main prompt or playbook for what to accomplish at this step. Only applies to this node."
            />
          </span>
          <InstructionExampleButton
            kind={kind}
            currentValue={node.instructions}
            onInsert={(instructions) => onChange({ instructions })}
          />
        </div>
        <Textarea
          aria-label="Instructions"
          size="small"
          rows={6}
          fieldClassName={textareaFieldClass}
          placeholder="Describe what should happen at this step…"
          value={node.instructions}
          onChange={(instructions) => onChange({ instructions })}
        />
      </div>
      <Lines
        label={
          <TipLabel
            text="Instruction constraints"
            tip="Non-negotiable rules or do-nots (e.g. 'No unrequested refactors'). Unlike Instructions, these merge with constraints from any attached Context policies into the step's resolved snapshot."
          />
        }
        hint="One guardrail per line · Merged with attached context policies"
        fieldClassName={textareaFieldClass}
        value={node.instruction_constraints}
        onChange={(instruction_constraints) => onChange({ instruction_constraints })}
      />
      {!help && (boardColumnSelect ?? (
        <Input
          label="Board group"
          size="small"
          fieldClassName={fieldClass}
          value={node.board_group ?? ""}
          onChange={(board_group) => onChange({ board_group: board_group.trim() || null })}
        />
      ))}
    </>
  );

  const executionSettings = (
    <>
      <Section
        title="Context"
        description="Controls what files, rules, and session isolation this step starts with. Attached context policies merge automatically with the local rules below."
        icon={RiFolderOpenLine}
        badge={contextCount}
      >
        <SwitchWithTip
          isSelected={context.fresh_session}
          onChange={(fresh_session) => setContext({ fresh_session })}
          label="Fresh session"
          tip="When enabled, each attempt starts a clean agent session with only this step's context and no leftover chat history from earlier steps."
          description={
            context.fresh_session
              ? "Starts a brand-new isolated session for every attempt."
              : "Allows reusing prior session context instead of starting clean."
          }
        />
        <Choice<NodeDef["context"]["drift_policy"]>
          label={
            <TipLabel
              text="Drift policy"
              tip="Applies to sources using 'Live with hash check'. Determines what happens if a mounted or referenced file changes after this step begins."
            />
          }
          value={context.drift_policy}
          options={[
            ["warn_and_continue", "Warn and continue", "Logs a warning and keeps running if a live source file changes mid-step."],
            ["block_until_refreshed", "Block until refreshed", "Stops the step until the context snapshot is refreshed."],
          ]}
          onChange={(drift_policy) => setContext({ drift_policy })}
        />
        <PolicyReferences policies={policies} refs={context.policy_refs} onChange={(policy_refs) => setContext({ policy_refs })} />
        <Sources
          label="Mount"
          addLabel="Add mount"
          tip="Files actively loaded into the step's inputs. If the same source appears in both Mount and Reference, Mount wins."
          description="Primary files loaded directly into this step (merged with policy mounts)."
          sources={context.mount}
          onChange={(mount) => setContext({ mount })}
          upstreamNodes={upstreamNodes}
          allNodes={nodes}
        />
        <Sources
          label="Reference"
          addLabel="Add reference"
          tip="Read-only background material the step may consult on demand. Excluded by policy or overridden if also mounted."
          description="Read-only background docs allowed for reference (merged with policy references)."
          sources={context.reference}
          onChange={(reference) => setContext({ reference })}
          upstreamNodes={upstreamNodes}
          allNodes={nodes}
        />
        <Lines
          label={
            <TipLabel
              text="Excluded patterns"
              tip="Glob patterns hidden from this step even if matched by mounts or references. Merged with policy excludes; policy hard-excludes always apply."
            />
          }
          hint="One glob pattern per line (e.g., secrets/**)"
          fieldClassName={textareaFieldClass}
          value={context.exclude}
          onChange={(exclude) => setContext({ exclude })}
        />
        <Rows<TargetAccessRule>
          label="Target rules"
          addLabel="Add target rule"
          itemLabel={(target, index) => target.repo.trim() || `Target rule #${index + 1}`}
          labelExtra={
            <InfoTip
              label="About Target rules"
              text="Sets per-repository access (read-only or read/write) and allowed or excluded file paths for this step. Composed with attached context policies."
            />
          }
          description="Repository read/write access and path boundaries for this step."
          items={node.targets}
          onChange={(targets) => onChange({ targets })}
          create={() => ({ repo: "", mode: "read_only", allowed_paths: [], excluded_paths: [] })}
        >
          {(target, update) => (
            <>
              {repoOptions.length > 1 ? (
                <Choice
                  label="Target repository"
                  value={repoOptions.some(([k]) => k === target.repo) ? target.repo : null}
                  options={repoOptions}
                  placeholder={target.repo || "Select repository"}
                  onChange={(repo) => update({ ...target, repo })}
                />
              ) : (
                <Input
                  label="Target repository"
                  size="small"
                  fieldClassName={fieldClass}
                  value={target.repo}
                  onChange={(repo) => update({ ...target, repo })}
                />
              )}
              <Choice<TargetAccessRule["mode"]>
                label={<TipLabel text="Access mode" tip="Read only always wins if another matching rule is read-only. Cognitive profile clamps all targets to read-only." />}
                value={target.mode}
                options={[
                  ["read_only", "Read only", "Inspect files only; always wins over read/write across matching rules."],
                  ["read_write", "Read and write", "Permit edits in this repo (clamped to read-only under Cognitive profile)."],
                ]}
                onChange={(mode) => update({ ...target, mode })}
              />
              <Lines label="Allowed paths" fieldClassName={textareaFieldClass} value={target.allowed_paths} onChange={(allowed_paths) => update({ ...target, allowed_paths })} />
              <Lines label="Excluded paths" fieldClassName={textareaFieldClass} value={target.excluded_paths} onChange={(excluded_paths) => update({ ...target, excluded_paths })} />
            </>
          )}
        </Rows>
        <Button size="small" variant="secondary" onClick={onPreview}>Preview Context</Button>
      </Section>

      <Section
        title="Participation"
        description="Defines who performs this step — a human, an AI agent, both working together, or the system."
        icon={RiTeamLine}
        badge={participantLabels[participant.kind]}
      >
        <Choice
          label={
            <TipLabel
              text="Participant"
              tip="Who owns and runs this step. Structural routing nodes should stay on System."
            />
          }
          value={participant.kind}
          options={participantOptions}
          onChange={(nextKind) => onChange({
            participant: participantFor(nextKind),
            assignee: canAssign && (nextKind === "human" || nextKind === "human_agent") ? node.assignee : null,
          })}
        />
        {participant.kind === "human" && (
          <Input
            label={<TipLabel text="Role" tip="Optional role label for who should handle this step (e.g., reviewer, product owner)." />}
            size="small"
            fieldClassName={fieldClass}
            value={participant.role ?? ""}
            onChange={(role) => onChange({ participant: { ...participant, role: role || null } })}
          />
        )}
        {participant.kind === "human_agent" && (
          <Input
            label={<TipLabel text="Human role" tip="Optional role label for the human collaborating with or supervising the agent." />}
            size="small"
            fieldClassName={fieldClass}
            value={participant.human_role ?? ""}
            onChange={(human_role) => onChange({ participant: { ...participant, human_role: human_role || null } })}
          />
        )}
        {canAssign && (
          <>
            <Chip color="yellow" variant="caption" className="self-start rounded-full px-2 py-0.5">
              Advisory · Local
            </Chip>
            <Choice
              label={<TipLabel text="Suggested assignee" tip="Advisory local hint for who usually owns this step; does not enforce hard permissions." />}
              value={node.assignee ? `actor:${node.assignee}` : "unassigned"}
              options={assignees}
              onChange={(id) => onChange({ assignee: id === "unassigned" ? null : id.slice("actor:".length) })}
            />
          </>
        )}
        {(participant.kind === "agent" || participant.kind === "human_agent") && (
          <AgentAndModelField
            participant={participant}
            catalog={catalog}
            onChange={(nextParticipant) => onChange({ participant: nextParticipant })}
          />
        )}
      </Section>

      <Section
        title="Execution"
        description="Controls the execution mode and whether this step requires a repository or runs a deterministic automation."
        icon={RiCpuLine}
        badge={readable(node.profile)}
      >
        <Choice<NodeDef["profile"]>
          label={
            <TipLabel
              text="Profile"
              tip="Controls repository write permissions and execution behavior for this step."
            />
          }
          value={node.profile}
          options={[
            ["cognitive", "Cognitive", "Read-only on repositories; writes step artifacts only (planning, specs, reviews)."],
            ["execution", "Execution", "Allows read/write access to repositories (subject to Target rules and policies)."],
            ["automation", "Automation", "Runs deterministic checks or allowlisted commands without open-ended coding."],
          ]}
          onChange={(profile) => onChange({ profile })}
        />
        <SwitchWithTip
          isSelected={node.requires_repo}
          onChange={(requires_repo) => onChange({ requires_repo })}
          label="Requires repository"
          tip="When enabled, this step expects a workspace repository target to be present before starting."
        />
        {node.profile === "automation" && (
          <>
            <Choice<"none" | "verify_target" | "allowed_command">
              label={
                <TipLabel
                  text="Automation capability"
                  tip="Select which deterministic capability runs for this Automation step."
                />
              }
              value={automation?.kind ?? "none"}
              options={[
                ["none", "None", "No built-in automation command attached."],
                ["verify_target", "Verify target", "Runs configured verification checks against a target repository."],
                ["allowed_command", "Allowed command", "Runs a pre-approved command ID with optional arguments."],
              ]}
              onChange={(nextKind) => onChange({
                automation: nextKind === "verify_target"
                  ? { kind: nextKind, repo: "" }
                  : nextKind === "allowed_command"
                    ? { kind: nextKind, command_id: "" }
                    : null,
              })}
            />
            {automation?.kind === "verify_target" && (
              <Input
                label="Verify repository"
                size="small"
                fieldClassName={fieldClass}
                value={automation.repo}
                onChange={(repo) => onChange({ automation: { ...automation, repo } })}
              />
            )}
            {automation?.kind === "allowed_command" && (
              <>
                <Input
                  label="Command ID"
                  size="small"
                  fieldClassName={fieldClass}
                  value={automation.command_id}
                  onChange={(command_id) => onChange({ automation: { ...automation, command_id } })}
                />
                <Lines label="Arguments" fieldClassName={textareaFieldClass} value={automation.args ?? []} onChange={(args) => onChange({ automation: { ...automation, args } })} />
              </>
            )}
          </>
        )}
      </Section>

      <Section
        title="Artifacts"
        description="Declares which upstream outputs this step depends on and which files it must produce to finish."
        icon={RiStackLine}
        badge={artifactCount}
      >
        <UpstreamInputsField
          upstreamNodes={upstreamNodes}
          allNodes={nodes}
          inputs={node.inputs}
          onChange={(inputs) => onChange({ inputs })}
        />
        <Rows
          label="Outputs"
          addLabel="Add output"
          itemLabel={(output, index) => output.path.trim() || `Output #${index + 1}`}
          labelExtra={
            <InfoTip
              label="About Outputs"
              text="Files this step promises to write. Downstream nodes can declare these paths as their Inputs."
            />
          }
          description="Deliverable files produced by this step. Downstream steps select these paths as Inputs."
          items={node.outputs}
          onChange={(outputs) => onChange({ outputs })}
          create={() => ({ path: "", description: "", required: true, non_empty: true })}
        >
          {(output, update) => (
            <>
              <Input
                label="Output path"
                size="small"
                fieldClassName={fieldClass}
                value={output.path}
                onChange={(path) => update({ ...output, path })}
              />
              <Textarea
                label="Description"
                size="small"
                rows={2}
                fieldClassName={textareaFieldClass}
                value={output.description}
                onChange={(description) => update({ ...output, description })}
              />
              <SwitchWithTip
                isSelected={output.required}
                onChange={(required) => update({ ...output, required })}
                label="Required"
                tip="Step cannot complete until this output file exists."
              />
              <SwitchWithTip
                isSelected={output.non_empty}
                onChange={(non_empty) => update({ ...output, non_empty })}
                label="Must be non-empty"
                tip="Rejects empty placeholder files when verifying completion."
              />
            </>
          )}
        </Rows>
      </Section>

      <TasksSection
        tasks={tasks}
        allNodes={nodes}
        currentNodeId={node.id}
        onChange={(task_policy) => onChange({ task_policy })}
      />

      <Section
        title="Governance"
        description="Control whether this step pauses for human sign-off and where reviewers can send work back for revisions."
        icon={RiShieldCheckLine}
        badge={governance.approval_required ? "Gate" : null}
      >
        <div className="flex flex-col gap-2">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <SwitchWithTip
                isSelected={governance.approval_required}
                onChange={(approval_required) => setGovernance({ approval_required })}
                label="Requires approval"
                tip="Turns this step into an approval gate. The run pauses here until a reviewer approves, requests revisions, or rejects."
              />
              <p className="mt-1 ps-11 text-caption-1-regular text-text-tertiary">
                {governance.approval_required
                  ? "Paused until approved. Downstream steps requiring approved inputs wait at this gate."
                  : "Continues automatically when this step finishes. Turn on to pause for human sign-off."}
              </p>
            </div>
            {governance.approval_required && (
              <Chip variant="caption" color="yellow" className="shrink-0 rounded-full px-2 py-0.5">
                Gate active
              </Chip>
            )}
          </div>
        </div>

        {(governance.approval_required || governance.approver_roles.length > 0) && (
          <div className="border-t border-separator-border pt-4">
            <ApproverRolesField
              value={governance.approver_roles}
              actors={actors}
              nodes={nodes}
              onChange={(approver_roles) => setGovernance({ approver_roles })}
            />
          </div>
        )}

        <div className="flex flex-col gap-3 border-t border-separator-border pt-4">
          <div className="flex flex-col gap-0.5">
            <span className="text-body-2-semibold text-text-primary">Revision & rewind rules</span>
            <p className="text-caption-1-regular text-text-tertiary">
              Choose which earlier steps a reviewer can send work back to when requesting changes.
            </p>
          </div>

          {(() => {
            const revisionEdges = edges.filter((edge) => edge.from === node.id && edge.kind === "revision");
            if (revisionEdges.length === 0) {
              return (
                <p className="rounded-xl border border-dashed border-separator-border px-3 py-2.5 text-caption-1-regular text-text-secondary">
                  No explicit Revision connections drawn from this step yet.
                </p>
              );
            }
            return (
              <div className="flex flex-col gap-1.5">
                <span className="text-caption-1-medium text-text-secondary">
                  Explicit rewind targets ({revisionEdges.length})
                </span>
                {revisionEdges.map((edge) => (
                  <EdgeRow
                    key={edge.id}
                    edge={edge}
                    outgoing
                    nodes={nodes}
                    showCondition
                    onClick={() => onEditEdge(edge)}
                  />
                ))}
              </div>
            );
          })()}

          <div>
            <SwitchWithTip
              isSelected={governance.allow_unlisted_ancestor_revision}
              onChange={(allow_unlisted_ancestor_revision) => setGovernance({ allow_unlisted_ancestor_revision })}
              label="Allow sending back to any earlier step"
              tip="Technical flag: allow_unlisted_ancestor_revision. When on, reviewers can request revisions to any earlier forward ancestor even if no dashed Revision edge is drawn."
            />
            <p className="mt-1 ps-11 text-caption-1-regular text-text-tertiary">
              {governance.allow_unlisted_ancestor_revision
                ? "Reviewers can rewind to any earlier step in the flow, with or without a Revision line."
                : "Reviewers can only rewind along Revision connections drawn on the canvas."}
            </p>
          </div>
        </div>
      </Section>
    </>
  );

  return (
    <aside aria-label="Node inspector" className="flex min-h-0 w-full flex-col bg-background-primary-default">
      <header className="flex flex-col gap-3 px-5 pt-4 pb-3">
        <div className="flex items-start gap-3">
        <span
          aria-hidden
          className={cx("mt-0.5 grid size-9 shrink-0 place-items-center rounded-xl", kindTileClass(kind, node.profile))}
        >
          <KindIcon kind={kind} profile={node.profile} className="size-[18px]" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <h3 className="break-words text-title-3-semibold text-text-primary leading-snug">
              {node.name || nodeLabels[kind]}
            </h3>
            <CloseButton size="sm" aria-label="Close node inspector" onClick={onClose} />
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <Chip variant="caption" color="neutral" className="rounded-full px-2 py-0.5">
              {typeLabel}
            </Chip>
            {columnName ? (
              <Chip variant="caption" color="soft" className="rounded-full px-2 py-0.5">
                {columnName}
              </Chip>
            ) : (
              <Chip variant="caption" color="neutral" className="gap-1 rounded-full px-2 py-0.5 text-text-tertiary">
                <RiEyeOffLine aria-hidden className="size-3" />
                {UNGROUPED_COLUMN}
              </Chip>
            )}
            {governance.approval_required && (
              <Chip variant="caption" color="yellow" className="rounded-full px-2 py-0.5">
                Gate
              </Chip>
            )}
          </div>
        </div>
        </div>
        {help && (
          <p className="text-caption-1-regular leading-relaxed text-text-secondary">
            {help}
          </p>
        )}
      </header>

      <Tabs
        aria-label="Node settings"
        selectedKey={activeTab}
        onSelectionChange={(key) => {
          setOpenSection(String(key));
          scrollBodyRef.current?.scrollTo({ top: 0 });
        }}
        className="shrink-0 gap-0"
      >
        <div className="overflow-x-auto bg-background-primary-default px-3">
          <TabList aria-label="Inspector sections">
            {tabs.map((tab) => (
              <Tab
                key={tab.id}
                id={tab.id}
                count={tab.count}
                className="gap-1.5 px-2 py-2"
              >
                {tab.label}
              </Tab>
            ))}
          </TabList>
        </div>
      </Tabs>

      <div className="relative min-h-0 flex-1 bg-background-primary-default">
        <AccordionContext.Provider value={accordionValue}>
          <div ref={scrollBodyRef} onScroll={fade.onScroll} className="flex h-full flex-col overflow-y-auto">

          <Section
            title="Details"
            description={detailsDescriptions[kind]}
            icon={RiFileTextLine}
            initialOpen
          >
            <Input
              label="Name"
              size="small"
              fieldClassName={fieldClass}
              value={node.name}
              onChange={(name) => onChange({ name })}
            />
            <Textarea
              label="Description (optional)"
              size="small"
              rows={isRouting ? 2 : 3}
              fieldClassName={textareaFieldClass}
              placeholder={isStart ? "Optional note about when this workflow is used…" : "Short summary shown to reviewers and operators…"}
              value={node.description}
              onChange={(description) => onChange({ description })}
            />
            {!isRouting && behaviorFields}
            {isRouting && (
              <div className="flex flex-col gap-1.5">
                {boardColumnSelect}
                {isStart && (
                  <p className="text-caption-2-regular text-text-tertiary">
                    Optional. Keep as {UNGROUPED_COLUMN} to hide Start from the Runs board, or place it in a column for layout.
                  </p>
                )}
              </div>
            )}
          </Section>

          {join && (
            <Section
              title="Merge rule"
              description="Choose how many incoming parallel branches must finish before continuing."
              icon={RiGitMergeLine}
              initialOpen
            >
              <Choice<JoinPolicy["mode"]>
                label={
                  <TipLabel
                    text="Join mode"
                    tip="Controls how many incoming parallel branches must finish before continuing."
                  />
                }
                value={join.mode}
                options={[
                  ["all_activated", "All activated", "Waits for every parallel branch that was started."],
                  ["any", "Any", "Continues as soon as the first branch finishes."],
                  ["quorum", "Quorum", "Continues once at least N branches finish."],
                ]}
                onChange={(mode) => setJoin(mode === "quorum" ? { mode, count: 1 } : { mode })}
              />
              {join.mode === "quorum" && (
                <NumberField
                  label="Quorum count"
                  tip="Number of parallel branches that must finish before continuing."
                  value={join.count}
                  min={1}
                  onChange={(count) => setJoin({ ...join, count })}
                />
              )}
              {join.mode !== "all_activated" && (
                <SwitchWithTip
                  isSelected={!!join.cancel_remaining}
                  onChange={(cancel_remaining) => setJoin({ ...join, cancel_remaining })}
                  label="Cancel remaining"
                  tip="Cancels branches that are still running once this join releases."
                />
              )}
              <p className="rounded-xl border border-separator-border bg-background-secondary-default/65 px-3 py-2 text-caption-1-regular text-text-secondary">
                {join.mode === "all_activated"
                  ? `Waits for all started incoming branches${incomingForwardCount > 0 ? ` (currently ${incomingForwardCount} connected)` : ""} before moving forward.`
                  : join.mode === "any"
                    ? `Continues as soon as the first incoming branch finishes${join.cancel_remaining ? ", and cancels the rest." : "."}`
                    : `Continues once ${join.count} ${join.count === 1 ? "branch finishes" : "branches finish"}${join.cancel_remaining ? ", and cancels the rest." : "."}`}
              </p>
            </Section>
          )}

          {isDecision ? (
            <>
              <Section
                title="Branches"
                description="Evaluated top to bottom by priority. Only the first matching branch runs — click any branch to edit its condition, priority, or Default fallback."
                icon={RiGitBranchLine}
                badge={orderedDecisionBranches.length}
                initialOpen
              >
                {!orderedDecisionBranches.length ? (
                  <div className="flex items-start gap-2.5 rounded-xl border border-dashed border-border-error-default/60 bg-notification-error-background/40 px-3.5 py-3 text-caption-1-regular text-notification-error-foreground">
                    <RiErrorWarningLine aria-hidden className="mt-0.5 size-4 shrink-0" />
                    <span>Connect 2 or more outgoing branches from this Decision, then click each one to set its condition or mark a Default fallback.</span>
                  </div>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {!decisionHasDefault && (
                      <div className="mb-1 flex items-start gap-2 rounded-xl border border-separator-border bg-status-yellow-background px-3 py-2 text-caption-1-regular text-status-yellow-text">
                        <RiErrorWarningLine aria-hidden className="mt-0.5 size-4 shrink-0" />
                        <span>No Default fallback set. If none of these branches match at runtime, this Decision will fail.</span>
                      </div>
                    )}
                    {orderedDecisionBranches.map((edge, index) => (
                      <EdgeRow
                        key={edge.id}
                        edge={edge}
                        outgoing
                        nodes={nodes}
                        orderBadge={edge.is_default ? "Else" : `#${index + 1}`}
                        showCondition
                        onClick={() => onEditEdge(edge)}
                      />
                    ))}
                  </div>
                )}
              </Section>
              <Section
                title="Incoming"
                description="Steps that route into this Decision."
                icon={RiLinksLine}
                badge={incomingEdges.length}
                initialOpen={false}
              >
                {!incomingEdges.length ? (
                  <p className="rounded-xl border border-dashed border-separator-border px-3.5 py-3 text-caption-1-regular text-text-secondary">
                    Drag from an earlier node's bottom handle to connect it here.
                  </p>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {incomingEdges.map((edge) => (
                      <EdgeRow key={edge.id} edge={edge} outgoing={false} nodes={nodes} onClick={() => onEditEdge(edge)} />
                    ))}
                  </div>
                )}
              </Section>
            </>
          ) : isSplit ? (
            <>
              <Section
                title="Parallel branches"
                description="Every matching branch starts at the same time. Click a branch to add a condition, or leave it as Always runs."
                icon={RiGitForkLine}
                badge={outgoingEdges.length}
                initialOpen
              >
                {!outgoingEdges.length ? (
                  <div className="flex items-start gap-2.5 rounded-xl border border-dashed border-separator-border px-3.5 py-3 text-caption-1-regular text-text-secondary">
                    <RiGitForkLine aria-hidden className="mt-0.5 size-4 shrink-0 text-foreground-icon-tertiary" />
                    <span>Use the + button below Split or drag its bottom handle to 2+ steps to run them in parallel. Add a Join later if you need to wait for them.</span>
                  </div>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {outgoingEdges.length === 1 && (
                      <p className="mb-1 rounded-xl border border-separator-border bg-background-secondary-default/65 px-3 py-2 text-caption-1-regular text-text-secondary">
                        Only 1 branch connected so far. Connect another outgoing branch to run steps in parallel.
                      </p>
                    )}
                    {outgoingEdges.map((edge) => (
                      <EdgeRow
                        key={edge.id}
                        edge={edge}
                        outgoing
                        nodes={nodes}
                        showCondition
                        onClick={() => onEditEdge(edge)}
                      />
                    ))}
                  </div>
                )}
              </Section>
              <Section
                title="Incoming"
                description="Steps that trigger this Split."
                icon={RiLinksLine}
                badge={incomingEdges.length}
                initialOpen={false}
              >
                {!incomingEdges.length ? (
                  <p className="rounded-xl border border-dashed border-separator-border px-3.5 py-3 text-caption-1-regular text-text-secondary">
                    Drag from an earlier node's bottom handle to connect it here.
                  </p>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {incomingEdges.map((edge) => (
                      <EdgeRow key={edge.id} edge={edge} outgoing={false} nodes={nodes} onClick={() => onEditEdge(edge)} />
                    ))}
                  </div>
                )}
              </Section>
            </>
          ) : isJoin ? (
            <>
              <Section
                title="Waiting for"
                description="Parallel branches feeding into this Join."
                icon={RiLinksLine}
                badge={incomingEdges.length}
                initialOpen
              >
                {!incomingEdges.length ? (
                  <p className="rounded-xl border border-dashed border-separator-border px-3.5 py-3 text-caption-1-regular text-text-secondary">
                    Connect 2+ parallel branches into the top of this Join.
                  </p>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {incomingEdges.map((edge) => (
                      <EdgeRow key={edge.id} edge={edge} outgoing={false} nodes={nodes} onClick={() => onEditEdge(edge)} />
                    ))}
                  </div>
                )}
              </Section>
              <Section
                title="After merge"
                description="Where the run continues once the Merge rule is satisfied."
                icon={RiArrowRightLine}
                badge={outgoingEdges.length}
                initialOpen={outgoingEdges.length > 0}
              >
                {!outgoingEdges.length ? (
                  <p className="rounded-xl border border-dashed border-separator-border px-3.5 py-3 text-caption-1-regular text-text-secondary">
                    Use the + button below Join to add the next step after merging.
                  </p>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {outgoingEdges.map((edge) => (
                      <EdgeRow key={edge.id} edge={edge} outgoing nodes={nodes} showCondition onClick={() => onEditEdge(edge)} />
                    ))}
                  </div>
                )}
              </Section>
            </>
          ) : (
            <Section
              title={isStart ? "Next steps" : isEnd ? "Incoming" : "Connections"}
              description={
                isStart
                  ? "Where runs go immediately after starting. Click a connection to edit its label or condition."
                  : isEnd
                    ? "Paths that finish at this End node."
                    : "Incoming and outgoing edges. Click any connection to edit its condition, label, or priority."
              }
              icon={RiLinksLine}
              badge={connections.length}
              initialOpen={isRouting}
            >
              {!connections.length ? (
                <div className="flex items-center gap-2.5 rounded-xl border border-dashed border-separator-border px-3.5 py-3 text-caption-1-regular text-text-secondary">
                  <RiLinksLine aria-hidden className="size-4 shrink-0 text-foreground-icon-tertiary" />
                  <span>
                    {isStart
                      ? "Use the + button below Start or drag its handle to connect the first step."
                      : isEnd
                        ? "Connect a step's bottom handle into End to finish that path."
                        : "Drag between node handles on the canvas to connect this node."}
                  </span>
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {connections.map((edge) => (
                    <EdgeRow
                      key={edge.id}
                      edge={edge}
                      outgoing={edge.from === node.id}
                      nodes={nodes}
                      showCondition={edge.from === node.id}
                      onClick={() => onEditEdge(edge)}
                    />
                  ))}
                </div>
              )}
            </Section>
          )}

          {!isRouting && executionSettings}
          </div>
        </AccordionContext.Provider>
        <ScrollFade progress={fade.progress} surfaceClassName="from-background-primary-default" />
      </div>

      <footer className="flex shrink-0 items-center justify-between border-t border-separator-border bg-background-primary-default px-5 py-3">
        <Button
          size="small"
          variant="ghost"
          leadingIcon={RiDeleteBinLine}
          className="text-text-secondary hover:bg-notification-error-background hover:text-text-error-primary"
          onClick={onRemove}
        >
          Remove node
        </Button>
        <Button size="small" variant="secondary" onClick={onClose}>
          Done
        </Button>
      </footer>
    </aside>
  );
}
