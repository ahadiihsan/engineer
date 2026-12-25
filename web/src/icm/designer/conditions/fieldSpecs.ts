import type { ConditionOp } from "../../types";

export type FieldValueType = "enum" | "string" | "number" | "boolean" | "array" | "custom";

export interface FieldSpec {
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

export const allOps: ConditionOp[] = ["eq", "neq", "in", "not_in", "gt", "gte", "lt", "lte", "contains", "exists", "not_exists"];

const governanceOptions: Array<readonly [string, string]> = [
  ["approved", "Approved"],
  ["rejected", "Rejected"],
  ["revision_requested", "Revision requested"],
  ["pending", "Pending"],
  ["not_required", "Not required"],
];

export const fieldSpecs: FieldSpec[] = [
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

export const operatorLabels: Record<ConditionOp, string> = {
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

export function getFieldSpec(field: string): FieldSpec | undefined {
  return fieldSpecs.find((spec) => (spec.prefix ? field.startsWith(spec.prefix) : spec.key === field));
}
