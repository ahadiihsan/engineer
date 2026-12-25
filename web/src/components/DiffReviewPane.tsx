import { useCallback, useEffect, useState } from "react";
import {
  RiFileCodeLine,
  RiGitCommitLine,
  RiRefreshLine,
} from "@remixicon/react";
import { highlightSingleLine } from "../utils/highlight";
import type { WorkspaceDiffFile, WorkspaceDiffResponse } from "../types";
import { IconButton } from "@/ds/Button";
import { ScrollFade, useScrollFade } from "@/ds/ScrollFade";
import { Spinner } from "@/ds/Spinner";
import { cx } from "@/ds/cx";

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

function DiffFileSection({ file }: { file: WorkspaceDiffFile }) {
  const { name, dir } = splitFilePath(file.path);
  const focusKey = `${file.target_id}::${file.path}`;

  return (
    <section
      data-diff-file={focusKey}
      className="border-b border-line last:border-b-0"
    >
      <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-line bg-ground px-3.5 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <RiFileCodeLine
            className="size-3.5 shrink-0 text-ink-soft"
            aria-hidden
          />
          <span className="truncate text-compact text-ink">{name}</span>
          <span className="truncate font-mono text-caption font-normal text-ink-soft" dir="ltr">
            {file.target_id}
            {dir ? `/${dir}` : ""}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5 font-mono text-caption tabular-nums">
          {file.additions > 0 && <span className="text-ink">+{file.additions}</span>}
          {file.deletions > 0 && <span className="text-fail">−{file.deletions}</span>}
        </div>
      </div>

      <div className="code-hljs overflow-x-auto bg-surface font-mono text-caption font-normal leading-5" dir="ltr">
        {file.hunks.length === 0 ? (
          <p className="px-4 py-3 text-ink-soft">No textual diff hunks.</p>
        ) : (
          file.hunks.map((hunk, hIdx) => {
            let { oldStart, newStart } = parseHunkStarts(hunk.header);
            return (
              <div key={`${focusKey}-h${hIdx}`}>
                <div className="bg-ground/60 px-3.5 py-1 text-caption font-normal text-ink-soft">
                  {hunk.header}
                </div>
                {hunk.lines.map((rawLine, lIdx) => {
                  const isAdd = rawLine.startsWith("+") && !rawLine.startsWith("+++");
                  const isDel = rawLine.startsWith("-") && !rawLine.startsWith("---");
                  const codeText = isAdd || isDel ? rawLine.slice(1) : rawLine.startsWith(" ") ? rawLine.slice(1) : rawLine;
                  const oldNo = isAdd ? "" : String(oldStart++);
                  const newNo = isDel ? "" : String(newStart++);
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
                      <span className="w-9 shrink-0 select-none pe-2 text-end tabular-nums text-ink-soft">
                        {oldNo || newNo}
                      </span>
                      <span
                        className={cx(
                          "w-4 shrink-0 select-none text-center",
                          isAdd && "text-ink",
                          isDel && "text-fail",
                          !isAdd && !isDel && "text-ink-soft",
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
      </div>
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
    <div className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-surface">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <RiGitCommitLine className="size-4 shrink-0 text-ink-soft" aria-hidden />
          <span className="truncate text-compact font-semibold text-ink">Changes</span>
          {diff && (
            <span className="flex shrink-0 items-center gap-1.5 font-mono text-caption tabular-nums">
              <span className="text-ink-soft">
                {diff.files_changed} {diff.files_changed === 1 ? "file" : "files"}
              </span>
              <span className="text-ink">+{diff.total_additions}</span>
              <span className="text-fail">−{diff.total_deletions}</span>
            </span>
          )}
        </div>
        <IconButton
          size="small"
          variant="secondary"
          icon={RiRefreshLine}
          label="Refresh diff"
          isDisabled={loading}
          onPress={() => void loadDiff()}
        />
      </div>

      <div className="relative min-h-0 flex-1">
        <ScrollFade progress={fade.progress} />
        <div onScroll={fade.onScroll} className="h-full overflow-y-auto">
          {loading && !diff ? (
            <div className="flex items-center justify-center gap-2 p-8 text-compact font-normal text-ink-soft">
              <Spinner size="small" />
              Loading diff…
            </div>
          ) : error ? (
            <div className="p-6 text-compact font-normal text-fail">{error}</div>
          ) : !diff || diff.files_changed === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 p-10 text-center">
              <RiGitCommitLine className="size-7 text-ink-soft" aria-hidden />
              <p className="text-label text-ink">No uncommitted changes</p>
              <p className="text-compact font-normal text-ink-soft">
                Changes made across workspace repositories will appear here.
              </p>
            </div>
          ) : (
            diff.files.map((file) => (
              <DiffFileSection key={`${file.target_id}::${file.path}`} file={file} />
            ))
          )}
        </div>
      </div>
    </div>
  );
}
