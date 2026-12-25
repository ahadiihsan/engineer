import { useState } from "react";
import {
  RiArrowRightLine,
  RiCheckLine,
  RiCloseLine,
  RiGitBranchLine,
} from "@remixicon/react";
import type { WorkspaceGitStatus } from "../types";
import { Button } from "@/ds/Button";
import { Tag } from "@/ds/Tag";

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
    <div className="my-2 flex flex-col gap-3 rounded-panel border border-line-strong bg-ground p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-control bg-ink/4 text-ink">
            <RiGitBranchLine aria-hidden className="size-4" />
          </span>
          <div className="flex min-w-0 flex-col">
            <span className="text-compact text-ink">
              Switch workspace branch{proposal.worktreePath ? " / worktree" : ""}
            </span>
            <div className="flex flex-wrap items-center gap-1.5 font-mono text-caption font-normal text-ink-soft">
              {currentBranch && <span>{currentBranch}</span>}
              {currentBranch && <RiArrowRightLine aria-hidden className="size-3 text-ink-soft" />}
              <span className="text-ink">{targetLabel}</span>
              {proposal.create && <Tag tone="outline">New</Tag>}
            </div>
          </div>
        </div>

        {state === "accepted" && (
          <Tag>Switched</Tag>
        )}
        {state === "declined" && (
          <Tag tone="outline">Declined</Tag>
        )}
      </div>

      {proposal.worktreePath && proposal.branch && (
        <p className="truncate font-mono text-micro font-normal text-ink-soft" title={proposal.worktreePath}>
          Worktree: {proposal.worktreePath}
        </p>
      )}

      {proposal.reason && (
        <p className="text-compact font-normal text-ink-soft">{proposal.reason}</p>
      )}

      {error && (
        <p role="alert" className="rounded-control bg-fail/8 px-2.5 py-1.5 text-caption font-normal text-fail">
          {error}
        </p>
      )}

      {state === "accepted" ? (
        <p className="text-caption font-normal text-ink-soft">
          Workspace <span className="font-medium text-ink">{workspace}</span> is now on{" "}
          <span className="font-mono text-ink">{switchedTo ?? targetLabel}</span>. New work-item branches will branch from here.
        </p>
      ) : state === "declined" ? (
        <p className="text-caption font-normal text-ink-soft">
          Kept the workspace on its current branch.
        </p>
      ) : (
        <div className="flex items-center gap-2">
          <Button
            variant="primary"
            size="small"
            icon={RiCheckLine}
            isDisabled={state === "switching"}
            onPress={() => void accept()}
          >
            {state === "switching" ? "Switching…" : "Accept & switch"}
          </Button>
          <Button
            variant="secondary"
            size="small"
            icon={RiCloseLine}
            isDisabled={state === "switching"}
            onPress={() => setState("declined")}
          >
            Decline
          </Button>
        </div>
      )}
    </div>
  );
}
