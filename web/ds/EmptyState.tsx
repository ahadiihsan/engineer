import type { ReactNode } from "react";
import type { IconComponent } from "./Button";

interface EmptyStateProps {
  title: string;
  /** Stands for what belongs here. */
  icon?: IconComponent;
  /** What belongs here and how to get it. */
  children?: ReactNode;
  action?: ReactNode;
}

/** Fills a place that has nothing to show yet. The dot grid behind it is ecplane's own pattern. */
export function EmptyState({ title, icon: Glyph, children, action }: EmptyStateProps) {
  return (
    <div className="relative isolate flex flex-1 flex-col items-center justify-center gap-4 px-6 py-12 text-center">
      <div aria-hidden className="absolute inset-0 -z-10 bg-plane" />
      {Glyph && (
        <span className="inline-flex size-11 items-center justify-center rounded-card border border-line bg-surface text-ink-soft shadow-rest">
          <Glyph aria-hidden className="size-5" />
        </span>
      )}
      <div className="flex max-w-md flex-col gap-1 motion-safe:animate-rise-in">
        <p className="text-heading text-balance text-ink">{title}</p>
        {children && <p className="text-body text-pretty text-ink-soft">{children}</p>}
      </div>
      {action}
    </div>
  );
}
