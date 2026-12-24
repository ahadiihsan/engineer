import { cx } from "@/ds/cx";
import type { StepProgress } from "./model";

const FILLS: Record<StepProgress, string> = {
  done: "bg-ink",
  current: "bg-ink/45",
  failed: "bg-fail",
  ahead: "bg-ink/12",
};

/** The steps of a work item as short bars: filled once done, half for the one being worked on. */
export function StepStrip({ steps }: { steps: readonly StepProgress[] }) {
  if (steps.length === 0) return null;
  const done = steps.filter((step) => step === "done").length;
  return (
    <span role="img" aria-label={`${done} of ${steps.length} steps done`} className="flex shrink-0 items-center gap-0.5">
      {steps.map((step, index) => (
        <span key={index} className={cx("h-1 w-3 rounded-full transition-[background-color] duration-300", FILLS[step])} />
      ))}
    </span>
  );
}
