import { useState } from "react";
import {
  RiArrowLeftUpLine,
  RiArrowRightLine,
  RiCheckLine,
  RiDeleteBinLine,
  RiGitBranchLine,
  RiInformationLine,
  RiPlayCircleLine,
} from "@remixicon/react";
import { Chip } from "@/components/base/badges/chip";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { cx } from "@/utils/cx";
import { Choice, ErrorNotice, Rows } from "../fields";
import type { ConditionExpr, ConditionOp, EdgeDef, NodeDef } from "../types";
import { KindIcon, kindTileClass, nodeLabels, nodeSubtitles } from "./CustomNodes";
import { getUpstreamNodes, UpstreamArtifactPicker } from "./NodeInspector";

const fieldClass = "border border-border-button-default bg-background-primary-default shadow-none ring-1";

type FieldValueType = "enum" | "string" | "number" | "boolean" | "array" | "custom";

interface FieldSpec {
  key: string;
  label: string;
  description: string;
  valueType: FieldValueType;
  prefix?: string;
  keyPlaceholder?: string;
  defaultOp: ConditionOp;
  allowedOps: ConditionOp[];
  defaultValue: string;
  placeholder?: string;
  options?: Array<readonly [string, string]>;
  suggestions?: string[];
}

const allOps: ConditionOp[] = ["eq", "neq", "in", "not_in", "gt", "gte", "lt", "lte", "contains", "exists", "not_exists"];

const governanceOptions: Array<readonly [string, string]> = [
  ["approved", "Approved"],
  ["rejected", "Rejected"],
  ["revision_requested", "Revision requested"],
  ["pending", "Pending"],
  ["not_required", "Not required"],
];

const fieldSpecs: FieldSpec[] = [
  {
    key: "governance.decision",
    label: "Governance decision",
    description: "Approval or review outcome of the step.",
    valueType: "enum",
    defaultOp: "eq",
    allowedOps: ["eq", "neq", "in", "not_in"],
    defaultValue: "approved",
    options: governanceOptions,
  },
  {
    key: "result.outcome",
    label: "Result outcome",
    description: "Outcome label returned by the step.",
    valueType: "string",
    defaultOp: "eq",
    allowedOps: ["eq", "neq", "in", "not_in", "contains", "exists", "not_exists"],
    defaultValue: "",
    placeholder: "e.g. success, needs_revision",
  },
  {
    key: "work_item.work_type",
    label: "Work item type",
    description: "Category of the item (issue, feature, bug, etc.).",
    valueType: "string",
    defaultOp: "eq",
    allowedOps: ["eq", "neq", "in", "not_in", "contains"],
    defaultValue: "",
    placeholder: "e.g. issue, bug, feature",
    suggestions: ["issue", "bug", "feature", "plan"],
  },
  {
    key: "work_item.tags",
    label: "Work item tags",
    description: "Check whether the item includes a tag.",
    valueType: "array",
    defaultOp: "contains",
    allowedOps: ["contains", "exists", "not_exists"],
    defaultValue: "",
    placeholder: "e.g. urgent, frontend",
  },
  {
    key: "tasks.count",
    label: "Task count",
    description: "Total number of managed tasks in this run.",
    valueType: "number",
    defaultOp: "gte",
    allowedOps: ["eq", "neq", "gt", "gte", "lt", "lte"],
    defaultValue: "1",
    placeholder: "e.g. 1",
  },
  {
    key: "tasks.done_count",
    label: "Done task count",
    description: "Number of completed managed tasks.",
    valueType: "number",
    defaultOp: "gte",
    allowedOps: ["eq", "neq", "gt", "gte", "lt", "lte"],
    defaultValue: "1",
    placeholder: "e.g. 1",
  },
  {
    key: "tasks.open_count",
    label: "Open task count",
    description: "Number of tasks not yet completed.",
    valueType: "number",
    defaultOp: "eq",
    allowedOps: ["eq", "neq", "gt", "gte", "lt", "lte"],
    defaultValue: "0",
    placeholder: "e.g. 0",
  },
  {
    key: "tasks.has_open",
    label: "Has open tasks",
    description: "Whether any managed task is still open.",
    valueType: "boolean",
    defaultOp: "eq",
    allowedOps: ["eq", "neq"],
    defaultValue: "true",
  },
  {
    key: "trunks.all_integrated",
    label: "All trunks integrated",
    description: "Whether every repo trunk is merged or handed off.",
    valueType: "boolean",
    defaultOp: "eq",
    allowedOps: ["eq", "neq"],
    defaultValue: "true",
  },
  {
    key: "trunks.all_verified",
    label: "All trunks verified",
    description: "Whether ecplane's own check passed on every repo trunk with merged work.",
    valueType: "boolean",
    defaultOp: "eq",
    allowedOps: ["eq", "neq"],
    defaultValue: "true",
  },
  {
    key: "result.data.",
    label: "Result data key",
    description: "Custom field inside the step's JSON result.",
    valueType: "custom",
    prefix: "result.data.",
    keyPlaceholder: "e.g. severity",
    defaultOp: "eq",
    allowedOps: allOps,
    defaultValue: "",
    placeholder: "e.g. high, true, 3, or a, b",
  },
  {
    key: "work_item.metadata.",
    label: "Work item metadata key",
    description: "Custom field attached to the work item.",
    valueType: "custom",
    prefix: "work_item.metadata.",
    keyPlaceholder: "e.g. team",
    defaultOp: "eq",
    allowedOps: allOps,
    defaultValue: "",
    placeholder: "e.g. platform, true, 2, or a, b",
  },
];

const operatorLabels: Record<ConditionOp, string> = {
  eq: "Equals",
  neq: "Does not equal",
  in: "Is one of",
  not_in: "Is not one of",
  gt: "Greater than",
  gte: "At least",
  lt: "Less than",
  lte: "At most",
  contains: "Contains",
  exists: "Exists",
  not_exists: "Does not exist",
};

const summaryOperatorLabels: Record<ConditionOp, string> = {
  eq: "equals",
  neq: "does not equal",
  in: "is one of",
  not_in: "is not one of",
  gt: "is greater than",
  gte: "is at least",
  lt: "is less than",
  lte: "is at most",
  contains: "contains",
  exists: "exists",
  not_exists: "does not exist",
};

const ruleTypeOptions: Array<readonly [Exclude<ConditionDraft["type"], "always">, string, string]> = [
  ["compare", "Compare field", "Check a decision, task count, tag, or work item field."],
  ["artifact_exists", "File exists", "Check whether a previous step produced an output file."],
  ["all", "All rules match (AND)", "Every rule inside this group must be true."],
  ["any", "Any rule matches (OR)", "At least one rule inside this group must be true."],
  ["not", "Invert rule (NOT)", "Matches when the rule below is false."],
];

function getFieldSpec(field: string): FieldSpec | undefined {
  return fieldSpecs.find((spec) => (spec.prefix ? field.startsWith(spec.prefix) : spec.key === field));
}

function defaultCompareDraft(fieldKey = "governance.decision"): Extract<ConditionDraft, { type: "compare" }> {
  const spec = getFieldSpec(fieldKey) ?? fieldSpecs[0];
  return {
    type: "compare",
    field: spec.key,
    op: spec.defaultOp,
    raw: spec.defaultValue,
  };
}

function formatRawFromValue(value: unknown, op: ConditionOp): string {
  if (value === undefined || value === null) return "";
  if ((op === "in" || op === "not_in") && Array.isArray(value)) {
    return value.map((item) => String(item)).join(", ");
  }
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value) ?? "";
}

type ConditionDraft =
  | Extract<ConditionExpr, { type: "always" | "artifact_exists" }>
  | { type: "compare"; field: string; op: ConditionOp; raw: string }
  | { type: "all" | "any"; conditions: ConditionDraft[] }
  | { type: "not"; condition: ConditionDraft };

type ForwardMode = "always" | "condition" | "default";

function fromExpression(expr: ConditionExpr): ConditionDraft {
  switch (expr.type) {
    case "compare":
      return {
        type: "compare",
        field: expr.field,
        op: expr.op,
        raw: formatRawFromValue(expr.value, expr.op),
      };
    case "all":
    case "any":
      return { ...expr, conditions: expr.conditions.map(fromExpression) };
    case "not":
      return { ...expr, condition: fromExpression(expr.condition) };
    default:
      return expr;
  }
}

function parseScalar(raw: string, valueType: FieldValueType): unknown {
  const trimmed = raw.trim();
  if (valueType === "number") {
    const num = Number(trimmed);
    if (!trimmed || Number.isNaN(num)) throw new Error("Enter a valid number.");
    return num;
  }
  if (valueType === "boolean") {
    if (trimmed === "true") return true;
    if (trimmed === "false") return false;
    throw new Error("Choose True or False.");
  }
  if (valueType === "enum" || valueType === "string" || valueType === "array") {
    if (!trimmed) throw new Error("Enter a comparison value.");
    return trimmed;
  }
  // Custom JSON metadata field: accept JSON literals when valid, otherwise plain text.
  if (!trimmed) throw new Error("Enter a comparison value.");
  try {
    return JSON.parse(trimmed);
  } catch {
    return trimmed;
  }
}

function toExpression(draft: ConditionDraft): ConditionExpr {
  switch (draft.type) {
    case "compare": {
      const { type, field, op, raw } = draft;
      if (!field.trim() || field === "result.data." || field === "work_item.metadata.") {
        throw new Error("Choose a field and enter its key where required.");
      }
      if (op === "exists" || op === "not_exists") return { type, field, op };
      const spec = getFieldSpec(field);
      const valueType = spec?.valueType ?? "custom";
      if (op === "in" || op === "not_in") {
        const items = raw
          .split(",")
          .map((part) => part.trim())
          .filter(Boolean)
          .map((part) => parseScalar(part, valueType === "enum" ? "string" : valueType));
        if (!items.length) throw new Error("Enter one or more comma-separated values.");
        return { type, field, op, value: items };
      }
      return { type, field, op, value: parseScalar(raw, valueType) };
    }
    case "artifact_exists":
      if (!draft.node_id || !draft.path.trim()) {
        throw new Error("Choose an artifact source step and enter its file path.");
      }
      return { ...draft, path: draft.path.trim() };
    case "all":
    case "any":
      if (!draft.conditions.length) {
        throw new Error("Add at least one rule to each All or Any group.");
      }
      return { ...draft, conditions: draft.conditions.map(toExpression) };
    case "not":
      return { ...draft, condition: toExpression(draft.condition) };
    default:
      return draft;
  }
}

function newCondition(type: Exclude<ConditionDraft["type"], "always">): ConditionDraft {
  switch (type) {
    case "compare":
      return defaultCompareDraft("governance.decision");
    case "artifact_exists":
      return { type, node_id: "", path: "" };
    case "all":
    case "any":
      return { type, conditions: [defaultCompareDraft("governance.decision")] };
    case "not":
      return { type, condition: defaultCompareDraft("governance.decision") };
  }
}

function initialForwardMode(edge: EdgeDef): ForwardMode {
  if (edge.is_default) return "default";
  if (edge.condition && edge.condition.type !== "always") return "condition";
  return "always";
}

function previewDraft(draft: ConditionDraft, nodes: NodeDef[]): string {
  switch (draft.type) {
    case "always":
      return "always true";
    case "compare": {
      const spec = getFieldSpec(draft.field);
      const label = spec?.prefix
        ? `${spec.label} "${draft.field.slice(spec.prefix.length) || "…"}"`
        : spec?.label ?? draft.field;
      const opText = summaryOperatorLabels[draft.op];
      if (draft.op === "exists" || draft.op === "not_exists") return `${label} ${opText}`;
      const raw = draft.raw.trim();
      if (!raw) return `${label} ${opText} …`;
      if (draft.op === "in" || draft.op === "not_in") {
        const items = raw.split(",").map((s) => s.trim()).filter(Boolean);
        return `${label} ${opText} ${items.join(", ") || "…"}`;
      }
      if (spec?.valueType === "enum") {
        const friendly = spec.options?.find(([k]) => k === raw)?.[1] ?? raw;
        return `${label} ${opText} ${friendly}`;
      }
      if (spec?.valueType === "number" || spec?.valueType === "boolean") {
        return `${label} ${opText} ${raw}`;
      }
      return `${label} ${opText} "${raw}"`;
    }
    case "artifact_exists": {
      const source = nodes.find((n) => n.id === draft.node_id)?.name ?? (draft.node_id || "selected step");
      return `file "${draft.path.trim() || "…"}" exists from ${source}`;
    }
    case "all":
      return draft.conditions.length
        ? draft.conditions.map((c) => previewDraft(c, nodes)).join(" AND ")
        : "add at least one rule";
    case "any":
      return draft.conditions.length
        ? draft.conditions.map((c) => previewDraft(c, nodes)).join(" OR ")
        : "add at least one rule";
    case "not":
      return `NOT (${previewDraft(draft.condition, nodes)})`;
  }
}

function RouteNodePill({ node, fallbackId }: { node?: NodeDef; fallbackId: string }) {
  if (!node) {
    return (
      <span className="inline-flex min-w-0 items-center rounded-lg border border-separator-border bg-background-secondary-default px-2.5 py-1.5 text-body-2-medium text-text-primary">
        <span className="truncate">{fallbackId}</span>
      </span>
    );
  }
  const kind = node.kind.type;
  const sub = kind === "task"
    ? node.profile === "execution" ? "Execution" : node.profile === "automation" ? "Automation" : "Cognitive"
    : nodeSubtitles[kind];

  return (
    <span className="inline-flex min-w-0 items-center gap-2 rounded-lg border border-separator-border bg-background-primary-default px-2.5 py-1.5">
      <span
        aria-hidden
        className={cx("grid size-6 shrink-0 place-items-center rounded-md", kindTileClass(kind, node.profile))}
      >
        <KindIcon kind={kind} profile={node.profile} className="size-3.5" />
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-body-2-semibold leading-tight text-text-primary">
          {node.name || nodeLabels[kind]}
        </span>
        <span className="truncate text-caption-2-regular text-text-tertiary">
          {sub}
        </span>
      </span>
    </span>
  );
}

function CompareValueInput({
  spec,
  op,
  raw,
  onChange,
}: {
  spec?: FieldSpec;
  op: ConditionOp;
  raw: string;
  onChange: (nextRaw: string) => void;
}) {
  if (op === "exists" || op === "not_exists") {
    return null;
  }

  const valueType = spec?.valueType ?? "custom";

  if (op === "in" || op === "not_in") {
    return (
      <div className="flex flex-col gap-1">
        <Input
          label="Values (comma-separated)"
          size="small"
          fieldClassName={fieldClass}
          placeholder={
            valueType === "enum"
              ? "e.g. approved, revision_requested"
              : valueType === "number"
                ? "e.g. 1, 2, 3"
                : "e.g. issue, bug"
          }
          value={raw}
          onChange={onChange}
        />
        {valueType === "enum" && spec?.options && (
          <div className="flex flex-wrap gap-1 pt-0.5">
            {spec.options.map(([val, label]) => {
              const list = raw.split(",").map((s) => s.trim()).filter(Boolean);
              const active = list.includes(val);
              return (
                <button
                  key={val}
                  type="button"
                  onClick={() => {
                    const next = active ? list.filter((item) => item !== val) : [...list, val];
                    onChange(next.join(", "));
                  }}
                  className={cx(
                    "cursor-pointer rounded-full border px-2 py-0.5 text-caption-2-medium transition-colors duration-150",
                    active
                      ? "border-text-primary bg-text-primary text-background-primary-default"
                      : "border-separator-border bg-background-primary-default text-text-secondary hover:border-border-button-hover hover:text-text-primary",
                  )}
                >
                  {label}
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  if (valueType === "boolean") {
    const isTrue = raw !== "false";
    return (
      <div className="flex flex-col gap-1.5">
        <span className="text-body-2-medium text-text-primary">Value</span>
        <div className="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label="Boolean value">
          {([
            ["true", "True (yes)"],
            ["false", "False (no)"],
          ] as const).map(([val, label]) => {
            const active = (val === "true") === isTrue;
            return (
              <button
                key={val}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => onChange(val)}
                className={cx(
                  "flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-3 text-body-2-medium transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                  active
                    ? "border-text-primary bg-background-primary-default text-text-primary shadow-xs"
                    : "border-separator-border bg-background-primary-default/60 text-text-secondary hover:border-border-button-hover hover:text-text-primary",
                )}
              >
                {active && <RiCheckLine aria-hidden className="size-3.5 shrink-0" />}
                {label}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  if (valueType === "enum" && spec?.options) {
    return (
      <Choice
        label="Value"
        value={spec.options.some(([k]) => k === raw) ? raw : spec.options[0][0]}
        options={spec.options}
        onChange={onChange}
      />
    );
  }

  if (valueType === "number") {
    return (
      <Input
        label="Number value"
        size="small"
        type="number"
        fieldClassName={fieldClass}
        placeholder={spec?.placeholder ?? "e.g. 1"}
        value={raw}
        onChange={onChange}
      />
    );
  }

  return (
    <div className="flex flex-col gap-1">
      <Input
        label="Value"
        size="small"
        fieldClassName={fieldClass}
        placeholder={spec?.placeholder ?? "Enter value"}
        value={raw}
        onChange={onChange}
      />
      {spec?.suggestions && (
        <div className="flex flex-wrap items-center gap-1 pt-0.5">
          <span className="me-0.5 text-caption-2-regular text-text-tertiary">Quick pick:</span>
          {spec.suggestions.map((suggestion) => {
            const active = raw.trim() === suggestion;
            return (
              <button
                key={suggestion}
                type="button"
                onClick={() => onChange(suggestion)}
                className={cx(
                  "cursor-pointer rounded-full border px-2 py-0.5 text-caption-2-medium transition-colors duration-150",
                  active
                    ? "border-text-primary bg-text-primary text-background-primary-default"
                    : "border-separator-border bg-background-primary-default text-text-secondary hover:border-border-button-hover hover:text-text-primary",
                )}
              >
                {suggestion}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ConditionEditor({ draft, nodes, producerNodes, onChange, nested = false }: {
  draft: ConditionDraft;
  nodes: NodeDef[];
  producerNodes: NodeDef[];
  onChange: (next: ConditionDraft) => void;
  nested?: boolean;
}) {
  const safeType = draft.type === "always" ? "compare" : draft.type;
  const field = draft.type === "compare" ? draft.field : "";
  const spec = draft.type === "compare" ? getFieldSpec(field) : undefined;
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
    <div className={cx("flex flex-col gap-2.5", !nested && "rounded-xl border border-separator-border bg-background-secondary-default/45 p-3")}>
      <Choice<Exclude<ConditionDraft["type"], "always">>
        label="Rule type"
        value={safeType}
        options={ruleTypeOptions}
        onChange={(type) => onChange(newCondition(type))}
      />

      {draft.type === "compare" && (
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
            <Input
              label="Key name"
              size="small"
              fieldClassName={fieldClass}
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
      )}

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
        <div className="border-s-2 border-separator-border ps-3">
          <ConditionEditor draft={draft.condition} nodes={nodes} producerNodes={producerNodes} onChange={(condition) => onChange({ ...draft, condition })} nested />
        </div>
      )}
    </div>
  );
}

export function EdgeConditionModal({ edge, nodes, edges = [], onSave, onRemove, onClose }: {
  edge: EdgeDef;
  nodes: NodeDef[];
  edges?: EdgeDef[];
  onSave: (next: EdgeDef) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(edge);
  const [forwardMode, setForwardMode] = useState<ForwardMode>(() => initialForwardMode(edge));
  const [condition, setCondition] = useState<ConditionDraft>(() => {
    return edge.condition && edge.condition.type !== "always"
      ? fromExpression(edge.condition)
      : defaultCompareDraft("governance.decision");
  });
  const [priority, setPriority] = useState(String(edge.priority));
  const [error, setError] = useState("");

  const sourceNode = nodes.find(({ id }) => id === edge.from);
  const targetNode = nodes.find(({ id }) => id === edge.to);
  const producerNodes = [
    ...(sourceNode ? [sourceNode] : []),
    ...getUpstreamNodes(edge.from, nodes, edges),
  ];
  const sourceKind = sourceNode?.kind.type;
  const isDecisionSource = sourceKind === "decision";
  const isSplitSource = sourceKind === "split";
  const isStartSource = sourceKind === "start";
  const supportsDefault = (!isSplitSource && !isStartSource) || edge.is_default;
  const showPriority = isDecisionSource || draft.kind === "revision" || edge.priority !== 0;

  function save() {
    const number = Number(priority);
    if (!priority.trim() || !Number.isInteger(number) || number < -2147483648 || number > 2147483647) {
      setError("Enter a whole-number priority within the signed 32-bit range.");
      return;
    }
    try {
      const forward = draft.kind === "forward";
      const isDefault = forward && supportsDefault && forwardMode === "default";
      const nextCondition = forward && forwardMode === "condition" ? toExpression(condition) : null;
      onSave({
        ...draft,
        label: draft.label?.trim() || null,
        priority: number,
        is_default: isDefault,
        condition: nextCondition,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  const modeCards: Array<{ value: ForwardMode; label: string; description: string; icon: typeof RiPlayCircleLine }> = [
    {
      value: "always",
      label: "Always",
      description: isDecisionSource ? "Always matches if checked first." : "Run this transition unconditionally.",
      icon: RiPlayCircleLine,
    },
    {
      value: "condition",
      label: "Condition",
      description: "Follow only when the rule below is true.",
      icon: RiGitBranchLine,
    },
    ...(supportsDefault
      ? [{
          value: "default" as const,
          label: "Fallback (else)",
          description: "Used only if no other outgoing branch matches.",
          icon: RiInformationLine,
        }]
      : []),
  ];

  const sourceHint = draft.kind === "revision"
    ? null
    : isDecisionSource
      ? "Decision checks outgoing branches from lowest priority number to highest and follows only the first match."
      : isSplitSource
        ? "Split starts every matching outgoing branch in parallel at the same time."
        : "Leave this as Always for a normal step-to-step transition, or add a condition for conditional routing.";

  const previewText = draft.kind === "revision"
    ? `Rewinds back to ${targetNode?.name ?? edge.to} when revision is requested.`
    : forwardMode === "default"
      ? `Runs only when no other outgoing branch from ${sourceNode?.name ?? edge.from} matches.`
      : forwardMode === "always"
        ? `Always continues from ${sourceNode?.name ?? edge.from} to ${targetNode?.name ?? edge.to}.`
        : `Runs when ${previewDraft(condition, nodes)}.`;

  return (
    <Modal isOpen onOpenChange={(open) => { if (!open) onClose(); }} size="lg">
      <ModalHeader title="Edit connection">
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <RouteNodePill node={sourceNode} fallbackId={edge.from} />
          <RiArrowRightLine aria-hidden className="size-4 shrink-0 text-foreground-icon-tertiary" />
          <RouteNodePill node={targetNode} fallbackId={edge.to} />
          {draft.kind === "revision" && (
            <Chip variant="caption" color="orange" className="ms-1 rounded-full px-2 py-0.5">
              Revision
            </Chip>
          )}
        </div>
      </ModalHeader>

      <ModalBody className="flex flex-col gap-3.5 border-t border-separator-border pt-3.5">
        {error && <ErrorNotice message={error} />}

        <div className="flex flex-col gap-1.5">
          <span className="text-body-2-medium text-text-primary">Connection type</span>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Connection type">
            {([
              {
                value: "forward" as const,
                label: "Forward",
                description: "Move ahead to the next step in the flow.",
                icon: RiArrowRightLine,
              },
              {
                value: "revision" as const,
                label: "Revision",
                description: "Rewind to an earlier step when rework is requested.",
                icon: RiArrowLeftUpLine,
              },
            ]).map((option) => {
              const selected = draft.kind === option.value;
              const Icon = option.icon;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setDraft({ ...draft, kind: option.value })}
                  className={cx(
                    "flex cursor-pointer items-start gap-2.5 rounded-xl border p-2.5 text-start transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                    selected
                      ? "border-text-primary bg-background-secondary-default/70"
                      : "border-separator-border bg-background-primary-default hover:border-border-button-hover hover:bg-background-secondary-default/40",
                  )}
                >
                  <span
                    aria-hidden
                    className={cx(
                      "mt-0.5 grid size-6 shrink-0 place-items-center rounded-md",
                      selected
                        ? "bg-text-primary text-background-primary-default"
                        : "bg-background-secondary-default text-foreground-icon-secondary",
                    )}
                  >
                    <Icon className="size-3.5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2 text-body-2-semibold text-text-primary">
                      {option.label}
                      {selected && <RiCheckLine aria-hidden className="size-3.5 shrink-0 text-text-primary" />}
                    </span>
                    <span className="mt-0.5 block text-caption-1-regular text-text-secondary">
                      {option.description}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className={cx("grid grid-cols-1 gap-3", showPriority && "sm:grid-cols-[1fr_164px]")}>
          <Input
            label="Label (optional)"
            size="small"
            fieldClassName={fieldClass}
            placeholder={isDecisionSource ? "e.g. Approved, Needs work" : "Shown on the line between nodes"}
            value={draft.label ?? ""}
            onChange={(label) => setDraft({ ...draft, label })}
          />
          {showPriority && (
            <Input
              label={isDecisionSource ? "Priority (low first)" : "Priority"}
              size="small"
              type="number"
              fieldClassName={fieldClass}
              value={priority}
              onChange={setPriority}
            />
          )}
        </div>

        {draft.kind === "forward" ? (
          <div className="flex flex-col gap-2.5 border-t border-separator-border pt-3.5">
            <div className="flex flex-col gap-0.5">
              <span className="text-body-2-medium text-text-primary">When should this connection run?</span>
              {sourceHint && (
                <p className="text-caption-1-regular text-text-tertiary">{sourceHint}</p>
              )}
            </div>

            <div
              className={cx("grid grid-cols-1 gap-2", modeCards.length === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2")}
              role="radiogroup"
              aria-label="When to run this connection"
            >
              {modeCards.map((option) => {
                const selected = forwardMode === option.value;
                const Icon = option.icon;
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => setForwardMode(option.value)}
                    className={cx(
                      "flex cursor-pointer flex-col gap-1 rounded-xl border p-2.5 text-start transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                      selected
                        ? "border-text-primary bg-background-secondary-default/70"
                        : "border-separator-border bg-background-primary-default hover:border-border-button-hover hover:bg-background-secondary-default/40",
                    )}
                  >
                    <span className="flex items-center justify-between gap-1.5">
                      <span className="inline-flex items-center gap-1.5 text-body-2-semibold text-text-primary">
                        <Icon aria-hidden className={cx("size-3.5 shrink-0", selected ? "text-text-primary" : "text-foreground-icon-tertiary")} />
                        {option.label}
                      </span>
                      {selected && <RiCheckLine aria-hidden className="size-3.5 shrink-0 text-text-primary" />}
                    </span>
                    <span className="text-caption-2-regular leading-snug text-text-secondary">
                      {option.description}
                    </span>
                  </button>
                );
              })}
            </div>

            {forwardMode === "condition" && (
              <ConditionEditor draft={condition} nodes={nodes} producerNodes={producerNodes} onChange={setCondition} />
            )}

            <p className="rounded-xl border border-separator-border bg-background-secondary-default/55 px-3 py-2 text-caption-1-regular text-text-secondary">
              <span className="font-medium text-text-primary">Summary:</span> {previewText}
            </p>
          </div>
        ) : (
          <div className="rounded-xl border border-separator-border bg-status-orange-background/45 px-3.5 py-2.5 text-caption-1-regular text-text-secondary">
            <span className="font-medium text-text-primary">Revision target:</span>{" "}
            {previewText} Make sure the target node is an earlier forward ancestor in this workflow.
          </div>
        )}
      </ModalBody>

      <ModalFooter className="border-t border-separator-border pt-3 sm:justify-between">
        <Button
          variant="ghost"
          size="small"
          leadingIcon={RiDeleteBinLine}
          className="text-text-secondary hover:bg-notification-error-background hover:text-text-error-primary"
          onClick={onRemove}
        >
          Remove connection
        </Button>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
          <Button variant="secondary" size="small" onClick={onClose}>Cancel</Button>
          <Button size="small" onClick={save}>Apply</Button>
        </div>
      </ModalFooter>
    </Modal>
  );
}
