import { useEffect, useRef } from "react";
import { RiArrowLeftLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { cx } from "@/utils/cx";
import { AgentIcon } from "./AgentIcon";

export type VerificationState = {
  workspace: string;
  itemId: string;
  output: string;
  status: "running" | "passed" | "failed" | "skipped" | "error";
  message: string;
};

type VerificationEvent =
  | { type: "output"; text: string }
  | {
      type: "finished";
      outcome: "passed" | "failed" | "no_command";
      exitCode: number | null;
      unchecked: string[];
    }
  | { type: "error"; message: string };

/** The status line for a finished check. It never calls a repository checked that was not. */
export function verificationResult(
  event: Extract<VerificationEvent, { type: "finished" }>,
): Pick<VerificationState, "status" | "message"> {
  if (event.outcome === "no_command") {
    return { status: "skipped", message: "Not run · no verification command configured" };
  }
  if (event.outcome === "failed") {
    const exit = event.exitCode === null ? "" : ` · exit ${event.exitCode}`;
    return { status: "failed", message: `Failed${exit}` };
  }
  const unchecked = event.unchecked.length > 0 ? ` · not checked: ${event.unchecked.join(", ")}` : "";
  return { status: "passed", message: `Passed${unchecked}` };
}

export async function streamVerification(
  workspace: string,
  itemId: string,
  onEvent: (event: VerificationEvent) => void,
) {
  const response = await fetch(
    `/api/work-items/${encodeURIComponent(itemId)}/verify/stream?workspace=${encodeURIComponent(workspace)}`,
    { method: "POST" },
  );
  if (!response.ok) {
    const failure = await response.json().catch(() => null);
    throw new Error(failure?.error ?? "Could not start Layer 1 verification.");
  }
  if (!response.body) throw new Error("Verification output is unavailable.");

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += value;
      let boundary = buffer.indexOf("\n");
      while (boundary !== -1) {
        const line = buffer.slice(0, boundary).trim();
        buffer = buffer.slice(boundary + 1);
        if (!line) {
          boundary = buffer.indexOf("\n");
          continue;
        }
        const event: VerificationEvent = JSON.parse(line);
        onEvent(event);
        if (event.type !== "output") return;
        boundary = buffer.indexOf("\n");
      }
    }
    throw new Error("The output stream ended early. Check the verification report before retrying.");
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function VerificationConsole({ run, onBack }: { run: VerificationState; onBack: () => void }) {
  const logRef = useRef<HTMLPreElement>(null);
  const followRef = useRef(true);

  useEffect(() => {
    logRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const log = logRef.current;
    if (log && followRef.current) log.scrollTop = log.scrollHeight;
  }, [run.output]);

  return (
    <section aria-label="Layer 1 verification output" className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-separator-border bg-background-primary-default px-3 py-2">
        <Button variant="ghost" size="small" leadingIcon={RiArrowLeftLine} onClick={onBack}>
          Sessions
        </Button>
        <span
          role="status"
          className={cx(
            "text-caption-1-semibold",
            run.status === "passed" && "text-notification-success-foreground",
            (run.status === "failed" || run.status === "error") && "text-text-error-primary",
            (run.status === "running" || run.status === "skipped") && "text-text-secondary",
          )}
        >
          {run.message}
        </span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col p-3.5">
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-(--color-terminal-border) bg-(--color-terminal-bg)">
          <div className="flex shrink-0 items-center gap-2 border-b border-(--color-terminal-border) bg-(--color-terminal-bar) px-3.5 py-2 font-mono text-caption-1-medium text-(--color-terminal-text)">
            <AgentIcon runner="shell" size={14} />
            <span>Shell · Layer 1 · {run.itemId}</span>
          </div>
          <pre
            ref={logRef}
            tabIndex={0}
            aria-label="Verification command output"
            onScroll={(event) => {
              const el = event.currentTarget;
              followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
            }}
            className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap wrap-anywhere px-3.5 py-3 font-mono text-body-2-regular text-(--color-terminal-text) outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-border-focus-ring"
          >
            {run.output || "Waiting for command output…"}
          </pre>
        </div>
      </div>
    </section>
  );
}
