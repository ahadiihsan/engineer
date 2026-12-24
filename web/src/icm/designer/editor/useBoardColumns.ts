import { useMemo, useState } from "react";
import type { NodeDef, WorkflowDef } from "../../types";
import {
  deriveBoardColumns,
  getColumnWidth,
  isUngroupedColumn,
  looksHorizontal,
  resolveNodeBoardGroup,
  UNGROUPED_COLUMN,
} from "../boardColumns";

export type BoardColumns = ReturnType<typeof useBoardColumns>;

/** A step that shows on the board but has no column. */
export function isUngroupedWork(node: NodeDef): boolean {
  return (node.kind.type === "task" || node.kind.type === "approval") && !node.board_group?.trim();
}

/** The columns behind the canvas: which there are, how wide they are and which node is in which. */
export function useBoardColumns(draft: WorkflowDef, canvasWidth: number | null) {
  const [columnOrder, setColumnOrder] = useState<string[]>(() => (
    deriveBoardColumns(draft.nodes, draft.edges)
  ));
  const [showUngrouped, setShowUngrouped] = useState(false);
  const [ungroupedCollapsed, setUngroupedCollapsed] = useState(() => {
    const initialCols = deriveBoardColumns(draft.nodes, draft.edges);
    const hasNamed = initialCols.some((name) => !isUngroupedColumn(name));
    const hasUngroupedWork = draft.nodes.some(isUngroupedWork);
    return hasNamed && !hasUngroupedWork;
  });
  const [columnToRemove, setColumnToRemove] = useState<string | null>(null);
  /** Places the nodes by column, instead of where they were saved. */
  const [isAutoVertical, setAutoVertical] = useState(() => looksHorizontal(draft.nodes));

  const allColumns = useMemo(
    () => deriveBoardColumns(draft.nodes, draft.edges, columnOrder, showUngrouped),
    [draft.nodes, draft.edges, columnOrder, showUngrouped],
  );
  const hasNamedColumns = allColumns.some((name) => !isUngroupedColumn(name));
  const canCollapseUngrouped = hasNamedColumns;
  const isUngroupedCollapsed = canCollapseUngrouped && ungroupedCollapsed;
  const columns = useMemo(
    () => (isUngroupedCollapsed ? allColumns.filter((name) => !isUngroupedColumn(name)) : allColumns),
    [allColumns, isUngroupedCollapsed],
  );
  const effectiveCanvasWidth = canvasWidth ?? 1200;
  const colWidth = getColumnWidth(Math.max(effectiveCanvasWidth, 640), columns.length);
  const totalBoardWidth = Math.max(columns.length * colWidth, 1);
  const availableCanvasWidth = Math.max(effectiveCanvasWidth, 1);
  const minZoomByColumns = Math.min(1, availableCanvasWidth / totalBoardWidth);
  const maxZoomByColumn = Math.max(1, availableCanvasWidth / Math.max(colWidth, 1));
  const maxBoardPanX = totalBoardWidth;

  const nodeGroupMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const node of draft.nodes) {
      map.set(node.id, resolveNodeBoardGroup(node, draft.nodes, draft.edges, allColumns));
    }
    return map;
  }, [draft.nodes, draft.edges, allColumns]);

  const countsByColumn = useMemo(() => {
    const counts = new Map<string, number>();
    for (const column of allColumns) counts.set(column, 0);
    for (const group of nodeGroupMap.values()) {
      counts.set(group, (counts.get(group) ?? 0) + 1);
    }
    return counts;
  }, [allColumns, nodeGroupMap]);
  const ungroupedCount = countsByColumn.get(UNGROUPED_COLUMN) ?? 0;

  return {
    setColumnOrder, showUngrouped, setShowUngrouped, setUngroupedCollapsed,
    columnToRemove, setColumnToRemove, isAutoVertical, setAutoVertical,
    allColumns, hasNamedColumns, canCollapseUngrouped, isUngroupedCollapsed, columns,
    effectiveCanvasWidth, availableCanvasWidth, colWidth, minZoomByColumns, maxZoomByColumn, maxBoardPanX,
    nodeGroupMap, countsByColumn, ungroupedCount,
  };
}
