import type { ReactNode } from "react";

/** A short word that sorts something, such as "Archived". For a state that changes, use Status. */
export function Tag({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex shrink-0 items-center rounded-md border border-line-strong px-1.5 py-px text-caption text-ink-soft">
      {children}
    </span>
  );
}
