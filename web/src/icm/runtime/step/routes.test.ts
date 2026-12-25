import { expect, it } from "vitest";
import type { NodeDef, NodeExecution, RunDetailDto } from "../../types";
import { decisionOutcomes, findDownstreamActiveNode, revisionTargets } from "./routes";

const node = (id: string, type = "task", governance = {}) => ({
  id, name: id, kind: { type }, governance: { allow_unlisted_ancestor_revision: false, ...governance },
}) as unknown as NodeDef;

function runWith(nodes: NodeDef[], edges: object[]) {
  return { workflow: { nodes, edges } } as unknown as RunDetailDto;
}

const forward = (from: string, to: string, extra = {}) => ({ from, to, kind: "forward", ...extra });
const ids = (nodes: NodeDef[]) => nodes.map(({ id }) => id);

it("offers only steps that someone works on when any earlier step may be revised", () => {
  const review = node("review", "approval", { allow_unlisted_ancestor_revision: true });
  const run = runWith(
    [node("start", "start"), node("draft"), node("route", "decision"), node("sign", "approval"), review, node("end", "end")],
    [forward("start", "draft"), forward("draft", "route"), forward("route", "sign"), forward("sign", "review"), forward("review", "end")],
  );
  expect(ids(revisionTargets(run, review))).toEqual(["draft", "sign"]);
});

it("offers the declared revision steps, without routers and without the step itself", () => {
  const review = node("review", "approval");
  const run = runWith([node("start", "start"), node("draft"), review], [
    forward("start", "draft"), forward("draft", "review"),
    { from: "review", to: "draft", kind: "revision" },
    { from: "review", to: "start", kind: "revision" },
    { from: "review", to: "review", kind: "revision" },
  ]);
  expect(ids(revisionTargets(run, review))).toEqual(["draft"]);
});

it("offers nothing to go back to when the workflow declares nothing", () => {
  const review = node("review", "approval");
  expect(revisionTargets(runWith([node("draft"), review], [forward("draft", "review")]), review)).toEqual([]);
});

it("finds the later step still being worked on, before finished ones", () => {
  const run = runWith(["a", "b", "c", "d"].map((id) => node(id)), [forward("a", "b"), forward("b", "c"), forward("c", "d")]);
  const executions = new Map(Object.entries({ b: "completed", c: "running", d: "pending" })
    .map(([id, status]) => [id, { status } as NodeExecution]));
  expect(findDownstreamActiveNode(run, "a", executions)?.id).toBe("c");
  expect(findDownstreamActiveNode(run, "c", executions)).toBeNull();
});

it("lists the outcomes the next decision tells apart", () => {
  const run = runWith([node("review"), node("route", "decision"), node("x"), node("y"), node("z")], [
    forward("review", "route"),
    forward("route", "x", { condition: { type: "compare", field: "result.outcome", op: "eq", value: "pass" } }),
    forward("route", "y", { condition: { type: "compare", field: "result.data.size", op: "eq", value: "big" } }),
    forward("route", "z", { is_default: true, label: "fail" }),
  ]);
  expect(decisionOutcomes(run, run.workflow.nodes[0])).toEqual(["pass", "fail"]);
});
