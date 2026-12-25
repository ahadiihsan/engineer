// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ManagedTask, NodeExecution, RunDetailDto, TrunkCheck } from "../../types";
import { ManagedTaskPanel } from "./ManagedTaskPanel";

let executed: string[];

beforeEach(() => {
  executed = [];
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.includes("/execute")) {
      executed.push(url);
      return Response.json({});
    }
    return Response.json(url.includes("/sessions") ? [] : {});
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function panel(taskStatus: string, execStatus?: string) {
  const task = {
    meta: {
      id: "t-1", title: "Build it", status: taskStatus, priority: "medium", severity: "minor", auto_work: true,
      agent_config: { mode: "default" }, origin_node_id: "build", origin_attempt: 1, origin_epoch: 1,
      executor_node_id: "build", target_paths: [], depends_on: [], scope_exceptions: [],
    },
    body: "",
  } as unknown as ManagedTask;
  const build = {
    id: "build", name: "Build", kind: { type: "task" }, profile: "execution", participant: { kind: "agent", runner: "claude" },
    task_policy: { managed_tasks: { executes_tasks: true } },
  };
  const record = { task_id: "t-1", status: execStatus, task_exec_attempt: 1, executor_attempt: 1, existing_commits: [], last_error: "The agent failed: out of credit" };
  const run = {
    id: "run-1", work_item_id: "wi-1", status: "active", reconciliation_items: [],
    workflow: { nodes: [build], edges: [] },
    execution_state: { active: false, trunks: {}, tasks: execStatus ? { "t-1": record } : {} },
  } as unknown as RunDetailDto;
  const executions = new Map([["build", { node_id: "build", attempt: 1, status: "running" } as unknown as NodeExecution]]);
  return <ManagedTaskPanel workspaceId="demo" run={run} tasks={[task]} executions={executions} actors={[]} refresh={async () => {}} />;
}

it.each(["failed", "interrupted"])("runs a task again after its agent %s", async (execStatus) => {
  render(panel("in_progress", execStatus));
  expect(screen.queryByText("The agent failed: out of credit")).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Run again" }));
  await waitFor(() => expect(executed).toHaveLength(1));
  expect(executed[0]).toContain("/tasks/t-1/execute");
});

it.each(["running", "awaiting_review", "conflict"])("does not offer to run a task that is %s", (execStatus) => {
  render(panel("in_progress", execStatus));
  expect(screen.queryByRole("button", { name: /^Run/ })).toBeNull();
});

it.each<[TrunkCheck, string]>([
  ["passed", "Check passed"],
  ["failed", "Check failed"],
  ["outdated", "Check outdated"],
  ["not_checked", "Not checked"],
  ["no_command", "No check command"],
])("says that a check is %s next to the button that integrates", (check, label) => {
  const { props } = panel("open");
  const trunk = { repo: "app", base_branch: "main", trunk_branch: "icm/run-1/trunk", merged_tasks: ["t-1"], integrated: false };
  const withTrunk = (integrated: boolean) => ({
    ...props.run,
    execution_state: { active: false, tasks: {}, trunks: { app: { ...trunk, integrated } } },
    trunk_checks: { app: check },
  });
  const { rerender } = render(<ManagedTaskPanel {...props} run={withTrunk(false)} />);
  expect(screen.queryByText(label)).not.toBeNull();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Integrate (Merge)" }).disabled).toBe(false);
  rerender(<ManagedTaskPanel {...props} run={withTrunk(true)} />);
  expect(screen.queryByText(label)).toBeNull();
});
