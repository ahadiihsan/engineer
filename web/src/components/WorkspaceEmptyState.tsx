import { useWorkspaceConfirmation } from "./useWorkspaceConfirmation";
import { useEffect, useState, type FormEvent } from "react";
import {
  RiCheckLine,
  RiFileCopyLine,
  RiFolderAddLine,
  RiFolder3Line,
  RiGithubLine,
  RiSettings3Line,
  RiTerminalBoxLine,
} from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Tab, TabList, TabPanel, Tabs } from "@/components/base/tabs/tabs";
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
  const { ask, dialog } = useWorkspaceConfirmation();
  const [clone, setClone] = useState(false);
  const [repo, setRepo] = useState("");
  const [check, setCheck] = useState<{ repo: string; name?: string; branch?: string; error?: string } | null>(null);
  const [retry, setRetry] = useState(0);
  const [cloneName, setCloneName] = useState<string | null>(null);
  const [clonePath, setClonePath] = useState<string | null>(null);
  const [parent, setParent] = useState("~/.engineer/repos");
  const [progress, setProgress] = useState("");
  const [targetPath, setTargetPath] = useState("");
  const [localName, setLocalName] = useState("");
  const [baseBranch, setBaseBranch] = useState("main");
  const [verifyCmd, setVerifyCmd] = useState("");
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const remote = repo.trim();
  const result = check?.repo === remote ? check : null;
  const name = clone ? cloneName ?? result?.name ?? "" : localName;
  const projectPath = clone ? clonePath ?? (name.trim() ? `${parent}/${name.trim()}` : "") : targetPath;
  const canSubmit = clone
    ? Boolean(result?.name && name.trim() && projectPath.trim())
    : Boolean(name.trim() || targetPath.trim());

  useEffect(() => {
    if (!isOpen || !clone || !remote) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch("/api/github/check-repository", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ repo: remote }),
          signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok || !data.name) throw new Error(data.error || "Could not check repository.");
        if (!controller.signal.aborted) setCheck({ repo: remote, name: data.name, branch: data.branch });
      } catch (err) {
        if (!controller.signal.aborted) setCheck({ repo: remote, error: err instanceof Error ? err.message : "Could not check repository." });
      }
    }, 450);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [isOpen, clone, remote, retry]);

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
      if (picked && clone) {
        setParent(picked.replace(/[\\/]+$/, ""));
        setClonePath(null);
      } else if (picked) {
        setTargetPath(picked);
        if (!localName.trim()) setLocalName(inferNameFromPath(picked));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open folder picker.");
    } finally {
      setPicking(false);
    }
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (saving || picking || !canSubmit) return;
    const cleanPath = projectPath.trim();
    const cleanName = name.trim();
    setProgress("");
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/workspaces", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: cleanName || undefined,
          source: clone ? { kind: "github", repo: remote } : undefined,
          target_path: cleanPath || undefined,
          base_branch: !clone && cleanPath ? baseBranch.trim() || "main" : undefined,
          verify_cmd: !clone && cleanPath ? verifyCmd.trim() || undefined : undefined,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error || "Could not register workspace.");
      }
      let created = await res.json();
      if (created.job_id) {
        const url = `/api/workspaces/jobs/${created.job_id}`;
        do {
          await new Promise((resolve) => setTimeout(resolve, 600));
          created = await (await fetch(url)).json();
          setProgress(created.progress || "");
          if (created.error) throw new Error(created.error);
        } while (created.progress);
      }
      if (!created.id) throw new Error("Could not verify workspace creation.");
      if (!clone && cleanPath && !created.is_repo) {
        let initializeNow = await ask({
          title: "Initialize Git?",
          description: "Dev and worktrees require Git. An empty first commit will leave your existing files untracked.",
          confirmLabel: "Initialize Git",
          cancelLabel: "Skip for now",
        });
        while (initializeNow) {
          try {
            const init = await fetch(`/api/workspaces/${encodeURIComponent(created.id)}/git/init`, { method: "POST" });
            if (!init.ok) throw new Error((await init.json()).error);
            break;
          } catch (err) {
            initializeNow = await ask({
              title: "Workspace added without Git",
              description: err instanceof Error ? err.message : "Git initialization failed.",
              confirmLabel: "Retry",
              cancelLabel: "Skip for now",
            });
          }
        }
      }
      setCloneName(null);
      setClonePath(null);
      setParent("~/.engineer/repos");
      setCheck(null);
      setBaseBranch("main");
      setRepo("");
      setClone(false);
      setTargetPath("");
      setLocalName("");
      setVerifyCmd("");
      onOpenChange(false);
      await onCreated(created.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not register workspace.");
    } finally {
      setSaving(false);
    }
  };

  const source = clone ? "github" : "local";
  const tabStyle = "flex-1 justify-center rounded-lg py-1.5 [&>span]:text-text-secondary data-[selected]:bg-background-secondary-default data-[selected]:[&>span]:text-text-primary hover:bg-background-secondary-hover";

  return (
    <>
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!saving) onOpenChange(open);
      }}
      size="md"
    >
      <ModalHeader
        title="Add workspace"
      />
      <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-3">
        <ModalBody>
          <Tabs selectedKey={source} isDisabled={saving || picking} onSelectionChange={(key) => {
            setClone(key === "github");
            setError("");
          }}>
            <TabList aria-label="Workspace source" wrap className="rounded-xl border border-separator-border bg-background-primary-default p-1">
              <Tab id="local" icon={RiFolder3Line} className={tabStyle}>Local</Tab>
              <Tab id="github" icon={RiGithubLine} className={tabStyle}>GitHub</Tab>
            </TabList>
            <TabPanel id={source} className="flex flex-col gap-4">
              {clone && (
                <div className="flex flex-col gap-2">
                  <Input label="GitHub repository URL" placeholder="https://github.com/owner/repo" isRequired
                    value={repo} isDisabled={saving} onChange={(value) => {
                      setRepo(value);
                      setError("");
                    }} />
                  <div role="status" className="text-caption-1-regular text-text-secondary">
                    {!remote ? "Paste an HTTPS or SSH URL, or enter owner/repo." : result?.error ? (
                      <div className="flex items-center gap-2">
                        <span className="text-text-error-primary">{result.error}</span>
                        <Button type="button" size="small" variant="secondary" onClick={() => {
                          setCheck(null);
                          setRetry((value) => value + 1);
                        }}>Retry</Button>
                      </div>
                    ) : result?.name ? (
                      <span className="inline-flex items-center gap-1">
                        <RiCheckLine aria-hidden className="size-4" />
                        Repository accessible{result.branch && <> · <bdi>{result.branch}</bdi></>}
                      </span>
                    ) : "Checking repository access…"}
                  </div>
                </div>
              )}
              <Input
                label="Workspace name"
                isRequired={clone || !targetPath.trim()}
                placeholder="e.g. my-project"
                value={name}
                isDisabled={saving}
                onChange={clone ? setCloneName : setLocalName}
              />
              <div className="flex items-end gap-2">
                <div className="min-w-0 flex-1">
                  <Input
                    label={clone ? "Project path" : "Project folder (optional)"}
                    placeholder={clone ? "~/.engineer/repos/<name>" : "/path/to/project"}
                    value={projectPath}
                    isRequired={clone}
                    isDisabled={saving || picking}
                    onChange={(value) => {
                      if (clone) setClonePath(value);
                      else {
                        setTargetPath(value);
                        if (!localName.trim()) setLocalName(inferNameFromPath(value));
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
              <p className="-mt-2 text-caption-2-regular text-text-tertiary">
                {clone ? "Browse for a parent folder or enter the full destination. The destination must be empty or new."
                  : "Choose an existing folder or leave blank for planning only. Dev and worktrees require Git."}
              </p>
              {!clone && targetPath.trim() && (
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
            </TabPanel>
          </Tabs>
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" disabled={saving} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={saving || picking || !canSubmit}>
            {saving ? progress || "Adding…" : clone ? "Clone and add" : "Add workspace"}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
    {dialog}
    </>
  );
}

const CLI_SNIPPET = "engineer init my-repo --target . --artifacts ~/.engineer/workspaces/my-repo";

export function WorkspaceEmptyState({
  section,
  theme = "light",
  onAddWorkspace,
  onOpenSettings,
}: {
  section: "dashboard" | "board" | "workspaces";
  theme?: "light" | "dark";
  onAddWorkspace: () => void;
  onOpenSettings: () => void;
}) {
  const [copied, setCopied] = useState(false);

  const sectionHint =
    section === "dashboard"
      ? "Dashboard metrics aggregate across your registered workspaces."
      : section === "workspaces"
        ? "Workspace-scoped AI chats and PRD intake sessions start inside a workspace."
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
