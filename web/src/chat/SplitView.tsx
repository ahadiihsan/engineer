import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { cx } from "@/ds/cx";

const WIDTH_KEY = "engineer.chatSplitWidthPct";
const MIN = 25;
const MAX = 75;
const DEFAULT = 45;
const STEP = 5;

const clamp = (width: number) => Math.min(MAX, Math.max(MIN, width));

function readWidth(): number {
  try {
    const saved = Number(window.localStorage.getItem(WIDTH_KEY));
    return saved >= MIN && saved <= MAX ? saved : DEFAULT;
  } catch {
    return DEFAULT;
  }
}

function saveWidth(width: number): void {
  try {
    window.localStorage.setItem(WIDTH_KEY, String(Math.round(width)));
  } catch {
    // Only the next visit starts with the usual width.
  }
}

interface SplitViewProps {
  /** Shown beside the page, or over it when there is no room for both. */
  side: ReactNode;
  children: ReactNode;
}

/** A page with a panel at its end. The line between them moves by pointer and with the arrow keys. */
export function SplitView({ side, children }: SplitViewProps) {
  const [width, setWidth] = useState(readWidth);
  const [isDragging, setDragging] = useState(false);
  const container = useRef<HTMLDivElement>(null);

  const drag = (event: PointerEvent) => {
    const box = container.current?.getBoundingClientRect();
    if (isDragging && box?.width) setWidth(clamp(((box.right - event.clientX) / box.width) * 100));
  };
  const drop = () => {
    if (!isDragging) return;
    setDragging(false);
    saveWidth(width);
  };
  const resize = (event: KeyboardEvent) => {
    const next = { ArrowLeft: width + STEP, ArrowRight: width - STEP, Home: MIN, End: MAX }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setWidth(clamp(next));
    saveWidth(clamp(next));
  };

  return (
    <div ref={container} className={cx("flex min-h-0 min-w-0 flex-1 overflow-hidden", isDragging && "select-none")}>
      <div className={cx("min-h-0 min-w-0 flex-1 flex-col overflow-hidden", side ? "hidden @min-[42rem]/shell:flex" : "flex")}>{children}</div>
      {side && (
        <>
          <div
            role="separator"
            tabIndex={0}
            aria-orientation="vertical"
            aria-label="Width of the side panel"
            aria-valuenow={Math.round(width)}
            aria-valuemin={MIN}
            aria-valuemax={MAX}
            onKeyDown={resize}
            onPointerDown={(event) => {
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              setDragging(true);
            }}
            onPointerMove={drag}
            onPointerUp={drop}
            onPointerCancel={drop}
            className={cx(
              "hidden w-1 shrink-0 cursor-col-resize touch-none outline-none transition-colors hover:bg-line-strong focus-visible:bg-ink @min-[42rem]/shell:block",
              isDragging && "bg-ink hover:bg-ink",
            )}
          />
          <div
            style={{ "--side-width": `${width}%` } as CSSProperties}
            className="flex min-h-0 w-full shrink-0 overflow-hidden @min-[42rem]/shell:w-(--side-width) @min-[42rem]/shell:min-w-60"
          >
            {side}
          </div>
        </>
      )}
    </div>
  );
}
