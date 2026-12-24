import type { NodeDef } from "../../types";
import { deriveBoardColumns, getColumnWidth, isUngroupedColumn, UNGROUPED_COLUMN } from "../boardColumns";
import { isUngroupedWork, type BoardColumns } from "./useBoardColumns";
import type { CanvasView } from "./useCanvasView";
import type { WorkflowDraft } from "./useWorkflowDraft";

export type ColumnActions = ReturnType<typeof getColumnActions>;

/** What the columns of the board can do. Each action works on the draft and columns of the current render. */
export function getColumnActions(
  { draft, updateDraft, dirty, setError }: WorkflowDraft,
  board: BoardColumns,
  { flow }: CanvasView,
) {
  const {
    allColumns, columns, hasNamedColumns, showUngrouped, effectiveCanvasWidth, availableCanvasWidth, nodeGroupMap, countsByColumn,
    setColumnOrder, setShowUngrouped, setUngroupedCollapsed, setColumnToRemove, setAutoVertical,
  } = board;

  function addColumn() {
    const namedCount = allColumns.filter((name) => !isUngroupedColumn(name)).length;
    let index = namedCount + 1;
    let candidate = `Stage ${index}`;
    while (allColumns.includes(candidate)) {
      index += 1;
      candidate = `Stage ${index}`;
    }
    setColumnOrder((prev) => [...deriveBoardColumns(draft.nodes, draft.edges, prev, showUngrouped), candidate]);
    if (namedCount === 0) {
      const hasUngroupedWork = draft.nodes.some(isUngroupedWork);
      if (!hasUngroupedWork) setUngroupedCollapsed(true);
    }
    setAutoVertical(true);
    if (columns.length >= 3) {
      window.setTimeout(() => {
        const nextWidth = getColumnWidth(Math.max(effectiveCanvasWidth - 44, 640), columns.length + 1);
        void flow.current?.setViewport({
          x: Math.min(0, availableCanvasWidth - (columns.length + 1) * nextWidth),
          y: 0,
          zoom: 1,
        }, { duration: 220 });
      }, 40);
    }
  }

  function renameColumn(oldName: string, nextName: string) {
    if (isUngroupedColumn(oldName)) return;
    if (isUngroupedColumn(nextName)) {
      setError(`"${UNGROUPED_COLUMN}" is reserved for ungrouped nodes.`);
      return;
    }
    if (columns.includes(nextName)) {
      setError(`A column named "${nextName}" already exists.`);
      return;
    }
    setColumnOrder(columns.map((name) => name === oldName ? nextName : name));
    const affected = draft.nodes.some((node) => node.board_group?.trim() === oldName);
    if (affected) {
      updateDraft((current) => ({
        ...current,
        nodes: current.nodes.map((node) => (
          node.board_group?.trim() === oldName ? { ...node, board_group: nextName } : node
        )),
      }), false);
    }
  }

  function performRemoveColumn(name: string) {
    if (isUngroupedColumn(name)) return;
    const assignedNodes = draft.nodes.filter((node) => nodeGroupMap.get(node.id) === name);
    const hasNodes = assignedNodes.length > 0;
    const explicitNodes = draft.nodes.some((node) => node.board_group?.trim() === name);

    setColumnOrder(columns.filter((column) => column !== name && !isUngroupedColumn(column)));
    if (hasNodes) {
      setShowUngrouped(true);
      setUngroupedCollapsed(false);
      setAutoVertical(true);
    }
    if (explicitNodes) {
      updateDraft((current) => ({
        ...current,
        nodes: current.nodes.map((node) => (
          node.board_group?.trim() === name ? { ...node, board_group: null } : node
        )),
      }), false);
    }
    setColumnToRemove(null);
  }

  function removeColumn(name: string) {
    if (isUngroupedColumn(name)) return;
    const count = countsByColumn.get(name) ?? 0;
    if (count > 0) {
      setColumnToRemove(name);
      return;
    }
    performRemoveColumn(name);
  }

  function expandUngrouped() {
    setUngroupedCollapsed(false);
    if (!dirty) setAutoVertical(true);
  }

  function collapseUngrouped() {
    setUngroupedCollapsed(true);
    if (!dirty) setAutoVertical(true);
  }

  /** Puts a node in a column that was just named in the inspector. */
  function moveNodeToNewColumn(nodeId: string, name: string) {
    const otherUngroupedWork = draft.nodes.some(
      (node) => node.id !== nodeId && isUngroupedWork(node),
    );
    setColumnOrder((prev) => {
      const existing = deriveBoardColumns(draft.nodes, draft.edges, prev, showUngrouped);
      return existing.includes(name) ? prev : [...existing, name];
    });
    if (!hasNamedColumns && !otherUngroupedWork) {
      setUngroupedCollapsed(true);
    }
    updateDraft((current) => ({
      ...current,
      nodes: current.nodes.map((node) => node.id === nodeId ? { ...node, board_group: name } : node),
    }));
    setAutoVertical(true);
  }

  function patchNode(nodeId: string, patch: Partial<NodeDef>) {
    updateDraft((current) => ({
      ...current,
      nodes: current.nodes.map((node) => node.id === nodeId ? { ...node, ...patch } : node),
    }));
    if ("board_group" in patch) {
      if (!patch.board_group) {
        setShowUngrouped(true);
        setUngroupedCollapsed(false);
      }
      setAutoVertical(true);
    }
  }

  return {
    addColumn, renameColumn, removeColumn, performRemoveColumn,
    expandUngrouped, collapseUngrouped, moveNodeToNewColumn, patchNode,
  };
}
