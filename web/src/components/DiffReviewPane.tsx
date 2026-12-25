import { useCallback, useEffect, useState } from "react";
import {
  RiArrowRightSLine,
  RiFileCodeLine,
  RiGitCommitLine,
  RiRefreshLine,
} from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Spinner } from "@/components/base/spinner/spinner";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { cx } from "@/utils/cx";
import { highlightSingleLine } from "../utils/highlight";
import type { DiffFile, WorkspaceDiffResponse } from "../types";

function parseHunkStarts(header: string): { oldStart: number; newStart: number } {
  const m = header.match(/@@\s*-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s*@@/);
  return {
    oldStart: m ? Number.parseInt(m[1], 10) : 1,
    newStart: m ? Number.parseInt(m[2], 10) : 1,
  };
}

function splitFilePath(path: string): { name: string; dir: string } {
  const idx = path.lastIndexOf("/");
  if (idx === -1) return { name: path, dir: "" };
  return { name: path.slice(idx + 1), dir: path.slice(0, idx) };
}

export function DiffFileSection({
  file,
  targetId,
  previousPath,
  collapsible = false,
  defaultOpen = true,
}: {
  file: DiffFile;
  targetId?: string;
  previousPath?: string;
  collapsible?: boolean;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const { name, dir } = splitFilePath(file.path);
  const focusKey = targetId ? `${targetId}::${file.path}` : file.path;
  const location = [targetId, dir].filter(Boolean).join("/");

  return (
    <section
      data-diff-file={focusKey}
      className="border-b border-separator-border last:border-b-0"
    >
      <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-separator-border bg-background-secondary-default px-3.5 py-2">
        <div className="flex min-w-0 items-center gap-2">
          {collapsible && (
            <button
              type="button"
              aria-expanded={open}
              aria-label={`${open ? "Collapse" : "Expand"} ${file.path}`}
              onClick={() => setOpen((prev) => !prev)}
              className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-foreground-icon-tertiary outline-none transition-colors duration-150 hover:bg-background-secondary-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
            >
              <RiArrowRightSLine
                aria-hidden
                className={cx("size-4", open ? "rotate-90" : "rtl:rotate-180")}
              />
            </button>
          )}
          <RiFileCodeLine
            className="size-3.5 shrink-0 text-foreground-icon-secondary"
            aria-hidden
          />
          <span className="truncate text-body-2-medium text-text-primary">{name}</span>
          <span className="min-w-0 shrink-[999] truncate font-mono text-caption-1-regular text-text-tertiary" dir="ltr">
            {previousPath ? `${previousPath} → ${file.path}` : location}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5 font-mono text-caption-1-medium tabular-nums">
          {file.additions > 0 && <span className="text-status-lime-text">+{file.additions}</span>}
          {file.deletions > 0 && <span className="text-status-rose-text">−{file.deletions}</span>}
        </div>
      </div>

      {open && <div className="code-hljs overflow-x-auto bg-background-primary-default font-mono text-caption-1-regular leading-5" dir="ltr">
        {file.hunks.length === 0 ? (
          <p className="px-4 py-3 text-text-tertiary">No textual diff hunks.</p>
        ) : (
          file.hunks.map((hunk, hIdx) => {
            let { oldStart, newStart } = parseHunkStarts(hunk.header);
            return (
              <div key={`${focusKey}-h${hIdx}`}>
                <div className="bg-background-secondary-default/60 px-3.5 py-1 text-caption-1-regular text-text-tertiary">
                  {hunk.header}
                </div>
                {hunk.lines.map((rawLine, lIdx) => {
                  const isAdd = rawLine.startsWith("+") && !rawLine.startsWith("+++");
                  const isDel = rawLine.startsWith("-") && !rawLine.startsWith("---");
                  const codeText = isAdd || isDel ? rawLine.slice(1) : rawLine.startsWith(" ") ? rawLine.slice(1) : rawLine;
                  // "\\ No newline at end of file" annotates the line above; it is not a file line.
                  const isNote = rawLine.startsWith("\\");
                  const oldNo = isAdd || isNote ? "" : String(oldStart++);
                  const newNo = isDel || isNote ? "" : String(newStart++);
                  const html = highlightSingleLine(codeText, name);
                  return (
                    <div
                      key={`${hIdx}-${lIdx}`}
                      className={cx(
                        "flex min-w-max items-start px-2",
                        isAdd && "diff-line-add",
                        isDel && "diff-line-del",
                      )}
                    >
                      <span className="w-9 shrink-0 select-none pe-2 text-end tabular-nums text-text-tertiary">
                        {oldNo || newNo}
                      </span>
                      <span
                        className={cx(
                          "w-4 shrink-0 select-none text-center",
                          isAdd && "text-status-lime-text",
                          isDel && "text-status-rose-text",
                          !isAdd && !isDel && "text-text-tertiary",
                        )}
                      >
                        {isAdd ? "+" : isDel ? "−" : " "}
                      </span>
                      <span
                        className="whitespace-pre pe-4"
                        dangerouslySetInnerHTML={{ __html: html || " " }}
                      />
                    </div>
                  );
                })}
              </div>
            );
          })
        )}
      </div>}
    </section>
  );
}

export function DiffReviewPane({
  workspace,
  focusFileKey,
  active,
}: {
  workspace: string;
  focusFileKey?: string;
  active: boolean;
}) {
  const [diff, setDiff] = useState<WorkspaceDiffResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const fade = useScrollFade();

  const loadDiff = useCallback(async () => {
    if (!workspace) return;
    setLoading(true);
    setError("");
    try {
      const res = await fetch(
        `/api/workspaces/${encodeURIComponent(workspace)}/git/diff`,
      );
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(err?.error || "Could not load workspace diff.");
      }
      const json: WorkspaceDiffResponse = await res.json();
      setDiff(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load workspace diff.");
    } finally {
      setLoading(false);
    }
  }, [workspace]);

  useEffect(() => {
    void loadDiff();
  }, [loadDiff]);

  useEffect(() => {
    if (!active || !diff || !focusFileKey) return;
    const raf = window.requestAnimationFrame(() => {
      const el = document.querySelector(`[data-diff-file="${CSS.escape(focusFileKey)}"]`);
      el?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [active, diff, focusFileKey]);

  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-background-primary-default">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-separator-border px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <RiGitCommitLine className="size-4 shrink-0 text-foreground-icon-secondary" aria-hidden />
          <span className="truncate text-body-2-semibold text-text-primary">Changes</span>
          {diff && (
            <span className="flex shrink-0 items-center gap-1.5 font-mono text-caption-1-medium tabular-nums">
              <span className="text-text-tertiary">
                {diff.files_changed} {diff.files_changed === 1 ? "file" : "files"}
              </span>
              <span className="text-status-lime-text">+{diff.total_additions}</span>
              <span className="text-status-rose-text">−{diff.total_deletions}</span>
            </span>
          )}
        </div>
        <Button
          size="small"
          variant="secondary"
          iconOnly
          leadingIcon={RiRefreshLine}
          aria-label="Refresh diff"
          title="Refresh diff"
          disabled={loading}
          onClick={() => void loadDiff()}
        />
      </div>

      <div className="relative min-h-0 flex-1">
        <ScrollFade progress={fade.progress} />
        <div onScroll={fade.onScroll} className="h-full overflow-y-auto">
          {loading && !diff ? (
            <div className="flex items-center justify-center gap-2 p-8 text-body-2-regular text-text-tertiary">
              <Spinner size="sm" />
              Loading diff…
            </div>
          ) : error ? (
            <div className="p-6 text-body-2-regular text-text-error-primary">{error}</div>
          ) : !diff || diff.files_changed === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 p-10 text-center">
              <RiGitCommitLine className="size-7 text-foreground-icon-quaternary" aria-hidden />
              <p className="text-body-medium text-text-primary">No uncommitted changes</p>
              <p className="text-body-2-regular text-text-secondary">
                Changes made across workspace repositories will appear here.
              </p>
            </div>
          ) : (
            diff.files.map((file) => (
              <DiffFileSection
                key={`${file.target_id}::${file.path}`}
                file={file}
                targetId={file.target_id}
              />
            ))
          )}
        </div>
      </div>
    </div>
  );
}
