import type { ReactNode } from "react";
import { cx } from "./cx";

/** What a state means, everywhere in ecplane. */
const TONES = {
  idle: { dot: "bg-ink-muted", tint: "bg-ground text-ink-soft" },
  live: { dot: "bg-signal", tint: "bg-signal-soft text-signal-text" },
  attention: { dot: "bg-warn", tint: "bg-warn-soft text-warn-text" },
  done: { dot: "bg-ok", tint: "bg-ok-soft text-ok-text" },
  failed: { dot: "bg-fail", tint: "bg-fail-soft text-fail-text" },
} as const;

export type StatusTone = keyof typeof TONES;
export const STATUS_TONES = Object.keys(TONES) as StatusTone[];

export function StatusDot({ tone }: { tone: StatusTone }) {
  return <span aria-hidden className={cx("block size-2 shrink-0 rounded-full", TONES[tone].dot)} />;
}

interface StatusProps {
  tone: StatusTone;
  children: ReactNode;
  /** Tinted, for a state the reader must act on. Most states stay plain. */
  isStrong?: boolean;
}

export function Status({ tone, children, isStrong = false }: StatusProps) {
  if (isStrong) {
    return (
      <span className={cx("inline-flex shrink-0 rounded-md px-2 py-0.5 text-caption", TONES[tone].tint)}>{children}</span>
    );
  }
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-caption text-ink-soft">
      <StatusDot tone={tone} />
      {children}
    </span>
  );
}
