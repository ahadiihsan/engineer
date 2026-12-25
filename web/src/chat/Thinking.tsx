import { useEffect, useState } from "react";
import { cx } from "@/ds/cx";

const TICK_MS = 1000;
/** Each dot starts its breath a little after the one before it. */
const DOT_DELAYS = ["motion-safe:[animation-delay:0ms]", "motion-safe:[animation-delay:200ms]", "motion-safe:[animation-delay:400ms]"] as const;

interface ThinkingProps {
  /** What the agent is doing, such as "Working" or "Ran 3 tools". */
  label?: string;
  /** Counts the seconds since it appeared. */
  showTimer?: boolean;
  className?: string;
}

function elapsedText(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

function Elapsed() {
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    const startedAt = performance.now();
    const timer = window.setInterval(() => setSeconds(Math.floor((performance.now() - startedAt) / TICK_MS)), TICK_MS);
    return () => window.clearInterval(timer);
  }, []);

  // Not read aloud: a number that changes every second would never stop being announced.
  return (
    <span aria-hidden className="shrink-0 font-mono text-micro font-normal tabular-nums opacity-70">
      {elapsedText(seconds)}
    </span>
  );
}

/** The agent is at work: three dots that breathe one after another, beside the words. Still when motion is reduced. */
export function Thinking({ label = "Thinking", showTimer = false, className }: ThinkingProps) {
  return (
    <span role="status" className={cx("inline-flex max-w-full items-center gap-2 text-compact text-ink-soft", className)}>
      <span aria-hidden className="flex shrink-0 items-center gap-1">
        {DOT_DELAYS.map((delay) => (
          <span key={delay} className={cx("size-1 rounded-full bg-current motion-safe:animate-pulse motion-safe:[animation-duration:1.4s]", delay)} />
        ))}
      </span>
      <span className="min-w-0 truncate">{label}</span>
      {showTimer && <Elapsed />}
    </span>
  );
}
