import { useState } from "react";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { Switch } from "@/components/base/switch/switch";
import { Choice, ErrorNotice, Rows } from "../fields";
import type { ConditionExpr, ConditionOp, EdgeDef, NodeDef } from "../types";
import { NodeChoice } from "./NodeInspector";

type ConditionDraft =
  | Extract<ConditionExpr, { type: "always" | "artifact_exists" }>
  | { type: "compare"; field: string; op: ConditionOp; json: string }
  | { type: "all" | "any"; conditions: ConditionDraft[] }
  | { type: "not"; condition: ConditionDraft };

function fromExpression(expr: ConditionExpr): ConditionDraft {
  switch (expr.type) {
    case "compare": return { type: "compare", field: expr.field, op: expr.op, json: JSON.stringify(expr.value) ?? "" };
    case "all":
    case "any": return { ...expr, conditions: expr.conditions.map(fromExpression) };
    case "not": return { ...expr, condition: fromExpression(expr.condition) };
    default: return expr;
  }
}

function toExpression(draft: ConditionDraft): ConditionExpr {
  switch (draft.type) {
    case "compare": {
      const { type, field, op, json } = draft;
      if (!field.trim() || field === "result.data." || field === "work_item.metadata.") {
        throw new Error("Choose a field and enter its key where required.");
      }
      if (op === "exists" || op === "not_exists") return { type, field, op };
      try {
        return { type, field, op, value: JSON.parse(json) };
      } catch {
        // Allow plain text values without forcing users to type JSON quotes.
        const trimmed = json.trim();
        if (trimmed === "") throw new Error("Enter a comparison value.");
        return { type, field, op, value: trimmed };
      }
    }
    case "artifact_exists":
      if (!draft.node_id || !draft.path.trim()) throw new Error("Choose an artifact source node and enter its path.");
      return draft;
    case "all":
    case "any":
      if (!draft.conditions.length) throw new Error("Add at least one condition to each All or Any group.");
      return { ...draft, conditions: draft.conditions.map(toExpression) };
    case "not": return { ...draft, condition: toExpression(draft.condition) };
    default: return draft;
  }
}

function newCondition(type: ConditionDraft["type"]): ConditionDraft {
  switch (type) {
    case "compare": return { type, field: "governance.decision", op: "eq", json: '"approved"' };
    case "artifact_exists": return { type, node_id: "", path: "" };
    case "all":
    case "any": return { type, conditions: [{ type: "always" }] };
    case "not": return { type, condition: { type: "always" } };
    default: return { type };
  }
}

const fields: Array<[string, string]> = [
  ["governance.decision", "Governance decision"], ["result.outcome", "Result outcome"],
  ["result.data.", "Result data key"], ["tasks.count", "Task count"], ["tasks.done_count", "Done task count"],
  ["tasks.open_count", "Open task count"], ["tasks.has_open", "Has open tasks"],
  ["trunks.all_integrated", "All trunks integrated"], ["work_item.work_type", "Work item type"],
  ["work_item.tags", "Work item tags"], ["work_item.metadata.", "Work item metadata key"],
];

const operators: Array<[ConditionOp, string]> = [
  ["eq", "Equals"], ["neq", "Does not equal"], ["in", "In"], ["not_in", "Not in"],
  ["gt", "Greater than"], ["gte", "At least"], ["lt", "Less than"], ["lte", "At most"],
  ["contains", "Contains"], ["exists", "Exists"], ["not_exists", "Does not exist"],
];

function ConditionEditor({ draft, nodes, onChange }: {
  draft: ConditionDraft; nodes: NodeDef[]; onChange: (next: ConditionDraft) => void;
}) {
  const field = draft.type === "compare" ? draft.field : "";
  const prefix = ["result.data.", "work_item.metadata."].find((candidate) => field.startsWith(candidate));
  const fieldKey = prefix ?? field;
  const knownField = fields.some(([key]) => key === fieldKey);
  return (
    <div className="flex flex-col gap-2">
      <Choice<ConditionDraft["type"]> label="Condition" value={draft.type}
        options={[["always", "Always"], ["compare", "Compare"], ["artifact_exists", "Artifact exists"], ["all", "All"], ["any", "Any"], ["not", "Not"]]}
        onChange={(type) => onChange(newCondition(type))} />
      {draft.type === "compare" && <>
        <Choice label="Comparison field" value={fieldKey} options={knownField ? fields : [...fields, [fieldKey, fieldKey]]}
          onChange={(field) => onChange({ ...draft, field })} />
        {prefix && <Input label="Field key" size="small" value={field.slice(prefix.length)}
          onChange={(key) => onChange({ ...draft, field: prefix + key })} />}
        <Choice label="Operator" value={draft.op} options={operators} onChange={(op) => onChange({ ...draft, op })} />
        {draft.op !== "exists" && draft.op !== "not_exists" && (
          field === "governance.decision" && (draft.op === "eq" || draft.op === "neq")
            ? <Choice label="Decision" value={draft.json} options={[
                ['"approved"', "Approved"], ['"rejected"', "Rejected"], ['"revision_requested"', "Revision requested"],
                ['"pending"', "Pending"], ['"not_required"', "Not required"],
              ]} onChange={(json) => onChange({ ...draft, json })} />
            : <Input label="Value" size="small" placeholder="e.g. approved, high, true, 3, or [a, b]"
                value={draft.json} onChange={(json) => onChange({ ...draft, json })} />
        )}
      </>}
      {draft.type === "artifact_exists" && <>
        <NodeChoice nodes={nodes} value={draft.node_id} onChange={(node_id) => onChange({ ...draft, node_id })} />
        <Input label="Artifact path" size="small" value={draft.path} onChange={(path) => onChange({ ...draft, path })} />
      </>}
      {(draft.type === "all" || draft.type === "any") && <Rows<ConditionDraft>
        label={draft.type === "all" ? "All must match" : "Any may match"}
        items={draft.conditions} create={() => ({ type: "always" })}
        onChange={(conditions) => onChange({ ...draft, conditions })}>
        {(item, update) => <ConditionEditor draft={item} nodes={nodes} onChange={update} />}
      </Rows>}
      {draft.type === "not" && <div className="border-s border-separator-border ps-3">
        <ConditionEditor draft={draft.condition} nodes={nodes} onChange={(condition) => onChange({ ...draft, condition })} />
      </div>}
    </div>
  );
}

export function EdgeConditionModal({ edge, nodes, onSave, onRemove, onClose }: {
  edge: EdgeDef; nodes: NodeDef[]; onSave: (next: EdgeDef) => void; onRemove: () => void; onClose: () => void;
}) {
  const [draft, setDraft] = useState(edge);
  const [condition, setCondition] = useState<ConditionDraft>(() => fromExpression(edge.condition ?? { type: "always" }));
  const [priority, setPriority] = useState(String(edge.priority));
  const [error, setError] = useState("");
  function save() {
    const number = Number(priority);
    if (!priority.trim() || !Number.isInteger(number) || number < -2147483648 || number > 2147483647) {
      setError("Enter a whole-number priority within the signed 32-bit range.");
      return;
    }
    try {
      const forward = draft.kind === "forward";
      onSave({
        ...draft,
        label: draft.label?.trim() || null,
        priority: number,
        is_default: forward && draft.is_default,
        condition: forward && !draft.is_default ? toExpression(condition) : null,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }
  const description = `${nodes.find(({ id }) => id === edge.from)?.name ?? edge.from} → ${nodes.find(({ id }) => id === edge.to)?.name ?? edge.to}`;
  return (
    <Modal isOpen onOpenChange={(open) => { if (!open) onClose(); }} size="lg">
      <ModalHeader title="Edit Connection" description={description} />
      <ModalBody className="flex flex-col gap-3">
        {error && <ErrorNotice message={error} />}
        <Choice<EdgeDef["kind"]> label="Connection type" value={draft.kind}
          options={[["forward", "Forward"], ["revision", "Revision"]]} onChange={(kind) => setDraft({ ...draft, kind })} />
        <Input label="Label" size="small" value={draft.label ?? ""} onChange={(label) => setDraft({ ...draft, label })} />
        <Input label="Priority" size="small" type="number" value={priority} onChange={setPriority} />
        {draft.kind === "forward" && <>
          <Switch size="sm" isSelected={draft.is_default} onChange={(is_default) => setDraft({ ...draft, is_default })}>Default fallback</Switch>
          {!draft.is_default && <ConditionEditor draft={condition} nodes={nodes} onChange={setCondition} />}
        </>}
        {draft.kind === "revision" && <p className="text-body-2-regular text-text-secondary">Revision connections name an authorized rewind target. Choose a forward ancestor.</p>}
      </ModalBody>
      <ModalFooter>
        <Button variant="ghost" onClick={onRemove}>Remove Connection</Button>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button onClick={save}>Apply</Button>
      </ModalFooter>
    </Modal>
  );
}
