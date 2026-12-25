import type { ReactNode } from "react";
import { StatusMark, type State } from "@/ds/Status";

const STAGGER_MS = 45;

interface BoardColumnProps {
  /** Where it stands in the flow, from 0. */
  index: number;
  name: string;
  mark: State;
  count: number;
  children: ReactNode;
}

/** One step of the workflow: a quiet lane, so the cards are what is seen. */
export function BoardColumn({ index, name, mark, count, children }: BoardColumnProps) {
  return (
    <section
      aria-label={`${name} column`}
      style={{ animationDelay: `${index * STAGGER_MS}ms` }}
      className="flex w-76 shrink-0 flex-col overflow-hidden rounded-panel bg-ground motion-safe:animate-rise-in lg:min-w-68 lg:flex-1"
    >
      <header className="flex shrink-0 items-center gap-2 px-3.5 pt-3 pb-2">
        <span className="font-mono text-micro text-ink-soft tabular-nums">{String(index + 1).padStart(2, "0")}</span>
        <h2 className="min-w-0 flex-1 truncate text-label font-semibold text-ink">{name}</h2>
        <StatusMark state={mark} />
        <span className="min-w-5 text-end text-caption text-ink-soft tabular-nums">{count}</span>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-2 pt-1">
        {count === 0 ? (
          <p className="m-1 rounded-card border border-dashed border-line-strong px-3 py-6 text-center text-caption text-ink-soft">Nothing here</p>
        ) : (
          children
        )}
      </div>
    </section>
  );
}
