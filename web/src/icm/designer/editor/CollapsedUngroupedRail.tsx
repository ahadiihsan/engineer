import { RiArrowRightSLine, RiEyeOffLine } from "@remixicon/react";
import { UNGROUPED_COLUMN } from "../boardColumns";

/** Stands in for the "No group" column while it is collapsed. */
export function CollapsedUngroupedRail({ count: ungroupedCount, onExpand }: { count: number; onExpand: () => void }) {
  return (
    <button
      type="button"
      title="Expand No group column"
      aria-label={`Expand No group (${ungroupedCount})`}
      onClick={onExpand}
      className="flex w-11 shrink-0 cursor-pointer flex-col items-center gap-3 border-e border-line bg-surface py-3 text-ink-soft transition-colors duration-150 hover:bg-ground hover:text-ink outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ink"
    >
      <RiArrowRightSLine aria-hidden className="size-4 shrink-0" />
      <RiEyeOffLine aria-hidden className="size-3.5 shrink-0 text-ink-soft" />
      {ungroupedCount > 0 && (
        <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-ink/6 px-1 text-micro font-semibold text-ink tabular-nums">
          {ungroupedCount}
        </span>
      )}
      <span
        className="select-none text-caption font-semibold tracking-wide text-ink-soft"
        style={{ writingMode: "vertical-rl", transform: "rotate(180deg)" }}
      >
        {UNGROUPED_COLUMN}
      </span>
    </button>
  );
}
