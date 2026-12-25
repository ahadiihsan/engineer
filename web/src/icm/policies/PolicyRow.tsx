import { RiGitBranchLine, RiGlobalLine } from "@remixicon/react";
import type { PolicySummary } from "../types";
import { Tag } from "@/ds/Tag";
import { cx } from "@/ds/cx";

/** One policy in the list. */
export function PolicyRow({
  summary,
  isSelected,
  onSelect,
}: {
  summary: PolicySummary;
  isSelected: boolean;
  onSelect: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={isSelected}
        className={cx(
          "flex w-full cursor-pointer flex-col gap-1.5 rounded-panel border p-3 text-start outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ink",
          isSelected
            ? "border-ink/35 bg-ground"
            : "border-transparent bg-transparent hover:bg-ink/6",
        )}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="truncate text-label text-ink">
              {summary.name}
            </div>
            <div
              dir="ltr"
              className="truncate font-mono text-micro font-normal text-ink-soft"
            >
              {summary.id}
            </div>
          </div>
          <Tag
            tone={summary.scope === "global" ? "outline" : "soft"}
            className="shrink-0 gap-1 rounded-md px-1.5 py-0.5"
          >
            {summary.scope === "global" ? (
              <RiGlobalLine className="size-3" aria-hidden />
            ) : (
              <RiGitBranchLine className="size-3" aria-hidden />
            )}
            <span>{summary.scope}</span>
          </Tag>
        </div>

        {summary.description && (
          <p className="line-clamp-1 text-caption font-normal text-ink-soft">
            {summary.description}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-1.5">
          {summary.latest_version !== null && (
            <Tag
              className="rounded-md px-1.5 py-0.5 font-mono"
            >
              v{summary.latest_version}
            </Tag>
          )}
          {summary.has_draft && (
            <Tag
              tone="strong"
              className="rounded-md px-1.5 py-0.5"
            >
              draft
            </Tag>
          )}
          {summary.latest_version === null && !summary.has_draft && (
            <Tag
              tone="outline"
              className="rounded-md px-1.5 py-0.5"
            >
              unversioned
            </Tag>
          )}
        </div>
      </button>
    </li>
  );
}
