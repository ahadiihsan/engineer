import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Background, BackgroundVariant, ReactFlow } from "@xyflow/react";
import { RiArrowRightSLine } from "@remixicon/react";
import { Chip, type ChipColor } from "@/components/base/badges/chip";
import {
  computeVerticalColumnLayout,
  deriveBoardColumns,
  getColumnWidth,
  isUngroupedColumn,
  resolveNodeBoardGroup,
  UNGROUPED_COLUMN,
  VERTICAL_NODE_WIDTH,
} from "../designer/boardColumns";
import { edgeTypes, flowEdge, flowNode, nodeTypes, type FlowNode } from "../designer/CustomNodes";
import { computeVerticalEdgeRoutes, estimateNodeHeight } from "../designer/edgeRouting";
import { BoardColumnsLayer, CanvasDock } from "../designer/WorkflowEditor";
import { readable } from "../fields";
import type { NodeExecution, NodeExecStatus, RunDetailDto } from "../types";

const statusColors: Record<NodeExecStatus, ChipColor> = {
  pending: "gray",
  ready: "cyan",
  blocked: "rose",
  running: "blue",
  waiting_human: "yellow",
  awaiting_approval: "purple",
  completed: "lime",
  failed: "rose",
  skipped: "neutral",
  superseded: "orange",
  cancelled: "soft",
};

export function NodeStatus({ execution }: { execution?: NodeExecution }) {
  const status = execution?.status ?? "pending";
  return <Chip variant="caption" color={statusColors[status]}>{readable(status)}</Chip>;
}

/**
 * Runtime graph canvas built directly on the exact same components as
 * `WorkflowEditor` (`BoardColumnsLayer`, `CanvasDock`, `nodeTypes`, `edgeTypes`,
 * vertical column layout, and orthogonal edge routing) in read-only mode with
 * live execution status badges.
 */
export function RunGraphCanvas({
  run,
  selectedId,
  executions,
  onSelect,
}: {
  run: RunDetailDto;
  selectedId: string | null;
  executions: ReadonlyMap<string, NodeExecution>;
  onSelect: (nodeId: string) => void;
}) {
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [canvasWidth, setCanvasWidth] = useState<number | null>(null);
  const [ungroupedCollapsed, setUngroupedCollapsed] = useState(true);

  useLayoutEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const measure = () => {
      if (el.clientWidth > 0) setCanvasWidth(el.clientWidth);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const allColumns = useMemo(
    () => deriveBoardColumns(run.workflow.nodes, run.workflow.edges),
    [run.workflow.nodes, run.workflow.edges],
  );
  const hasNamedColumns = allColumns.some((name) => !isUngroupedColumn(name));
  const canCollapseUngrouped = hasNamedColumns;
  const isUngroupedCollapsed = canCollapseUngrouped && ungroupedCollapsed;
  const columns = useMemo(
    () => (isUngroupedCollapsed ? allColumns.filter((name) => !isUngroupedColumn(name)) : allColumns),
    [allColumns, isUngroupedCollapsed],
  );

  const effectiveCanvasWidth = canvasWidth ?? 1100;
  const colWidth = getColumnWidth(Math.max(effectiveCanvasWidth, 640), Math.max(columns.length, 1));
  const totalBoardWidth = Math.max(columns.length * colWidth, 1);
  const availableCanvasWidth = Math.max(effectiveCanvasWidth, 1);
  const minZoomByColumns = Math.min(1, availableCanvasWidth / totalBoardWidth);
  const maxZoomByColumn = Math.max(1, availableCanvasWidth / Math.max(colWidth, 1));

  const nodeGroupMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const node of run.workflow.nodes) {
      map.set(node.id, resolveNodeBoardGroup(node, run.workflow.nodes, run.workflow.edges, allColumns));
    }
    return map;
  }, [run.workflow.nodes, run.workflow.edges, allColumns]);

  const countsByColumn = useMemo(() => {
    const counts = new Map<string, number>();
    for (const column of allColumns) counts.set(column, 0);
    for (const group of nodeGroupMap.values()) {
      counts.set(group, (counts.get(group) ?? 0) + 1);
    }
    return counts;
  }, [allColumns, nodeGroupMap]);
  const ungroupedCount = countsByColumn.get(UNGROUPED_COLUMN) ?? 0;

  const visibleNodeList = useMemo(
    () => (isUngroupedCollapsed
      ? run.workflow.nodes.filter((node) => !isUngroupedColumn(nodeGroupMap.get(node.id) ?? ""))
      : run.workflow.nodes),
    [run.workflow.nodes, isUngroupedCollapsed, nodeGroupMap],
  );
  const visibleNodeIds = useMemo(() => new Set(visibleNodeList.map((node) => node.id)), [visibleNodeList]);
  const visibleEdgeList = useMemo(
    () => run.workflow.edges.filter((edge) => visibleNodeIds.has(edge.from) && visibleNodeIds.has(edge.to)),
    [run.workflow.edges, visibleNodeIds],
  );

  const visualPositions = useMemo(
    () => computeVerticalColumnLayout(run.workflow.nodes, run.workflow.edges, columns, colWidth),
    [run.workflow.nodes, run.workflow.edges, columns, colWidth],
  );

  const branchMetaByNode = useMemo(() => {
    const map = new Map<string, { outgoingForward: number; hasDefault: boolean; incomingForward: number }>();
    const ensure = (id: string) => {
      let entry = map.get(id);
      if (!entry) {
        entry = { outgoingForward: 0, hasDefault: false, incomingForward: 0 };
        map.set(id, entry);
      }
      return entry;
    };
    for (const edge of run.workflow.edges) {
      if (edge.kind !== "forward") continue;
      const from = ensure(edge.from);
      from.outgoingForward += 1;
      if (edge.is_default) from.hasDefault = true;
      ensure(edge.to).incomingForward += 1;
    }
    return map;
  }, [run.workflow.edges]);

  const edgeRoutes = useMemo(
    () => computeVerticalEdgeRoutes(
      visibleNodeList,
      visibleEdgeList,
      (node) => visualPositions.get(node.id) ?? { x: node.position_x, y: node.position_y },
      (node) => ({ width: VERTICAL_NODE_WIDTH, height: estimateNodeHeight(node, true) + 28 }),
    ),
    [visibleNodeList, visibleEdgeList, visualPositions],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background-secondary-default">
      <div
        aria-label="Connection legend"
        className="flex shrink-0 flex-wrap items-center gap-4 border-b border-separator-border bg-background-primary-default px-4 py-2 text-caption-1-regular text-text-secondary"
      >
        <span className="flex items-center gap-2">
          <span aria-hidden className="w-5 border-t-2 border-status-blue-text" />
          Activated
        </span>
        <span className="flex items-center gap-2">
          <span aria-hidden className="w-5 border-t-2 border-dashed border-foreground-icon-tertiary" />
          Not taken
        </span>
        <span className="flex items-center gap-2">
          <span aria-hidden className="w-5 border-t-2 border-dashed border-accent-500" />
          Revision
        </span>
      </div>

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {isUngroupedCollapsed && (
          <button
            type="button"
            onClick={() => setUngroupedCollapsed(false)}
            title={`Show ${UNGROUPED_COLUMN} column (${ungroupedCount})`}
            aria-label={`Expand ${UNGROUPED_COLUMN} column (${ungroupedCount})`}
            className="flex w-9 shrink-0 cursor-pointer flex-col items-center gap-2 border-e border-separator-border bg-background-primary-default py-3 text-foreground-icon-secondary transition-colors duration-150 hover:bg-background-secondary-hover hover:text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
          >
            <RiArrowRightSLine aria-hidden className="size-4" />
            <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-background-secondary-default px-1 text-caption-2-semibold text-text-secondary tabular-nums">
              {ungroupedCount}
            </span>
            <span
              className="select-none text-caption-1-semibold tracking-wide text-text-tertiary"
              style={{ writingMode: "vertical-rl", transform: "rotate(180deg)" }}
            >
              {UNGROUPED_COLUMN}
            </span>
          </button>
        )}

        <div ref={canvasRef} className="relative min-w-0 flex-1">
          {canvasWidth !== null && (
            <ReactFlow<FlowNode>
              className="!bg-background-secondary-default [&_.react-flow__attribution]:!bg-transparent [&_.react-flow__attribution]:!text-text-tertiary [&_.react-flow__attribution]:!opacity-55 [&_.react-flow__attribution_a]:!text-text-tertiary"
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              defaultViewport={{ x: 0, y: 0, zoom: Math.min(1, Math.max(minZoomByColumns, 0.85)) }}
              minZoom={minZoomByColumns}
              maxZoom={maxZoomByColumn}
              translateExtent={[[0, -160], [totalBoardWidth, 4000]]}
              nodes={visibleNodeList.map((node) => {
                const pos = visualPositions.get(node.id) ?? { x: node.position_x, y: node.position_y };
                const execution = executions.get(node.id);
                return {
                  ...flowNode(
                    { ...node, position_x: pos.x, position_y: pos.y },
                    {
                      compact: true,
                      orientation: "vertical",
                      branchMeta: branchMetaByNode.get(node.id),
                      status: (
                        <div className="flex flex-wrap items-center gap-1 pt-0.5">
                          <NodeStatus execution={execution} />
                          {execution && (
                            <Chip variant="caption" color="soft">
                              A{execution.attempt} · E{execution.epoch}
                            </Chip>
                          )}
                        </div>
                      ),
                    },
                  ),
                  selected: selectedId === node.id,
                };
              })}
              edges={visibleEdgeList.map((edge) => flowEdge(
                edge,
                run.edge_states[edge.id],
                false,
                false,
                edgeRoutes.get(edge.id),
              ))}
              onNodeClick={(_, node) => onSelect(node.id)}
              nodesDraggable={false}
              nodesConnectable={false}
              edgesReconnectable={false}
              edgesFocusable={false}
              deleteKeyCode={null}
            >
              <Background
                variant={BackgroundVariant.Dots}
                gap={20}
                size={1.25}
                bgColor="var(--color-background-secondary-default)"
                color="var(--color-separator-border-strong)"
              />

              <BoardColumnsLayer
                readOnly
                columns={columns}
                colWidth={colWidth}
                countsByColumn={countsByColumn}
                totalNodes={run.workflow.nodes.length}
                busy={false}
                hasStart
                paletteTarget={null}
                onCollapseUngrouped={canCollapseUngrouped ? () => setUngroupedCollapsed(true) : undefined}
              />

              <CanvasDock
                readOnly
                busy={false}
                hasNodes={visibleNodeList.length > 0}
                canvasRef={canvasRef}
                columnsCount={columns.length}
                colWidth={colWidth}
                minZoom={minZoomByColumns}
                maxZoom={maxZoomByColumn}
                inspectorOpen={false}
              />
            </ReactFlow>
          )}
        </div>
      </div>
    </div>
  );
}
