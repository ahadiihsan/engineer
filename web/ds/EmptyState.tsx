import type { ReactNode } from "react";

interface EmptyStateProps {
  title: string;
  /** What belongs here and how to get it. */
  children?: ReactNode;
  action?: ReactNode;
}

/** Fills a place that has nothing to show yet. */
export function EmptyState({ title, children, action }: EmptyStateProps) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-12 text-center">
      <div className="flex max-w-md flex-col gap-1">
        <p className="text-heading text-ink">{title}</p>
        {children && <p className="text-body text-ink-soft">{children}</p>}
      </div>
      {action}
    </div>
  );
}
