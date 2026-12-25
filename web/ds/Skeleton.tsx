import { cx } from "./cx";

const WIDTHS = ["w-3/5", "w-4/5", "w-2/5", "w-3/4"] as const;

interface SkeletonProps {
  /** What is loading, for screen readers. */
  label: string;
  /** How many lines stand in for it. */
  rows?: number;
  className?: string;
}

/** Grey lines in the place of content that is on its way, so the page does not jump when it arrives. */
export function Skeleton({ label, rows = 3, className }: SkeletonProps) {
  return (
    <div role="status" className={cx("flex flex-col gap-2.5 p-3", className)}>
      {/* A status is announced by what is inside it, not by a label on it. */}
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, index) => (
        <span key={index} aria-hidden className={cx("skeleton h-3.5 motion-safe:animate-shimmer", WIDTHS[index % WIDTHS.length])} />
      ))}
    </div>
  );
}
