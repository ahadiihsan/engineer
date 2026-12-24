import { useState, type FormEvent } from "react";
import {
  RiCheckLine,
  RiFileCopyLine,
  RiFlowChart,
  RiFolderAddLine,
  RiSettings3Line,
  RiTerminalBoxLine,
} from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";

function inferNameFromPath(path: string): string {
  const cleaned = path.replace(/[\\/]+$/, "");
  const last = cleaned.split(/[\\/]/).pop() ?? "";
  return last.trim();
}

export function AddWorkspaceModal({
  isOpen,
  onOpenChange,
  onCreated,
}: {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (workspaceId: string) => Promise<void> | void;
}) {
  const [targetPath, setTargetPath] = useState("");
  const [name, setName] = useState("");
  const [baseBranch, setBaseBranch] = useState("main");
  const [verifyCmd, setVerifyCmd] = useState("");
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const pickFolder = async () => {
    if (picking || saving) return;
    setPicking(true);
    setError("");
    try {
      const res = await fetch("/api/pick-folder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error || "Could not open folder picker.");
      }
      const picked = (await res.json()) as string | null;
      if (picked) {
        setTargetPath(picked);
        if (!name.trim()) {
          setName(inferNameFromPath(picked));
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open folder picker.");
    } finally {
      setPicking(false);
    }
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (saving) return;
    const cleanPath = targetPath.trim();
    const cleanName = name.trim();
    if (!cleanName && !cleanPath) {
      setError("Enter a workspace name or choose a project folder.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/workspaces", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: cleanName || undefined,
          target_path: cleanPath || undefined,
          base_branch: cleanPath ? baseBranch.trim() || "main" : undefined,
          verify_cmd: cleanPath ? verifyCmd.trim() || undefined : undefined,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error || "Could not register workspace.");
      }
      const created = (await res.json()) as { id: string };
      setTargetPath("");
      setName("");
      setVerifyCmd("");
      onOpenChange(false);
      await onCreated(created.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not register workspace.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!saving) onOpenChange(open);
      }}
      size="md"
    >
      <ModalHeader
        title="Add workspace"
        description="Create a workspace for work items, specs, and AI sessions—with or without a repository folder."
      />
      <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-3">
        <ModalBody>
          <div className="flex flex-col gap-4">
            <Input
              label="Workspace name"
              isRequired={!targetPath.trim()}
              placeholder="e.g. my-project"
              value={name}
              isDisabled={saving}
              onChange={setName}
              hint="Artifacts live under ~/.engineer/workspaces/<name>"
            />

            <div className="flex items-end gap-2">
              <div className="min-w-0 flex-1">
                <Input
                  label="Project folder (optional)"
                  placeholder="/path/to/project"
                  value={targetPath}
                  isDisabled={saving}
                  onChange={(val) => {
                    setTargetPath(val);
                    if (!name.trim()) {
                      const inferred = inferNameFromPath(val);
                      if (inferred) setName(inferred);
                    }
                  }}
                />
              </div>
              <Button
                type="button"
                variant="secondary"
                size="medium"
                leadingIcon={RiFolderAddLine}
                isDisabled={picking || saving}
                onClick={() => void pickFolder()}
              >
                {picking ? "Picking…" : "Browse…"}
              </Button>
            </div>
            <p className=" -mt-2 text-caption-2-regular text-text-tertiary">
              Works with git repositories, plain folders, or leave empty for planning-only workspaces. (Git worktree execution in Dev requires a git repository.)
            </p>

            {targetPath.trim() && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Input
                  label="Default base branch"
                  placeholder="main"
                  value={baseBranch}
                  isDisabled={saving}
                  onChange={setBaseBranch}
                />
                <Input
                  label="Verification command (optional)"
                  placeholder="e.g. cargo test or npm test"
                  value={verifyCmd}
                  isDisabled={saving}
                  onChange={setVerifyCmd}
                />
              </div>
            )}

            {error && (
              <p role="alert" className="text-body-2-regular text-text-error-primary">
                {error}
              </p>
            )}
          </div>
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" disabled={saving} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={saving || (!name.trim() && !targetPath.trim())}>
            {saving ? "Adding…" : "Add workspace"}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}

const CLI_SNIPPET = "engineer init my-repo --target . --artifacts ~/.engineer/workspaces/my-repo";

export function WorkspaceEmptyState({
  section,
  theme = "light",
  onAddWorkspace,
  onOpenSettings,
  onOpenDesigner,
}: {
  section: "dashboard" | "board" | "workspaces" | "icm";
  theme?: "light" | "dark";
  onAddWorkspace: () => void;
  onOpenSettings: () => void;
  onOpenDesigner?: () => void;
}) {
  const [copied, setCopied] = useState(false);

  const sectionHint =
    section === "dashboard"
      ? "Dashboard metrics aggregate across your registered workspaces."
      : section === "workspaces"
        ? "Workspace-scoped AI chats and PRD intake sessions start inside a workspace."
        : section === "icm"
          ? "ICM runs, workflows, and context policies operate on your registered workspaces."
          : "Your planning board tracks work items and execution tickets per workspace.";

  const copyCli = async () => {
    try {
      await navigator.clipboard.writeText(CLI_SNIPPET);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-6 py-10">
      <div className="flex w-full max-w-xl flex-col items-center text-center">
        <img
          src={theme === "light" ? "/ecplane-icon-light.svg" : "/ecplane-icon-dark.svg"}
          alt=""
          className="size-12 rounded-2xl object-contain"
        />
        <h2 className="mt-4 text-title-1-semibold text-text-primary">Welcome to ecplane</h2>
        <p className="mt-1.5 max-w-md text-body-regular text-text-secondary">
          {sectionHint} Register a repository workspace to get started.
        </p>

        <div className="mt-7 flex w-full max-w-md flex-col gap-2 text-start">
          <span className="px-1 text-caption-1-semibold text-text-tertiary">Start</span>

          <button
            type="button"
            onClick={onAddWorkspace}
            className="flex w-full cursor-pointer items-center gap-3 rounded-2xl border border-border-button-default bg-background-secondary-default px-4 py-3 text-start outline-none transition-colors duration-150 hover:border-border-button-hover hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring"
          >
            <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent-50 text-accent-600">
              <RiFolderAddLine aria-hidden className="size-4.5" />
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-body-medium text-text-primary">Add workspace…</span>
              <span className="text-caption-1-regular text-text-secondary">
                Create a standalone workspace or connect a local project folder
              </span>
            </span>
          </button>

          {section === "icm" && onOpenDesigner && (
            <button
              type="button"
              onClick={onOpenDesigner}
              className="flex w-full cursor-pointer items-center gap-3 rounded-2xl border border-border-button-default bg-background-primary-default px-4 py-3 text-start outline-none transition-colors duration-150 hover:border-border-button-hover hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring"
            >
              <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl bg-background-secondary-default text-foreground-icon-secondary">
                <RiFlowChart aria-hidden className="size-4.5" />
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-body-medium text-text-primary">Open Workflow Designer</span>
                <span className="text-caption-1-regular text-text-secondary">
                  Design global workflows and reusable context policies before adding a workspace
                </span>
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={onOpenSettings}
            className="flex w-full cursor-pointer items-center gap-3 rounded-2xl border border-border-button-default bg-background-primary-default px-4 py-3 text-start outline-none transition-colors duration-150 hover:border-border-button-hover hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring"
          >
            <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl bg-background-secondary-default text-foreground-icon-secondary">
              <RiSettings3Line aria-hidden className="size-4.5" />
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-body-medium text-text-primary">Configure Engineer settings</span>
              <span className="text-caption-1-regular text-text-secondary">
                Enable AI agents, GitHub listener, SQL MCP, or Google Cloud
              </span>
            </span>
          </button>
        </div>

        <div className="mt-5 flex w-full max-w-md flex-col gap-1.5 text-start">
          <span className="inline-flex items-center gap-1.5 px-1 text-caption-1-medium text-text-tertiary">
            <RiTerminalBoxLine aria-hidden className="size-3.5" />
            Or initialize from terminal
          </span>
          <div className="flex items-center gap-2 rounded-xl border border-separator-border bg-background-secondary-default px-3 py-2">
            <code className="min-w-0 flex-1 truncate font-mono text-caption-1-regular text-text-secondary">
              {CLI_SNIPPET}
            </code>
            <Button
              variant="ghost"
              size="small"
              iconOnly
              leadingIcon={copied ? RiCheckLine : RiFileCopyLine}
              aria-label="Copy CLI command"
              title={copied ? "Copied" : "Copy command"}
              onClick={() => void copyCli()}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
