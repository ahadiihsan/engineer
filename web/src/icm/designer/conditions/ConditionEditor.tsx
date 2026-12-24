import { TextField } from "@/ds/TextField";
import { cx } from "@/ds/cx";
import { Choice, Rows } from "../../fields";
import type { ConditionOp, NodeDef } from "../../types";
import { UpstreamArtifactPicker } from "../inspector/UpstreamArtifactPicker";
import { CompareValueInput } from "./CompareValueInput";
import { defaultCompareDraft, newCondition, type ConditionDraft } from "./conditionDraft";
import { allOps, fieldSpecs, getFieldSpec, operatorLabels } from "./fieldSpecs";

const ruleTypeOptions: Array<readonly [Exclude<ConditionDraft["type"], "always">, string, string]> = [
  ["compare", "Compare field", "Check a decision, task count, tag, or work item field."],
  ["artifact_exists", "File exists", "Check whether a previous step produced an output file."],
  ["all", "All rules match (AND)", "Every rule inside this group must be true."],
  ["any", "Any rule matches (OR)", "At least one rule inside this group must be true."],
  ["not", "Invert rule (NOT)", "Matches when the rule below is false."],
];

function CompareRule({ draft, onChange }: {
  draft: Extract<ConditionDraft, { type: "compare" }>;
  onChange: (next: ConditionDraft) => void;
}) {
  const { field } = draft;
  const spec = getFieldSpec(field);
  const fieldKey = spec?.key ?? field;
  const knownField = Boolean(spec);
  const fieldOptions: Array<readonly [string, string, string]> = knownField
    ? fieldSpecs.map((item) => [item.key, item.label, item.description] as const)
    : [
        ...fieldSpecs.map((item) => [item.key, item.label, item.description] as const),
        [fieldKey, fieldKey, "Custom field expression"] as const,
      ];
  const allowedOps = spec?.allowedOps ?? allOps;
  const opOptions = allowedOps.map((op) => [op, operatorLabels[op]] as const);

  return (
    <div className="flex flex-col gap-2.5">
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <Choice
          label="Field"
          value={fieldKey}
          options={fieldOptions}
          onChange={(nextKey) => {
            if (nextKey === fieldKey) return;
            onChange(defaultCompareDraft(nextKey));
          }}
        />
        <Choice<ConditionOp>
          label="Operator"
          value={allowedOps.includes(draft.op) ? draft.op : allowedOps[0]}
          options={opOptions}
          onChange={(nextOp) => {
            const prevMulti = draft.op === "in" || draft.op === "not_in";
            const nextMulti = nextOp === "in" || nextOp === "not_in";
            const nextRaw = nextOp === "exists" || nextOp === "not_exists"
              ? ""
              : prevMulti !== nextMulti && spec?.valueType === "enum"
                ? draft.raw.split(",")[0]?.trim() || spec.defaultValue
                : draft.raw;
            onChange({ ...draft, op: nextOp, raw: nextRaw });
          }}
        />
      </div>

      {spec?.prefix && (
        <TextField
          label="Key name"
          size="small"
          placeholder={spec.keyPlaceholder ?? "e.g. key"}
          value={field.slice(spec.prefix.length)}
          onChange={(key) => onChange({ ...draft, field: spec.prefix + key })}
        />
      )}

      <CompareValueInput
        spec={spec}
        op={draft.op}
        raw={draft.raw}
        onChange={(raw) => onChange({ ...draft, raw })}
      />
    </div>
  );
}

export function ConditionEditor({ draft, nodes, producerNodes, onChange, nested = false }: {
  draft: ConditionDraft;
  nodes: NodeDef[];
  producerNodes: NodeDef[];
  onChange: (next: ConditionDraft) => void;
  nested?: boolean;
}) {
  const safeType = draft.type === "always" ? "compare" : draft.type;

  return (
    <div className={cx("flex flex-col gap-2.5", !nested && "rounded-card border border-line bg-ground/45 p-3")}>
      <Choice<Exclude<ConditionDraft["type"], "always">>
        label="Rule type"
        value={safeType}
        options={ruleTypeOptions}
        onChange={(type) => onChange(newCondition(type))}
      />

      {draft.type === "compare" && <CompareRule draft={draft} onChange={onChange} />}

      {draft.type === "artifact_exists" && (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <UpstreamArtifactPicker
            upstreamNodes={producerNodes}
            allNodes={nodes}
            nodeId={draft.node_id}
            path={draft.path}
            pathLabel="Declared output file"
            emptyMessage="No reachable steps declare Outputs yet. Add an Output on this step or an earlier step first before checking if a file exists."
            onChange={({ node_id, path }) => onChange({ type: "artifact_exists", node_id, path })}
          />
        </div>
      )}

      {(draft.type === "all" || draft.type === "any") && (
        <Rows<ConditionDraft>
          label={draft.type === "all" ? "All must match" : "Any may match"}
          items={draft.conditions}
          create={() => defaultCompareDraft("governance.decision")}
          onChange={(conditions) => onChange({ ...draft, conditions })}
        >
          {(item, update) => <ConditionEditor draft={item} nodes={nodes} producerNodes={producerNodes} onChange={update} nested />}
        </Rows>
      )}

      {draft.type === "not" && (
        <div className="border-s-2 border-line ps-3">
          <ConditionEditor draft={draft.condition} nodes={nodes} producerNodes={producerNodes} onChange={(condition) => onChange({ ...draft, condition })} nested />
        </div>
      )}
    </div>
  );
}
