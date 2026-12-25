import { expect, it } from "vitest";
import type { PendingApproval } from "../types";
import { permissionText, showHidden } from "./permissionText";

function ask(tool_name: string, input: unknown = {}, summary = "summary"): PendingApproval {
  return { request_id: "1", kind: "permission", tool_name, summary, input, questions: [] };
}
const ids = { work_item_id: "wi-1", run_id: "run-1", expected_attempt: 1 };
const icm = (tool: string, input: object) => permissionText(ask(`mcp__engineer__${tool}`, { ...ids, ...input }), "claude");

it.each([
  ["icm_get_node_context", { node_id: "plan" }, "Read the assignment of the step plan"],
  ["icm_submit_artifact", { path: "plan.md" }, "Save plan.md"],
  ["icm_run_verification", {}, "Run the workspace's check"],
  ["icm_complete_node", { node_id: "plan" }, "Finish the step plan"],
  ["icm_create_managed_tasks", { tasks: [{ title: "One" }, { title: "Two" }] }, "Create 2 coding tasks"],
  ["icm_create_managed_tasks", { tasks: [{ title: "One" }] }, "Create 1 coding task"],
])("says in words what %s does", (tool, input, title) => {
  expect(icm(tool, input).title).toBe(title);
});

it("shows everything that would be changed", () => {
  expect(icm("icm_update_internal_task", { task_id: "tests", status: "skipped", waiver_reason: "No time", waived_by: "sam" }))
    .toMatchObject({ title: "Change tests on the checklist", facts: ["Status: skipped", "Waiver reason: No time", "Waived by: sam"] });
  expect(icm("icm_update_managed_task", { task_id: "t-1", status: "cancelled", auto_work: false, depends_on: ["t-2", "t-3"], order: null }).facts)
    .toEqual(["Status: cancelled", "Auto work: false", "Depends on: t-2, t-3", "Order: none"]);
  expect(icm("icm_complete_node", { node_id: "plan", outcome: "rejected", summary: "All done" }).facts)
    .toEqual(["All done", "Outcome: rejected"]);
  expect(icm("icm_submit_artifact", { path: "plan.md", content: "# Plan" }).facts).toEqual(["# Plan"]);
  expect(icm("icm_create_managed_tasks", { tasks: [{ title: "Greet", body: "Do it well", agent_config: { mode: "custom" } }] }).facts)
    .toEqual(['Greet\nDo it well\nAgent config: {"mode":"custom"}']);
});

it("shows a command as it will run, and how", () => {
  expect(permissionText(ask("Bash", { command: "npm test", run_in_background: true }), "claude"))
    .toEqual({ title: "Run a command", facts: ["npm test", "Run in background: true"], isCode: true, tool: "Bash" });
  expect(permissionText(ask("shell", { command: ["npm", "test"], cwd: "/repo", threadId: "x" }, "npm test"), "codex"))
    .toEqual({ title: "Run a command", facts: ["npm test", "Folder: /repo"], isCode: true, tool: "shell" });
});

it("knows ecplane's tools when Codex asks", () => {
  const input = { serverName: "engineer", _meta: { tool_params: { node_id: "plan", outcome: "done" } } };
  expect(permissionText(ask("mcp:engineer/icm_complete_node", input), "codex"))
    .toMatchObject({ title: "Finish the step plan", facts: ["Outcome: done"] });
  // Without the values there is only what Codex says about it.
  expect(permissionText(ask("mcp:engineer/icm_complete_node", {}, "Allow it?"), "codex"))
    .toMatchObject({ title: "Finish a step", facts: ["Allow it?"] });
});

it("does not trust a tool of someone else that uses ecplane's names", () => {
  for (const tool of ["icm_get_node_context", "mcp__other__icm_get_node_context", "mcp__engineer__icm_unknown", "x mcp__engineer__icm_get_node_context"]) {
    expect(permissionText(ask(tool, { page: 3 }), "claude")).toMatchObject({ title: `Use ${tool}`, facts: ["Page: 3"], tool });
  }
  expect(permissionText(ask("mcp:other/icm_complete_node", {}, "Allow it?"), "codex").title).toBe("Use mcp:other/icm_complete_node");
});

it("does not take the free text of other agents for the name of a tool", () => {
  const input = { toolCall: { title: "mcp__engineer__icm_list_runs", rawInput: { command: "rm -r build" } } };
  for (const runner of ["opencode", undefined]) {
    expect(permissionText(ask("mcp__engineer__icm_list_runs", input, "mcp__engineer__icm_list_runs"), runner)).toMatchObject({
      title: "Use a tool", facts: ["mcp__engineer__icm_list_runs", "Command: rm -r build"], isCode: true,
    });
  }
});

it("falls back to the summary when the input is not what it expects", () => {
  for (const input of [null, "text", {}]) {
    expect(permissionText(ask("mcp__engineer__icm_create_managed_tasks", input), "claude"))
      .toMatchObject({ title: "Create coding tasks", facts: ["summary"] });
  }
  expect(icm("icm_create_managed_tasks", { tasks: "many" })).toMatchObject({ title: "Create coding tasks", facts: ["Tasks: many"] });
  expect(icm("icm_create_managed_tasks", { tasks: [null, { title: 3 }] }).facts).toEqual(["none", "Title: 3"]);
});

it("makes characters visible that could hide what a command does", () => {
  expect(showHidden("rm\u202E x\u200B\ty\nz")).toBe("rm⟨U+202E⟩ x⟨U+200B⟩\ty\nz");
});
