import type { ReactNode } from "react";
import { cx } from "./cx";

const TONES = {
  /** The usual one: sorts something. */
  soft: "border-line bg-ink/4 text-ink-soft",
  /** Names a kind, where a fill would be too much. */
  outline: "border-line-strong bg-surface text-ink",
  /** Stands out: the one thing in a row that needs the reader. */
  strong: "border-transparent bg-ink bg-(image:--sheen-ink) text-surface",
  fail: "border-fail/25 bg-fail/8 text-fail",
} as const;

export type TagTone = keyof typeof TONES;

interface TagProps {
  tone?: TagTone;
  /** Shown when pointing at it, for a tag that is cut short. */
  title?: string;
  className?: string;
  children: ReactNode;
}

/** A short word that sorts something, such as "Archived". For a state that changes, use Status. */
export function Tag({ tone = "soft", title, className, children }: TagProps) {
  return (
    <span
      title={title}
      className={cx("inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-px text-caption", TONES[tone], className)}
    >
      {children}
    </span>
  );
}
