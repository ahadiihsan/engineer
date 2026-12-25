import type { ConditionExpr, ConditionOp, EdgeDef, NodeDef } from "../../types";
import { fieldSpecs, getFieldSpec, type FieldValueType } from "./fieldSpecs";

/** A condition while it is edited: the compared value is still the text that was typed. */
export type ConditionDraft =
  | Extract<ConditionExpr, { type: "always" | "artifact_exists" }>
  | { type: "compare"; field: string; op: ConditionOp; raw: string }
  | { type: "all" | "any"; conditions: ConditionDraft[] }
  | { type: "not"; condition: ConditionDraft };

export type ForwardMode = "always" | "condition" | "default";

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

export function defaultCompareDraft(fieldKey = "governance.decision"): Extract<ConditionDraft, { type: "compare" }> {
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

export function fromExpression(expr: ConditionExpr): ConditionDraft {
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

/** Throws with a message for the user when the draft is not complete. */
export function toExpression(draft: ConditionDraft): ConditionExpr {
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

export function newCondition(type: Exclude<ConditionDraft["type"], "always">): ConditionDraft {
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

export function initialForwardMode(edge: EdgeDef): ForwardMode {
  if (edge.is_default) return "default";
  if (edge.condition && edge.condition.type !== "always") return "condition";
  return "always";
}

/** The condition as a sentence, also while parts of it are missing. */
export function previewDraft(draft: ConditionDraft, nodes: NodeDef[]): string {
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
