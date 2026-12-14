import { useCallback, useEffect, useMemo, useState } from "react";
import {
  RiAddLine,
  RiArrowDownSLine,
  RiCheckLine,
  RiFolder3Line,
  RiGitBranchLine,
} from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Chip } from "@/components/base/badges/chip";
import { Popover, PopoverTrigger } from "@/components/base/popover/popover";
import { SearchField } from "@/components/base/search-field/search-field";
import { cx } from "@/utils/cx";
import type { WorkspaceGitStatus } from "../types";

export interface WorkspaceBranchPickerProps {
  workspace: string;
  currentBranch?: string;
  variant?: "compact" | "default";
  onSwitched?: (status: WorkspaceGitStatus) => void | Promise<void>;
}

export function WorkspaceBranchPicker({
  workspace,
  currentBranch,
  variant = "compact",
  onSwitched,
}: WorkspaceBranchPickerProps) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<WorkspaceGitStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [newBranchName, setNewBranchName] = useState("");

  const loadStatus = useCallback(async () => {
    if (!workspace) return;
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/workspaces/${encodeURIComponent(workspace)}/git`);
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error || "Could not load git status.");
      }
      const json: WorkspaceGitStatus = await res.json();
      setStatus(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load git status.");
    } finally {
      setLoading(false);
    }
  }, [workspace]);

  useEffect(() => {
    if (open || variant === "default") {
      void loadStatus();
    }
  }, [open, variant, loadStatus]);

  const handleSwitch = async (payload: {
    branch?: string;
    worktree_path?: string;
    create?: boolean;
  }) => {
    if (!workspace || switching) return;
    setSwitching(true);
    setError("");
    try {
      const res = await fetch(`/api/workspaces/${encodeURIComponent(workspace)}/git/switch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error || "Could not switch branch.");
      }
      const next: WorkspaceGitStatus = await res.json();
      setStatus(next);
      setNewBranchName("");
      setQuery("");
      setOpen(false);
      await onSwitched?.(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not switch branch.");
    } finally {
      setSwitching(false);
    }
  };

  const filteredBranches = useMemo(() => {
    const branches = status?.branches ?? [];
    const needle = query.trim().toLowerCase();
    if (!needle) return branches;
    return branches.filter((b) => b.name.toLowerCase().includes(needle));
  }, [status, query]);

  const linkedWorktrees = useMemo(
    () => (status?.worktrees ?? []).filter((wt) => !wt.is_main),
    [status],
  );

  const label = status?.current_branch ?? currentBranch ?? "Select branch";

  if (variant === "default" && status && !status.is_repo) {
    return null;
  }

  return (
    <PopoverTrigger isOpen={open} onOpenChange={setOpen}>
      {variant === "compact" ? (
        <button
          type="button"
          aria-label="Switch workspace branch or worktree"
          title="Switch workspace branch or worktree"
          className="inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-caption-1-medium text-text-secondary outline-none transition-colors duration-150 hover:bg-background-secondary-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
        >
          <RiGitBranchLine aria-hidden className="size-3.5 shrink-0 text-foreground-icon-secondary" />
          <span className="truncate">{label}</span>
          <RiArrowDownSLine aria-hidden className="size-3.5 shrink-0 text-foreground-icon-tertiary" />
        </button>
      ) : (
        <Button
          variant="secondary"
          size="small"
          leadingIcon={RiGitBranchLine}
          trailingIcon={RiArrowDownSLine}
          disabled={!workspace || (status !== null && !status.is_repo)}
        >
          <span className="max-w-[200px] truncate">{label}</span>
        </Button>
      )}

      <Popover placement={variant === "compact" ? "top start" : "bottom end"} className="w-80 p-2">
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2 px-1">
            <span className="text-caption-1-semibold text-text-primary">Branch &amp; worktree</span>
            {status?.dirty && (
              <Chip variant="caption" color="yellow">Uncommitted changes</Chip>
            )}
          </div>

          {status?.is_repo && status.branches.length > 5 && (
            <SearchField
              aria-label="Filter branches"
              placeholder="Filter branches…"
              value={query}
              onChange={setQuery}
            />
          )}

          {error && (
            <p role="alert" className="rounded-lg bg-status-rose-background px-2.5 py-1.5 text-caption-1-regular text-text-error-primary">
              {error}
            </p>
          )}

          {loading && !status ? (
            <p className="px-2 py-3 text-center text-caption-1-regular text-text-secondary">
              Loading branches…
            </p>
          ) : status && !status.is_repo ? (
            <p className="px-2 py-3 text-center text-caption-1-regular text-text-secondary">
              Primary folder is not a git repository.
            </p>
          ) : (
            <div className="flex max-h-60 flex-col gap-0.5 overflow-y-auto">
              {filteredBranches.map((b) => (
                <button
                  key={b.name}
                  type="button"
                  disabled={switching || b.is_current}
                  onClick={() => void handleSwitch({ branch: b.name })}
                  className={cx(
                    "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-start text-caption-1-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-border-focus-ring disabled:cursor-default",
                    b.is_current
                      ? "bg-background-secondary-default text-text-primary"
                      : "text-text-secondary hover:bg-background-secondary-hover hover:text-text-primary",
                  )}
                >
                  <RiGitBranchLine aria-hidden className="size-3.5 shrink-0 text-foreground-icon-tertiary" />
                  <span className="min-w-0 flex-1 truncate">{b.name}</span>
                  {b.worktree_path && !b.is_current && (
                    <Chip variant="caption" color="neutral">Worktree</Chip>
                  )}
                  {b.is_current && (
                    <RiCheckLine aria-hidden className="size-3.5 shrink-0 text-accent-600" />
                  )}
                </button>
              ))}

              {linkedWorktrees.length > 0 && (
                <>
                  <div className="mt-2 border-t border-separator-border px-2 pt-2 text-caption-2-semibold uppercase tracking-wide text-text-tertiary">
                    Linked worktrees
                  </div>
                  {linkedWorktrees.map((wt) => {
                    const isActive = status?.path === wt.path;
                    return (
                      <button
                        key={wt.path}
                        type="button"
                        disabled={switching || isActive}
                        onClick={() => void handleSwitch({ worktree_path: wt.path })}
                        className={cx(
                          "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-start outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-border-focus-ring disabled:cursor-default",
                          isActive
                            ? "bg-background-secondary-default text-text-primary"
                            : "text-text-secondary hover:bg-background-secondary-hover hover:text-text-primary",
                        )}
                      >
                        <RiFolder3Line aria-hidden className="size-3.5 shrink-0 text-foreground-icon-tertiary" />
                        <div className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate text-caption-1-medium">
                            {wt.branch ?? "detached HEAD"}
                          </span>
                          <span className="truncate text-caption-2-regular text-text-tertiary" title={wt.path}>
                            {wt.path}
                          </span>
                        </div>
                        {isActive && (
                          <RiCheckLine aria-hidden className="size-3.5 shrink-0 text-accent-600" />
                        )}
                      </button>
                    );
                  })}
                </>
              )}
            </div>
          )}

          {status?.is_repo && (
            <form
              className="flex items-center gap-1.5 border-t border-separator-border pt-2"
              onSubmit={(e) => {
                e.preventDefault();
                const name = newBranchName.trim();
                if (!name) return;
                void handleSwitch({ branch: name, create: true });
              }}
            >
              <input
                type="text"
                placeholder="New branch name…"
                value={newBranchName}
                onChange={(e) => setNewBranchName(e.target.value)}
                disabled={switching}
                className="min-w-0 flex-1 rounded-lg border border-border-button-default bg-background-primary-default px-2.5 py-1.5 text-caption-1-regular text-text-primary placeholder:text-text-placeholder outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
              />
              <Button
                type="submit"
                variant="secondary"
                size="small"
                iconOnly
                leadingIcon={RiAddLine}
                aria-label="Create and switch to branch"
                disabled={switching || !newBranchName.trim()}
              />
            </form>
          )}
        </div>
      </Popover>
    </PopoverTrigger>
  );
}
