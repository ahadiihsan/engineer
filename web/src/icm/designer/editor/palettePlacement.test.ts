import { describe, expect, test } from "vitest";
import { makeNode, makeWorkflow } from "../testing/workflowFixture";
import { insertNode, placeNewNode } from "./nodePlacement";
import { getPaletteMenuStyle } from "./paletteTarget";
import type { BoardColumns } from "./useBoardColumns";
import type { NodeLayout } from "./useNodeLayout";

const CONTAINER = { width: 1200, height: 800 };
const anchorAt = (left: number, top: number) => ({ left, top, right: left + 28, bottom: top + 28 });

describe("getPaletteMenuStyle", () => {
  const styleOf = (target: Parameters<typeof getPaletteMenuStyle>[0]) => {
    const { left, top } = getPaletteMenuStyle(target, CONTAINER.width, CONTAINER.height);
    return { left, top };
  };

  test.each([
    ["below the button of a column", anchorAt(600, 10), { left: 308, top: 46 }],
    ["inside the left edge", anchorAt(100, 10), { left: 12, top: 46 }],
    ["inside the bottom edge", anchorAt(600, 700), { left: 308, top: 268 }],
    ["in the corner without a button", undefined, { left: 16, top: 60 }],
  ])("opens %s", (_, anchor, expected) => {
    expect(styleOf({ kind: "column", column: "Build", anchor })).toEqual(expected);
  });

  test.each([
    ["to the right of a node", anchorAt(400, 200), { left: 440, top: 184 }],
    ["over the node when the right side is too narrow", anchorAt(1000, 200), { left: 840, top: 184 }],
    ["below the column headers", anchorAt(400, 20), { left: 440, top: 60 }],
  ])("opens %s", (_, anchor, expected) => {
    expect(styleOf({ kind: "afterNode", nodeId: "plan", column: "Build", anchor })).toEqual(expected);
  });
});

describe("placeNewNode", () => {
  const nodes = [
    makeNode("one", { type: "task" }, { position_x: 86, position_y: 92 }),
    makeNode("two", { type: "task" }, { position_x: 86, position_y: 260 }),
  ];
  const board = {
    columns: ["Plan", "Build"],
    colWidth: 360,
    nodeGroupMap: new Map([["one", "Plan"], ["two", "Plan"]]),
  } as unknown as BoardColumns;
  const layout = {
    getNodeDisplayPosition: (node: (typeof nodes)[number]) => ({ x: node.position_x, y: node.position_y }),
    getNodeSize: () => ({ width: 188, height: 80 }),
  } as unknown as NodeLayout;

  test("puts the first node of a column at its top", () => {
    const node = placeNewNode("task", { kind: "column", column: "Build" }, nodes, board, layout);

    expect(node).toMatchObject({ position_x: 446, position_y: 92, board_group: "Build" });
  });

  test("puts a node below the last one of its column", () => {
    const node = placeNewNode("task", { kind: "column", column: "Plan" }, nodes, board, layout);

    expect(node).toMatchObject({ position_x: 86, position_y: 404 });
  });

  test("moves a next step down until it covers no other node", () => {
    const node = placeNewNode("task", { kind: "afterNode", nodeId: "one", column: "Plan" }, nodes, board, layout);

    expect(node).toMatchObject({ position_x: 86, position_y: 452 });
  });

  test("connects a next step from its source", () => {
    const workflow = makeWorkflow();
    const node = makeNode("added", { type: "task" });

    const next = insertNode(workflow, node, { kind: "afterNode", nodeId: "plan", column: "Plan" });

    expect(next.nodes.at(-1)).toBe(node);
    expect(next.edges.at(-1)).toMatchObject({ from: "plan", to: "added", kind: "forward", priority: 0, is_default: false });
  });
});
