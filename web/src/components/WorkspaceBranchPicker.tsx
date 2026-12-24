import { useCallback, useEffect, useMemo, useState } from "react";
import {
  RiAddLine,
  RiArrowDownSLine,
  RiCheckLine,
  RiFolder3Line,
  RiGitBranchLine,
} from "@remixicon/react";
import { Button as AriaButton } from "react-aria-components";
import type { WorkspaceGitStatus } from "../types";
import { Button, IconButton } from "@/ds/Button";
import { Popover } from "@/ds/Popover";
import { Tag } from "@/ds/Tag";
import { SearchField, TextField } from "@/ds/TextField";
import { Tooltip } from "@/ds/Tooltip";
import { cx } from "@/ds/cx";
import { focusRing, stateMotion } from "@/ds/styles";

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

  const trigger =
    variant === "compact" ? (
      <Tooltip text="Switch workspace branch or worktree">
        <AriaButton
          aria-label="Switch workspace branch or worktree"
          className={cx(
            "inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-caption text-ink-soft data-hovered:bg-ink/6 data-hovered:text-ink",
            stateMotion,
            focusRing,
          )}
        >
          <RiGitBranchLine aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">{label}</span>
          <RiArrowDownSLine aria-hidden className="size-3.5 shrink-0" />
        </AriaButton>
      </Tooltip>
    ) : (
      <Button
        variant="secondary"
        size="small"
        icon={RiGitBranchLine}
        trailingIcon={RiArrowDownSLine}
        isDisabled={!workspace || (status !== null && !status.is_repo)}
      >
        <span className="max-w-[200px] truncate">{label}</span>
      </Button>
    );

  return (
    <Popover
      trigger={trigger}
      label="Branch and worktree"
      placement={variant === "compact" ? "top start" : "bottom end"}
      isOpen={open}
      onOpenChange={setOpen}
      className="w-80 p-2"
    >
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2 px-1">
          <span className="text-caption font-semibold text-ink">Branch &amp; worktree</span>
          {status?.dirty && (
            <Tag tone="strong">Uncommitted changes</Tag>
          )}
        </div>

        {status?.is_repo && status.branches.length > 5 && (
          <SearchField
            label="Filter branches"
            placeholder="Filter branches…"
            value={query}
            onChange={setQuery}
          />
        )}

        {error && (
          <p role="alert" className="rounded-control bg-fail/8 px-2.5 py-1.5 text-caption font-normal text-fail">
            {error}
          </p>
        )}

        {loading && !status ? (
          <p className="px-2 py-3 text-center text-caption font-normal text-ink-soft">
            Loading branches…
          </p>
        ) : status && !status.is_repo ? (
          <p className="px-2 py-3 text-center text-caption font-normal text-ink-soft">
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
                  "flex w-full cursor-pointer items-center gap-2 rounded-control px-2 py-1.5 text-start text-caption outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ink disabled:cursor-default",
                  b.is_current
                    ? "bg-ground text-ink"
                    : "text-ink-soft hover:bg-ink/6 hover:text-ink",
                )}
              >
                <RiGitBranchLine aria-hidden className="size-3.5 shrink-0 text-ink-soft" />
                <span className="min-w-0 flex-1 truncate">{b.name}</span>
                {b.worktree_path && !b.is_current && (
                  <Tag tone="outline">Worktree</Tag>
                )}
                {b.is_current && (
                  <RiCheckLine aria-hidden className="size-3.5 shrink-0 text-ink" />
                )}
              </button>
            ))}

            {linkedWorktrees.length > 0 && (
              <>
                <div className="mt-2 border-t border-line px-2 pt-2 text-micro font-semibold uppercase tracking-wide text-ink-soft">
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
                        "flex w-full cursor-pointer items-center gap-2 rounded-control px-2 py-1.5 text-start outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ink disabled:cursor-default",
                        isActive
                          ? "bg-ground text-ink"
                          : "text-ink-soft hover:bg-ink/6 hover:text-ink",
                      )}
                    >
                      <RiFolder3Line aria-hidden className="size-3.5 shrink-0 text-ink-soft" />
                      <div className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-caption">
                          {wt.branch ?? "detached HEAD"}
                        </span>
                        <span className="truncate text-micro font-normal text-ink-soft" title={wt.path}>
                          {wt.path}
                        </span>
                      </div>
                      {isActive && (
                        <RiCheckLine aria-hidden className="size-3.5 shrink-0 text-ink" />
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
            className="flex items-center gap-1.5 border-t border-line pt-2"
            onSubmit={(e) => {
              e.preventDefault();
              const name = newBranchName.trim();
              if (!name) return;
              void handleSwitch({ branch: name, create: true });
            }}
          >
            <TextField
              aria-label="New branch name"
              placeholder="New branch name…"
              size="small"
              value={newBranchName}
              onChange={setNewBranchName}
              isDisabled={switching}
              className="flex-1"
            />
            <IconButton
              type="submit"
              variant="secondary"
              size="small"
              icon={RiAddLine}
              label="Create and switch to branch"
              isDisabled={switching || !newBranchName.trim()}
            />
          </form>
        )}
      </div>
    </Popover>
  );
}
