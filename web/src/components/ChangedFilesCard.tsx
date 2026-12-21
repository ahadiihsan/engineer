import { ActivityOutput } from "./ChatActivity";
import { useState } from "react";
import {
  RiArrowDownSLine,
  RiArrowRightSLine,
  RiFileCodeLine,
  RiGitCommitLine,
} from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import type { TurnFileChange } from "../types";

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
    <div className="mt-2 w-full overflow-hidden rounded-2xl border border-separator-border bg-background-primary-default">
      <div className="flex items-center justify-between gap-2 bg-background-secondary-default px-3.5 py-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 text-caption-1-medium text-text-primary outline-none transition-colors hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
        >
          <span className="tabular-nums">
            {diff.files_changed} {diff.files_changed === 1 ? "file" : "files"} changed
          </span>
          <span className="tabular-nums text-status-lime-text">+{diff.total_additions}</span>
          <span className="tabular-nums text-status-rose-text">−{diff.total_deletions}</span>
          {expanded ? (
            <RiArrowDownSLine className="size-3.5 shrink-0 text-foreground-icon-tertiary" aria-hidden />
          ) : (
            <RiArrowRightSLine className="size-3.5 shrink-0 text-foreground-icon-tertiary" aria-hidden />
          )}
        </button>

        <Button
          size="small"
          variant="secondary"
          leadingIcon={RiGitCommitLine}
          onClick={() => onReview()}
        >
          Review
        </Button>
      </div>

      {expanded && (
        <ul className="divide-y divide-separator-border border-t border-separator-border">
          {diff.files.map((file) => {
            const { name, dir } = splitFilePath(file.path);
            const focusKey = `${file.target_id}::${file.path}`;
            return (
              <li key={focusKey}>
                <button
                  type="button"
                  onClick={() => onSelectFile(file)}
                  className="flex w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-1.5 text-start transition-colors duration-150 hover:bg-background-secondary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-border-focus-ring"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <RiFileCodeLine
                      className="size-3.5 shrink-0 text-foreground-icon-secondary"
                      aria-hidden
                    />
                    <span className="truncate text-body-2-medium text-text-primary">{name}</span>
                    <span
                      className="hidden truncate font-mono text-caption-1-regular text-text-tertiary sm:inline"
                      dir="ltr"
                    >
                      {file.target_id}
                      {dir ? `/${dir}` : ""}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5 font-mono text-caption-1-medium tabular-nums">
                    {file.additions > 0 && (
                      <span className="text-status-lime-text">+{file.additions}</span>
                    )}
                    {file.deletions > 0 && (
                      <span className="text-status-rose-text">−{file.deletions}</span>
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
