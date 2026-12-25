import { expect, it } from "vitest";
import type { NodeDef, NodeExecStatus } from "../../types";
import { stepAccess } from "./access";

const nodeFor = (kind: string) => ({ id: "draft", participant: { kind } }) as unknown as NodeDef;
const later = { id: "review" } as unknown as NodeDef;
const route = (kind: string, status: NodeExecStatus, downstream: NodeDef | null = null, canPropose = true, isOver = false) =>
  stepAccess({ node: nodeFor(kind), status, downstream, isOver, canPropose }).editRoute;

it("lets people write while the step is worked on", () => {
  expect(route("human", "running")).toBe("direct");
  expect(route("human_agent", "waiting_human")).toBe("direct");
});

it("never offers people to write what only the agent writes", () => {
  expect(route("agent", "running")).toBeNull();
  expect(route("agent", "completed")).toBeNull();
});

it("reopens a finished step until later work depends on it, then asks that step", () => {
  expect(route("human", "completed")).toBe("reopen");
  expect(route("human", "completed", later)).toBe("propose");
  expect(route("human", "completed", later, false)).toBeNull();
});

it("does not reopen the last step once the workflow has ended", () => {
  expect(route("human", "completed", null, true, true)).toBeNull();
});

it("shields a submission under review", () => {
  expect(stepAccess({ node: nodeFor("human"), status: "awaiting_approval", downstream: null, isOver: false, canPropose: true }))
    .toEqual({ isShielded: true, canTickChecklist: false, editRoute: null });
});
