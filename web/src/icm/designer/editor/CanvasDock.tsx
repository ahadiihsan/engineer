import { Panel, useReactFlow, useViewport } from "@xyflow/react";
import {
  RiAddLine,
  RiFocus3Line,
  RiLayoutColumnLine,
  RiLayoutLine,
  RiSubtractLine,
} from "@remixicon/react";
import { cx } from "@/ds/cx";
import { BOARD_COLUMN_HEADER_HEIGHT } from "../boardColumns";

export function CanvasDock({
  busy,
  hasNodes,
  onAutoLayout,
  onAddColumn,
  canvasRef,
  columnsCount,
  colWidth,
  minZoom,
  maxZoom,
  inspectorOpen,
  readOnly = false,
}: {
  busy: boolean;
  hasNodes: boolean;
  onAutoLayout?: () => void;
  onAddColumn?: () => void;
  canvasRef: { current: HTMLDivElement | null };
  columnsCount: number;
  colWidth: number;
  minZoom: number;
  maxZoom: number;
  inspectorOpen: boolean;
  readOnly?: boolean;
}) {
  const { zoomIn, zoomOut, getNodes, setViewport } = useReactFlow();
  const { zoom } = useViewport();
  const percent = `${Math.round(zoom * 100)}%`;

  function handleFit() {
    const el = canvasRef.current;
    if (!el) return;
    const width = el.clientWidth;
    const height = el.clientHeight;
    const topInset = BOARD_COLUMN_HEADER_HEIGHT + 24;
    const bottomInset = 92;
    const availableW = Math.max(width - 44, 200);
    const availableH = Math.max(height - topInset - bottomInset, 200);

    const nodes = getNodes();
    if (nodes.length === 0) {
      void setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 200 });
      return;
    }

    const totalBoardW = Math.max(columnsCount * colWidth, 1);
    let minY = Infinity;
    let maxY = -Infinity;
    for (const node of nodes) {
      const nh = node.measured?.height ?? 72;
      minY = Math.min(minY, node.position.y);
      maxY = Math.max(maxY, node.position.y + nh);
    }

    const contentH = Math.max(maxY - minY, 1);
    const fitH = availableH / contentH;
    const fitW = availableW / totalBoardW;
    // Never zoom out past the last column edge (minZoom).
    const nextZoom = Math.min(1, Math.max(minZoom, Math.min(fitW, fitH)));
    const nextY = topInset - minY * nextZoom;
    void setViewport({ x: 0, y: nextY, zoom: nextZoom }, { duration: 220 });
  }

  return (
    <Panel position={inspectorOpen ? "bottom-left" : "bottom-center"} className={cx("mb-4", inspectorOpen && "ms-4")}>
      <div className="relative flex items-center gap-1 rounded-panel border border-line bg-surface p-1.5 shadow-rest">
        {!readOnly && onAddColumn && (
          <button
            type="button"
            disabled={busy}
            title="Add a new board column"
            aria-label="Add board column"
            onClick={onAddColumn}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-control border border-line-strong bg-surface px-2.5 text-compact whitespace-nowrap text-ink transition-colors duration-150 hover:border-ink/35 hover:bg-ground outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RiLayoutColumnLine aria-hidden className="size-4 text-ink-soft" />
            Add column
          </button>
        )}

        {!readOnly && hasNodes && onAutoLayout && (
          <>
            <span aria-hidden className="mx-0.5 h-5 w-px bg-line" />
            <button
              type="button"
              disabled={busy}
              onClick={onAutoLayout}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-control border border-line-strong bg-surface px-2.5 text-compact whitespace-nowrap text-ink transition-colors duration-150 hover:border-ink/35 hover:bg-ground outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RiLayoutLine aria-hidden className="size-4 text-ink-soft" />
              Auto-layout
            </button>
            <span aria-hidden className="mx-0.5 h-5 w-px bg-line" />
          </>
        )}

        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="Zoom out"
            disabled={zoom <= minZoom + 0.005}
            onClick={() => void zoomOut({ duration: 160 })}
            className="inline-flex size-8 cursor-pointer items-center justify-center rounded-control border border-line-strong bg-surface text-ink-soft transition-colors duration-150 hover:border-ink/35 hover:bg-ground hover:text-ink outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:cursor-not-allowed disabled:opacity-40"
          >
            <RiSubtractLine aria-hidden className="size-4" />
          </button>
          <span className="w-11 text-center text-compact text-ink-soft tabular-nums select-none">
            {percent}
          </span>
          <button
            type="button"
            aria-label="Zoom in"
            disabled={zoom >= maxZoom - 0.005}
            onClick={() => void zoomIn({ duration: 160 })}
            className="inline-flex size-8 cursor-pointer items-center justify-center rounded-control border border-line-strong bg-surface text-ink-soft transition-colors duration-150 hover:border-ink/35 hover:bg-ground hover:text-ink outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:cursor-not-allowed disabled:opacity-40"
          >
            <RiAddLine aria-hidden className="size-4" />
          </button>
        </div>

        <span aria-hidden className="mx-0.5 h-5 w-px bg-line" />

        <button
          type="button"
          aria-label="Fit workflow to view"
          onClick={handleFit}
          className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-control border border-line-strong bg-surface px-2.5 text-compact whitespace-nowrap text-ink transition-colors duration-150 hover:border-ink/35 hover:bg-ground outline-none focus-visible:ring-2 focus-visible:ring-ink"
        >
          <RiFocus3Line aria-hidden className="size-4 text-ink-soft" />
          Fit
        </button>
      </div>
    </Panel>
  );
}
