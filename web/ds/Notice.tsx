import type { ReactNode } from "react";
import { cx } from "./cx";
import { StatusMark } from "./Status";

interface NoticeProps {
  /** An error is read aloud at once, information when the reader pauses. */
  tone?: "error" | "info";
  /** One small button that helps, such as "Try again". */
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}

/** A message about what just happened, placed where it happened. */
export function Notice({ tone = "info", action, className, children }: NoticeProps) {
  return (
    <div
      className={cx(
        "flex items-center gap-3 rounded-control border px-3 py-2 text-body motion-safe:animate-rise-in",
        tone === "error" ? "border-fail/30 bg-fail/6" : "border-line bg-ground",
        className,
      )}
    >
      <div role={tone === "error" ? "alert" : "status"} className="flex min-w-0 flex-1 items-start gap-2 text-ink">
        {tone === "error" && <span className="flex h-5 items-center"><StatusMark state="failed" /></span>}
        <span className="min-w-0 whitespace-pre-line wrap-anywhere">{children}</span>
      </div>
      {action}
    </div>
  );
}
