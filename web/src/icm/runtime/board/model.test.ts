import { describe, expect, test } from "vitest";
import { ENTRIES, sampleEntry, sampleRun, sampleTask } from "../stories/sampleBoard";
import { stepProgress, taskStateBadge, workItemStatusBadge, workTypeLabel } from "./model";

describe("workItemStatusBadge", () => {
  test("says a work item with no run has not started", () => {
    expect(workItemStatusBadge(ENTRIES.notStarted)).toEqual({ label: "Not started", state: "idle" });
  });

  test("asks for the reader when a step waits for approval", () => {
    expect(workItemStatusBadge(ENTRIES.needsApproval)).toEqual({ label: "Needs approval", state: "attention" });
  });

  test("puts approval before a running step, so what needs the reader is never hidden", () => {
    const entry = sampleEntry({ id: "wi-1", title: "Both", run: sampleRun("wi-1", { backend_dev: "running", frontend_dev: "awaiting_approval" }) });
    expect(workItemStatusBadge(entry).label).toBe("Needs approval");
  });

  test("marks a failed step as blocked, in the failure state", () => {
    expect(workItemStatusBadge(ENTRIES.blocked)).toEqual({ label: "Blocked", state: "failed" });
  });

  test("shows live work as running and finished work as completed", () => {
    expect(workItemStatusBadge(ENTRIES.running).state).toBe("live");
    expect(workItemStatusBadge(ENTRIES.completed)).toEqual({ label: "Completed", state: "done" });
  });

  test("does not call work completed while its code still has to be integrated", () => {
    const trunk = { repo: "app", base_branch: "main", trunk_branch: "icm/trunk/run-1", merged_tasks: ["T-1"], integrated: false };
    const withTrunk = (change: object) => ({
      ...ENTRIES.completed,
      execution_state: { ...ENTRIES.completed.execution_state, trunks: { app: { ...trunk, ...change } } },
    });
    expect(workItemStatusBadge(withTrunk({}))).toEqual({ label: "Code to integrate", state: "started" });
    expect(workItemStatusBadge(withTrunk({ integrated: true })).label).toBe("Completed");
    expect(workItemStatusBadge(withTrunk({ merged_tasks: [] })).label).toBe("Completed");
  });

  test("asks to reconcile when the run has an open reconciliation item", () => {
    const run = { ...sampleRun("wi-2", { planning: "running" }), reconciliation_items: [{ resolved: false }] as never };
    expect(workItemStatusBadge(sampleEntry({ id: "wi-2", title: "Drifted", run }))).toEqual({ label: "Reconcile", state: "attention" });
  });
});

test("puts an agent that waits before everything else", () => {
  const waiting = [{ node_id: "planning", task_id: "T-1" }];
  expect(workItemStatusBadge({ ...ENTRIES.needsApproval, waiting })).toEqual({ label: "Needs your permission", state: "attention" });
  const running = { status: "running" } as never;
  expect(taskStateBadge(sampleTask("T-1", "Waits", "in_progress"), running, waiting)).toEqual({ label: "Needs your permission", state: "attention" });
  expect(taskStateBadge(sampleTask("T-2", "Works", "in_progress"), running, waiting).label).toBe("Running");
});

describe("taskStateBadge", () => {
  test("reads the task's own status when nothing is executing", () => {
    expect(taskStateBadge(sampleTask("T-1", "Open", "open"))).toEqual({ label: "Open", state: "idle" });
    expect(taskStateBadge(sampleTask("T-2", "Done", "done"))).toEqual({ label: "Done", state: "done" });
    expect(taskStateBadge(sampleTask("T-3", "Blocked", "blocked"))).toEqual({ label: "Blocked", state: "failed" });
  });

  test("lets a live execution speak over the stored status", () => {
    const task = sampleTask("T-4", "Working", "in_progress");
    expect(taskStateBadge(task, { status: "running" } as never)).toEqual({ label: "Running", state: "live" });
    expect(taskStateBadge(task, { status: "conflict" } as never).state).toBe("failed");
    expect(taskStateBadge(task, { status: "awaiting_review" } as never)).toEqual({ label: "In review", state: "attention" });
  });

  test("keeps done as done even if an old execution failed", () => {
    expect(taskStateBadge(sampleTask("T-5", "Done", "done"), { status: "failed" } as never).state).toBe("done");
  });
});

describe("stepProgress", () => {
  test("is empty before the work item starts", () => {
    expect(stepProgress(ENTRIES.notStarted)).toEqual([]);
  });

  test("lists every step in order as done, current, failed or ahead", () => {
    expect(stepProgress(ENTRIES.running)).toEqual(["done", "current", "current", "ahead"]);
    expect(stepProgress(ENTRIES.blocked)).toEqual(["done", "failed", "done", "ahead"]);
  });

  test("leaves out a skipped step", () => {
    const entry = sampleEntry({ id: "wi-3", title: "Short", run: sampleRun("wi-3", { planning: "completed", backend_dev: "skipped", frontend_dev: "running" }) });
    expect(stepProgress(entry)).toEqual(["done", "current", "ahead"]);
  });
});

describe("workTypeLabel", () => {
  test("names issues and product work, and calls the rest a feature", () => {
    expect(workTypeLabel("bug")).toBe("Issue");
    expect(workTypeLabel("Product")).toBe("PRD");
    expect(workTypeLabel("anything")).toBe("Feature");
  });
});
