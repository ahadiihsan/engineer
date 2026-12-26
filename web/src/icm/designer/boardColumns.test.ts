import { describe, expect, test } from "vitest";
import type { EdgeDef, NodeDef, NodeKind } from "../types";
import { computeVerticalColumnLayout, deriveBoardColumns, isUnplaced, VERTICAL_NODE_WIDTH } from "./boardColumns";
import { computeVerticalEdgeRoutes, estimateNodeHeight, type Point } from "./edgeRouting";

const NARROW = 360;
const WIDE = 640;

function node(id: string, type: NodeKind["type"], group: string | null = null, y = 0): NodeDef {
  return {
    id,
    name: id,
    kind: { type },
    board_group: group,
    governance: { approval_required: false },
    position_x: 0,
    position_y: y,
  } as unknown as NodeDef;
}

const edge = (from: string, to: string, kind: EdgeDef["kind"] = "forward"): EdgeDef =>
  ({ id: `${from}-${to}`, from, to, kind, priority: 0, is_default: false }) as EdgeDef;

/** The full-stack template: `branches` steps run side by side between a split and a join. */
function parallelWorkflow(branches: string[]) {
  const nodes = [
    node("start", "start"),
    node("planning", "task", "Planning"),
    node("split", "split"),
    ...branches.map((id, index) => node(id, "task", "Execution", index * 100)),
    node("join", "join"),
    node("qa", "task", "QA"),
    node("end", "end"),
  ];
  const edges = [
    edge("start", "planning"),
    edge("planning", "split"),
    ...branches.flatMap((id) => [edge("split", id), edge(id, "join")]),
    edge("join", "qa"),
    edge("qa", "end"),
    edge("qa", "planning", "revision"),
  ];
  const columns = deriveBoardColumns(nodes, edges).slice(1);
  return { nodes, edges, columns };
}

type Workflow = ReturnType<typeof parallelWorkflow>;
const estimated = (each: NodeDef) => estimateNodeHeight(each);

function boxes({ nodes, edges, columns }: Workflow, colWidth: number, heightOf = estimated) {
  const positions = computeVerticalColumnLayout(nodes, edges, columns, colWidth, heightOf);
  return nodes.map((each) => {
    const { x, y } = positions.get(each.id)!;
    return { id: each.id, left: x, top: y, right: x + VERTICAL_NODE_WIDTH, bottom: y + heightOf(each) };
  });
}

function overlapping(all: ReturnType<typeof boxes>): string[] {
  return all.flatMap((a, index) => all.slice(index + 1)
    .filter((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)
    .map((b) => `${a.id} and ${b.id}`));
}

function routes(workflow: Workflow, colWidth: number) {
  const positions = computeVerticalColumnLayout(workflow.nodes, workflow.edges, workflow.columns, colWidth);
  return computeVerticalEdgeRoutes(workflow.nodes, workflow.edges, (each) => positions.get(each.id)!);
}

/** Whether two routes cross. Every line is either level or upright, so only such pairs can. */
function cross(a: Point[], b: Point[]): boolean {
  const lines = (points: Point[]) => points.slice(1).map((to, index) => [points[index], to] as const);
  const isLevel = ([from, to]: readonly [Point, Point]) => from.y === to.y;
  const meets = (level: readonly [Point, Point], upright: readonly [Point, Point]) => (
    upright[0].x > Math.min(level[0].x, level[1].x) && upright[0].x < Math.max(level[0].x, level[1].x)
    && level[0].y > Math.min(upright[0].y, upright[1].y) && level[0].y < Math.max(upright[0].y, upright[1].y)
  );
  return lines(a).some((one) => lines(b).some((two) => (
    isLevel(one) !== isLevel(two) && (isLevel(one) ? meets(one, two) : meets(two, one))
  )));
}

/** Whether two routes go up or down so close to each other that they look like one line. */
function runTogether(a: Point[], b: Point[]): boolean {
  const upright = (points: Point[]) => points.slice(1).flatMap((to, index) => (points[index].x === to.x
    ? [{ x: to.x, top: Math.min(points[index].y, to.y), bottom: Math.max(points[index].y, to.y) }]
    : []));
  return upright(a).some((one) => upright(b).some((two) => (
    Math.abs(one.x - two.x) < 10 && one.top < two.bottom && two.top < one.bottom
  )));
}

describe("computeVerticalColumnLayout", () => {
  test.each([
    ["two steps in a narrow column", ["backend", "frontend"], NARROW],
    ["four steps in a narrow column", ["a", "b", "c", "d"], NARROW],
    ["two steps in a wide column", ["backend", "frontend"], WIDE],
  ])("puts no card on top of another: %s", (_, branches, colWidth) => {
    expect(overlapping(boxes(parallelWorkflow(branches), colWidth))).toEqual([]);
  });

  test("uses the real height of a card when it is known", () => {
    const tall = (each: NodeDef) => (each.kind.type === "task" ? 140 : estimated(each));
    expect(overlapping(boxes(parallelWorkflow(["backend", "frontend"]), NARROW, tall))).toEqual([]);
  });

  test("starts the row after a stack below the whole stack, in every column", () => {
    const all = new Map(boxes(parallelWorkflow(["backend", "frontend"]), NARROW).map((box) => [box.id, box]));
    expect(all.get("join")!.top).toBeGreaterThan(all.get("frontend")!.bottom);
    expect(all.get("qa")!.top).toBeGreaterThan(all.get("join")!.bottom);
  });

  test("keeps parallel steps on one line where the column has room", () => {
    const all = new Map(boxes(parallelWorkflow(["backend", "frontend"]), WIDE).map((box) => [box.id, box]));
    expect(all.get("backend")!.top).toBe(all.get("frontend")!.top);
  });

  test("gives the same result when it is run on its own result", () => {
    const workflow = parallelWorkflow(["backend", "frontend"]);
    const first = computeVerticalColumnLayout(workflow.nodes, workflow.edges, workflow.columns, NARROW);
    const moved = workflow.nodes.map((each) => ({ ...each, position_x: first.get(each.id)!.x, position_y: first.get(each.id)!.y }));
    expect(computeVerticalColumnLayout(moved, workflow.edges, workflow.columns, NARROW)).toEqual(first);
  });
});

describe("connections of stacked parallel steps", () => {
  test.each([
    ["two steps", ["backend", "frontend"]],
    ["four steps", ["a", "b", "c", "d"]],
  ])("no forward connection crosses another: %s", (_, branches) => {
    const workflow = parallelWorkflow(branches);
    const all = routes(workflow, NARROW);
    const ids = workflow.edges.filter((each) => each.kind === "forward").map((each) => each.id);
    const crossing = ids.flatMap((one, index) => ids.slice(index + 1)
      .filter((two) => cross(all.get(one)!.points, all.get(two)!.points))
      .map((two) => `${one} x ${two}`));
    expect(crossing).toEqual([]);
  });

  test.each([
    ["two steps", ["backend", "frontend"], "QA"],
    ["four steps", ["a", "b", "c", "d"], "QA"],
    ["everything in one column", ["backend", "frontend"], "Execution"],
  ])("lines keep apart when the split and the join stand in the same column: %s", (_, branches, qaColumn) => {
    const wide = parallelWorkflow(branches);
    const nodes = wide.nodes.map((each) => (each.id === "qa" || each.id === "end"
      ? { ...each, board_group: qaColumn }
      : { ...each, board_group: "Execution" }));
    const workflow = { ...wide, nodes, columns: deriveBoardColumns(nodes, wide.edges).slice(1) };
    const all = routes(workflow, NARROW);
    const pairs = workflow.edges.flatMap((one, index) => workflow.edges.slice(index + 1).map((two) => [one, two] as const));
    const names = (found: typeof pairs) => found.map(([one, two]) => `${one.id} x ${two.id}`);
    expect(names(pairs.filter(([one, two]) => runTogether(all.get(one.id)!.points, all.get(two.id)!.points)))).toEqual([]);
    expect(names(pairs.filter(([one, two]) => (
      one.kind === "forward" && two.kind === "forward" && cross(all.get(one.id)!.points, all.get(two.id)!.points)
    )))).toEqual([]);
  });

  test("still goes round the left when connections arrive from the right", () => {
    const nodes = [
      node("a", "task", "One"), node("b", "task", "One"), node("c", "task", "One"),
      node("x", "task", "Two"),
    ];
    const positions: Record<string, Point> = { a: { x: 80, y: 0 }, b: { x: 80, y: 200 }, c: { x: 80, y: 400 }, x: { x: 440, y: 60 } };
    const all = computeVerticalEdgeRoutes(nodes, [edge("a", "c"), edge("x", "b")], (each) => positions[each.id]);
    expect(Math.min(...all.get("a-c")!.points.map((point) => point.x))).toBeLessThan(80);
  });
});

test("a workflow written by hand has no places for its cards", () => {
  expect(isUnplaced([node("a", "task"), node("b", "task"), node("c", "end")])).toBe(true);
  expect(isUnplaced([node("a", "task"), node("b", "task", null, 80)])).toBe(false);
  // One card cannot cover another, wherever it is.
  expect(isUnplaced([node("a", "task")])).toBe(false);
  expect(isUnplaced([])).toBe(false);
});
