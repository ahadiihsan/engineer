import { useState } from "react";
import { RiCheckLine, RiDeleteBinLine } from "@remixicon/react";
import { Tag } from "@/ds/Tag";
import { cx } from "@/ds/cx";
import { InfoTip } from "../../fields";
import type { ArtifactContract, ArtifactRef, NodeDef } from "../../types";
import { SwitchWithTip } from "./SwitchWithTip";

/** One output of an earlier step, with its options once it is used here. */
function UpstreamOutputRow({
  producer,
  out,
  selected,
  isExpanded,
  onToggle,
  onToggleOptions,
  onUpdate,
}: {
  producer: NodeDef;
  out: ArtifactContract;
  /** The input that uses this output, when there is one. */
  selected?: ArtifactRef;
  isExpanded: boolean;
  onToggle: (checked: boolean) => void;
  onToggleOptions: () => void;
  onUpdate: (patch: Partial<ArtifactRef>) => void;
}) {
  const outPath = out.path.trim();
  const expanded = Boolean(selected) && isExpanded;
  return (
    <div className="flex flex-col">
      <div className="flex items-start gap-2.5 px-3 py-2.5">
        <button
          type="button"
          role="checkbox"
          aria-checked={Boolean(selected)}
          aria-label={`Use ${outPath} from ${producer.name}`}
          onClick={() => onToggle(!selected)}
          className={cx(
            "mt-0.5 grid size-4 shrink-0 cursor-pointer place-items-center rounded border transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ink",
            selected
              ? "border-ink bg-ink text-surface"
              : "border-line-strong bg-surface hover:border-ink/35",
          )}
        >
          {selected && <RiCheckLine aria-hidden className="size-3" />}
        </button>
        <button
          type="button"
          onClick={() => onToggle(!selected)}
          className="min-w-0 flex-1 cursor-pointer text-start outline-none"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate font-mono text-caption font-semibold text-ink">
              {outPath}
            </span>
            {selected && (
              <Tag tone={selected.required ? "outline" : "soft"} className="rounded-full px-1.5 py-0">
                {selected.required ? "Required" : "Optional"}
              </Tag>
            )}
          </div>
          {out.description.trim() && (
            <span className="mt-0.5 block text-caption font-normal text-ink-soft">
              {out.description.trim()}
            </span>
          )}
        </button>
        {selected && (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={onToggleOptions}
            className="shrink-0 cursor-pointer rounded-md px-1.5 py-1 text-micro text-ink-soft hover:bg-ground hover:text-ink outline-none focus-visible:ring-2 focus-visible:ring-ink"
          >
            {expanded ? "Hide" : "Options"}
          </button>
        )}
      </div>
      {selected && expanded && (
        <div className="flex flex-col gap-2 border-t border-line bg-ground/35 px-3 py-2.5 ps-9">
          <SwitchWithTip
            isSelected={selected.required}
            onChange={(required) => onUpdate({ required })}
            label="Required"
            tip="Blocks this step if the artifact is missing."
          />
          <SwitchWithTip
            isSelected={selected.require_approved}
            onChange={(require_approved) => onUpdate({ require_approved })}
            label="Require approved"
            tip="Blocks this step unless the producing node has been approved."
          />
          <SwitchWithTip
            isSelected={selected.allow_if_branch_not_taken}
            onChange={(allow_if_branch_not_taken) => onUpdate({ allow_if_branch_not_taken })}
            label="Allow if branch isn't taken"
            tip="Don't block this step when the upstream producer sat on an untaken conditional branch."
          />
          <SwitchWithTip
            isSelected={selected.allow_rejected_evidence}
            onChange={(allow_rejected_evidence) => onUpdate({ allow_rejected_evidence })}
            label="Allow rejected evidence"
            tip="Permit reading an artifact from a rejected producer as reference evidence."
          />
        </div>
      )}
    </div>
  );
}

/** An input whose output is no longer declared. */
function StaleInputRow({ input: inp, allNodes, onRemove }: { input: ArtifactRef; allNodes: NodeDef[]; onRemove: () => void }) {
  const producerName = allNodes.find((n) => n.id === inp.node_id)?.name ?? inp.node_id;
  return (
    <div
      className="flex items-center justify-between gap-2 rounded-card border border-fail/40 bg-fail/3 px-3 py-2"
    >
      <div className="min-w-0">
        <span className="block truncate font-mono text-caption font-semibold text-ink">
          {inp.path || "(empty path)"}
        </span>
        <span className="block truncate text-micro font-normal text-ink-soft">
          {producerName} · no longer declared upstream
        </span>
      </div>
      <button
        type="button"
        aria-label={`Remove stale input ${inp.path}`}
        onClick={onRemove}
        className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-ink-soft hover:bg-fail/8 hover:text-fail"
      >
        <RiDeleteBinLine aria-hidden className="size-3.5" />
      </button>
    </div>
  );
}

export function UpstreamInputsField({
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
          <h4 className="text-compact text-ink">Inputs</h4>
          <InfoTip
            label="About Inputs"
            text="Check outputs declared on previous steps to require or consume them here. For external files outside the workflow, use Context → Mount or Reference."
          />
        </div>
        <p className="mt-0.5 text-caption font-normal text-ink-soft">
          Toggle outputs from previous steps. Use Context for external files outside the workflow.
        </p>
      </div>

      {upstreamWithOutputs.length === 0 ? (
        <p className="rounded-card border border-dashed border-line px-3 py-2.5 text-caption font-normal text-ink-soft">
          {upstreamNodes.length === 0
            ? "No previous steps connected yet. Connect an earlier step with declared Outputs, or add external files under Context → Mount or Reference."
            : "None of the previous steps declare Outputs yet. Add an Output on an earlier step so it appears here, or add external files under Context → Mount or Reference."}
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {upstreamWithOutputs.map((producer) => {
            const outputs = producer.outputs.filter((o) => o.path.trim());
            return (
              <div key={producer.id} className="overflow-hidden rounded-card border border-line bg-surface">
                <div className="border-b border-line bg-ground/45 px-3 py-1.5 text-micro font-semibold uppercase tracking-wide text-ink-soft">
                  From {producer.name}
                </div>
                <div className="flex flex-col divide-y divide-line">
                  {outputs.map((out) => {
                    const outPath = out.path.trim();
                    const key = `${producer.id}::${outPath}`;
                    const selected = inputs.find((inp) => inp.node_id === producer.id && inp.path.trim() === outPath);
                    return (
                      <UpstreamOutputRow
                        key={key}
                        producer={producer}
                        out={out}
                        selected={selected}
                        isExpanded={expandedKeys.has(key)}
                        onToggle={(checked) => toggleArtifact(producer.id, outPath, checked)}
                        onToggleOptions={() => toggleKey(key)}
                        onUpdate={(patch) => updateArtifact(producer.id, outPath, patch)}
                      />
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
          {staleInputs.map((inp, index) => (
            <StaleInputRow
              key={`stale-${inp.node_id}-${inp.path}-${index}`}
              input={inp}
              allNodes={allNodes}
              onRemove={() => onChange(inputs.filter((candidate) => candidate !== inp))}
            />
          ))}
        </div>
      )}
    </div>
  );
}
