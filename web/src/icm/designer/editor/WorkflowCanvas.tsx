import {
  Background,
  BackgroundVariant,
  ConnectionLineType,
  MiniMap,
  ReactFlow,
} from "@xyflow/react";
import { useScrollFade } from "@/ds/ScrollFade";
import type { NodeDef, NodeKind } from "../../types";
import { DEFAULT_COLUMN_NAME } from "../boardColumns";
import { edgeTypes, flowEdge, flowNode, nodeTypes, type FlowNode } from "../CustomNodes";
import { BoardColumnsLayer } from "./BoardColumnsLayer";
import { CanvasDock } from "./CanvasDock";
import type { ColumnActions } from "./columnActions";
import { IssuesPanel } from "./IssuesPanel";
import { getCanvasRelativeAnchor, type PaletteTarget } from "./paletteTarget";
import type { BoardColumns } from "./useBoardColumns";
import type { CanvasView } from "./useCanvasView";
import type { EditorSelection } from "./useEditorSelection";
import type { NodeLayout } from "./useNodeLayout";
import type { WorkflowDraft } from "./useWorkflowDraft";

/** The drawn workflow on its columns, with the dock, the issues and the map on top. */
export function WorkflowCanvas({ workflow, board, columnActions, layout, selection, view, onAddNode }: {
  workflow: WorkflowDraft;
  board: BoardColumns;
  columnActions: ColumnActions;
  layout: NodeLayout;
  selection: EditorSelection;
  view: CanvasView;
  onAddNode: (type: NodeKind["type"], target: PaletteTarget) => void;
}) {
  const { draft, issues, busy, hasStart } = workflow;
  const { columns, colWidth, nodeGroupMap, minZoomByColumns, maxZoomByColumn } = board;
  const { nodeId, setNodeId, edgeEdit, setEdgeEdit, paletteTarget, setPaletteTarget } = selection;
  const { canvas, flow } = view;
  const issueFade = useScrollFade();
  const hasSelectedNode = draft.nodes.some(({ id }) => id === nodeId);

  function focusNode(id: string) {
    setNodeId(id);
    const node = flow.current?.getNode(id);
    if (node) void flow.current?.fitView({ nodes: [node], minZoom: 0.75, maxZoom: 1.05, duration: 180 });
  }

  function toFlowNode(node: NodeDef): FlowNode {
    const pos = layout.getNodeDisplayPosition(node);
    const group = nodeGroupMap.get(node.id) ?? columns[0] ?? DEFAULT_COLUMN_NAME;
    return {
      ...flowNode(
        { ...node, position_x: pos.x, position_y: pos.y },
        {
          compact: true,
          orientation: "vertical",
          invalid: issues.some((issue) => issue.severity === "error" && issue.node_id === node.id),
          branchMeta: layout.branchMetaByNode.get(node.id),
          quickAddOpen: paletteTarget?.kind === "afterNode" && paletteTarget.nodeId === node.id,
          onQuickAdd: (sourceNodeId, anchorEl) => {
            const anchor = getCanvasRelativeAnchor(anchorEl, canvas.current);
            setPaletteTarget((prev) => (
              prev?.kind === "afterNode" && prev.nodeId === sourceNodeId
                ? null
                : { kind: "afterNode", nodeId: sourceNodeId, column: group, anchor }
            ));
          },
        },
      ),
      selected: node.id === nodeId,
    }
  }

  return (
    <ReactFlow<FlowNode>
      className="!bg-ground [&_.react-flow__attribution]:!bg-transparent [&_.react-flow__attribution]:!text-ink-soft [&_.react-flow__attribution]:!opacity-55 [&_.react-flow__attribution_a]:!text-ink-soft"
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      connectionLineType={ConnectionLineType.SmoothStep}
      defaultViewport={{ x: 0, y: 0, zoom: 1 }}
      minZoom={minZoomByColumns}
      maxZoom={maxZoomByColumn}
      translateExtent={[[0, -160], [board.maxBoardPanX, 4000]]}
      onInit={(instance) => { flow.current = instance; }}
      nodes={layout.visibleNodeList.map(toFlowNode)}
      edges={layout.visibleEdgeList.map((edge) => flowEdge(
        edge,
        undefined,
        edgeEdit?.id === edge.id,
        issues.some((issue) => issue.severity === "error" && issue.edge_id === edge.id),
        layout.edgeRoutes.get(edge.id),
        (selected) => { if (!busy) setEdgeEdit(selected); },
      ))}
      onNodesChange={layout.onNodesChange}
      onNodeDragStop={layout.handleNodeDragStop}
      onNodeClick={(_, node) => {
        setNodeId(node.id);
        setPaletteTarget(null);
      }}
      onNodeDoubleClick={(_, node) => focusNode(node.id)}
      onPaneClick={() => {
        setNodeId(null);
        setPaletteTarget(null);
      }}
      onEdgeClick={(_, edge) => {
        if (!busy) setEdgeEdit(draft.edges.find(({ id }) => id === edge.id) ?? null);
      }}
      onConnect={({ source, target }) => {
        if (!busy && source && target && source !== target) {
          setEdgeEdit({ id: `edge-${crypto.randomUUID().slice(0, 8)}`, from: source, to: target, kind: "forward", priority: 0, is_default: false });
        }
      }}
      nodesDraggable={!busy}
      nodesConnectable={!busy}
      edgesReconnectable={false}
      deleteKeyCode={null}
      connectionLineStyle={{ stroke: "var(--color-ink-soft)", strokeWidth: 1.5 }}
    >
      <Background
        variant={BackgroundVariant.Dots}
        gap={20}
        size={1.25}
        bgColor="var(--color-ground)"
        color="var(--color-line-strong)"
      />

      <BoardColumnsLayer
        columns={columns}
        colWidth={colWidth}
        countsByColumn={board.countsByColumn}
        totalNodes={draft.nodes.length}
        busy={busy}
        hasStart={hasStart}
        paletteTarget={paletteTarget}
        onRenameColumn={columnActions.renameColumn}
        onRemoveColumn={columnActions.removeColumn}
        onOpenColumnPalette={(column, anchorEl) => {
          const anchor = getCanvasRelativeAnchor(anchorEl, canvas.current);
          setPaletteTarget((prev) => (
            prev?.kind === "column" && prev.column === column ? null : { kind: "column", column, anchor }
          ));
        }}
        onAddStartNode={(column) => onAddNode("start", { kind: "column", column })}
        onCollapseUngrouped={board.canCollapseUngrouped ? columnActions.collapseUngrouped : undefined}
      />

      <CanvasDock
        busy={busy}
        hasNodes={draft.nodes.length > 0}
        canvasRef={canvas}
        columnsCount={columns.length}
        colWidth={colWidth}
        minZoom={minZoomByColumns}
        maxZoom={maxZoomByColumn}
        inspectorOpen={hasSelectedNode}
        onAutoLayout={layout.autoLayout}
        onAddColumn={columnActions.addColumn}
      />

      <IssuesPanel workflow={workflow} fade={issueFade} onEditEdge={setEdgeEdit} onFocusNode={focusNode} />

      {!hasSelectedNode && draft.nodes.length > 5 && (
        <MiniMap
          pannable
          zoomable
          bgColor="var(--color-surface)"
          nodeColor="var(--color-line-strong)"
          nodeStrokeColor="var(--color-ink-soft)"
          nodeBorderRadius={4}
          maskColor="color-mix(in srgb, var(--color-ground) 55%, transparent)"
          maskStrokeColor="var(--color-ink-soft)"
          maskStrokeWidth={1.25}
          style={{ width: 148, height: 92 }}
          className="!overflow-hidden !rounded-card !border !border-line !shadow-rest"
        />
      )}
    </ReactFlow>
  );
}
