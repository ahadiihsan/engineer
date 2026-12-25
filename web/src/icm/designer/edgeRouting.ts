import type { EdgeDef, NodeDef } from "../types";

export type CardinalDir = "up" | "down" | "left" | "right";

export interface NodeRect {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
  cx: number;
  cy: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface ComputedEdgeRoute {
  id: string;
  path: string;
  endX: number;
  endY: number;
  endDir: CardinalDir;
  labelX: number;
  labelY: number;
  isRevision: boolean;
  isBypass: boolean;
  points: Point[];
}

export const VERTICAL_CARD_WIDTH = 188;

export function estimateNodeHeight(node: NodeDef, compact = true): number {
  const kind = node.kind.type;
  if (compact) {
    if (kind === "decision" || kind === "split" || kind === "join") return 88;
    if (kind === "task" || kind === "approval") {
      return node.governance.approval_required ? 86 : 58;
    }
    return 56;
  }
  return kind === "start" || kind === "end" ? 88 : 112;
}

function makeRect(id: string, x: number, y: number, width: number, height: number): NodeRect {
  return {
    id,
    x,
    y,
    width,
    height,
    left: x,
    top: y,
    right: x + width,
    bottom: y + height,
    cx: x + width / 2,
    cy: y + height / 2,
  };
}

function simplifyPolyline(raw: Point[]): Point[] {
  const deduped: Point[] = [];
  for (const pt of raw) {
    const prev = deduped[deduped.length - 1];
    if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > 0.5) {
      deduped.push({ x: Math.round(pt.x * 10) / 10, y: Math.round(pt.y * 10) / 10 });
    }
  }
  const result: Point[] = [];
  for (const pt of deduped) {
    while (result.length >= 2) {
      const a = result[result.length - 2];
      const b = result[result.length - 1];
      const sameX = Math.abs(a.x - b.x) < 0.75 && Math.abs(b.x - pt.x) < 0.75;
      const sameY = Math.abs(a.y - b.y) < 0.75 && Math.abs(b.y - pt.y) < 0.75;
      if (sameX || sameY) {
        result.pop();
      } else {
        break;
      }
    }
    result.push(pt);
  }
  return result;
}

function directionBetween(a: Point, b: Point): CardinalDir {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? "right" : "left";
  return dy >= 0 ? "down" : "up";
}

export function roundedPolylinePath(rawPoints: Point[], radius = 12): {
  path: string;
  endX: number;
  endY: number;
  endDir: CardinalDir;
  points: Point[];
} {
  const points = simplifyPolyline(rawPoints);
  if (points.length < 2) {
    const p = points[0] ?? { x: 0, y: 0 };
    return { path: `M ${p.x} ${p.y}`, endX: p.x, endY: p.y, endDir: "down", points };
  }

  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const next = points[i + 1];

    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const len1 = Math.hypot(v1x, v1y);
    const len2 = Math.hypot(v2x, v2y);

    if (len1 < 1 || len2 < 1) {
      d += ` L ${curr.x} ${curr.y}`;
      continue;
    }

    const r = Math.min(radius, len1 / 2, len2 / 2);
    const p1x = curr.x - (v1x / len1) * r;
    const p1y = curr.y - (v1y / len1) * r;
    const p2x = curr.x + (v2x / len2) * r;
    const p2y = curr.y + (v2y / len2) * r;
    d += ` L ${p1x} ${p1y} Q ${curr.x} ${curr.y} ${p2x} ${p2y}`;
  }

  const last = points[points.length - 1];
  const beforeLast = points[points.length - 2];
  d += ` L ${last.x} ${last.y}`;
  return {
    path: d,
    endX: last.x,
    endY: last.y,
    endDir: directionBetween(beforeLast, last),
    points,
  };
}

export function arrowHeadPath(x: number, y: number, dir: CardinalDir, length = 7, halfWidth = 4): string {
  switch (dir) {
    case "down":
      return `M ${x} ${y} L ${x - halfWidth} ${y - length} L ${x + halfWidth} ${y - length} Z`;
    case "up":
      return `M ${x} ${y} L ${x - halfWidth} ${y + length} L ${x + halfWidth} ${y + length} Z`;
    case "right":
      return `M ${x} ${y} L ${x - length} ${y - halfWidth} L ${x - length} ${y + halfWidth} Z`;
    case "left":
      return `M ${x} ${y} L ${x + length} ${y - halfWidth} L ${x + length} ${y + halfWidth} Z`;
  }
}

function segmentHitsRect(a: Point, b: Point, rect: NodeRect, padX = 10, padY = 8): boolean {
  const minX = Math.min(a.x, b.x);
  const maxX = Math.max(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxY = Math.max(a.y, b.y);
  return !(
    maxX <= rect.left - padX ||
    minX >= rect.right + padX ||
    maxY <= rect.top - padY ||
    minY >= rect.bottom + padY
  );
}

function polylineHitsAnyRect(points: Point[], rects: NodeRect[], skipIds: Set<string>, padX = 10, padY = 8): NodeRect[] {
  const hits: NodeRect[] = [];
  for (const rect of rects) {
    if (skipIds.has(rect.id)) continue;
    for (let i = 0; i < points.length - 1; i++) {
      if (segmentHitsRect(points[i], points[i + 1], rect, padX, padY)) {
        hits.push(rect);
        break;
      }
    }
  }
  return hits;
}

function getEdgeLabelText(edge: EdgeDef): string {
  return edge.label || (edge.kind === "revision" ? "Revision" : edge.is_default ? "Default" : "");
}

function estimateLabelSize(text: string, isRevision: boolean): { width: number; height: number } {
  const extra = isRevision ? 18 : 0;
  return {
    width: Math.max(44, Math.min(220, text.length * 6.4 + 22 + extra)),
    height: 22,
  };
}

interface LabelBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

function boxesOverlap(a: { left: number; top: number; right: number; bottom: number }, b: { left: number; top: number; right: number; bottom: number }, pad = 4): boolean {
  return !(
    a.right + pad <= b.left ||
    a.left >= b.right + pad ||
    a.bottom + pad <= b.top ||
    a.top >= b.bottom + pad
  );
}

function resolveLabelCollisions(
  routes: Map<string, ComputedEdgeRoute>,
  edges: EdgeDef[],
  rects: NodeRect[],
) {
  const boxes: LabelBox[] = [];
  for (const edge of edges) {
    const route = routes.get(edge.id);
    const text = getEdgeLabelText(edge);
    if (!route || !text) continue;
    const { width, height } = estimateLabelSize(text, route.isRevision);
    boxes.push({ id: edge.id, x: route.labelX, y: route.labelY, width, height });
  }

  // Nudge labels clear of node boxes first
  for (const box of boxes) {
    for (let iter = 0; iter < 4; iter++) {
      const boxRect = {
        left: box.x - box.width / 2,
        right: box.x + box.width / 2,
        top: box.y - box.height / 2,
        bottom: box.y + box.height / 2,
      };
      const hit = rects.find((rect) => boxesOverlap(boxRect, rect, 6));
      if (!hit) break;
      const distTop = Math.abs(boxRect.bottom - hit.top);
      const distBottom = Math.abs(hit.bottom - boxRect.top);
      const distLeft = Math.abs(boxRect.right - hit.left);
      const distRight = Math.abs(hit.right - boxRect.left);
      const min = Math.min(distTop, distBottom, distLeft, distRight);
      if (min === distLeft) box.x = hit.left - box.width / 2 - 10;
      else if (min === distRight) box.x = hit.right + box.width / 2 + 10;
      else if (min === distTop) box.y = hit.top - box.height / 2 - 8;
      else box.y = hit.bottom + box.height / 2 + 8;
    }
  }

  // Nudge overlapping labels apart vertically
  for (let pass = 0; pass < 8; pass++) {
    let moved = false;
    boxes.sort((a, b) => a.y - b.y || a.x - b.x);
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];
        const ra = { left: a.x - a.width / 2, right: a.x + a.width / 2, top: a.y - a.height / 2, bottom: a.y + a.height / 2 };
        const rb = { left: b.x - b.width / 2, right: b.x + b.width / 2, top: b.y - b.height / 2, bottom: b.y + b.height / 2 };
        if (boxesOverlap(ra, rb, 5)) {
          const shift = Math.ceil((ra.bottom + 6 - rb.top) / 2);
          a.y -= shift;
          b.y += shift;
          moved = true;
        }
      }
    }
    if (!moved) break;
  }

  for (const box of boxes) {
    const route = routes.get(box.id);
    if (route) {
      route.labelX = Math.round(box.x * 10) / 10;
      route.labelY = Math.round(box.y * 10) / 10;
    }
  }
}

/**
 * The side on which a connection can pass the cards between its two ends and meet the fewest others.
 * Connections from another column reach those cards from that column's side. On a draw, what fans
 * out of one card goes left and what gathers in one card goes right, so that the two do not cross.
 */
function quieterSide(
  src: NodeRect,
  tgt: NodeRect,
  rects: NodeRect[],
  rectById: Map<string, NodeRect>,
  edges: EdgeDef[],
): "left" | "right" {
  const passed = new Set(
    rects
      .filter((rect) => rect.top >= src.bottom && rect.bottom <= tgt.top && rect.left < src.right && rect.right > src.left)
      .map((rect) => rect.id),
  );
  let left = 0;
  let right = 0;
  for (const edge of edges) {
    if (passed.has(edge.from) === passed.has(edge.to)) continue;
    const near = rectById.get(passed.has(edge.to) ? edge.to : edge.from);
    const far = rectById.get(passed.has(edge.to) ? edge.from : edge.to);
    if (!near || !far) continue;
    if (far.right < near.left) left += 1;
    else if (far.left > near.right) right += 1;
  }
  if (left !== right) return left > right ? "right" : "left";
  const forward = edges.filter((edge) => edge.kind === "forward");
  const gathering = forward.filter((edge) => edge.to === tgt.id).length;
  const fanning = forward.filter((edge) => edge.from === src.id).length;
  return gathering > fanning ? "right" : "left";
}

/** Closer than this, two lines that run beside each other look like one. */
const CLOSEST_LANES = 10;
const LANE_STEP = 20;

/** Remembers where lines run up or down, so that the next one can keep clear of them. */
function trackLanes() {
  const taken: { x: number; top: number; bottom: number }[] = [];
  const add = (x: number, y1: number, y2: number) => {
    taken.push({ x, top: Math.min(y1, y2), bottom: Math.max(y1, y2) });
  };
  return {
    add,
    /** Takes the lane at `x`, or the first free one further out. */
    take(x: number, outward: 1 | -1, y1: number, y2: number): number {
      const isTaken = (lane: number) => taken.some((run) => (
        Math.abs(run.x - lane) < CLOSEST_LANES && run.top < Math.max(y1, y2) && Math.min(y1, y2) < run.bottom
      ));
      let lane = x;
      while (isTaken(lane)) lane += outward * LANE_STEP;
      add(lane, y1, y2);
      return lane;
    },
  };
}

export function computeVerticalEdgeRoutes(
  nodes: NodeDef[],
  edges: EdgeDef[],
  getPosition: (node: NodeDef) => Point,
  getSize?: (node: NodeDef) => { width: number; height: number },
): Map<string, ComputedEdgeRoute> {
  const rects: NodeRect[] = nodes.map((node) => {
    const pos = getPosition(node);
    const size = getSize?.(node) ?? { width: VERTICAL_CARD_WIDTH, height: estimateNodeHeight(node, true) };
    return makeRect(node.id, pos.x, pos.y, size.width, size.height);
  });
  const rectById = new Map(rects.map((rect) => [rect.id, rect]));
  const routes = new Map<string, ComputedEdgeRoute>();

  interface PendingEdge {
    edge: EdgeDef;
    src: NodeRect;
    tgt: NodeRect;
    isRevision: boolean;
    category: "direct" | "elbow" | "side_skip_same_col" | "bypass_cross_col" | "rev_same_col" | "rev_left_up" | "rev_right_up";
  }

  const pending: PendingEdge[] = [];

  // Track parallel edges between identical node pairs
  const pairGroups = new Map<string, EdgeDef[]>();
  for (const edge of edges) {
    const key = `${edge.from}->${edge.to}`;
    const list = pairGroups.get(key) ?? [];
    list.push(edge);
    pairGroups.set(key, list);
  }

  for (const edge of edges) {
    const src = rectById.get(edge.from);
    const tgt = rectById.get(edge.to);
    if (!src || !tgt) continue;

    const isRevision = edge.kind === "revision" || tgt.cy <= src.cy + 4;
    if (isRevision) {
      if (Math.abs(tgt.cx - src.cx) <= 24) {
        pending.push({ edge, src, tgt, isRevision: true, category: "rev_same_col" });
      } else if (tgt.cx < src.cx) {
        pending.push({ edge, src, tgt, isRevision: true, category: "rev_left_up" });
      } else {
        pending.push({ edge, src, tgt, isRevision: true, category: "rev_right_up" });
      }
      continue;
    }

    const skip = new Set([src.id, tgt.id]);
    const sameCol = Math.abs(tgt.cx - src.cx) <= 24;

    if (sameCol) {
      const straightPts: Point[] = [
        { x: src.cx, y: src.bottom },
        { x: tgt.cx, y: tgt.top },
      ];
      const blockers = polylineHitsAnyRect(straightPts, rects, skip, 8, 4);
      pending.push({
        edge,
        src,
        tgt,
        isRevision: false,
        category: blockers.length === 0 ? "direct" : "side_skip_same_col",
      });
      continue;
    }

    const midY = (src.bottom + tgt.top) / 2;
    const elbowPts: Point[] = [
      { x: src.cx, y: src.bottom },
      { x: src.cx, y: midY },
      { x: tgt.cx, y: midY },
      { x: tgt.cx, y: tgt.top },
    ];
    const blockers = polylineHitsAnyRect(elbowPts, rects, skip, 8, 6);
    if (blockers.length === 0) {
      pending.push({ edge, src, tgt, isRevision: false, category: "elbow" });
    } else {
      pending.push({ edge, src, tgt, isRevision: false, category: "bypass_cross_col" });
    }
  }

  // Once one line leaves a card sideways, the others that go the same way leave with it:
  // a line from the bottom would have to cross it.
  const sideExit = (item: PendingEdge) => `${item.src.id}:${item.tgt.cx > item.src.cx ? "r" : "l"}`;
  const sideExits = new Set(pending.filter((item) => item.category === "bypass_cross_col").map(sideExit));
  for (const [index, item] of pending.entries()) {
    if (item.category === "elbow" && sideExits.has(sideExit(item))) pending[index] = { ...item, category: "bypass_cross_col" };
  }

  // Group cross-column bypasses by (source, direction) so parallel tracks stay planar
  const bypassBySourceDir = new Map<string, PendingEdge[]>();
  const sameColSkips: PendingEdge[] = [];
  const revSameColBySpan: PendingEdge[] = [];
  const revLeftUpBySpan: PendingEdge[] = [];
  const revRightUpBySpan: PendingEdge[] = [];
  const elbowBySource = new Map<string, PendingEdge[]>();

  for (const item of pending) {
    if (item.category === "bypass_cross_col") {
      const key = sideExit(item);
      const list = bypassBySourceDir.get(key) ?? [];
      list.push(item);
      bypassBySourceDir.set(key, list);
    } else if (item.category === "side_skip_same_col") {
      sameColSkips.push(item);
    } else if (item.category === "rev_same_col") {
      revSameColBySpan.push(item);
    } else if (item.category === "rev_left_up") {
      revLeftUpBySpan.push(item);
    } else if (item.category === "rev_right_up") {
      revRightUpBySpan.push(item);
    } else if (item.category === "elbow") {
      const list = elbowBySource.get(item.src.id) ?? [];
      list.push(item);
      elbowBySource.set(item.src.id, list);
    }
  }

  // Track slot usage on left/right sides of target nodes to avoid arrow collisions
  const sideSlotCount = new Map<string, number>();
  const takeSideSlot = (nodeId: string, side: "left" | "right"): number => {
    const key = `${nodeId}:${side}`;
    const current = sideSlotCount.get(key) ?? 0;
    sideSlotCount.set(key, current + 1);
    return current;
  };
  const centeredOffset = (idx: number, total: number, step = 12) => (idx - (total - 1) / 2) * step;

  // 1. Direct straight vertical edges
  for (const item of pending) {
    if (item.category !== "direct") continue;
    const { edge, src, tgt } = item;
    const siblings = pairGroups.get(`${edge.from}->${edge.to}`) ?? [edge];
    const sIdx = Math.max(0, siblings.findIndex((s) => s.id === edge.id));
    const dx = centeredOffset(sIdx, siblings.length, 18);
    const pts: Point[] = [
      { x: src.cx + dx, y: src.bottom },
      { x: tgt.cx + dx, y: tgt.top },
    ];
    const built = roundedPolylinePath(pts, 10);
    routes.set(edge.id, {
      id: edge.id,
      ...built,
      labelX: tgt.cx + dx,
      labelY: (src.bottom + tgt.top) / 2,
      isRevision: false,
      isBypass: false,
    });
  }

  // 2. Clean 2-bend orthogonal elbow edges (unblocked)
  for (const [, group] of elbowBySource) {
    group.sort((a, b) => a.tgt.cy - b.tgt.cy || a.tgt.cx - b.tgt.cx);
    group.forEach((item, idx) => {
      const { edge, src, tgt } = item;
      const baseMidY = (src.bottom + tgt.top) / 2;
      const midY = baseMidY + centeredOffset(idx, group.length, 12);
      const pts: Point[] = [
        { x: src.cx, y: src.bottom },
        { x: src.cx, y: midY },
        { x: tgt.cx, y: midY },
        { x: tgt.cx, y: tgt.top },
      ];
      const built = roundedPolylinePath(pts, 12);
      // Place label on the horizontal bridge (always clear of both nodes' handles)
      routes.set(edge.id, {
        id: edge.id,
        ...built,
        labelX: (src.cx + tgt.cx) / 2,
        labelY: midY,
        isRevision: false,
        isBypass: false,
      });
    });
  }

  const lanes = trackLanes();

  // 3. Same-column skip edges: a clean bracket round the side of the column that is quieter.
  //    Shorter spans take their lane first, so that brackets nest without crossing.
  sameColSkips.sort((a, b) => (a.tgt.cy - a.src.cy) - (b.tgt.cy - b.src.cy));
  for (const { edge, src, tgt } of sameColSkips) {
    const side = quieterSide(src, tgt, rects, rectById, edges);
    const dir = side === "right" ? 1 : -1;
    const bandNodes = rects.filter((rect) => (
      rect.bottom >= src.top && rect.top <= tgt.bottom && rect.cx < src.right + (dir === 1 ? 120 : 40) && rect.cx > src.left - (dir === 1 ? 40 : 120)
    ));
    const outer = dir === 1
      ? Math.max(src.right, tgt.right, ...bandNodes.map((n) => n.right))
      : Math.min(src.left, tgt.left, ...bandNodes.map((n) => n.left));
    const exitY = src.cy;
    const entryY = tgt.cy;
    const gutterX = lanes.take(outer + dir * 32, dir, exitY, entryY);
    takeSideSlot(tgt.id, side);
    const pts: Point[] = [
      { x: src[side], y: exitY },
      { x: gutterX, y: exitY },
      { x: gutterX, y: entryY },
      { x: tgt[side], y: entryY },
    ];
    routes.set(edge.id, {
      id: edge.id,
      ...roundedPolylinePath(pts, 12),
      labelX: gutterX,
      labelY: (exitY + entryY) / 2,
      isRevision: false,
      isBypass: true,
    });
  }

  // 4. Cross-column bypass edges: planar nested corridor tracks + clean horizontal arrival
  for (const [key, group] of bypassBySourceDir) {
    const dir = key.endsWith(":r") ? 1 : -1;
    // Sort by target Y ascending (higher/shorter target first).
    // For rightward bypasses: shorter target exits HIGHER and takes the OUTER (rightmost) track in the gap
    // so the longer target stays strictly BELOW and LEFT of it -> zero crossing!
    group.sort((a, b) => a.tgt.cy - b.tgt.cy || a.tgt.cx - b.tgt.cx);
    const total = group.length;

    const minSrcEdge = dir === 1 ? group[0].src.right : group[0].src.left;
    const minY = Math.min(...group.map((g) => g.src.top));
    const maxY = Math.max(...group.map((g) => g.tgt.bottom));

    // Find clear vertical corridor right next to the source column facing the target
    const facingObstacles = rects.filter((rect) => {
      if (rect.id === group[0].src.id) return false;
      const overlapsY = rect.bottom >= minY && rect.top <= maxY;
      if (!overlapsY) return false;
      return dir === 1 ? rect.left > minSrcEdge - 8 : rect.right < minSrcEdge + 8;
    });

    const nearestFacingEdge = facingObstacles.length > 0
      ? (dir === 1
        ? Math.min(...facingObstacles.map((n) => n.left))
        : Math.max(...facingObstacles.map((n) => n.right)))
      : minSrcEdge + dir * 120;

    const corridorGap = Math.abs(nearestFacingEdge - minSrcEdge);
    const laneStep = Math.min(20, Math.max(12, (corridorGap - 36) / Math.max(1, total)));
    const innerEdge = minSrcEdge + dir * Math.max(24, Math.min(44, (corridorGap - laneStep * (total - 1)) / 2));

    group.forEach((item, idx) => {
      const { edge, src, tgt } = item;
      // Shorter/higher target gets the outermost track (total - 1 - idx) and highest exit Y
      const trackIdx = total - 1 - idx;
      const exitOffsetY = centeredOffset(idx, total, 14);
      const exitY = src.cy + exitOffsetY;
      const gutterX = innerEdge + dir * trackIdx * laneStep;
      const tgtSide = dir === 1 ? "left" : "right";
      const tgtSlot = takeSideSlot(tgt.id, tgtSide);
      const entryY = tgt.cy + (tgtSlot > 0 ? tgtSlot * 10 : 0);
      const anchorSrcX = dir === 1 ? src.right : src.left;
      const anchorTgtX = dir === 1 ? tgt.left : tgt.right;

      // Check whether horizontal arrival at entryY collides with any intermediate node
      const arrivalHits = polylineHitsAnyRect(
        [{ x: gutterX, y: entryY }, { x: anchorTgtX, y: entryY }],
        rects,
        new Set([src.id, tgt.id]),
        8,
        6,
      );

      let pts: Point[];
      let labelX: number;
      let labelY: number;

      if (arrivalHits.length === 0) {
        pts = [
          { x: anchorSrcX, y: exitY },
          { x: gutterX, y: exitY },
          { x: gutterX, y: entryY },
          { x: anchorTgtX, y: entryY },
        ];
        // Place label cleanly on the unobstructed horizontal arrival leg before entering target
        const runLen = Math.abs(anchorTgtX - gutterX);
        if (runLen >= 130) {
          labelX = dir === 1 ? anchorTgtX - Math.min(runLen * 0.45, 96) : anchorTgtX + Math.min(runLen * 0.45, 96);
          labelY = entryY;
        } else {
          labelX = gutterX;
          labelY = (exitY + entryY) / 2;
        }
      } else {
        // Drop into target top instead if left/right arrival is blocked
        const dropY = tgt.top - 22 - idx * 10;
        pts = [
          { x: anchorSrcX, y: exitY },
          { x: gutterX, y: exitY },
          { x: gutterX, y: dropY },
          { x: tgt.cx, y: dropY },
          { x: tgt.cx, y: tgt.top },
        ];
        labelX = (gutterX + tgt.cx) / 2;
        labelY = dropY;
      }

      lanes.add(gutterX, pts[1].y, pts[2].y);
      const built = roundedPolylinePath(pts, 12);
      routes.set(edge.id, {
        id: edge.id,
        ...built,
        labelX,
        labelY,
        isRevision: false,
        isBypass: true,
      });
    });
  }

  // 5. Revision edges: same column (clean RIGHT-side return loop)
  revSameColBySpan.sort((a, b) => Math.abs(a.src.cy - a.tgt.cy) - Math.abs(b.src.cy - b.tgt.cy));
  revSameColBySpan.forEach(({ edge, src, tgt }) => {
    const minY = Math.min(src.top, tgt.top);
    const maxY = Math.max(src.bottom, tgt.bottom);
    const bandNodes = rects.filter((rect) => (
      rect.bottom >= minY && rect.top <= maxY && Math.abs(rect.cx - src.cx) <= src.width
    ));
    const maxRight = Math.max(src.right, tgt.right, ...bandNodes.map((n) => n.right));
    const exitY = src.cy;
    const entryY = tgt.cy;
    const loopX = lanes.take(maxRight + 38, 1, exitY, entryY);
    const pts: Point[] = [
      { x: src.right, y: exitY },
      { x: loopX, y: exitY },
      { x: loopX, y: entryY },
      { x: tgt.right, y: entryY },
    ];
    const built = roundedPolylinePath(pts, 14);
    routes.set(edge.id, {
      id: edge.id,
      ...built,
      labelX: loopX,
      labelY: (exitY + entryY) / 2,
      isRevision: true,
      isBypass: false,
    });
  });

  // 6. Revision edges going UP and LEFT (e.g. Verification -> Development):
  //    exit LEFT of source, travel cleanly UNDER the forward curve, turn UP outside target left edge!
  revLeftUpBySpan.sort((a, b) => Math.abs(a.src.cy - a.tgt.cy) - Math.abs(b.src.cy - b.tgt.cy));
  revLeftUpBySpan.forEach((item, lane) => {
    const { edge, src, tgt } = item;
    const exitY = src.cy;
    const entryY = tgt.cy;
    const minY = Math.min(tgt.top, src.top);
    const maxY = Math.max(tgt.bottom, src.bottom);
    const blockingLeft = rects.filter((rect) => (
      rect.id !== src.id && rect.id !== tgt.id &&
      rect.bottom >= minY && rect.top <= maxY &&
      rect.cx >= tgt.left - 40 && rect.cx <= src.left
    ));

    let pts: Point[];
    let labelX: number;
    let labelY: number;

    if (blockingLeft.length === 0) {
      const turnX = lanes.take(tgt.left - 34, -1, exitY, entryY);
      pts = [
        { x: src.left, y: exitY },
        { x: turnX, y: exitY },
        { x: turnX, y: entryY },
        { x: tgt.left, y: entryY },
      ];
      labelX = (src.left + turnX) / 2;
      labelY = exitY;
    } else {
      const belowY = Math.max(src.bottom, ...blockingLeft.map((n) => n.bottom)) + 26 + lane * 20;
      const turnX = lanes.take(Math.min(tgt.left, ...blockingLeft.map((n) => n.left)) - 30, -1, belowY, entryY);
      pts = [
        { x: src.left, y: exitY },
        { x: src.left - 24, y: exitY },
        { x: src.left - 24, y: belowY },
        { x: turnX, y: belowY },
        { x: turnX, y: entryY },
        { x: tgt.left, y: entryY },
      ];
      labelX = (src.left - 24 + turnX) / 2;
      labelY = belowY;
    }

    const built = roundedPolylinePath(pts, 14);
    routes.set(edge.id, {
      id: edge.id,
      ...built,
      labelX,
      labelY,
      isRevision: true,
      isBypass: false,
    });
  });

  // 7. Revision edges going UP and RIGHT: mirror of #6
  revRightUpBySpan.sort((a, b) => Math.abs(a.src.cy - a.tgt.cy) - Math.abs(b.src.cy - b.tgt.cy));
  revRightUpBySpan.forEach(({ edge, src, tgt }) => {
    const exitY = src.cy;
    const entryY = tgt.cy;
    const turnX = lanes.take(tgt.right + 34, 1, exitY, entryY);
    const pts: Point[] = [
      { x: src.right, y: exitY },
      { x: turnX, y: exitY },
      { x: turnX, y: entryY },
      { x: tgt.right, y: entryY },
    ];
    const built = roundedPolylinePath(pts, 14);
    routes.set(edge.id, {
      id: edge.id,
      ...built,
      labelX: (src.right + turnX) / 2,
      labelY: exitY,
      isRevision: true,
      isBypass: false,
    });
  });

  resolveLabelCollisions(routes, edges, rects);
  return routes;
}
