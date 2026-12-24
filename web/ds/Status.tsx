import type { ReactNode } from "react";
import { cx } from "./cx";

/** What a state means, everywhere in ecplane. Each has its own shape on a 12px grid; only a failure has a colour. */
const MARKS = {
  /** An empty ring. */
  idle: { colour: "text-ink-soft", shape: <circle cx="6" cy="6" r="4.25" /> },
  /** A ring being drawn; it turns while the work runs. */
  live: {
    colour: "text-ink motion-safe:animate-[spin_1.6s_linear_infinite]",
    shape: (
      <>
        <circle cx="6" cy="6" r="4.25" opacity="0.25" />
        <path d="M6 1.75a4.25 4.25 0 0 1 4.25 4.25" />
      </>
    ),
  },
  /** A ring half filled: started, and going on without the reader. */
  started: {
    colour: "text-ink",
    shape: (
      <>
        <circle cx="6" cy="6" r="4.25" />
        <path d="M6 1.75a4.25 4.25 0 0 1 0 8.5z" fill="currentColor" stroke="none" />
      </>
    ),
  },
  /** A solid dot. */
  attention: { colour: "text-accent", shape: <circle cx="6" cy="6" r="4.25" fill="currentColor" /> },
  done: { colour: "text-ink-soft", shape: <path d="m2 6.5 2.75 2.75L10 3.5" /> },
  failed: { colour: "text-fail", shape: <path d="m2.75 2.75 6.5 6.5m0-6.5-6.5 6.5" /> },
} as const;

export type State = keyof typeof MARKS;
export const STATES = Object.keys(MARKS) as State[];

export function StatusMark({ state }: { state: State }) {
  const { colour, shape } = MARKS[state];
  return (
    <svg
      aria-hidden
      viewBox="0 0 12 12"
      className={cx("size-3 shrink-0", colour)}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {shape}
    </svg>
  );
}

/** A state in words. Only what needs the reader is filled in, so it is found at a glance. */
export function Status({ state, children }: { state: State; children: ReactNode }) {
  if (state === "attention") {
    return (
      <span className="inline-flex shrink-0 rounded-md bg-accent bg-(image:--sheen-ink) px-2 py-0.5 text-caption text-surface shadow-ink">{children}</span>
    );
  }
  return (
    <span className={cx("inline-flex shrink-0 items-center gap-1.5 text-caption", state === "failed" ? "text-fail" : "text-ink-soft")}>
      <StatusMark state={state} />
      {children}
    </span>
  );
}
