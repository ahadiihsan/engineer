import type { ReactNode } from "react";
import type { IconComponent } from "@/ds/Button";
import { cx } from "@/ds/cx";

interface PanelProps {
  title: string;
  description: ReactNode;
  /** At the end of the heading row, such as a count. */
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}

/** One block of the dashboard: a heading and what it measures. */
export function Panel({ title, description, action, className, children }: PanelProps) {
  return (
    <section className={cx("flex min-w-0 flex-col gap-4 rounded-panel border border-line bg-surface p-5 shadow-rest", className)}>
      <header className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="text-heading text-ink">{title}</h2>
          <p className="text-caption font-normal text-pretty text-ink-soft">{description}</p>
        </div>
        {action && <div className="flex shrink-0 items-center gap-1.5">{action}</div>}
      </header>
      {children}
    </section>
  );
}

/** Stands in a panel that has nothing to measure yet. */
export function PanelEmpty({ icon: Glyph, children }: { icon: IconComponent; children: ReactNode }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-card border border-dashed border-line bg-ground p-6 text-center">
      <Glyph aria-hidden className="size-6 text-ink-soft" />
      <p className="text-body text-pretty text-ink-soft">{children}</p>
    </div>
  );
}
