import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { RiCloseLine, RiCloudLine, RiDatabase2Line, RiFileList3Line, RiFileTextLine, RiFolder3Line, RiFolderAddLine, RiFolderOpenLine, RiGithubLine, RiLayoutLine, RiAddLine, RiSettings3Line, RiSparklingLine } from "@remixicon/react";
import { cx } from "@/utils/cx";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { Select, SelectItem } from "@/components/base/select/select";
import { Switch } from "@/components/base/switch/switch";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import type { AgentSetting, DevExecutionConfig, GcloudSettings as GcloudSettingsData, GcloudStatus, MergeStrategy, NavigationLayout, SqlMcpSettings as SqlMcpSettingsData, WorkspaceSummary } from "../types";
import { AgentSettings, useAgentModels } from "./AgentSettings";
import { AppearanceSettings } from "./AppearanceSettings";
import { EmbeddingSettings } from "./EmbeddingSettings";
import { GcloudSettings } from "./GcloudSettings";
import { ModelSelector } from "./ModelSelector";
import { SqlMcpSettings } from "./SqlMcpSettings";
import { WorkspaceBranchPicker } from "./WorkspaceBranchPicker";
import { WorkspaceFilesView } from "./WorkspaceFilesView";

async function request(url: string, method = "GET", body?: object) {
  const response = await fetch(url, {
    method,
    ...(body && {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || "Engineer could not save or load these settings.");
  }
  if (response.status !== 204 && !response.headers.get("content-type")?.includes("application/json")) {
    throw new Error("This page is connected to an older Engineer server. Restart Engineer and reload the page.");
  }
  return response;
}

const errorMessage = (error: unknown) => error instanceof Error ? error.message : "Could not reach Engineer.";

export function WorkspaceSettings({
  workspaces, activeWorkspace, onChanged, onSelectWorkItem,
}: {
  workspaces: WorkspaceSummary[];
  activeWorkspace: string;
  onChanged: () => Promise<void>;
  onSelectWorkItem?: (itemId: string, workspaceId: string) => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [filesWorkspaceId, setFilesWorkspaceId] = useState<string | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [openError, setOpenError] = useState("");
  const workspace = workspaces.find((ws) => ws.id === selected);
  const fade = useScrollFade();

  if (filesWorkspaceId) {
    return (
      <WorkspaceFilesView
        workspaces={workspaces}
        initialWorkspace={filesWorkspaceId}
        onBack={() => setFilesWorkspaceId(null)}
        onSelectWorkItem={(itemId, wsId) => {
          setFilesWorkspaceId(null);
          onSelectWorkItem?.(itemId, wsId);
        }}
      />
    );
  }

  const openWorkspaceFolder = async (workspaceId: string) => {
    if (openingId) return;
    setOpeningId(workspaceId);
    setOpenError("");
    try {
      await request(`/api/workspaces/${encodeURIComponent(workspaceId)}/open-folder`, "POST", {});
    } catch (error) {
      setOpenError(errorMessage(error));
    } finally {
      setOpeningId(null);
    }
  };

  return (
    <section className="relative flex min-h-0 flex-1 flex-col">
      <h2 className="px-4 pt-4 pb-2 text-title-2-semibold text-text-primary sm:px-6">Registered Workspaces</h2>
      {openError && (
        <p role="alert" className="px-4 pb-2 text-body-regular text-text-error-primary sm:px-6">{openError}</p>
      )}
      <div className="relative min-h-0 flex-1">
        <div onScroll={fade.onScroll} className="h-full overflow-y-auto p-4 sm:px-6">
          {workspaces.length === 0 ? (
            <p className="text-body-regular text-text-secondary">No registered workspaces.</p>
          ) : (
            <ul className="max-w-4xl divide-y divide-separator-border overflow-hidden rounded-3xl border border-border-button-default bg-background-primary-default">
              {workspaces.map((ws) => (
                <li key={ws.id} className="group/row flex items-center transition-colors duration-150 hover:bg-background-secondary-hover">
                  <button
                    type="button"
                    className="flex min-h-14 min-w-0 flex-1 cursor-pointer items-center gap-3.5 rounded-none px-4 py-3.5 text-start outline-none focus-visible:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-border-focus-ring sm:px-5"
                    aria-haspopup="dialog"
                    onClick={() => setSelected(ws.id)}
                  >
                    <RiFolder3Line aria-hidden className="size-5 shrink-0 text-foreground-icon-secondary transition-colors duration-150 group-hover/row:text-foreground-icon-primary" />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="truncate text-body-medium text-text-primary">{ws.id}</span>
                      <span className="truncate font-mono text-caption-1-regular text-text-secondary">{ws.artifacts_dir}</span>
                    </span>
                    <RiSettings3Line aria-hidden className="size-5 shrink-0 text-foreground-icon-tertiary transition-colors duration-150 group-hover/row:text-foreground-icon-primary" />
                  </button>
                  <div className="flex items-center gap-1 pe-3 sm:pe-4">
                    <Button
                      variant="ghost"
                      size="small"
                      iconOnly
                      leadingIcon={RiFileList3Line}
                      aria-label={`Manage ${ws.id} files`}
                      title="Manage files"
                      onClick={() => setFilesWorkspaceId(ws.id)}
                    />
                    <Button
                      variant="ghost"
                      size="small"
                      iconOnly
                      leadingIcon={RiFolderOpenLine}
                      aria-label={`Open ${ws.id} folder in explorer`}
                      title="Open in Explorer"
                      disabled={openingId === ws.id}
                      onClick={() => void openWorkspaceFolder(ws.id)}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
        <ScrollFade progress={fade.progress} />
      </div>
      {workspace && (
        <WorkspaceModal
          key={workspace.id}
          workspace={workspace}
          onChanged={onChanged}
          onManageFiles={(wsId) => setFilesWorkspaceId(wsId)}
          onClose={() => setSelected(null)}
        />
      )}
    </section>
  );
}

function folderName(path: string) {
  return path.split(/[/\\]/).filter(Boolean).at(-1) ?? path;
}

function RepositoryLink({ repository }: { repository?: string | null }) {
  const [failed, setFailed] = useState(false);
  if (!repository || failed) return null;
  const owner = repository.split("/")[0];
  return (
    <a
      href={`https://github.com/${repository}`}
      target="_blank"
      rel="noopener noreferrer"
      title={repository}
      aria-label={`Open ${repository} on GitHub`}
      className="shrink-0 rounded-full outline-focus-ring focus-visible:outline-2"
    >
      <img
        src={`https://avatars.githubusercontent.com/${owner}?size=40`}
        alt=""
        className="size-5 rounded-full"
        onError={() => setFailed(true)}
      />
    </a>
  );
}

export function WorkspaceSettingsPanel({ workspace, onChanged, onManageFiles, onClose }: {
  workspace: WorkspaceSummary;
  onChanged: () => Promise<void>;
  onManageFiles?: (workspaceId: string) => void;
  onClose: () => void;
}) {
  return <WorkspaceModal key={workspace.id} workspace={workspace} onChanged={onChanged} onManageFiles={onManageFiles} onClose={onClose} asPanel />;
}

function WorkspaceModal({ workspace, onChanged, onManageFiles, onClose, asPanel = false }: {
  workspace: WorkspaceSummary;
  onChanged: () => Promise<void>;
  onManageFiles?: (workspaceId: string) => void;
  onClose: () => void;
  asPanel?: boolean;
}) {
  const [folders, setFolders] = useState(() => workspace.targets.map((target) => target.path));
  const [repositories, setRepositories] = useState<Record<string, string | null>>({});
  const [projects, setProjects] = useState(() => workspace.github_projects ?? []);
  const savedDevExec: DevExecutionConfig = workspace.dev_execution ?? {
    default_agent: { agent: "claude", model: null, thinking_level: null },
    max_parallel_tasks: 2,
    merge_strategy: "squash",
    require_passing_check: false,
  };
  const [devExec, setDevExec] = useState<DevExecutionConfig>(savedDevExec);
  const { models: devModels, loadingModels: loadingDevModels } = useAgentModels(devExec.default_agent.agent);
  const devModelLabelId = useId();
  const [projectInputOpen, setProjectInputOpen] = useState(false);
  const [projectUrl, setProjectUrl] = useState("");
  const [projectError, setProjectError] = useState("");
  const [busy, setBusy] = useState<"picking" | "saving" | null>(null);
  const [openingFolder, setOpeningFolder] = useState(false);
  const [pickerError, setPickerError] = useState("");
  const [openFolderError, setOpenFolderError] = useState("");
  const [saveError, setSaveError] = useState("");
  const endpoint = `/api/workspaces/${encodeURIComponent(workspace.id)}`;
  const savedProjects = workspace.github_projects ?? [];
  const devExecDirty =
    devExec.default_agent.agent !== savedDevExec.default_agent.agent
    || (devExec.default_agent.model || "") !== (savedDevExec.default_agent.model || "")
    || (devExec.default_agent.thinking_level || "") !== (savedDevExec.default_agent.thinking_level || "")
    || devExec.max_parallel_tasks !== savedDevExec.max_parallel_tasks
    || devExec.merge_strategy !== savedDevExec.merge_strategy
    || devExec.require_passing_check !== savedDevExec.require_passing_check;
  const dirty = Boolean(projectUrl.trim())
    || devExecDirty
    || projects.length !== savedProjects.length
    || projects.some((project, index) => project.url !== savedProjects[index]?.url)
    || folders.length !== workspace.targets.length
    || folders.some((path, index) => path !== workspace.targets[index]?.path);

  const requestedRepositories = useRef(new Set<string>());
  useEffect(() => {
    for (const path of folders) {
      if (requestedRepositories.current.has(path)) continue;
      requestedRepositories.current.add(path);
      request(`${endpoint}/folder-repository`, "POST", { path })
        .then((response) => response.json() as Promise<string | null>)
        .catch(() => null)
        .then((repository) => setRepositories((current) => ({ ...current, [path]: repository })));
    }
  }, [folders, endpoint]);

  const pickFolder = async () => {
    if (busy) return;
    setBusy("picking");
    setPickerError("");
    try {
      const response = await request(`${endpoint}/pick-folder`, "POST", {});
      const path: string | null = await response.json();
      if (!path) return;
      if (folders.includes(path)) {
        setPickerError("This folder is already listed.");
        return;
      }
      setFolders((current) => [...current, path]);
    } catch (error) {
      setPickerError(errorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  const openInternalFolder = async () => {
    if (openingFolder) return;
    setOpeningFolder(true);
    setOpenFolderError("");
    try {
      await request(`${endpoint}/open-folder`, "POST", {});
    } catch (error) {
      setOpenFolderError(errorMessage(error));
    } finally {
      setOpeningFolder(false);
    }
  };

  const pendingProject = () => {
    const match = /^https:\/\/github\.com\/orgs\/([a-z\d-]+)\/projects\/([1-9]\d*)(?:\/views\/[1-9]\d*)?\/?(?:[?#].*)?$/i.exec(projectUrl.trim());
    if (!match) {
      setProjectError("Enter an organization Project or view URL from github.com.");
      return;
    }
    const url = `https://github.com/orgs/${match[1].toLowerCase()}/projects/${match[2]}`;
    if (projects.some((project) => project.url === url)) {
      setProjectError("This Project is already listed.");
      return;
    }
    return { url, title: `${match[1]}/projects/${match[2]}` };
  };

  const addProject = () => {
    const project = pendingProject();
    if (!project) return;
    setProjects((current) => [...current, project]);
    setProjectInputOpen(false);
    setProjectUrl("");
    setProjectError("");
  };

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || !dirty) return;
    const pending = projectUrl.trim() ? pendingProject() : undefined;
    if (projectUrl.trim() && !pending) return;
    const urls = projects.map((project) => project.url);
    if (pending) urls.push(pending.url);
    setBusy("saving");
    setSaveError("");
    try {
      await request(`${endpoint}/settings`, "PUT", {
        folders,
        projects: urls,
        dev_execution: {
          default_agent: {
            agent: devExec.default_agent.agent,
            model: devExec.default_agent.model?.trim() || null,
            thinking_level: devExec.default_agent.thinking_level || null,
          },
          max_parallel_tasks: Math.max(1, Number(devExec.max_parallel_tasks) || 2),
          merge_strategy: devExec.merge_strategy,
          require_passing_check: devExec.require_passing_check,
        },
      });
      onClose();
      void onChanged();
    } catch (error) {
      setSaveError(errorMessage(error));
      setBusy(null);
    }
  };

  const formContent = (
          <div className="flex flex-col gap-5">
            <section aria-labelledby="workspace-internal-storage" className="flex flex-col gap-2">
              <h3 id="workspace-internal-storage" className="text-headline-medium text-text-primary">Internal storage</h3>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-button-default bg-background-primary-default p-3">
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-body-medium text-text-primary">Workspace folder</span>
                  <span title={workspace.artifacts_dir} className="truncate font-mono text-caption-1-regular text-text-secondary">
                    {workspace.artifacts_dir}
                  </span>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <Button
                    variant="secondary"
                    size="small"
                    leadingIcon={RiFolderOpenLine}
                    disabled={openingFolder}
                    onClick={() => void openInternalFolder()}
                  >
                    {openingFolder ? "Opening…" : "Open in Explorer"}
                  </Button>
                  {onManageFiles && (
                    <Button
                      variant="secondary"
                      size="small"
                      leadingIcon={RiFileList3Line}
                      disabled={busy !== null}
                      onClick={() => {
                        onClose();
                        onManageFiles(workspace.id);
                      }}
                    >
                      Manage files
                    </Button>
                  )}
                </div>
              </div>
              {openFolderError && <p role="alert" className="text-body-regular text-text-error-primary">{openFolderError}</p>}
            </section>

            <section aria-labelledby="workspace-folders" className="flex flex-col gap-2">
              <h3 id="workspace-folders" className="text-headline-medium text-text-primary">Source folders</h3>
              <div className="overflow-hidden rounded-xl border border-border-button-default bg-background-primary-default">
                <ul className="divide-y divide-separator-border">
                  {folders.map((path, index) => {
                    const name = folderName(path);
                    return (
                      <li key={path} className="flex min-h-14 items-center gap-3 px-3 py-2">
                        <RiFolder3Line aria-hidden className="size-5 shrink-0 text-foreground-icon-secondary" />
                        <div className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate text-body-medium text-text-primary">{name}</span>
                          <span title={path} className="truncate text-caption-1-regular text-text-secondary">{path}</span>
                        </div>
                        <RepositoryLink key={repositories[path] ?? ""} repository={repositories[path]} />
                        {index === 0 && (
                          <span className="rounded-full border border-separator-border px-2 py-0.5 text-caption-1-medium text-text-secondary">Primary</span>
                        )}
                        <Button
                          variant="ghost"
                          size="small"
                          iconOnly
                          leadingIcon={RiCloseLine}
                          aria-label={`Remove ${name}`}
                          disabled={busy !== null}
                          onClick={() => {
                            setFolders((current) => current.filter((folder) => folder !== path));
                            setPickerError("");
                          }}
                        />
                      </li>
                    );
                  })}
                </ul>
                <Button
                  variant="ghost"
                  leadingIcon={RiFolderAddLine}
                  className="min-h-11 w-full justify-start rounded-none border-t border-separator-border bg-background-secondary-default px-3 text-text-primary hover:bg-background-secondary-hover"
                  disabled={busy !== null}
                  onClick={() => void pickFolder()}
                >
                  {busy === "picking" ? "Choosing folder…" : "Add folder"}
                </Button>
              </div>
              {pickerError && <p role="alert" className="text-body-regular text-text-error-primary">{pickerError}</p>}
              {workspace.targets[0] && (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-button-default bg-background-primary-default px-3 py-2.5">
                  <div className="flex min-w-0 flex-col">
                    <span className="text-body-medium text-text-primary">Branch &amp; worktree</span>
                    <span className="text-caption-1-regular text-text-secondary">
                      New work-item branches are created from the workspace&apos;s active branch.
                    </span>
                  </div>
                  <WorkspaceBranchPicker
                    workspace={workspace.id}
                    variant="default"
                    currentBranch={workspace.targets[0].current_branch ?? workspace.targets[0].base_branch}
                    onSwitched={() => void onChanged()}
                  />
                </div>
              )}
            </section>

            <section aria-labelledby="workspace-github" className="flex flex-col gap-2">
              <h3 id="workspace-github" className="text-headline-medium text-text-primary">GitHub organization Projects</h3>
              <div className="overflow-hidden rounded-xl border border-border-button-default bg-background-primary-default">
                <ul className="divide-y divide-separator-border">
                  {projects.map((project) => (
                    <li key={project.url} className="flex min-h-14 items-center gap-3 px-3 py-2">
                      <RiGithubLine aria-hidden className="size-5 shrink-0 text-foreground-icon-secondary" />
                      <div className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-body-medium text-text-primary">{project.title}</span>
                        <span title={project.url} className="truncate text-caption-1-regular text-text-secondary">{project.url}</span>
                      </div>
                      <Button
                        variant="ghost"
                        size="small"
                        iconOnly
                        leadingIcon={RiCloseLine}
                        aria-label={`Remove ${project.title}`}
                        disabled={busy !== null}
                        onClick={() => setProjects((current) => current.filter((entry) => entry.url !== project.url))}
                      />
                    </li>
                  ))}
                </ul>
                {projectInputOpen ? (
                  <div className="flex flex-col gap-2 border-t border-separator-border p-3">
                    <Input
                      autoFocus
                      label="Organization Project URL"
                      placeholder="https://github.com/orgs/my-org/projects/12"
                      value={projectUrl}
                      onChange={(value) => { setProjectUrl(value); setProjectError(""); }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                          event.preventDefault();
                          addProject();
                        }
                      }}
                      isDisabled={busy !== null}
                      isInvalid={Boolean(projectError)}
                      errorMessage={projectError}
                    />
                    <div className="flex gap-2">
                      <Button variant="secondary" size="small" disabled={busy !== null || !projectUrl.trim()} onClick={addProject}>Add</Button>
                      <Button variant="ghost" size="small" disabled={busy !== null} onClick={() => {
                        setProjectInputOpen(false);
                        setProjectUrl("");
                        setProjectError("");
                      }}>Cancel</Button>
                    </div>
                  </div>
                ) : (
                  <Button
                    variant="ghost"
                    leadingIcon={RiAddLine}
                    className="min-h-11 w-full justify-start rounded-none border-t border-separator-border bg-background-secondary-default px-3 text-text-primary hover:bg-background-secondary-hover"
                    disabled={busy !== null}
                    onClick={() => setProjectInputOpen(true)}
                  >
                    Add Project
                  </Button>
                )}
              </div>
              <p className="text-caption-1-regular text-text-secondary">GitHub repositories are detected from source folders.</p>
            </section>

            <section aria-labelledby="workspace-dev-exec" className="flex flex-col gap-3">
              <h3 id="workspace-dev-exec" className="text-headline-medium text-text-primary">Dev Execution</h3>
              <div className="grid grid-cols-1 gap-3 rounded-xl border border-border-button-default bg-background-primary-default p-3 sm:grid-cols-2">
                <Select
                  label="Default agent"
                  selectedKey={devExec.default_agent.agent}
                  isDisabled={busy !== null}
                  onSelectionChange={(key) => {
                    if (!key) return;
                    setDevExec((prev) => ({
                      ...prev,
                      default_agent: {
                        ...prev.default_agent,
                        agent: String(key),
                        model: null,
                        thinking_level: null,
                      },
                    }));
                  }}
                >
                  <SelectItem id="claude" textValue="Claude Code">Claude Code</SelectItem>
                  <SelectItem id="codex" textValue="Codex">Codex</SelectItem>
                  <SelectItem id="agy" textValue="Antigravity (agy)">Antigravity (agy)</SelectItem>
                  <SelectItem id="opencode" textValue="OpenCode">OpenCode</SelectItem>
                  <SelectItem id="commandcode" textValue="Command Code">Command Code</SelectItem>
                </Select>

                <div className="flex flex-col gap-1">
                  <span id={devModelLabelId} className="text-body-medium text-text-primary">
                    Default model
                  </span>
                  <ModelSelector
                    aria-labelledby={devModelLabelId}
                    currentModel={devExec.default_agent.model ?? null}
                    availableModels={devModels}
                    thinkingLevel={devExec.default_agent.thinking_level ?? null}
                    loading={loadingDevModels}
                    defaultLabel="Agent default"
                    placement="bottom start"
                    triggerVariant="field"
                    triggerClassName="h-9 w-full max-w-none py-2 text-body-medium"
                    disabled={busy !== null}
                    onChangeModel={(modelId) =>
                      setDevExec((prev) => ({
                        ...prev,
                        default_agent: { ...prev.default_agent, model: modelId },
                      }))
                    }
                    onChangeThinkingLevel={(level) =>
                      setDevExec((prev) => ({
                        ...prev,
                        default_agent: { ...prev.default_agent, thinking_level: level },
                      }))
                    }
                    onSelectDefault={() =>
                      setDevExec((prev) => ({
                        ...prev,
                        default_agent: { ...prev.default_agent, model: null, thinking_level: null },
                      }))
                    }
                  />
                </div>

                <Input
                  label="Max parallel tasks"
                  type="number"
                  inputMode="numeric"
                  value={String(devExec.max_parallel_tasks)}
                  isDisabled={busy !== null}
                  onChange={(value) =>
                    setDevExec((prev) => ({
                      ...prev,
                      max_parallel_tasks: Math.min(16, Math.max(1, parseInt(value, 10) || 1)),
                    }))
                  }
                />

                <Select
                  label="Merge strategy"
                  selectedKey={devExec.merge_strategy}
                  isDisabled={busy !== null}
                  onSelectionChange={(key) => {
                    if (!key) return;
                    setDevExec((prev) => ({
                      ...prev,
                      merge_strategy: String(key) as MergeStrategy,
                    }));
                  }}
                >
                  <SelectItem id="squash" textValue="Squash (default)">Squash (default)</SelectItem>
                  <SelectItem id="rebase_ff" textValue="Rebase fast-forward">Rebase fast-forward</SelectItem>
                  <SelectItem id="merge" textValue="Merge commit">Merge commit</SelectItem>
                </Select>

              </div>
              <Switch
                isSelected={devExec.require_passing_check}
                isDisabled={busy !== null}
                onChange={(required) => setDevExec((prev) => ({ ...prev, require_passing_check: required }))}
                aria-describedby="require-check-help"
              >
                Require a passing check before integrating
              </Switch>
              <p id="require-check-help" className="text-body-regular text-text-secondary">
                An ICM run is only integrated when its current code passed the repository&apos;s <code>verify_cmd</code>.
              </p>
            </section>
            {saveError && <p role="alert" className="whitespace-pre-line wrap-anywhere text-body-regular text-text-error-primary">{saveError}</p>}
          </div>
  );

  if (asPanel) {
    return (
      <form onSubmit={save} className="flex min-h-0 w-full flex-1 flex-col overflow-hidden">
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          <div className="mx-auto flex max-w-3xl flex-col gap-5">
            <div className="flex flex-col gap-0.5">
              <h2 className="text-title-2-semibold text-text-primary">{workspace.id}</h2>
              <p className="font-mono text-caption-1-regular text-text-secondary">{workspace.artifacts_dir}</p>
            </div>
            {formContent}
          </div>
        </div>
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-separator-border bg-background-primary-default px-6 py-3">
          <Button variant="secondary" disabled={busy !== null} onClick={onClose}>Back to chat</Button>
          <Button variant="primary" type="submit" disabled={busy !== null || !dirty}>
            {busy === "saving" ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </form>
    );
  }

  return (
    <Modal isOpen onOpenChange={(open) => { if (!open && !busy) onClose(); }} size="lg">
      <ModalHeader title={`${workspace.id} settings`} description={workspace.artifacts_dir} />
      <form onSubmit={save} className="flex min-h-0 flex-col gap-3">
        <ModalBody>{formContent}</ModalBody>
        <ModalFooter>
          <Button variant="secondary" disabled={busy !== null} onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={busy !== null || !dirty}>
            {busy === "saving" ? "Saving…" : "Save"}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}

type ListenerSettings = {
  github_issue_listener: boolean;
  github_error: string | null;
  sql_mcp: SqlMcpSettingsData;
  gcloud: GcloudSettingsData;
  agents?: AgentSetting[];
};

export type SettingsTab = "agents" | "appearance" | "github" | "sql" | "gcloud" | "embeddings";

export function EngineerSettings({
  workspaces,
  gcloudStatus,
  checkingGcloud,
  settingsVersion,
  onCheckGcloud,
  onOpenGcloudModal,
  onAgentsChanged,
  navigationLayout,
  onNavigationLayoutChange,
  initialTab,
}: {
  workspaces: WorkspaceSummary[];
  gcloudStatus: GcloudStatus | null;
  checkingGcloud: boolean;
  settingsVersion: number;
  onCheckGcloud: (openModalIfUnauthenticated: boolean) => Promise<void>;
  onOpenGcloudModal: () => void;
  onAgentsChanged?: (agents: AgentSetting[]) => void;
  navigationLayout: NavigationLayout;
  onNavigationLayoutChange: (layout: NavigationLayout) => void;
  initialTab?: SettingsTab;
}) {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab ?? "agents");
  const [settings, setSettings] = useState<ListenerSettings>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [refreshingAgents, setRefreshingAgents] = useState(false);

  useEffect(() => {
    if (saving) return;
    let disposed = false;
    const refresh = async () => {
      try {
        const data: ListenerSettings = await (await request("/api/settings")).json();
        if (!disposed) {
          setSettings(data);
          if (data.agents) onAgentsChanged?.(data.agents);
        }
      } catch (error) {
        if (!disposed) setError(errorMessage(error));
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 5000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [saving, settingsVersion, onAgentsChanged]);

  const refreshAgentsNow = async () => {
    setRefreshingAgents(true);
    setError("");
    try {
      const data: ListenerSettings = await (await request("/api/settings")).json();
      setSettings(data);
      if (data.agents) onAgentsChanged?.(data.agents);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setRefreshingAgents(false);
    }
  };

  const updateSettings = async (patch: {
    github_issue_listener?: boolean;
    sql_mcp_enabled?: boolean;
    sql_mcp_internal?: boolean;
    sql_mcp_enable_write_operations?: boolean;
    gcloud_enabled?: boolean;
    gcloud_read_only?: boolean;
    agents_enabled?: Record<string, boolean>;
    agents_default_models?: Record<string, string | null>;
    agents_default_thinking_levels?: Record<string, string | null>;
  }) => {
    setSaving(true);
    setError("");
    try {
      const next: ListenerSettings = await (await request("/api/settings", "PUT", patch)).json();
      setSettings(next);
      if (next.agents) onAgentsChanged?.(next.agents);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  const navCategories: { id: SettingsTab; label: string; description: string; icon: typeof RiSparklingLine }[] = [
    { id: "agents", label: "AI Agents", description: "Runners & default models", icon: RiSparklingLine },
    { id: "appearance", label: "Appearance", description: "Navigation layout", icon: RiLayoutLine },
    { id: "github", label: "GitHub", description: "Issue listener & sync", icon: RiGithubLine },
    { id: "sql", label: "SQL Databases", description: "MCP database access", icon: RiDatabase2Line },
    { id: "gcloud", label: "Google Cloud", description: "CLI auth & read-only mode", icon: RiCloudLine },
    { id: "embeddings", label: "Embeddings", description: "Context Resources vector search", icon: RiFileTextLine },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background-primary-default @min-[44rem]/shell:flex-row">
      <nav
        aria-label="Settings categories"
        className="flex shrink-0 gap-1 overflow-x-auto border-b border-separator-border p-2 @min-[44rem]/shell:w-64 @min-[44rem]/shell:flex-col @min-[44rem]/shell:overflow-x-hidden @min-[44rem]/shell:overflow-y-auto @min-[44rem]/shell:border-e @min-[44rem]/shell:border-b-0 @min-[44rem]/shell:p-4"
      >
        <span className="hidden px-2.5 pb-1.5 text-caption-1-semibold text-text-tertiary @min-[44rem]/shell:block">
          Engineer settings
        </span>
        {navCategories.map((cat) => {
          const Icon = cat.icon;
          const active = activeTab === cat.id;
          return (
            <button
              key={cat.id}
              type="button"
              onClick={() => setActiveTab(cat.id)}
              aria-current={active ? "page" : undefined}
              className={cx(
                "flex shrink-0 cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-start outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-border-focus-ring @min-[44rem]/shell:w-full",
                active
                  ? "bg-background-secondary-default text-text-primary"
                  : "text-text-secondary hover:bg-background-secondary-hover hover:text-text-primary",
              )}
            >
              <Icon
                aria-hidden
                className={cx("size-4 shrink-0", active ? "text-foreground-icon-primary" : "text-foreground-icon-secondary")}
              />
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-body-2-medium">{cat.label}</span>
                <span className="hidden truncate text-caption-2-regular text-text-tertiary @min-[44rem]/shell:block">
                  {cat.description}
                </span>
              </span>
            </button>
          );
        })}
      </nav>

      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-5 sm:p-8">
        <div className={cx("flex max-w-3xl flex-col gap-6", activeTab !== "appearance" && "mx-auto")}>
          {activeTab === "agents" && (
            <AgentSettings
              agents={settings?.agents}
              serverLoaded={Boolean(settings)}
              saving={saving}
              refreshing={refreshingAgents}
              onToggle={(id, enabled) => updateSettings({ agents_enabled: { [id]: enabled } })}
              onChangeDefaultModel={(id, model) => updateSettings({ agents_default_models: { [id]: model } })}
              onChangeDefaultThinkingLevel={(id, level) => updateSettings({ agents_default_thinking_levels: { [id]: level } })}
              onRefresh={refreshAgentsNow}
            />
          )}

          {activeTab === "appearance" && (
            <AppearanceSettings
              navigationLayout={navigationLayout}
              onNavigationLayoutChange={onNavigationLayoutChange}
            />
          )}

          {activeTab === "github" && (
            <section className="flex flex-col gap-4">
              <h2 className="text-title-2-semibold text-text-primary">GitHub</h2>
              <div className="flex max-w-2xl flex-col gap-3 rounded-3xl border border-border-button-default bg-background-primary-default p-4">
                <Switch
                  isSelected={settings?.github_issue_listener ?? false}
                  isDisabled={!settings || saving}
                  onChange={(enabled) => void updateSettings({ github_issue_listener: enabled })}
                  aria-describedby="github-listener-help"
                >
                  GitHub issue listener
                </Switch>
                <p id="github-listener-help" className="text-body-regular text-text-secondary">
                  While Engineer is running, new issues in connected repositories, issues added to organization Projects, and matching issue references go to Draft. Sign in on the Engineer machine with <code>gh auth login</code>. For Project access, run <code>gh auth refresh -h github.com -s read:project</code>.
                </p>
                {(error || settings?.github_error) && <p role="alert" className="whitespace-pre-line wrap-anywhere text-body-regular text-text-error-primary">{error || settings?.github_error}</p>}
              </div>
            </section>
          )}

          {activeTab === "sql" && (
            <SqlMcpSettings
              settings={settings?.sql_mcp}
              serverLoaded={Boolean(settings)}
              workspaces={workspaces}
              saving={saving}
              onToggle={updateSettings}
              onCredentialsChanged={(nextSqlMcp) =>
                setSettings((prev) => (prev ? { ...prev, sql_mcp: nextSqlMcp } : prev))
              }
            />
          )}

          {activeTab === "gcloud" && (
            <GcloudSettings
              settings={settings?.gcloud}
              serverLoaded={Boolean(settings)}
              saving={saving}
              status={gcloudStatus}
              checking={checkingGcloud}
              onToggle={updateSettings}
              onCheckStatus={onCheckGcloud}
              onOpenAuthModal={onOpenGcloudModal}
            />
          )}

          {activeTab === "embeddings" && <EmbeddingSettings />}
        </div>
      </div>
    </div>
  );
}
