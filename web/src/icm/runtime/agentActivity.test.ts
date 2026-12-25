// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunSessionSummary } from "../api";
import type { ManagedTask, NodeDef, NodeExecution, RunDetailDto } from "../types";
import { runActivities, stepActivity, taskActivity, useAgentSessions, waitingAgents } from "./agentActivity";

const session = (over: Partial<RunSessionSummary>) => ({ node_id: "plan", attempt: 2, ...over }) as RunSessionSummary;
const step = (kind: string) => ({ id: "plan", participant: { kind } }) as unknown as NodeDef;
const execution = (status: string) => ({ node_id: "plan", attempt: 2, status }) as unknown as NodeExecution;

it("tells a running step from a working agent", () => {
  const activity = (over: Partial<RunSessionSummary>, kind = "agent", status = "running") =>
    stepActivity(step(kind), execution(status), [session(over)]);
  expect(activity({})).toBe("idle");
  expect(activity({ is_active: true })).toBe("idle");
  expect(activity({ is_working: true })).toBe("works");
  expect(activity({ is_working: true, waits_for_person: true })).toBe("waits");
  expect(activity({ is_working: true, attempt: 1 })).toBe("idle");
  expect(activity({ is_working: true, node_id: "other" })).toBe("idle");
  expect(activity({ is_working: true, attempt: null, task_id: "t-1" })).toBe("works");
  expect(activity({ is_working: true }, "agent", "completed")).toBeNull();
  expect(activity({ is_working: true }, "human")).toBeNull();
  expect(activity({}, "human_agent")).toBeNull();
  expect(activity({ is_working: true }, "human_agent")).toBe("works");
});

it("reports an agent that waits, whatever its step is at", () => {
  for (const [kind, status] of [["human", "running"], ["agent", "completed"], ["agent", "awaiting_approval"]]) {
    expect(stepActivity(step(kind), execution(status), [session({ waits_for_person: true })])).toBe("waits");
  }
});

it("knows which task waits", () => {
  const sessions = [session({ task_id: "a", waits_for_person: true }), session({ task_id: "b", is_working: true })];
  expect(["a", "b", "c"].map((id) => taskActivity(id, sessions))).toEqual(["waits", "works", "idle"]);
  expect(waitingAgents([...sessions, session({ node_id: null, waits_for_person: true })])).toEqual([{ node_id: "plan", task_id: "a" }]);
});

it("puts a permission before a review, and a review before work that goes on", () => {
  const build = { ...step("agent"), profile: "execution" } as NodeDef;
  const task = (id: string) => ({ meta: { id, status: "in_progress", origin_node_id: "plan", executor_node_id: "plan" } }) as unknown as ManagedTask;
  const activity = (review: string, over: Partial<RunSessionSummary>) => runActivities({
    run: { workflow: { nodes: [build] }, execution_state: { tasks: { a: { status: review }, b: { status: "running" } } } } as unknown as RunDetailDto,
    tasks: [task("a"), task("b")], nodes: [build], executions: new Map([["plan", execution("running")]]),
    sessions: [session({ task_id: "b", ...over })],
  }).get("plan");
  expect(activity("awaiting_review", { waits_for_person: true })).toBe("waits");
  expect(activity("awaiting_review", { is_working: true })).toBe("review");
  expect(activity("conflict", {})).toBe("review");
  expect(activity("merged", { is_working: true })).toBe("works");
});

describe("the sessions of a run", () => {
  let answers: ((sessions: unknown[] | null) => void)[];
  beforeEach(() => {
    vi.useFakeTimers();
    answers = [];
    vi.stubGlobal("fetch", vi.fn(() => new Promise((resolve) => {
      answers.push((sessions) => resolve(sessions ? Response.json(sessions) : Response.json({ error: "busy" }, { status: 500 })));
    })));
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const look = (status: string) => renderHook(() => useAgentSessions({
    workspaceId: "demo", itemId: "wi-1", runId: "run-1", run: { status, updated_at: "1" } as unknown as RunDetailDto,
  }));
  const answer = (index: number, sessions: unknown[] | null) => act(async () => { answers[index](sessions); await vi.advanceTimersByTimeAsync(0); });
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  it("are looked up again while the run is open, and not after it ended", async () => {
    look("active");
    await pass(8_000);
    expect(answers).toHaveLength(3);
    cleanup();
    answers = [];
    look("completed");
    await pass(8_000);
    expect(answers).toHaveLength(1);
  });

  it("stay as they were when a look fails or an old answer comes late", async () => {
    const { result } = look("active");
    expect(result.current.isLoading).toBe(true);
    await pass(8_000);
    await answer(1, [{ id: "new" }]);
    expect(result.current.sessions).toEqual([{ id: "new" }]);
    await answer(0, [{ id: "old" }]);
    expect(result.current.sessions).toEqual([{ id: "new" }]);
    await answer(2, null);
    expect(result.current).toMatchObject({ sessions: [{ id: "new" }], isLoading: false });
  });
});
