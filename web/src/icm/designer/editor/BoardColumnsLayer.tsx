import { useState } from "react";
import { useViewport } from "@xyflow/react";
import { RiAddLine, RiPlayCircleLine } from "@remixicon/react";
import { Button } from "@/ds/Button";
import { cx } from "@/ds/cx";
import { BOARD_COLUMN_HEADER_HEIGHT, isUngroupedColumn, VERTICAL_TOP_PADDING } from "../boardColumns";
import { ColumnActionButtons, ColumnTitle } from "./ColumnHeader";
import type { PaletteTarget } from "./paletteTarget";

function EmptyWorkflowCard({ column, isDisabled, onAddStartNode }: {
  column: string;
  isDisabled: boolean;
  onAddStartNode: (column: string) => void;
}) {
  return (
    <div className="flex w-64 flex-col items-center gap-3 rounded-panel border border-dashed border-ink/35 bg-surface/95 px-5 py-5 text-center shadow-rest">
      <div className="grid size-10 place-items-center rounded-card bg-ink/6 text-ink">
        <RiPlayCircleLine aria-hidden className="size-5" />
      </div>
      <div className="flex flex-col gap-0.5">
        <p className="text-label font-semibold text-ink">Start in {column}</p>
        <p className="text-caption font-normal text-ink-soft">
          Add a Start node, then branch vertically or add more columns.
        </p>
      </div>
      <Button
        variant="primary"
        size="small"
        icon={RiAddLine}
        isDisabled={isDisabled}
        onPress={() => onAddStartNode(column)}
      >
        Add Start node
      </Button>
    </div>
  );
}

export function BoardColumnsLayer({
  columns,
  colWidth,
  countsByColumn,
  totalNodes,
  busy,
  hasStart,
  paletteTarget,
  readOnly = false,
  onRenameColumn,
  onRemoveColumn,
  onOpenColumnPalette,
  onAddStartNode,
  onCollapseUngrouped,
}: {
  columns: string[];
  colWidth: number;
  countsByColumn: Map<string, number>;
  totalNodes: number;
  busy: boolean;
  hasStart: boolean;
  paletteTarget: PaletteTarget | null;
  readOnly?: boolean;
  onRenameColumn?: (oldName: string, nextName: string) => void;
  onRemoveColumn?: (name: string) => void;
  onOpenColumnPalette?: (column: string, anchorEl?: HTMLElement) => void;
  onAddStartNode?: (column: string) => void;
  onCollapseUngrouped?: () => void;
}) {
  const { x, y, zoom } = useViewport();
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editingValue, setEditingValue] = useState("");
  const scaledWidth = colWidth * zoom;

  function startRename(index: number, current: string) {
    if (busy || readOnly || !onRenameColumn) return;
    setEditingIndex(index);
    setEditingValue(current);
  }

  function commitRename(current: string) {
    const trimmed = editingValue.trim();
    setEditingIndex(null);
    if (!trimmed || trimmed === current) return;
    onRenameColumn?.(current, trimmed);
  }

  return (
    <>
      {/* Background swimlanes synced horizontally with viewport */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 overflow-hidden"
        style={{ zIndex: 0 }}
      >
        <div
          className="absolute inset-y-0 left-0 flex"
          style={{ transform: `translateX(${x}px)` }}
        >
          {columns.map((column, index) => (
            <div
              key={`${column}-${index}`}
              className={cx(
                "h-full shrink-0 border-e border-line",
                index === 0 && "border-s",
                index % 2 === 1 ? "bg-surface/35" : "bg-transparent",
              )}
              style={{ width: `${scaledWidth}px` }}
            />
          ))}
        </div>
      </div>

      {/* Empty-workflow Start card synced to x, y, and zoom */}
      {!readOnly && totalNodes === 0 && columns.length > 0 && onAddStartNode && (
        <div
          className="pointer-events-none absolute inset-0 overflow-hidden"
          style={{ zIndex: 5 }}
        >
          <div
            className="pointer-events-auto absolute -translate-x-1/2"
            style={{
              left: `${x + (colWidth / 2) * zoom}px`,
              top: `${y + (BOARD_COLUMN_HEADER_HEIGHT + VERTICAL_TOP_PADDING + 24) * zoom}px`,
            }}
          >
            <EmptyWorkflowCard column={columns[0]} isDisabled={busy || hasStart} onAddStartNode={onAddStartNode} />
          </div>
        </div>
      )}

      {/* Sticky top column header bar */}
      <div
        className="pointer-events-auto absolute inset-x-0 top-0 flex border-b border-line bg-surface"
        style={{ height: `${BOARD_COLUMN_HEADER_HEIGHT}px`, zIndex: 5 }}
      >
        <div className="relative min-w-0 flex-1 overflow-hidden">
          <div
            className="flex h-full items-center"
            style={{ transform: `translateX(${x}px)` }}
          >
            {columns.map((column, index) => {
              const count = countsByColumn.get(column) ?? 0;
              const ungrouped = isUngroupedColumn(column);
              const isEditing = !readOnly && editingIndex === index;
              const isPaletteHere = paletteTarget?.kind === "column" && paletteTarget.column === column;
              return (
                <div
                  key={`header-${column}-${index}`}
                  className={cx(
                    "group/col flex h-full shrink-0 items-center justify-between gap-1.5 border-e border-line",
                    scaledWidth < 190 ? "px-1.5" : "px-3",
                    index === 0 && "border-s",
                    ungrouped && "bg-ground/60",
                  )}
                  style={{ width: `${scaledWidth}px` }}
                >
                  <ColumnTitle
                    column={column}
                    count={count}
                    scaledWidth={scaledWidth}
                    busy={busy}
                    readOnly={readOnly}
                    isEditing={isEditing}
                    rename={{
                      value: editingValue,
                      onChange: setEditingValue,
                      onStart: () => startRename(index, column),
                      onCommit: () => commitRename(column),
                      onCancel: () => setEditingIndex(null),
                    }}
                  />

                  <ColumnActionButtons
                    column={column}
                    count={count}
                    busy={busy}
                    isPaletteHere={isPaletteHere}
                    onOpenPalette={readOnly ? undefined : onOpenColumnPalette}
                    onCollapse={ungrouped ? onCollapseUngrouped : undefined}
                    onRemove={readOnly || ungrouped ? undefined : onRemoveColumn}
                  />
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </>
  );
}
