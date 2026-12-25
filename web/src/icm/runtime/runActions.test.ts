import { expect, it } from "vitest";
import type { ManagedTask, WorkflowDef } from "../types";
import { taskOwner } from "./runActions";

function workflow(steps: [id: string, profile: string, group?: string][]) {
  const nodes = steps.map(([id, profile, task_group]) => ({ id, profile, task_policy: { managed_tasks: { task_group } } }));
  return { nodes } as unknown as WorkflowDef;
}

const mixed = workflow([
  ["plan", "cognitive", "api"], ["api", "execution", "api"], ["solo", "execution"], ["write", "cognitive", "docs"],
  ["one", "execution", "shared"], ["two", "execution", "shared"],
]);

it.each([
  ["the step it names", { executor_node_id: "solo", task_group: "api" }, "solo"],
  ["the coding step of its group", { task_group: "api" }, "api"],
  ["the step that made it when its group has no coding step", { task_group: "docs" }, "plan"],
  ["the step that made it", {}, "plan"],
  ["the step that made it when its group is unknown", { task_group: "none" }, "plan"],
  ["the step that made it when several share the group", { task_group: "shared", origin_node_id: "two" }, "two"],
  ["no step when several could run it", { task_group: "shared" }, undefined],
])("gives a task to %s", (_name, meta, owner) => {
  const task = { meta: { origin_node_id: "plan", ...meta } } as ManagedTask;
  expect(taskOwner(mixed, task)?.id).toBe(owner);
});
