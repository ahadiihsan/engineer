import { useCallback, useEffect, useState } from "react";
import { RiCheckLine, RiGitBranchLine, RiRefreshLine, RiSendPlaneLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Textarea } from "@/components/base/textarea/textarea";
import { cx } from "@/utils/cx";
import type { ExecState, TaskDiffResponse } from "../types";

const COMMIT_FEEDBACK = "Review the worktree and commit only the changes for this ticket, including relevant changes from previous agents. Leave unrelated changes untouched and report anything that still blocks merging.";

export function TaskDiffReview({
  workspace,
  itemId,
  ticketFile,
  execState,
  hasWorktree = true,
  lastError,
  onUpdated,
}: {
  workspace: string;
  itemId: string;
  ticketFile: string;
  execState?: ExecState;
  hasWorktree?: boolean;
  lastError?: string | null;
  onUpdated: () => Promise<void>;
}) {
  const [diff, setDiff] = useState<TaskDiffResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"merging" | "requesting" | "committing" | null>(null);
  const [feedback, setFeedback] = useState("");
  const [conflictFiles, setConflictFiles] = useState<string[]>([]);

  const loadDiff = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch(
        `/api/work-items/${encodeURIComponent(itemId)}/tickets/${encodeURIComponent(ticketFile)}/diff?workspace=${encodeURIComponent(workspace)}`,
        { signal }
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? "Failed to load diff");
      }
      const data: TaskDiffResponse = await res.json();
      if (!signal?.aborted) {
        setDiff(data);
      }
    } catch (e) {
      if (signal?.aborted) return;
      setError(e instanceof Error ? e.message : "Failed to load diff");
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, [workspace, itemId, ticketFile]);

  useEffect(() => {
    setDiff(null);
    setFeedback("");
    setConflictFiles([]);
    setError("");
  }, [workspace, itemId, ticketFile]);

  useEffect(() => {
    const controller = new AbortController();
    void loadDiff(controller.signal);
    return () => controller.abort();
  }, [loadDiff, execState]);

  const handleApproveMerge = async () => {
    setBusy("merging");
    setError("");
    setConflictFiles([]);
    try {
      const res = await fetch(
        `/api/work-items/${encodeURIComponent(itemId)}/tickets/${encodeURIComponent(ticketFile)}/approve-merge?workspace=${encodeURIComponent(workspace)}`,
        { method: "POST" }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error ?? "Failed to merge task");
      }
      if (data.outcome === "conflict") {
        setConflictFiles(data.conflicted_files ?? []);
      }
      await onUpdated();
    } catch (e) {
      await loadDiff();
      setError(e instanceof Error ? e.message : "Failed to merge task");
    } finally {
      setBusy(null);
    }
  };

  const handleRequestChanges = async (message: string, action: "requesting" | "committing") => {
    if (!message.trim()) return;
    setBusy(action);
    setError("");
    try {
      const res = await fetch(
        `/api/work-items/${encodeURIComponent(itemId)}/tickets/${encodeURIComponent(ticketFile)}/request-changes?workspace=${encodeURIComponent(workspace)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ feedback: message.trim() }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error ?? "Failed to send review feedback");
      }
      if (action === "requesting") setFeedback("");
      await onUpdated();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to send review feedback");
    } finally {
      setBusy(null);
    }
  };

  const needsCommit = diff?.uncommitted_changes ?? execState === "needs_commit";
  const running = execState === "running";

  return (
    <section className="mb-4 flex flex-col gap-3 rounded-xl border border-separator-border bg-background-secondary-default p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <RiGitBranchLine aria-hidden className="size-4 text-foreground-icon-secondary" />
          <h4 className="text-body-medium text-text-primary">Diff Preview &amp; Review</h4>
          {diff && (
            <span className="font-mono text-caption-2-medium text-text-secondary">
              {diff.files_changed} files · <span className="text-notification-success-foreground">+{diff.total_additions}</span>{" "}
              <span className="text-text-error-primary">-{diff.total_deletions}</span>
            </span>
          )}
        </div>
        <Button
          variant="ghost"
          size="small"
          leadingIcon={RiRefreshLine}
          disabled={loading}
          onClick={() => void loadDiff()}
        >
          {loading ? "Loading…" : "Refresh"}
        </Button>
      </div>

      {diff && (
        <p className="font-mono text-caption-2-regular text-text-tertiary">
          {diff.task_branch} → {diff.trunk_branch}
        </p>
      )}

      {(execState === "conflict" || conflictFiles.length > 0) && (
        <div role="alert" className="rounded-lg border border-notification-error-background bg-notification-error-background/20 p-2.5 text-caption-1-medium text-text-error-primary">
          Merge conflict detected{conflictFiles.length > 0 ? ` in: ${conflictFiles.join(", ")}` : ""}. The background agent has been prompted to resolve conflicts — jump into Live Agent Session to supervise.
        </div>
      )}

      {lastError && execState !== "conflict" && (
        <p role="alert" className="text-caption-1-medium text-text-error-primary">{lastError}</p>
      )}
      {error && (
        <p role="alert" className="text-caption-1-medium text-text-error-primary">{error}</p>
      )}

      {!hasWorktree && (
        <p className="text-caption-1-medium text-status-yellow-text">
          No active worktree for this task. Click Resume Task or send feedback below to re-create it.
        </p>
      )}

      {hasWorktree && needsCommit && !running && execState !== "conflict" && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="status" className="text-caption-1-medium text-status-yellow-text">
            Commit the remaining worktree changes before merging. If you commit them locally, refresh the diff.
          </p>
          <Button
            variant="secondary"
            size="small"
            disabled={busy !== null || loading}
            onClick={() => void handleRequestChanges(COMMIT_FEEDBACK, "committing")}
          >
            {busy === "committing" ? "Sending…" : "Ask Agent to Commit"}
          </Button>
        </div>
      )}

      {diff && diff.commits.length > 0 && (
        <div className="rounded-lg border border-separator-border bg-background-primary-default p-2.5">
          <p className="mb-1 text-caption-2-semibold text-text-secondary">Commits</p>
          <ul className="space-y-0.5 font-mono text-caption-2-regular text-text-primary">
            {diff.commits.map((c, idx) => (
              <li key={idx} className="truncate">{c}</li>
            ))}
          </ul>
        </div>
      )}

      {diff && diff.files.length > 0 ? (
        <div className="flex flex-col gap-2">
          {diff.files.map((file) => (
            <details key={file.path} open className="overflow-hidden rounded-lg border border-separator-border bg-background-primary-default">
              <summary className="flex cursor-pointer items-center justify-between gap-2 bg-background-secondary-default px-3 py-2 font-mono text-caption-1-medium text-text-primary select-none">
                <span className="truncate">{file.path}</span>
                <span className="flex shrink-0 items-center gap-2 text-caption-2-medium">
                  <span className="rounded bg-background-primary-default px-1.5 py-0.5 text-text-secondary">{file.status}</span>
                  <span className="text-notification-success-foreground">+{file.additions}</span>
                  <span className="text-text-error-primary">-{file.deletions}</span>
                </span>
              </summary>
              <div className="overflow-x-auto p-2 font-mono text-caption-2-regular leading-relaxed">
                {file.hunks.map((hunk, hi) => (
                  <div key={hi} className="mb-2 last:mb-0">
                    <div className="bg-background-secondary-default px-2 py-0.5 text-text-tertiary">{hunk.header}</div>
                    {hunk.lines.map((line, li) => (
                      <div
                        key={li}
                        className={cx(
                          "whitespace-pre px-2",
                          line.startsWith("+") && "bg-notification-success-background/30 text-notification-success-foreground",
                          line.startsWith("-") && "bg-notification-error-background/25 text-text-error-primary",
                          !line.startsWith("+") && !line.startsWith("-") && "text-text-primary"
                        )}
                      >
                        {line}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </details>
          ))}
        </div>
      ) : !loading && (
        <p className="text-caption-1-regular text-text-tertiary">No diff changes yet.</p>
      )}

      <div className="flex flex-col gap-2 border-t border-separator-border pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {hasWorktree && (
            <Button
              variant="primary"
              size="small"
              leadingIcon={RiCheckLine}
              disabled={busy !== null || running || loading || !diff || needsCommit}
              onClick={() => void handleApproveMerge()}
            >
              {busy === "merging" ? "Merging…" : "Approve & Merge"}
            </Button>
          )}
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1">
            <Textarea
              aria-label="Review feedback"
              placeholder="Request changes from the background agent…"
              rows={2}
              value={feedback}
              isDisabled={busy !== null}
              onChange={(value) => setFeedback(value)}
            />
          </div>
          <Button
            variant="secondary"
            size="small"
            leadingIcon={RiSendPlaneLine}
            disabled={busy !== null || !feedback.trim()}
            onClick={() => void handleRequestChanges(feedback, "requesting")}
          >
            {busy === "requesting" ? "Sending…" : "Request Changes"}
          </Button>
        </div>
      </div>
    </section>
  );
}
