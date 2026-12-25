import { useMemo, useState } from "react";
import type { NodeChange, OnNodesChange } from "@xyflow/react";
import type { NodeDef, WorkflowDef } from "../../types";
import { computeVerticalColumnLayout, isUngroupedColumn, VERTICAL_NODE_WIDTH } from "../boardColumns";
import type { FlowNode } from "../CustomNodes";
import { computeVerticalEdgeRoutes, estimateNodeHeight } from "../edgeRouting";
import { getBranchMeta } from "./branchMeta";
import type { BoardColumns } from "./useBoardColumns";
import type { CanvasView } from "./useCanvasView";
import type { WorkflowDraft } from "./useWorkflowDraft";

interface CardSize {
  width: number;
  height: number;
}

type NodeSizes = Record<string, CardSize>;

/** The size a card has on screen, or a guess until it has been drawn once. */
function cardSize(node: NodeDef, measured: NodeSizes): CardSize {
  return measured[node.id] ?? { width: VERTICAL_NODE_WIDTH, height: estimateNodeHeight(node, true) };
}

export type NodeLayout = ReturnType<typeof useNodeLayout>;

/** The sizes that React Flow measured, or null when none of them changed. */
function collectSizeChanges(changes: Iterable<NodeChange<FlowNode>>, sizes: NodeSizes): NodeSizes | null {
  let nextSizes: NodeSizes | null = null;
  for (const change of changes) {
    if (change.type === "dimensions" && change.dimensions && change.dimensions.width > 0 && change.dimensions.height > 0) {
      const prev = sizes[change.id];
      const w = Math.round(change.dimensions.width);
      const h = Math.round(change.dimensions.height);
      if (!prev || Math.abs(prev.width - w) > 1 || Math.abs(prev.height - h) > 1) {
        if (!nextSizes) nextSizes = { ...sizes };
        nextSizes[change.id] = { width: w, height: h };
      }
    }
  }
  return nextSizes;
}

/** Which nodes and connections show, where they are, and what moving them does to the draft. */
export function useNodeLayout(
  { draft, updateDraft, busy }: WorkflowDraft,
  board: BoardColumns,
  { flow }: CanvasView,
  selectedId: string | null,
) {
  const { columns, colWidth, nodeGroupMap, isUngroupedCollapsed, isAutoVertical, setAutoVertical } = board;
  const [measuredSizes, setMeasuredSizes] = useState<NodeSizes>({});
  /** Sizes from while a card was not selected. A selected card is taller, and the others must not move for that. */
  const [restingSizes, setRestingSizes] = useState<NodeSizes>({});

  const visibleNodeList = useMemo(
    () => (isUngroupedCollapsed
      ? draft.nodes.filter((node) => !isUngroupedColumn(nodeGroupMap.get(node.id) ?? ""))
      : draft.nodes),
    [draft.nodes, isUngroupedCollapsed, nodeGroupMap],
  );
  const visibleNodeIds = useMemo(() => new Set(visibleNodeList.map((node) => node.id)), [visibleNodeList]);
  const visibleEdgeList = useMemo(
    () => draft.edges.filter((edge) => visibleNodeIds.has(edge.from) && visibleNodeIds.has(edge.to)),
    [draft.edges, visibleNodeIds],
  );

  const visualPositions = useMemo(() => {
    if (!isAutoVertical) return null;
    return computeVerticalColumnLayout(draft.nodes, draft.edges, columns, colWidth, (node) => cardSize(node, restingSizes).height);
  }, [isAutoVertical, draft.nodes, draft.edges, columns, colWidth, restingSizes]);

  const branchMetaByNode = useMemo(() => getBranchMeta(draft.edges), [draft.edges]);

  const edgeRoutes = useMemo(
    () => computeVerticalEdgeRoutes(
      visibleNodeList,
      visibleEdgeList,
      (node) => visualPositions?.get(node.id) ?? { x: node.position_x, y: node.position_y },
      (node) => cardSize(node, measuredSizes),
    ),
    [visibleNodeList, visibleEdgeList, visualPositions, measuredSizes],
  );

  function materializeVisualPositions(current: WorkflowDef): WorkflowDef {
    if (!visualPositions) return current;
    return {
      ...current,
      nodes: current.nodes.map((node) => {
        const pos = visualPositions.get(node.id);
        return pos ? { ...node, position_x: pos.x, position_y: pos.y } : node;
      }),
    }
  }

  function getNodeDisplayPosition(node: NodeDef) {
    return visualPositions?.get(node.id) ?? { x: node.position_x, y: node.position_y };
  }

  function getNodeSize(node: NodeDef) {
    return cardSize(node, measuredSizes);
  }

  const onNodesChange: OnNodesChange<FlowNode> = (changes) => {
    const nextSizes = collectSizeChanges(changes, measuredSizes);
    if (nextSizes) setMeasuredSizes(nextSizes);
    const nextResting = collectSizeChanges([...changes].filter((change) => !("id" in change) || change.id !== selectedId), restingSizes);
    if (nextResting) setRestingSizes(nextResting);

    if (busy) return;
    const positions = new Map(
      [...changes].flatMap((change) => (
        change.type === "position" && change.position ? [[change.id, change.position] as const] : []
      )),
    );
    if (!positions.size) return;
    setAutoVertical(false);
    updateDraft((current) => {
      const base = materializeVisualPositions(current);
      return {
        ...base,
        nodes: base.nodes.map((node) => {
          const position = positions.get(node.id);
          return position ? { ...node, position_x: position.x, position_y: position.y } : node;
        }),
      }
    }, false);
  }

  function handleNodeDragStop(_: unknown, draggedNode: FlowNode) {
    if (busy) return;
    const centerX = draggedNode.position.x + VERTICAL_NODE_WIDTH / 2;
    const colIdx = Math.max(0, Math.min(columns.length - 1, Math.floor(centerX / colWidth)));
    const targetColumn = columns[colIdx];
    const nextGroup = isUngroupedColumn(targetColumn) ? null : targetColumn;
    const current = draft.nodes.find((node) => node.id === draggedNode.id);
    if (!current || (current.board_group?.trim() || null) === nextGroup) return;
    updateDraft((prev) => ({
      ...prev,
      nodes: prev.nodes.map((node) => (
        node.id === draggedNode.id ? { ...node, board_group: nextGroup } : node
      )),
    }), false);
  }

  function autoLayout() {
    const positions = computeVerticalColumnLayout(draft.nodes, draft.edges, columns, colWidth, (node) => cardSize(node, restingSizes).height);
    updateDraft(
      (current) => ({
        ...current,
        nodes: current.nodes.map((node) => {
          const p = positions.get(node.id);
          return p ? { ...node, position_x: p.x, position_y: p.y } : node;
        }),
      }),
      false,
    );
    setAutoVertical(false);
    window.setTimeout(() => void flow.current?.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 220 }), 30);
  }

  return {
    visibleNodeList, visibleEdgeList, edgeRoutes, branchMetaByNode, getNodeDisplayPosition, getNodeSize,
    materializeVisualPositions, onNodesChange, handleNodeDragStop, autoLayout,
  };
}
