import { describe, expect, test } from "vitest";
import { ENTRIES, sampleEntry, sampleRun, sampleTask, WORKFLOW } from "../stories/sampleBoard";
import type { BoardWorkItemEntry, WorkflowDef } from "../../types";
import { boardColumnsOf, placeOnBoard } from "./placement";

/** What each column shows, in order: "item" for a work item's own card, then its tasks. */
function shown(entry: BoardWorkItemEntry, workflow: WorkflowDef = WORKFLOW) {
  const rows = placeOnBoard([{ workspaceId: "demo", entry: { ...entry, workflow } }], boardColumnsOf(workflow), workflow);
  return Object.fromEntries([...rows].map(([column, [row]]) => [column, row ? [...(row.card ? ["item"] : []), ...row.tasks.map(({ meta }) => meta.id)] : []]));
}
const withGroups = (groups: Record<string, string | null>): WorkflowDef => ({
  ...WORKFLOW, nodes: WORKFLOW.nodes.map((node) => ({ ...node, board_group: groups[node.id] ?? null })),
});
const open = sampleTask("T-1", "Build it", "open");

describe("the columns of a board", () => {
  test("come from the workflow, or are the usual three when it names none", () => {
    expect(boardColumnsOf(WORKFLOW)).toEqual(["Planning", "Execution", "QA & Sign-off"]);
    expect(boardColumnsOf(withGroups({}))).toEqual(["Start", "Active", "Done"]);
    expect(boardColumnsOf(null)).toEqual(["Start", "Active", "Done"]);
  });
});

describe("a work item on the board", () => {
  test("has its own card while another step than that of its tasks needs someone", () => {
    const entry = sampleEntry({ id: "wi-1", title: "A", run: sampleRun("wi-1", { planning: "awaiting_approval" }), tasks: [open] });
    expect(shown(entry)).toEqual({ Planning: ["item"], Execution: ["T-1"], "QA & Sign-off": [] });
    // Also when both steps share a column, or the workflow names none.
    expect(shown(entry, withGroups({ planning: "Work", backend_dev: "Work" }))).toEqual({ Work: ["item", "T-1"] });
    expect(shown(entry, withGroups({}))).toEqual({ Start: [], Active: ["item", "T-1"], Done: [] });
  });

  test("is told by its tasks while their step runs, and by its own card when that step stands still", () => {
    const at = (status: "running" | "ready" | "failed") => shown(sampleEntry({
      id: "wi-1", title: "A", run: sampleRun("wi-1", { planning: "completed", backend_dev: status }), tasks: [open],
    })).Execution;
    expect(at("running")).toEqual(["T-1"]);
    expect(at("ready")).toEqual(["item", "T-1"]);
    expect(at("failed")).toEqual(["item", "T-1"]);
  });

  test("has its own card when the agent of its step waits, but not when that of a task does", () => {
    const entry = sampleEntry({ id: "wi-1", title: "A", run: sampleRun("wi-1", { planning: "completed", backend_dev: "running" }), tasks: [open] });
    expect(shown({ ...entry, waiting: [{ node_id: "backend_dev", task_id: "T-1" }] }).Execution).toEqual(["T-1"]);
    expect(shown({ ...entry, waiting: [{ node_id: "backend_dev", task_id: null }] }).Execution).toEqual(["item", "T-1"]);
  });

  test("shows its own card again once all tasks of a running step are finished", () => {
    const run = sampleRun("wi-1", { planning: "completed", backend_dev: "running" });
    const done = sampleTask("T-1", "Built", "done");
    expect(shown(sampleEntry({ id: "wi-1", title: "A", run, tasks: [done] })).Execution).toEqual(["item", "T-1"]);
  });

  test("leaves finished tasks behind once it moves on", () => {
    const done = sampleTask("T-1", "Built", "done");
    const entry = sampleEntry({ id: "wi-1", title: "A", run: sampleRun("wi-1", { planning: "completed", backend_dev: "completed", frontend_dev: "completed", qa_review: "running" }), tasks: [done] });
    expect(shown(entry)).toEqual({ Planning: [], Execution: [], "QA & Sign-off": ["item"] });
  });

  test("stays where the work came from at a step without a column", () => {
    const run = sampleRun("wi-1", { planning: "completed", backend_dev: "completed", frontend_dev: "completed", qa_review: "running" });
    const entry = sampleEntry({ id: "wi-1", title: "A", run });
    expect(shown(entry, withGroups({ planning: "Plan", backend_dev: "Build" }))).toEqual({ Plan: [], Build: ["item"] });
    expect(shown(entry, withGroups({}))).toEqual({ Start: [], Active: ["item"], Done: [] });
  });

  test("starts in the first column and ends in the last", () => {
    expect(shown(ENTRIES.notStarted).Planning).toEqual(["item"]);
    expect(shown(ENTRIES.completed)["QA & Sign-off"]).toEqual(["item"]);
    expect(shown({ ...ENTRIES.notStarted, run: null }, withGroups({})).Start).toEqual(["item"]);
  });
});
