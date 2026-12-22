import { useState } from "react";
import {
  RiArrowRightLine,
  RiCheckLine,
  RiCloseLine,
  RiGitBranchLine,
} from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Chip } from "@/components/base/badges/chip";
import type { WorkspaceGitStatus } from "../types";

export interface ProposedBranchSwitch {
  branch?: string;
  worktreePath?: string;
  create?: boolean;
  reason?: string;
}

function unwrapBranchSwitchInput(input: unknown): Record<string, unknown> | null {
  let current: unknown = input;
  for (let depth = 0; depth < 4; depth++) {
    if (typeof current === "string") {
      try {
        current = JSON.parse(current);
      } catch {
        return null;
      }
      continue;
    }
    if (!current || typeof current !== "object" || Array.isArray(current)) return null;
    const record = current as Record<string, unknown>;
    if ("branch" in record || "worktree_path" in record) return record;
    if ("arguments" in record && record.arguments != null) {
      current = record.arguments;
      continue;
    }
    if ("rawInput" in record && record.rawInput != null) {
      current = record.rawInput;
      continue;
    }
    if ("input" in record && record.input != null) {
      current = record.input;
      continue;
    }
    if (Array.isArray(record.content)) {
      const textEntry = record.content.find(
        (c): c is { text: string } =>
          Boolean(c) && typeof c === "object" && typeof (c as Record<string, unknown>).text === "string",
      );
      if (textEntry) {
        current = textEntry.text;
        continue;
      }
    }
    return record;
  }
  return current && typeof current === "object" && !Array.isArray(current)
    ? (current as Record<string, unknown>)
    : null;
}

export function parseProposedBranchSwitch(input: unknown): ProposedBranchSwitch | null {
  const raw = unwrapBranchSwitchInput(input);
  if (!raw) return null;
  const branch = typeof raw.branch === "string" && raw.branch.trim() ? raw.branch.trim() : undefined;
  const worktreePath =
    typeof raw.worktree_path === "string" && raw.worktree_path.trim()
      ? raw.worktree_path.trim()
      : undefined;
  if (!branch && !worktreePath) return null;
  const create = Boolean(raw.create);
  const reason = typeof raw.reason === "string" && raw.reason.trim() ? raw.reason.trim() : undefined;
  return { branch, worktreePath, create, reason };
}

export function ProposedBranchSwitchCard({
  workspace,
  currentBranch,
  proposal,
  onSwitched,
}: {
  workspace: string;
  currentBranch?: string;
  proposal: ProposedBranchSwitch;
  onSwitched?: (status: WorkspaceGitStatus) => void | Promise<void>;
}) {
  const [state, setState] = useState<"pending" | "switching" | "accepted" | "declined">("pending");
  const [error, setError] = useState("");
  const [switchedTo, setSwitchedTo] = useState<string | null>(null);

  const accept = async () => {
    setState("switching");
    setError("");
    try {
      const res = await fetch(`/api/workspaces/${encodeURIComponent(workspace)}/git/switch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          branch: proposal.branch,
          worktree_path: proposal.worktreePath,
          create: proposal.create ?? false,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error || "Could not switch workspace branch.");
      }
      const next: WorkspaceGitStatus = await res.json();
      setSwitchedTo(next.current_branch ?? next.base_branch);
      setState("accepted");
      await onSwitched?.(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not switch workspace branch.");
      setState("pending");
    }
  };

  const targetLabel = proposal.branch ?? proposal.worktreePath ?? "target";

  return (
    <div className="my-2 flex flex-col gap-3 rounded-2xl border border-border-button-default bg-background-secondary-default p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-accent-50 text-accent-600">
            <RiGitBranchLine aria-hidden className="size-4" />
          </span>
          <div className="flex min-w-0 flex-col">
            <span className="text-body-2-medium text-text-primary">
              Switch workspace branch{proposal.worktreePath ? " / worktree" : ""}
            </span>
            <div className="flex flex-wrap items-center gap-1.5 font-mono text-caption-1-regular text-text-secondary">
              {currentBranch && <span>{currentBranch}</span>}
              {currentBranch && <RiArrowRightLine aria-hidden className="size-3 text-foreground-icon-tertiary" />}
              <span className="text-text-primary">{targetLabel}</span>
              {proposal.create && <Chip variant="caption" color="blue">New</Chip>}
            </div>
          </div>
        </div>

        {state === "accepted" && (
          <Chip variant="caption" color="lime">Switched</Chip>
        )}
        {state === "declined" && (
          <Chip variant="caption" color="neutral">Declined</Chip>
        )}
      </div>

      {proposal.worktreePath && proposal.branch && (
        <p className="truncate font-mono text-caption-2-regular text-text-tertiary" title={proposal.worktreePath}>
          Worktree: {proposal.worktreePath}
        </p>
      )}

      {proposal.reason && (
        <p className="text-body-2-regular text-text-secondary">{proposal.reason}</p>
      )}

      {error && (
        <p role="alert" className="rounded-lg bg-status-rose-background px-2.5 py-1.5 text-caption-1-regular text-text-error-primary">
          {error}
        </p>
      )}

      {state === "accepted" ? (
        <p className="text-caption-1-regular text-text-secondary">
          Workspace <span className="font-medium text-text-primary">{workspace}</span> is now on{" "}
          <span className="font-mono text-text-primary">{switchedTo ?? targetLabel}</span>. New work-item branches will branch from here.
        </p>
      ) : state === "declined" ? (
        <p className="text-caption-1-regular text-text-secondary">
          Kept the workspace on its current branch.
        </p>
      ) : (
        <div className="flex items-center gap-2">
          <Button
            variant="primary"
            size="small"
            leadingIcon={RiCheckLine}
            disabled={state === "switching"}
            onClick={() => void accept()}
          >
            {state === "switching" ? "Switching…" : "Accept & switch"}
          </Button>
          <Button
            variant="secondary"
            size="small"
            leadingIcon={RiCloseLine}
            disabled={state === "switching"}
            onClick={() => setState("declined")}
          >
            Decline
          </Button>
        </div>
      )}
    </div>
  );
}
