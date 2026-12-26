// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RunSessionSummary } from "../../api";
import type { ManagedTask, NodeExecution, RunDetailDto } from "../../types";
import { ManagedTaskPanel } from "./ManagedTaskPanel";
import type { StepLink } from "./TaskToolbar";

let executed: string[];
let sessions: RunSessionSummary[];

beforeEach(() => {
  executed = [];
  sessions = [];
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.includes("/execute")) {
      executed.push(url);
      return Response.json({});
    }
    return Response.json({});
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function panel(taskStatus: string, execStatus?: string, onOpenTaskSession?: (id: string) => void, stepStatus = "running", currentStep: StepLink | null = null) {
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
  const record = { task_id: "t-1", branch: "icm/run-1/t-1", status: execStatus, task_exec_attempt: 1, executor_attempt: 1, existing_commits: [], last_error: "The agent failed: out of credit" };
  const run = {
    id: "run-1", work_item_id: "wi-1", status: "active", reconciliation_items: [],
    workflow: { nodes: [build], edges: [] },
    execution_state: { active: false, trunks: {}, tasks: execStatus ? { "t-1": record } : {} },
  } as unknown as RunDetailDto;
  const executions = new Map([["build", { node_id: "build", attempt: 1, status: stepStatus } as unknown as NodeExecution]]);
  return <ManagedTaskPanel workspaceId="demo" run={run} tasks={[task]} executions={executions} actors={[]} refresh={async () => {}} sessions={sessions} onOpenTaskSession={onOpenTaskSession} currentStep={currentStep} />;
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

it("shows which task waits for a permission, and leads to its question", () => {
  sessions = [{ id: "s1", task_id: "t-1", is_active: true, is_working: true, waits_for_person: true }] as RunSessionSummary[];
  const opened: string[] = [];
  render(panel("in_progress", "running", (id) => opened.push(id)));
  expect(screen.queryByText("Needs your permission")).not.toBeNull();
  expect(screen.queryByText("1 agent needs your permission")).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Answer the agent" }));
  expect(opened).toEqual(["t-1"]);
});

it("says why the agents cannot be started yet", () => {
  render(panel("open"));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Start agents" }).disabled).toBe(false);
  cleanup();
  render(panel("open", undefined, undefined, "ready"));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Start agents" }).disabled).toBe(true);
  expect(screen.queryByText(/Start the step .Build. first/)).not.toBeNull();
});

it("leads on to the step the run is at once the coding is over", () => {
  const onOpen = vi.fn();
  render(panel("done", "merged", undefined, "completed", { name: "Check", onOpen }));
  expect(screen.queryByRole("button", { name: "Start agents" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Go to Check" }));
  expect(onOpen).toHaveBeenCalledOnce();
});

it.each(["failed", "awaiting_approval"])("does not call a coding step over that is %s", (stepStatus) => {
  render(panel("open", undefined, undefined, stepStatus));
  expect(screen.queryByText("The step “Build” waits for your decision first.")).not.toBeNull();
});

it("asks for a review of handed-in work, and leads nowhere else before it", () => {
  render(panel("in_progress", "awaiting_review", undefined, "running", { name: "Build", onOpen: vi.fn() }));
  expect(screen.queryByRole("button", { name: "Go to Build" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Review changes" })).not.toBeNull();
});
