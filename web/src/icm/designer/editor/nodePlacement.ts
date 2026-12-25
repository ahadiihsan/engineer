import type { NodeDef, NodeKind, WorkflowDef } from "../../types";
import { BOARD_COLUMN_HEADER_HEIGHT, VERTICAL_NODE_WIDTH, VERTICAL_TOP_PADDING } from "../boardColumns";
import { newNode } from "./newNode";
import type { PaletteTarget } from "./paletteTarget";
import type { BoardColumns } from "./useBoardColumns";
import type { NodeLayout } from "./useNodeLayout";

/** A new node below its source, or below the last node of its column, where no other node is. */
export function placeNewNode(
  type: NodeKind["type"],
  target: PaletteTarget,
  nodes: NodeDef[],
  { columns, colWidth, nodeGroupMap }: BoardColumns,
  { getNodeDisplayPosition, getNodeSize }: NodeLayout,
): NodeDef {
  const targetColumn = target.column;
  const colIdx = Math.max(0, columns.indexOf(targetColumn));

  let x = colIdx * colWidth + (colWidth - VERTICAL_NODE_WIDTH) / 2;
  let y = BOARD_COLUMN_HEADER_HEIGHT + VERTICAL_TOP_PADDING;

  if (target.kind === "afterNode") {
    const source = nodes.find((node) => node.id === target.nodeId);
    if (source) {
      const sp = getNodeDisplayPosition(source);
      x = sp.x;
      y = sp.y + getNodeSize(source).height + 64;
    }
  } else {
    const inCol = nodes.filter((node) => nodeGroupMap.get(node.id) === targetColumn);
    if (inCol.length > 0) {
      y = Math.max(...inCol.map((node) => getNodeDisplayPosition(node).y + getNodeSize(node).height)) + 64;
    }
  }

  while (nodes.some((existing) => {
    const ep = getNodeDisplayPosition(existing);
    return Math.abs(ep.x - x) < 120 && Math.abs(ep.y - y) < 88;
  })) {
    y += 108;
  }

  return newNode(type, x, y, targetColumn);
}

/** Adds the node, connected from its source when it was picked as a next step. */
export function insertNode(base: WorkflowDef, node: NodeDef, target: PaletteTarget): WorkflowDef {
  const nextEdges = target.kind === "afterNode"
    ? [
      ...base.edges,
      {
        id: `edge-${crypto.randomUUID().slice(0, 8)}`,
        from: target.nodeId,
        to: node.id,
        kind: "forward" as const,
        priority: 0,
        is_default: false,
      },
    ]
    : base.edges;
  return { ...base, nodes: [...base.nodes, node], edges: nextEdges };
}
