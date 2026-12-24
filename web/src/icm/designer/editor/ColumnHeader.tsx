import {
  RiAddLine,
  RiArrowLeftSLine,
  RiDeleteBinLine,
  RiEditLine,
  RiEyeOffLine,
} from "@remixicon/react";
import { Tag } from "@/ds/Tag";
import { cx } from "@/ds/cx";
import { isUngroupedColumn, UNGROUPED_COLUMN } from "../boardColumns";

export interface ColumnRename {
  value: string;
  onChange: (value: string) => void;
  onStart: () => void;
  onCommit: () => void;
  onCancel: () => void;
}

/** The name of a column, which turns into a field while it is renamed, and its number of nodes. */
export function ColumnTitle({ column, count, scaledWidth, busy, readOnly, isEditing, rename }: {
  column: string;
  count: number;
  scaledWidth: number;
  busy: boolean;
  readOnly: boolean;
  isEditing: boolean;
  rename: ColumnRename;
}) {
  const ungrouped = isUngroupedColumn(column);
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1.5">
      {ungrouped ? (
        <div
          title="Default ungrouped column. Nodes here are marked not visible on the board and this column cannot be deleted."
          className="inline-flex min-w-0 items-center gap-1.5 px-1"
        >
          <RiEyeOffLine aria-hidden className="size-3.5 shrink-0 text-ink-soft" />
          <span className="truncate text-compact font-semibold text-ink-soft">{column}</span>
          {scaledWidth >= 220 && (
            <Tag tone="outline" className="rounded-full px-2 py-0.5">
              Not visible
            </Tag>
          )}
        </div>
      ) : isEditing ? (
        <input
          autoFocus
          aria-label={`Rename column ${column}`}
          value={rename.value}
          onChange={(event) => rename.onChange(event.target.value)}
          onBlur={rename.onCommit}
          onKeyDown={(event) => {
            if (event.key === "Enter") rename.onCommit();
            if (event.key === "Escape") rename.onCancel();
          }}
          className="h-7 w-full min-w-0 rounded-md border border-ink/50 bg-surface px-2 text-compact font-semibold text-ink outline-none focus:ring-2 focus:ring-ink"
        />
      ) : readOnly ? (
        <span
          title={column}
          className="truncate px-1 py-1 text-compact font-semibold text-ink"
        >
          {column}
        </span>
      ) : (
        <button
          type="button"
          disabled={busy}
          title={column}
          onClick={rename.onStart}
          className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1 py-1 text-start transition-colors duration-150 hover:bg-ground outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:cursor-not-allowed"
        >
          <span className="truncate text-compact font-semibold text-ink">{column}</span>
          {scaledWidth >= 190 && (
            <RiEditLine
              aria-hidden
              className="size-3 shrink-0 text-ink-soft opacity-0 transition-opacity duration-150 group-hover/col:opacity-100"
            />
          )}
        </button>
      )}
      {scaledWidth >= 160 && (
        <span className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-ground px-1.5 text-micro font-semibold text-ink-soft tabular-nums">
          {count}
        </span>
      )}
    </div>
  );
}

/** The buttons at the end of a column header. An action that is missing has no button. */
export function ColumnActionButtons({ column, count, busy, isPaletteHere, onOpenPalette, onCollapse, onRemove }: {
  column: string;
  count: number;
  busy: boolean;
  isPaletteHere: boolean;
  onOpenPalette?: (column: string, anchorEl?: HTMLElement) => void;
  onCollapse?: () => void;
  onRemove?: (name: string) => void;
}) {
  return (
    <div className="flex shrink-0 items-center gap-1">
      {onOpenPalette && (
        <button
          type="button"
          data-palette-trigger="true"
          disabled={busy}
          title={`Add node to ${column}`}
          aria-label={`Add node to ${column}`}
          onClick={(event) => onOpenPalette(column, event.currentTarget)}
          className={cx(
            "inline-flex size-7 cursor-pointer items-center justify-center rounded-md transition-colors duration-150",
            "outline-none focus-visible:ring-2 focus-visible:ring-ink",
            "disabled:cursor-not-allowed disabled:opacity-50",
            isPaletteHere
              ? "bg-ink text-surface"
              : "text-ink-soft hover:bg-ground hover:text-ink",
          )}
        >
          <RiAddLine aria-hidden className="size-4" />
        </button>
      )}
      {onCollapse && (
        <button
          type="button"
          title="Collapse No group"
          aria-label="Collapse No group"
          onClick={onCollapse}
          className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-ink-soft transition-colors duration-150 hover:bg-ground hover:text-ink outline-none focus-visible:ring-2 focus-visible:ring-ink"
        >
          <RiArrowLeftSLine aria-hidden className="size-4" />
        </button>
      )}
      {onRemove && (
        <button
          type="button"
          disabled={busy}
          title={count > 0 ? `Remove column ${column} (moves ${count} ${count === 1 ? "node" : "nodes"} to ${UNGROUPED_COLUMN})` : `Remove column ${column}`}
          aria-label={`Remove column ${column}`}
          onClick={() => onRemove(column)}
          className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-ink-soft transition-colors duration-150 hover:bg-fail/8 hover:text-fail outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:cursor-not-allowed disabled:opacity-50"
        >
          <RiDeleteBinLine aria-hidden className="size-3.5" />
        </button>
      )}
    </div>
  );
}
