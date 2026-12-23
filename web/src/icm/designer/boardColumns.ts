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
export const VERTICAL_ROW_GAP = 148;
export const VERTICAL_INTER_ROW_SPACE = 68;
export const VERTICAL_TOP_PADDING = 44;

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
  _includeUngrouped = false,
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

export function computeVerticalColumnLayout(
  nodes: NodeDef[],
  edges: EdgeDef[],
  columns: string[],
  colWidth: number,
): Map<string, { x: number; y: number }> {
  const depths = computeTopologicalDepths(nodes, edges);
  const positions = new Map<string, { x: number; y: number }>();

  // Group nodes by (columnIndex, depth)
  const colIndexMap = new Map(columns.map((name, idx) => [name, idx]));
  const buckets = new Map<string, NodeDef[]>();

  for (const node of nodes) {
    const group = resolveNodeBoardGroup(node, nodes, edges, columns);
    const colIdx = colIndexMap.get(group) ?? 0;
    const d = depths.get(node.id) ?? 0;
    const key = `${colIdx}:${d}`;
    const bucket = buckets.get(key) ?? [];
    bucket.push(node);
    buckets.set(key, bucket);
  }

  // Compute height-aware Y coordinate per topological depth so chipped cards have clean edge-label room
  const maxDepth = nodes.reduce((acc, node) => Math.max(acc, depths.get(node.id) ?? 0), 0);
  const rowMaxHeight = new Map<number, number>();
  for (const node of nodes) {
    const d = depths.get(node.id) ?? 0;
    const h = estimateNodeHeight(node, true);
    rowMaxHeight.set(d, Math.max(rowMaxHeight.get(d) ?? 56, h));
  }
  const rowTopY = new Map<number, number>();
  let cursorY = BOARD_COLUMN_HEADER_HEIGHT + VERTICAL_TOP_PADDING;
  for (let d = 0; d <= maxDepth; d++) {
    rowTopY.set(d, cursorY);
    cursorY += (rowMaxHeight.get(d) ?? 64) + VERTICAL_INTER_ROW_SPACE;
  }

  for (const [key, bucket] of buckets) {
    const [colRaw, depthRaw] = key.split(":");
    const colIdx = Number(colRaw);
    const d = Number(depthRaw);
    const ordered = [...bucket].sort((a, b) => a.position_y - b.position_y || a.position_x - b.position_x);
    const colLeft = colIdx * colWidth;
    const baseY = rowTopY.get(d) ?? (BOARD_COLUMN_HEADER_HEIGHT + VERTICAL_TOP_PADDING + d * VERTICAL_ROW_GAP);

    const neededWidth = ordered.length * VERTICAL_NODE_WIDTH + Math.max(0, ordered.length - 1) * VERTICAL_NODE_GAP_X;
    const fitsSideBySide = neededWidth <= colWidth - 24;

    if (fitsSideBySide) {
      const startX = colLeft + (colWidth - neededWidth) / 2;
      ordered.forEach((node, index) => {
        positions.set(node.id, {
          x: startX + index * (VERTICAL_NODE_WIDTH + VERTICAL_NODE_GAP_X),
          y: baseY,
        });
      });
    } else {
      // Fall back to clean centered vertical stacking when the column is narrow
      const centerX = colLeft + (colWidth - VERTICAL_NODE_WIDTH) / 2;
      let stackY = baseY;
      ordered.forEach((node) => {
        positions.set(node.id, {
          x: centerX,
          y: stackY,
        });
        stackY += estimateNodeHeight(node, true) + 44;
      });
    }
  }

  return positions;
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
