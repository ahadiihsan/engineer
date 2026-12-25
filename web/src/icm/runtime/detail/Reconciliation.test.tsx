// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ManagedTask, RunDetailDto } from "../../types";
import { Reconciliation } from "./Reconciliation";

afterEach(cleanup);

const question = (task_id: string | null, resolved = false) => ({
  id: `reconcile-e2-app-${task_id}`, epoch: 2, kind: "merged_commit", task_id, repo: "app",
  description: `Task '${task_id}' is cancelled`, resolved,
});
const task = (id: string, status: string) => ({ meta: { id, title: id, status }, body: "" }) as unknown as ManagedTask;

function show(items: ReturnType<typeof question>[], tasks: ManagedTask[]) {
  const onOpenTasks = vi.fn();
  const action = { error: null, busy: false, perform: vi.fn(), reload: vi.fn() };
  const run = { id: "run-1", work_item_id: "wi-1", reconciliation_items: items } as unknown as RunDetailDto;
  render(
    <Reconciliation
      workspaceId="demo" run={run} tasks={tasks} actors={[]} action={action as never} onOpenTasks={onOpenTasks}
    />,
  );
  return onOpenTasks;
}

it("asks about a sent-back task once, and leads to it", () => {
  const onOpenTasks = show([question("t-1"), question("t-2")], [
    task("t-1", "reconciliation_required"), task("t-2", "reconciliation_required"),
  ]);
  expect(screen.getByText("Run reconciliation required (2)")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Resolve/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "View tasks (2)" }));
  expect(onOpenTasks).toHaveBeenCalledOnce();
});

it("asks what to do with the code of a cancelled task", () => {
  show([question("t-1")], [task("t-1", "cancelled")]);
  expect(screen.getByRole("button", { name: /^Resolve: Task 't-1'/ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^View tasks/ })).toBeNull();
});

it("still asks about questions that name no task", () => {
  show([question(null)], [task("t-1", "done")]);
  expect(screen.getByRole("button", { name: /^Resolve/ })).toBeTruthy();
});

it("is silent when everything is settled", () => {
  show([question("t-1", true)], [task("t-1", "done")]);
  expect(screen.queryByText(/Run reconciliation required/)).toBeNull();
});
