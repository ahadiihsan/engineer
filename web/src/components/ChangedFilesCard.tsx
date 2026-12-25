import { ActivityOutput } from "./ChatActivity";
import { useState } from "react";
import {
  RiArrowDownSLine,
  RiArrowRightSLine,
  RiFileCodeLine,
  RiGitCommitLine,
} from "@remixicon/react";
import type { TurnFileChange } from "../types";
import { Button } from "@/ds/Button";

export interface ChangedFilesSummary {
  files_changed: number;
  total_additions: number;
  total_deletions: number;
  files: TurnFileChange[];
}

function splitFilePath(path: string): { name: string; dir: string } {
  const idx = path.lastIndexOf("/");
  if (idx === -1) return { name: path, dir: "" };
  return { name: path.slice(idx + 1), dir: path.slice(0, idx) };
}

export function ChangedFilesCard({
  diff,
  patch,
  onReview,
  onSelectFile,
  defaultExpanded = false,
}: {
  diff: ChangedFilesSummary;
  patch?: string;
  onReview: (focusKey?: string) => void;
  onSelectFile: (file: TurnFileChange) => void;
  defaultExpanded?: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  if (diff.files_changed === 0) return null;

  return (
    <div className="mt-2 w-full overflow-hidden rounded-panel border border-line bg-surface">
      <div className="flex items-center justify-between gap-2 bg-ground px-3.5 py-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 text-caption text-ink outline-none transition-colors hover:text-ink focus-visible:ring-2 focus-visible:ring-ink"
        >
          <span className="tabular-nums">
            {diff.files_changed} {diff.files_changed === 1 ? "file" : "files"} changed
          </span>
          <span className="tabular-nums text-ink">+{diff.total_additions}</span>
          <span className="tabular-nums text-fail">−{diff.total_deletions}</span>
          {expanded ? (
            <RiArrowDownSLine className="size-3.5 shrink-0 text-ink-soft" aria-hidden />
          ) : (
            <RiArrowRightSLine className="size-3.5 shrink-0 text-ink-soft" aria-hidden />
          )}
        </button>

        <Button
          size="small"
          variant="secondary"
          icon={RiGitCommitLine}
          onPress={() => onReview()}
        >
          Review
        </Button>
      </div>

      {expanded && (
        <ul className="divide-y divide-line border-t border-line">
          {diff.files.map((file) => {
            const { name, dir } = splitFilePath(file.path);
            const focusKey = `${file.target_id}::${file.path}`;
            return (
              <li key={focusKey}>
                <button
                  type="button"
                  onClick={() => onSelectFile(file)}
                  className="flex w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-1.5 text-start transition-colors duration-150 hover:bg-ink/6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ink"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <RiFileCodeLine
                      className="size-3.5 shrink-0 text-ink-soft"
                      aria-hidden
                    />
                    <span className="truncate text-compact text-ink">{name}</span>
                    <span
                      className="hidden truncate font-mono text-caption font-normal text-ink-soft sm:inline"
                      dir="ltr"
                    >
                      {file.target_id}
                      {dir ? `/${dir}` : ""}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5 font-mono text-caption tabular-nums">
                    {file.additions > 0 && (
                      <span className="text-ink">+{file.additions}</span>
                    )}
                    {file.deletions > 0 && (
                      <span className="text-fail">−{file.deletions}</span>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {expanded && patch && <ActivityOutput text={patch} />}
    </div>
  );
}
