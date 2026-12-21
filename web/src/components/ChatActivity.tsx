import { useEffect, useState } from "react";
import {
  RiArrowRightSLine,
  RiCheckLine,
  RiErrorWarningLine,
  RiGitBranchLine,
  RiGroupLine,
  RiListCheck3,
  RiTimeLine,
} from "@remixicon/react";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { cx } from "@/utils/cx";
import type { Activity, ActivityRow } from "../utils/chatActivity";

const failed = (s: string) =>
  ["failed", "denied", "errored", "notFound", "system error", "timedOut"].includes(s);
const running = (s: string) => ["running", "inProgress", "pendingInit"].includes(s);
const label = (s: string) => s.replace(/([A-Z])/g, " $1").toLowerCase();

function Duration({ row }: { row: ActivityRow }) {
  const [now, setNow] = useState(Date.now);
  const live = running(row.status) && !!row.started_at && !row.completed_at;
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);
  if (!row.started_at || (!live && !row.completed_at)) return null;
  return (
    <span className="tabular-nums">
      {Math.max(0, Math.round(((row.completed_at ?? now) - row.started_at) / 1000))}s
    </span>
  );
}

export function ActivityOutput({ text }: { text: string }) {
  const fade = useScrollFade();
  return (
    <div className="relative min-w-0">
      <pre
        onScroll={fade.onScroll}
        tabIndex={0}
        className="max-h-64 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-lg bg-background-secondary-default p-2 font-mono text-caption-2-medium text-text-secondary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
      >
        {text}
      </pre>
      <ScrollFade progress={fade.progress} surfaceClassName="from-background-secondary-default" />
    </div>
  );
}

function Row({ row }: { row: ActivityRow }) {
  const line = (
    <>
      {row.status === "completed" ? (
        <RiCheckLine className="size-4 shrink-0" />
      ) : (
        <span
          className={cx(
            "mx-1 size-2 shrink-0 rounded-full border border-separator-border",
            running(row.status) && "bg-accent-500 motion-safe:animate-pulse",
          )}
        />
      )}
      <span className="min-w-0 flex-1 wrap-anywhere text-text-secondary">
        {row.title === "spawnAgent" ? "Start agent" : row.title}
      </span>
      <span className={cx("shrink-0", failed(row.status) && "text-text-error-primary")}>
        {label(row.status)}
      </span>
      <Duration row={row} />
    </>
  );
  const style = "flex items-center gap-2 py-1 text-caption-2-medium text-text-tertiary";
  if (!row.detail) return <div className={style}>{line}</div>;
  return (
    <details>
      <summary
        className={cx(
          style,
          "cursor-pointer rounded-md outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
        )}
      >
        {line}
        <RiArrowRightSLine className="size-4 shrink-0 [[open]>&]:rotate-90" />
      </summary>
      <ActivityOutput text={row.detail} />
    </details>
  );
}

export function ChatActivity({ activity: a }: { activity: Activity }) {
  const agents = a.kind === "agents";
  const completed = a.rows.filter((r) => r.status === "completed").length;
  const active = a.rows.filter((r) => running(r.status)).length;
  const attempts = a.rows.filter((r) => r.id.startsWith("attempt:") && failed(r.status)).length;
  const errors = a.rows.filter((r) => failed(r.status)).length - attempts;
  const children = a.rows.filter((r) => !r.id.startsWith("attempt:")).length;
  const problem = failed(a.status) || errors + attempts > 0;
  const Icon =
    problem || a.status === "warning"
      ? RiErrorWarningLine
      : agents
        ? RiGroupLine
        : a.kind === "plan"
          ? RiListCheck3
          : a.kind === "diff"
            ? RiGitBranchLine
            : a.status === "completed"
              ? RiCheckLine
              : RiTimeLine;
  const title = agents
    ? children
      ? `${children} agent${children === 1 ? "" : "s"}`
      : "Agent request"
    : a.title;
  const summary = agents
    ? [
        active && `${active} running`,
        completed && `${completed} completed`,
        errors && `${errors} failed`,
        attempts && `${attempts} failed request${attempts === 1 ? "" : "s"}`,
      ]
        .filter(Boolean)
        .join(" · ")
    : a.kind === "plan" && a.rows.length
      ? `${completed}/${a.rows.length} completed`
      : label(a.status);
  const line = (
    <>
      <Icon aria-hidden className="size-4 shrink-0" />
      <span className="shrink-0 max-w-full truncate">{title}</span>
      {summary && <span className="min-w-0 text-caption-2-medium text-text-tertiary">{summary}</span>}
    </>
  );
  const style = cx(
    "flex max-w-full items-center gap-1.5 py-1 text-caption-1-medium text-text-secondary",
    problem && "text-text-error-primary",
  );
  if (!a.detail && !a.rows.length) return <div className={style}>{line}</div>;
  return (
    <details className="group/activity min-w-0">
      <summary
        className={cx(
          style,
          "cursor-pointer rounded-md hover:text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
        )}
      >
        {line}
        <RiArrowRightSLine aria-hidden className="size-4 shrink-0 group-open/activity:rotate-90" />
      </summary>
      <div className="ms-2 flex min-w-0 flex-col gap-1 border-s border-separator-border ps-3">
        {a.detail && <ActivityOutput text={a.detail} />}
        {a.rows.map((row) => (
          <Row key={row.id} row={row} />
        ))}
      </div>
    </details>
  );
}
