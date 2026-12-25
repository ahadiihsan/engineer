import type { EdgeDef, NodeDef } from "../types";

import { estimateNodeHeight, VERTICAL_CARD_WIDTH } from "./edgeRouting";

export const DEFAULT_COLUMN_NAME = "No group";
export const UNGROUPED_COLUMN = DEFAULT_COLUMN_NAME;
export const BOARD_COLUMN_HEADER_HEIGHT = 48;

export function isUngroupedColumn(name: string): boolean {
  return name === UNGROUPED_COLUMN;
}
export const VERTICAL_NODE_WIDTH = VERTICAL_CARD_WIDTH;
export const VERTICAL_NODE_GAP_X = 64;
/** Between cards of one row that are stacked because the column is too narrow for them side by side. */
const VERTICAL_STACK_GAP = 44;
export const VERTICAL_INTER_ROW_SPACE = 68;
export const VERTICAL_TOP_PADDING = 44;
const COLUMN_SIDE_ROOM = 24;

export const MIN_COLUMN_WIDTH = 360;

export function getColumnWidth(containerWidth: number, columnCount: number): number {
  const safeWidth = Math.max(containerWidth, 960);
  if (columnCount <= 1) return safeWidth;
  if (columnCount === 2) return safeWidth / 2;
  return Math.max(safeWidth / 3, MIN_COLUMN_WIDTH);
}

function buildForwardAdjacency(nodes: NodeDef[], edges: EdgeDef[]) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, string[]>();
  for (const node of nodes) {
    outgoing.set(node.id, []);
    incoming.set(node.id, []);
  }
  for (const edge of edges) {
    if (edge.kind !== "forward") continue;
    if (!byId.has(edge.from) || !byId.has(edge.to)) continue;
    outgoing.get(edge.from)!.push(edge.to);
    incoming.get(edge.to)!.push(edge.from);
  }
  return { byId, outgoing, incoming };
}

export function computeTopologicalDepths(nodes: NodeDef[], edges: EdgeDef[]): Map<string, number> {
  const { outgoing, incoming } = buildForwardAdjacency(nodes, edges);
  const inDegree = new Map<string, number>();
  for (const node of nodes) inDegree.set(node.id, incoming.get(node.id)?.length ?? 0);

  const depth = new Map<string, number>();
  const queue = nodes
    .filter((node) => (inDegree.get(node.id) ?? 0) === 0)
    .sort((a, b) => a.position_x - b.position_x || a.position_y - b.position_y)
    .map((node) => node.id);

  for (const id of queue) depth.set(id, 0);

  for (let i = 0; i < queue.length; i++) {
    const u = queue[i];
    const du = depth.get(u) ?? 0;
    for (const v of outgoing.get(u) ?? []) {
      depth.set(v, Math.max(depth.get(v) ?? 0, du + 1));
      const remaining = (inDegree.get(v) ?? 1) - 1;
      inDegree.set(v, remaining);
      if (remaining === 0) queue.push(v);
    }
  }

  for (const node of nodes) {
    if (!depth.has(node.id)) depth.set(node.id, 0);
  }
  return depth;
}

export function deriveBoardColumns(
  nodes: NodeDef[],
  edges: EdgeDef[],
  orderedColumns: string[] = [],
): string[] {
  const depth = computeTopologicalDepths(nodes, edges);
  const sortedNodes = [...nodes].sort((a, b) => (
    (depth.get(a.id) ?? 0) - (depth.get(b.id) ?? 0)
    || a.position_x - b.position_x
    || a.position_y - b.position_y
  ));

  const seen = new Set<string>();
  const named: string[] = [];

  const pushUnique = (raw: string | null | undefined) => {
    const name = raw?.trim();
    if (!name || name === UNGROUPED_COLUMN || seen.has(name)) return;
    seen.add(name);
    named.push(name);
  };

  for (const name of orderedColumns) pushUnique(name);
  for (const node of sortedNodes) pushUnique(node.board_group);

  return [UNGROUPED_COLUMN, ...named];
}

export function resolveNodeBoardGroup(
  node: NodeDef,
  nodes: NodeDef[],
  edges: EdgeDef[],
  columns: string[],
): string {
  const explicit = node.board_group?.trim();
  if (explicit && columns.includes(explicit)) return explicit;
  if (!explicit && columns.includes(UNGROUPED_COLUMN) && (node.kind.type === "task" || node.kind.type === "approval")) {
    return UNGROUPED_COLUMN;
  }
  if (node.kind.type === "start") return columns.find((name) => !isUngroupedColumn(name)) ?? columns[0] ?? UNGROUPED_COLUMN;
  if (node.kind.type === "end") return columns[columns.length - 1] ?? UNGROUPED_COLUMN;

  const { byId, incoming, outgoing } = buildForwardAdjacency(nodes, edges);

  const findNearestGroup = (neighbors: Map<string, string[]>): string | null => {
    const visited = new Set<string>([node.id]);
    const queue = [...(neighbors.get(node.id) ?? [])];
    while (queue.length > 0) {
      const nextId = queue.shift()!;
      if (visited.has(nextId)) continue;
      visited.add(nextId);
      const group = byId.get(nextId)?.board_group?.trim();
      if (group && columns.includes(group)) return group;
      for (const adj of neighbors.get(nextId) ?? []) {
        if (!visited.has(adj)) queue.push(adj);
      }
    }
    return null;
  };

  return (
    findNearestGroup(incoming)
    ?? findNearestGroup(outgoing)
    ?? (columns.includes(UNGROUPED_COLUMN) ? UNGROUPED_COLUMN : columns[0])
    ?? UNGROUPED_COLUMN
  );
}

type HeightOf = (node: NodeDef) => number;

/** The cards of one column that sit at the same depth. */
interface RowCell {
  column: number;
  depth: number;
  nodes: NodeDef[];
}

function rowCells(nodes: NodeDef[], edges: EdgeDef[], columns: string[]): RowCell[] {
  const depths = computeTopologicalDepths(nodes, edges);
  const cells = new Map<string, RowCell>();
  for (const node of nodes) {
    const column = Math.max(0, columns.indexOf(resolveNodeBoardGroup(node, nodes, edges, columns)));
    const depth = depths.get(node.id) ?? 0;
    const key = `${column}:${depth}`;
    const cell = cells.get(key) ?? { column, depth, nodes: [] };
    cells.set(key, { ...cell, nodes: [...cell.nodes, node] });
  }
  return [...cells.values()].map((cell) => ({
    ...cell,
    nodes: [...cell.nodes].sort((a, b) => a.position_y - b.position_y || a.position_x - b.position_x),
  }));
}

const cellWidth = (count: number): number => count * VERTICAL_NODE_WIDTH + (count - 1) * VERTICAL_NODE_GAP_X;
const fitsSideBySide = (count: number, colWidth: number): boolean => cellWidth(count) <= colWidth - COLUMN_SIDE_ROOM;

/** The height a cell takes: its tallest card when they stand side by side, all of them when they are stacked. */
function cellHeight({ nodes }: RowCell, colWidth: number, heightOf: HeightOf): number {
  const heights = nodes.map(heightOf);
  if (fitsSideBySide(nodes.length, colWidth)) return Math.max(...heights);
  return heights.reduce((total, height) => total + height, 0) + (nodes.length - 1) * VERTICAL_STACK_GAP;
}

/** Where each row starts. Rows run across all columns, so a stack in one pushes the next row down in every one. */
function rowTops(cells: RowCell[], colWidth: number, heightOf: HeightOf): Map<number, number> {
  const heights = new Map<number, number>();
  for (const cell of cells) {
    heights.set(cell.depth, Math.max(heights.get(cell.depth) ?? 0, cellHeight(cell, colWidth, heightOf)));
  }
  const tops = new Map<number, number>();
  let top = BOARD_COLUMN_HEADER_HEIGHT + VERTICAL_TOP_PADDING;
  for (const depth of [...heights.keys()].sort((a, b) => a - b)) {
    tops.set(depth, top);
    top += heights.get(depth)! + VERTICAL_INTER_ROW_SPACE;
  }
  return tops;
}

/**
 * Places every node in the column of its group, in rows that follow the connections.
 * Pass the measured heights where they are known: a guess that is too small lets cards overlap.
 */
export function computeVerticalColumnLayout(
  nodes: NodeDef[],
  edges: EdgeDef[],
  columns: string[],
  colWidth: number,
  heightOf: HeightOf = (node) => estimateNodeHeight(node, true),
): Map<string, { x: number; y: number }> {
  const cells = rowCells(nodes, edges, columns);
  const tops = rowTops(cells, colWidth, heightOf);
  const positions = new Map<string, { x: number; y: number }>();

  for (const cell of cells) {
    const isRow = fitsSideBySide(cell.nodes.length, colWidth);
    const width = isRow ? cellWidth(cell.nodes.length) : VERTICAL_NODE_WIDTH;
    const left = cell.column * colWidth + (colWidth - width) / 2;
    let top = tops.get(cell.depth)!;
    cell.nodes.forEach((node, index) => {
      positions.set(node.id, { x: isRow ? left + index * (VERTICAL_NODE_WIDTH + VERTICAL_NODE_GAP_X) : left, y: top });
      if (!isRow) top += heightOf(node) + VERTICAL_STACK_GAP;
    });
  }
  return positions;
}

/** A workflow written by hand or by an agent has no saved places: all of its cards are at the start. */
export function isUnplaced(nodes: NodeDef[]): boolean {
  return nodes.length > 1 && nodes.every((node) => node.position_x === 0 && node.position_y === 0);
}

export function looksHorizontal(nodes: NodeDef[]): boolean {
  if (nodes.length < 2) return false;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const node of nodes) {
    minX = Math.min(minX, node.position_x);
    maxX = Math.max(maxX, node.position_x);
    minY = Math.min(minY, node.position_y);
    maxY = Math.max(maxY, node.position_y);
  }
  const dx = maxX - minX;
  const dy = maxY - minY;
  return dx > Math.max(dy * 1.4, 300);
}
