import { useCallback, useState, type UIEvent } from "react";
import { cx } from "./cx";

/** How far the content scrolls before its top edge is fully faded. */
const FADE_OVER_PX = 24;

const SURFACES = { surface: "from-surface", ground: "from-ground" } as const;

/** Tells a ScrollFade how far its neighbour has scrolled. Put `onScroll` on the scrolling element. */
export function useScrollFade() {
  const [progress, setProgress] = useState(0);
  const onScroll = useCallback(
    (event: UIEvent<HTMLElement>) => setProgress(Math.min(1, Math.max(0, event.currentTarget.scrollTop) / FADE_OVER_PX)),
    [],
  );
  const reset = useCallback(() => setProgress(0), []);
  return { progress, onScroll, reset };
}

interface ScrollFadeProps {
  progress: number;
  /** What the scrolling content sits on. */
  on?: keyof typeof SURFACES;
  className?: string;
}

/**
 * The soft top edge of a scrolling area: content goes under it instead of being cut by a line.
 * It sits beside the scrolling element, inside a `relative` parent, so it stays while the content moves.
 */
export function ScrollFade({ progress, on = "surface", className }: ScrollFadeProps) {
  return (
    <div
      aria-hidden
      className={cx("pointer-events-none absolute inset-x-0 top-0 z-10 h-6 bg-linear-to-b to-transparent", SURFACES[on], className)}
      style={{ opacity: progress }}
    />
  );
}
