// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConditionExpr, EdgeDef } from "../types";
import { EdgeConditionModal } from "./EdgeConditionModal";
import { choose, pick, press, stubBrowser } from "./testing/controls";
import { makeEdge, makeWorkflow } from "./testing/workflowFixture";

beforeEach(stubBrowser);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open(patch: Partial<EdgeDef> = {}) {
  const workflow = makeWorkflow();
  const handlers = { onSave: vi.fn(), onRemove: vi.fn(), onClose: vi.fn() };
  render(<EdgeConditionModal edge={makeEdge("route", "fork", patch)} nodes={workflow.nodes} edges={workflow.edges} {...handlers} />);
  return handlers;
}

const summary = () => screen.getByText("Summary:").parentElement?.textContent;

const compare = (field: string, op: string, value?: unknown) => (
  { type: "compare", field, op, ...(value === undefined ? {} : { value }) } as ConditionExpr
);

describe("a saved condition", () => {
  const cases: Array<[string, ConditionExpr, string]> = [
    ["enum", compare("governance.decision", "eq", "revision_requested"), "Governance decision equals Revision requested"],
    ["list of enums", compare("governance.decision", "in", ["approved", "rejected"]), "Governance decision is one of approved, rejected"],
    ["text", compare("work_item.work_type", "neq", "bug"), 'Work item type does not equal "bug"'],
    ["tag", compare("work_item.tags", "contains", "urgent"), 'Work item tags contains "urgent"'],
    ["number", compare("tasks.count", "gte", 3), "Task count is at least 3"],
    ["boolean", compare("tasks.has_open", "eq", false), "Has open tasks equals false"],
    ["existence", compare("result.outcome", "not_exists"), "Result outcome does not exist"],
    ["custom number", compare("result.data.score", "gt", 4), 'Result data key "score" is greater than "4"'],
    ["custom object", compare("work_item.metadata.team", "eq", { id: 1 }), 'Work item metadata key "team" equals "{"id":1}"'],
    ["custom list", compare("result.data.level", "not_in", ["a", 2]), 'Result data key "level" is not one of a, 2'],
    ["unknown field", compare("run.age", "lt", 5), 'run.age is less than "5"'],
    ["file", { type: "artifact_exists", node_id: "plan", path: "plan.md" }, 'file "plan.md" exists from Plan'],
    [
      "nested groups",
      {
        type: "all",
        conditions: [
          compare("tasks.count", "eq", 1),
          { type: "any", conditions: [compare("governance.decision", "eq", "approved"), { type: "not", condition: compare("tasks.has_open", "eq", true) }] },
        ],
      },
      "Task count equals 1 AND Governance decision equals Approved OR NOT (Has open tasks equals true)",
    ],
  ];

  it.each(cases)("round-trips and reads as a sentence: %s", (_, condition, sentence) => {
    const { onSave } = open({ condition, priority: 2 });
    expect(summary()).toBe(`Summary: Runs when ${sentence}.`);
    press("Apply");
    expect(onSave).toHaveBeenCalledExactlyOnceWith({
      ...makeEdge("route", "fork"), label: null, priority: 2, is_default: false, condition,
    });
  });
});

describe("a condition that cannot be saved", () => {
  const cases: Array<[string, ConditionExpr, string]> = [
    ["empty text", compare("result.outcome", "eq", ""), "Enter a comparison value."],
    ["not a number", compare("tasks.count", "eq", "many"), "Enter a valid number."],
    ["not a boolean", compare("tasks.has_open", "eq", "maybe"), "Choose True or False."],
    ["empty list", compare("result.outcome", "in", []), "Enter one or more comma-separated values."],
    ["no key", compare("result.data.", "eq", "x"), "Choose a field and enter its key where required."],
    ["no file", { type: "artifact_exists", node_id: "", path: "" }, "Choose an artifact source step and enter its file path."],
    ["empty group", { type: "all", conditions: [] }, "Add at least one rule to each All or Any group."],
  ];

  it.each(cases)("says why: %s", (_, condition, message) => {
    const { onSave } = open({ condition });
    press("Apply");
    expect(screen.getByRole("alert").textContent).toBe(message);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("rejects a priority that is not a whole number", () => {
    const { onSave } = open();
    fireEvent.change(screen.getByLabelText("Priority (low first)"), { target: { value: "1.5" } });
    press("Apply");
    expect(screen.getByRole("alert").textContent).toBe("Enter a whole-number priority within the signed 32-bit range.");
    expect(onSave).not.toHaveBeenCalled();
  });
});

describe("editing a connection", () => {
  it("adds a condition to a connection that always runs", () => {
    const { onSave } = open();
    expect(summary()).toBe("Summary: Always continues from Route to Fork.");
    pick(/^Condition/);
    expect(summary()).toBe("Summary: Runs when Governance decision equals Approved.");
    press("Apply");
    expect(onSave.mock.lastCall?.[0]).toMatchObject({ is_default: false, condition: compare("governance.decision", "eq", "approved") });
  });

  it.each([
    [/^Always/, false],
    [/^Fallback/, true],
  ])("drops the condition when %s is picked", (mode, isDefault) => {
    const { onSave } = open({ condition: compare("tasks.count", "eq", 1) });
    pick(mode);
    press("Apply");
    expect(onSave.mock.lastCall?.[0]).toMatchObject({ is_default: isDefault, condition: null });
  });

  it("keeps the unsaved rule while another mode is looked at", () => {
    open({ condition: compare("tasks.count", "eq", 7) });
    pick(/^Always/);
    pick(/^Condition/);
    expect(summary()).toBe("Summary: Runs when Task count equals 7.");
  });

  it("starts a field with its own operator and value", async () => {
    open({ condition: compare("governance.decision", "eq", "rejected") });
    await choose(/Field$/, "Task count");
    expect(summary()).toBe("Summary: Runs when Task count is at least 1.");
  });

  it("keeps the first value when a list becomes a single choice", async () => {
    open({ condition: compare("governance.decision", "in", ["rejected", "pending"]) });
    await choose(/Operator$/, "Equals");
    expect(summary()).toBe("Summary: Runs when Governance decision equals Rejected.");
  });

  it("toggles listed values and quick picks", () => {
    open({ condition: compare("governance.decision", "in", ["approved"]) });
    press("Rejected");
    press("Approved");
    expect(screen.getByLabelText<HTMLInputElement>("Values (comma-separated)").value).toBe("rejected");
    cleanup();
    open({ condition: compare("work_item.work_type", "eq", "x") });
    press("feature");
    expect(summary()).toBe('Summary: Runs when Work item type equals "feature".');
  });

  it("adds and removes rules in a group", async () => {
    const { onSave } = open({ condition: compare("tasks.count", "eq", 1) });
    await choose(/Rule type$/, "All rules match");
    press("Add all must match");
    press("Remove All must match entry 1");
    press("Apply");
    expect(onSave.mock.lastCall?.[0].condition).toEqual({ type: "all", conditions: [compare("governance.decision", "eq", "approved")] });
  });

  it("keeps the condition out of a revision and trims its label", () => {
    const { onSave } = open({ condition: compare("tasks.count", "eq", 1) });
    pick(/^Revision/);
    expect(screen.getByText("Revision target:").parentElement?.textContent).toContain("Rewinds back to Fork when revision is requested.");
    fireEvent.change(screen.getByLabelText("Label (optional)"), { target: { value: "  Again  " } });
    press("Apply");
    expect(onSave.mock.lastCall?.[0]).toMatchObject({ kind: "revision", label: "Again", condition: null });
  });

  it("reports removing and cancelling", () => {
    const { onRemove, onClose } = open();
    press("Remove connection");
    press("Cancel");
    expect(onRemove).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });
});
