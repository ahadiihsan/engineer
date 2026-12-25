// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NodeDef, PolicySummary, WorkflowDef } from "../types";
import { NodeInspector } from "./NodeInspector";
import { choose, openSelect, press, stubBrowser, toggle, type } from "./testing/controls";
import { makePolicy, makeWorkflow } from "./testing/workflowFixture";

beforeEach(stubBrowser);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

interface Options {
  patch?: Partial<NodeDef>;
  workflow?: WorkflowDef;
  policies?: PolicySummary[];
}

function open(id: string, { patch, workflow = makeWorkflow(), policies = [] }: Options = {}) {
  const spies = {
    onChange: vi.fn(), onAddBoardGroup: vi.fn(), onPreview: vi.fn(), onRemove: vi.fn(), onClose: vi.fn(), onEditEdge: vi.fn(),
  };
  const state = { node: workflow.nodes.find((candidate) => candidate.id === id)! };
  function Host() {
    const [node, setNode] = useState<NodeDef>({ ...state.node, ...patch });
    state.node = node;
    return (
      <NodeInspector
        node={node}
        nodes={workflow.nodes.map((old) => old.id === id ? node : old)}
        edges={workflow.edges}
        policies={policies}
        actors={[{ id: "sam", name: "Sam", description: "", roles: ["pm", "security"] }]}
        catalog={null}
        boardGroups={["No group", "Discovery", "Build"]}
        {...spies}
        onChange={(change) => {
          spies.onChange(change);
          setNode((old) => ({ ...old, ...change }));
        }}
      />
    );
  }
  render(<Host />);
  return { ...spies, state };
}

const tabNames = () => screen.getAllByRole("tab").map((tab) => tab.textContent);

function openTab(name: string | RegExp) {
  const tab = screen.getByRole("tab", { name });
  fireEvent.mouseDown(tab);
  fireEvent.mouseUp(tab);
  fireEvent.click(tab);
}

describe("tabs", () => {
  it.each([
    ["start", ["Details", "Next steps1"]],
    ["end", ["Details", "Incoming2"]],
    ["route", ["Details", "Branches2", "Incoming1"]],
    ["fork", ["Details", "Parallel2", "Incoming1"]],
    ["merge", ["Details", "Merge rule", "Waiting2", "After merge1"]],
    ["plan", ["Details", "Links3", "Context", "Actor", "Run", "Files2", "Tasks", "Review"]],
    ["review", ["Details", "Links3", "Context", "Actor", "Run", "Files", "Tasks", "ReviewGate"]],
  ])("belong to the kind of node: %s", (id, names) => {
    open(id);
    expect(tabNames()).toEqual(names);
  });
});

describe("details", () => {
  it("sends one field at a time", () => {
    const { onChange, state } = open("plan");
    type("Name", "Draft the plan");
    type("Instructions", "Think.");
    type(/Instruction constraints/, "No refactors\nNo renames");
    expect(onChange.mock.calls).toEqual([
      [{ name: "Draft the plan" }],
      [{ instructions: "Think." }],
      [{ instruction_constraints: ["No refactors", "No renames"] }],
    ]);
    expect(state.node.name).toBe("Draft the plan");
    expect(screen.getByRole("heading", { name: "Draft the plan" })).toBeTruthy();
  });

  it("appends the example to what is written", async () => {
    const { state } = open("review", { patch: { instructions: "First.  " } });
    press("Example");
    fireEvent.click(await screen.findByRole("button", { name: "Append example" }));
    expect(state.node.instructions).toMatch(/^First\.\n\nCheck that the spec covers scope/);
  });

  it.each(["start", "end", "route", "fork", "merge", "plan", "review"])("says in which column it stands: %s", async (id) => {
    const { onChange } = open(id, { patch: { board_group: "Discovery" } });
    await choose(/Board column$/, "Build");
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ board_group: "Build" });
  });

  it("moves a node to another column and to none", async () => {
    const { onChange } = open("plan");
    await choose(/Board column$/, "Build");
    await choose(/Board column$/, "No group");
    expect(onChange.mock.calls).toEqual([[{ board_group: "Build" }], [{ board_group: null }]]);
  });

  it("names a new column, and refuses a reserved or empty name", async () => {
    const { onAddBoardGroup } = open("plan");
    await choose(/Board column$/, "New column…");
    press("Add");
    expect(screen.getByText("Enter a column name.")).toBeTruthy();
    type("New column name", "No group");
    press("Add");
    expect(screen.getByText('"No group" is reserved.')).toBeTruthy();
    type("New column name", " Ship ");
    fireEvent.keyDown(screen.getByLabelText("New column name"), { key: "Enter" });
    expect(onAddBoardGroup).toHaveBeenCalledExactlyOnceWith("Ship");
    expect(screen.queryByLabelText("New column name")).toBeNull();
  });

  it("reports Done and Remove node", () => {
    const { onClose, onRemove } = open("plan");
    press("Done");
    press("Remove node");
    expect(onClose).toHaveBeenCalledOnce();
    expect(onRemove).toHaveBeenCalledOnce();
  });
});

describe("connections", () => {
  it("lists decision branches in the order they are checked", () => {
    const { onEditEdge } = open("route");
    openTab(/^Branches/);
    const rows = within(screen.getByRole("region", { name: "Branches" })).getAllByRole("button");
    expect(rows.map((row) => row.textContent)).toEqual([
      '#1ToForkgovernance.decision eq "approved"',
      "ElseToEndDefaultStop · Fallback when no other branch matches",
    ]);
    fireEvent.click(rows[0]);
    expect(onEditEdge).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "route-fork" }));
  });

  it("warns about a decision without a fallback", () => {
    const base = makeWorkflow();
    open("route", { workflow: { ...base, edges: base.edges.filter(({ is_default }) => !is_default) } });
    openTab(/^Branches/);
    expect(screen.getByText(/No Default fallback set/)).toBeTruthy();
  });

  it("shows both directions of a step", () => {
    open("plan");
    openTab(/^Links/);
    const rows = within(screen.getByRole("region", { name: "Connections" })).getAllByRole("button");
    expect(rows.map((row) => row.textContent)).toEqual(["FromStart", "ToReviewAlways runs", "FromReviewRevisionRework"]);
  });

  it("sets how many branches a join waits for", async () => {
    const { state } = open("merge");
    openTab("Merge rule");
    await choose(/Join mode$/, "Quorum");
    type(/Quorum count/, "2");
    type(/Quorum count/, "0");
    toggle("Cancel remaining");
    expect(state.node.kind).toEqual({ type: "join", policy: { mode: "quorum", count: 2, cancel_remaining: true } });
    expect(screen.getByText("Continues once 2 branches finish, and cancels the rest.")).toBeTruthy();
  });
});

describe("context", () => {
  it("adds, fills and removes a mount, and opens the preview", async () => {
    const { state, onPreview } = open("review");
    openTab(/^Context/);
    press("Add mount");
    await choose(/Source$/, "Node artifact");
    await choose(/Source node$/, "Plan");
    await choose(/Path$/, "plan.md");
    expect(state.node.context.mount).toEqual([
      { kind: "node_artifact", resolution_mode: "live_with_hash_check", node_id: "plan", path: "plan.md" },
    ]);
    press("Remove Mount entry 1");
    expect(state.node.context.mount).toEqual([]);
    toggle("Fresh session");
    expect(state.node.context.fresh_session).toBe(false);
    press("Preview Context");
    expect(onPreview).toHaveBeenCalledOnce();
  });

  it("attaches a policy, pins its version and removes it", async () => {
    const policies = [
      makePolicy("security", { name: "Security", latest_version: 2, versions: [1, 2] }),
      makePolicy("style", { name: "Style", scope: "workspace" }),
      makePolicy("unpublished", { name: "Unpublished", versions: [], latest_version: null }),
    ];
    const { state } = open("plan", { policies });
    openTab("Context");
    press("Attach policy");
    const picker = await screen.findByRole("dialog", { name: "Attach context policy" });
    expect(within(picker).getAllByRole("checkbox")).toHaveLength(2);
    fireEvent.change(within(picker).getByLabelText("Search context policies"), { target: { value: "sec" } });
    fireEvent.click(within(picker).getByRole("checkbox", { name: /Security/ }));
    expect(state.node.context.policy_refs).toEqual([{ scope: "global", id: "security", version: null }]);
    fireEvent.click(within(picker).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Attach context policy" })).toBeNull());

    await choose(/Version$/, "v1");
    expect(state.node.context.policy_refs).toEqual([{ scope: "global", id: "security", version: 1 }]);
    press("Attach policy");
    const again = await screen.findByRole("dialog", { name: "Attach context policy" });
    expect(within(again).getByLabelText<HTMLInputElement>("Search context policies").value).toBe("");
    fireEvent.click(within(again).getByRole("button", { name: /^Workspace/ }));
    expect(within(again).getAllByRole("checkbox")).toHaveLength(1);
    fireEvent.click(within(again).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Attach context policy" })).toBeNull());
    press("Remove Security");
    expect(state.node.context.policy_refs).toEqual([]);
  });

  it("shows policies a hundred at a time", async () => {
    open("plan", { policies: Array.from({ length: 130 }, (_, index) => makePolicy(`policy-${index}`)) });
    openTab("Context");
    press("Attach policy");
    const picker = await screen.findByRole("dialog", { name: "Attach context policy" });
    expect(within(picker).getAllByRole("checkbox")).toHaveLength(100);
    fireEvent.click(within(picker).getByRole("button", { name: "Show 30 more (30 remaining)" }));
    expect(within(picker).getAllByRole("checkbox")).toHaveLength(130);
  });
});

describe("the other sections of a step", () => {
  it("clears the assignee when no person takes part", async () => {
    const { onChange } = open("plan", { patch: { assignee: "sam" } });
    openTab("Actor");
    await choose(/Participant$/, "Human + Agent");
    await choose(/Participant$/, "Agent");
    expect(onChange.mock.calls).toEqual([
      [{ participant: { kind: "human_agent", runner: "" }, assignee: "sam" }],
      [{ participant: { kind: "agent", runner: "" }, assignee: null }],
    ]);
  });

  it("edits what an automation runs", async () => {
    const { state } = open("checks");
    openTab("Run");
    type("Command ID", "test");
    type("Arguments", "a\nb");
    expect(state.node.automation).toEqual({ kind: "allowed_command", command_id: "test", args: ["a", "b"] });
    await choose(/Automation capability$/, "Verify target");
    expect(state.node.automation).toEqual({ kind: "verify_target", repo: "" });
  });

  it("takes an output of an earlier step as input", () => {
    const stale = { node_id: "gone", path: "old.md", required: true, require_approved: false, allow_if_branch_not_taken: false, allow_rejected_evidence: false };
    const { state } = open("review", { patch: { inputs: [stale] } });
    openTab(/^Files/);
    fireEvent.click(screen.getByRole("checkbox", { name: "Use plan.md from Plan" }));
    press("Options");
    toggle("Require approved");
    press("Remove stale input old.md");
    expect(state.node.inputs).toEqual([{ ...stale, node_id: "plan", path: "plan.md", require_approved: true }]);
    press("Hide");
    expect(screen.queryByRole("switch", { name: "Require approved" })).toBeNull();
  });

  it("declares an output", () => {
    const { state } = open("review");
    openTab(/^Files/);
    press("Add output");
    type("Output path", "verdict.md");
    toggle("Must be non-empty");
    expect(state.node.outputs).toEqual([{ path: "verdict.md", description: "", required: true, non_empty: false }]);
  });

  it("switches between creating and running sub-tasks", () => {
    const { state } = open("plan");
    const role = (name: RegExp) => fireEvent.click(screen.getByRole("radio", { name }));
    openTab(/^Tasks/);
    role(/^Creates tasks/);
    expect(state.node.task_policy.managed_tasks).toEqual({
      generates_tasks: true, executes_tasks: false, min_tasks_required: 1, max_parallel_tasks: 1, completion_rule: { mode: "explicit_complete" },
    });
    type(/Task group/, "backend");
    type(/Minimum tasks/, "4");
    role(/^Creates & runs/);
    expect(state.node.task_policy.managed_tasks).toEqual({
      task_group: "backend", generates_tasks: true, executes_tasks: true, min_tasks_required: 4, max_parallel_tasks: 1, completion_rule: { mode: "explicit_complete" },
    });
    role(/^Runs tasks/);
    expect(state.node.task_policy.managed_tasks).toEqual({
      task_group: "backend", generates_tasks: false, executes_tasks: true, min_tasks_required: 0, max_parallel_tasks: 1, completion_rule: { mode: "all_done", allow_zero_done: false },
    });
    toggle("Allow zero done");
    expect(state.node.task_policy.managed_tasks?.completion_rule).toEqual({ mode: "all_done", allow_zero_done: true });
    role(/^None/);
    expect(state.node.task_policy.managed_tasks).toBeNull();
  });

  it("offers the task groups of other steps", () => {
    const base = makeWorkflow();
    const managed = { task_group: " api ", generates_tasks: true, executes_tasks: false, min_tasks_required: 1, max_parallel_tasks: 1, completion_rule: { mode: "all_done" as const } };
    const nodes = base.nodes.map((node) => node.id === "api" ? { ...node, task_policy: { internal_tasks: [], managed_tasks: managed } } : node);
    const { state } = open("plan", { workflow: { ...base, nodes }, patch: { task_policy: { internal_tasks: [], managed_tasks: { ...managed, task_group: null } } } });
    openTab(/^Tasks/);
    press("api");
    expect(state.node.task_policy.managed_tasks?.task_group).toBe("api");
    press("api");
    expect(state.node.task_policy.managed_tasks?.task_group).toBeNull();
  });

  it("edits a checklist item", () => {
    const { state } = open("plan");
    openTab(/^Tasks/);
    press("Add checklist item");
    type("Title", "Verify rollback");
    press("Edit ID");
    type("Task ID", "rollback");
    fireEvent.click(within(screen.getByRole("region", { name: "Tasks" })).getByRole("button", { name: "Done" }));
    toggle("Allow waiver");
    expect(state.node.task_policy.internal_tasks).toEqual([{ id: "rollback", title: "Verify rollback", required: true, allow_waiver: true }]);
  });

  it("restricts who can approve", async () => {
    const { state } = open("review");
    openTab(/^Review/);
    const options = await openSelect(/Add approver role$/);
    expect(options.map((option) => option.textContent)).toEqual(["security1 actor", "qa_leadCommon role", "tech_leadCommon role", "New role…"]);
    fireEvent.click(options[0]);
    await choose(/Add approver role$/, "New role…");
    type("New approver role name", "legal");
    press("Add");
    press("Remove role pm");
    expect(state.node.governance.approver_roles).toEqual(["security", "legal"]);
    toggle("Requires approval");
    expect(state.node.governance.approval_required).toBe(false);
  });

  it("lists where a reviewer can send work back to", () => {
    const { onEditEdge, state } = open("review");
    openTab(/^Review/);
    expect(screen.getByText("Explicit rewind targets (1)")).toBeTruthy();
    press(/ToPlanRevision/);
    expect(onEditEdge).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "rework" }));
    toggle("Allow sending back to any earlier step");
    expect(state.node.governance.allow_unlisted_ancestor_revision).toBe(true);
  });

  it("forgets what was open in a tab that is left", () => {
    open("review");
    openTab(/^Files/);
    fireEvent.click(screen.getByRole("checkbox", { name: "Use plan.md from Plan" }));
    press("Options");
    openTab("Details");
    openTab(/^Files/);
    expect(screen.getByRole("button", { name: "Options" })).toBeTruthy();
  });
});
