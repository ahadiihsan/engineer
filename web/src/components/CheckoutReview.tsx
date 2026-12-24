import { useState } from "react";
import { RiAlertLine, RiArrowRightLine, RiArrowRightSLine, RiFileLine, RiGitBranchLine } from "@remixicon/react";
import { Chip } from "@/components/base/badges/chip";
import { SearchField } from "@/components/base/search-field/search-field";
import { Switch } from "@/components/base/switch/switch";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";

interface CheckoutChange {
  path: string;
  previous_path?: string | null;
  status: string;
  overlaps: boolean;
}

export interface CheckoutWarning {
  current: string;
  checkout: string;
  files: CheckoutChange[];
}

const labels: Record<string, string> = {
  M: "Modified", A: "Added", D: "Deleted", R: "Renamed", C: "Copied",
  T: "Type changed", U: "Unmerged", "?": "Untracked",
};

function changeLabel(status: string) {
  if (["DD", "AU", "UD", "UA", "DU", "AA", "UU"].includes(status)) return "Unmerged";
  return labels[status.trim()[0]] ?? "Changed";
}

export function CheckoutReview({ warning, branch }: { warning: CheckoutWarning; branch: string }) {
  const [query, setQuery] = useState("");
  const [onlyOverlap, setOnlyOverlap] = useState(false);
  const fade = useScrollFade();
  const overlaps = warning.files.filter((file) => file.overlaps).length;
  const needle = query.trim().toLowerCase();
  const visible = warning.files.filter((file) =>
    (!onlyOverlap || file.overlaps) &&
    [file.path, file.previous_path].some((path) => path?.toLowerCase().includes(needle)),
  );

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-col gap-1">
        <div className="flex min-w-0 items-center gap-2 text-body-2-medium text-text-primary">
          <RiGitBranchLine aria-hidden className="size-4 shrink-0" />
          <bdi className="truncate" title={warning.current}>{warning.current || "Detached HEAD"}</bdi>
          <RiArrowRightLine aria-hidden className="size-4 shrink-0 text-foreground-icon-tertiary" />
          <bdi className="wrap-anywhere">{branch}</bdi>
        </div>
        <bdi className="wrap-anywhere text-caption-1-regular text-text-secondary">{warning.checkout}</bdi>
      </div>
      <div className="flex items-start gap-2 rounded-xl bg-status-yellow-background p-3 text-body-2-regular text-status-yellow-text">
        <RiAlertLine aria-hidden className="mt-0.5 size-4 shrink-0" />
        <span>
          {overlaps > 0 && <strong>{overlaps === 1 ? "1 file also differs" : `${overlaps} files also differ`} on the target branch. </strong>}
          Local edits carry over if Git can switch safely. Git will stop before overwriting your changes.
        </span>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-caption-1-semibold text-text-primary">
        <span aria-live="polite">{visible.length === warning.files.length ? visible.length : `${visible.length} of ${warning.files.length}`} {warning.files.length === 1 ? "file" : "files"}</span>
        {overlaps > 0 && overlaps < warning.files.length && (
          <Switch size="sm" isSelected={onlyOverlap} onChange={(value) => { fade.reset(); setOnlyOverlap(value); }}>Overlapping files only</Switch>
        )}
      </div>
      {warning.files.length > 5 && (
        <SearchField size="small" aria-label="Filter files" placeholder="Filter by path…" value={query} onChange={(value) => { fade.reset(); setQuery(value); }} />
      )}
      <div className="relative overflow-hidden rounded-xl border border-separator-border bg-background-primary-default">
        <ul key={JSON.stringify([query, onlyOverlap])} onScroll={fade.onScroll} className="max-h-56 divide-y divide-separator-border overflow-y-auto">
          {visible.map((file) => (
            <li key={file.path}>
              <details className="group">
                <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-caption-1-medium text-text-primary hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-border-focus-ring">
                  {file.overlaps
                    ? <RiAlertLine aria-label="Overlapping file" className="size-4 shrink-0 text-status-yellow-text" />
                    : <RiFileLine aria-hidden className="size-4 shrink-0 text-foreground-icon-tertiary" />}
                  <bdi className="min-w-0 flex-1 truncate group-open:whitespace-normal group-open:wrap-anywhere" title={file.path}>{file.path}</bdi>
                  <Chip variant="caption" color={file.overlaps ? "yellow" : "neutral"}>{changeLabel(file.status)}</Chip>
                  <RiArrowRightSLine aria-hidden className="size-4 shrink-0 text-foreground-icon-tertiary group-open:rotate-90" />
                </summary>
                <div className="flex flex-col gap-1 px-3 pb-3 ps-9 text-caption-1-regular text-text-secondary">
                  {file.previous_path && <bdi className="wrap-anywhere">Previously {file.previous_path}</bdi>}
                  {file.status === "??" ? <span>Untracked in this checkout</span> : <>
                    {file.status[0] !== " " && <span>Staged · {labels[file.status[0]]}</span>}
                    {file.status[1] !== " " && <span>Unstaged · {labels[file.status[1]]}</span>}
                  </>}
                  {file.overlaps && <span>This path also differs on <bdi>{branch}</bdi>.</span>}
                </div>
              </details>
            </li>
          ))}
          {!visible.length && <li className="p-3 text-body-2-regular text-text-secondary">No matching files</li>}
        </ul>
        <ScrollFade progress={fade.progress} surfaceClassName="from-background-primary-default" />
      </div>
    </div>
  );
}
