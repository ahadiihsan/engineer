/** How many of a work item's tasks are done, as a short bar and the two numbers. */
export function TaskProgress({ done, total }: { done: number; total: number }) {
  const share = total === 0 ? 0 : Math.round((done / total) * 100);
  return (
    <span
      role="meter"
      aria-label="Tasks done"
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={done}
      aria-valuetext={`${done} of ${total}`}
      className="inline-flex items-center gap-1.5 text-micro text-ink-soft tabular-nums"
    >
      <span className="h-1 w-9 overflow-hidden rounded-full bg-ink/10">
        <span className="block h-full rounded-full bg-ink transition-[width] duration-300 ease-swift" style={{ width: `${share}%` }} />
      </span>
      {done}/{total}
    </span>
  );
}
