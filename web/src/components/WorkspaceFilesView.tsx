import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  RiAttachmentLine,
  RiBookmarkFill,
  RiBookmarkLine,
  RiBookOpenLine,
  RiCloseLine,
  RiDeleteBinLine,
  RiDownloadLine,
  RiEyeLine,
  RiFileLine,
  RiFolderLine,
  RiFolderOpenLine,
  RiGitRepositoryLine,
  RiRefreshLine,
} from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Chip } from "@/components/base/badges/chip";
import { StatusDot } from "@/components/base/badges/status-dot";
import { SearchField } from "@/components/base/search-field/search-field";
import { Tab, TabList, TabPanel, Tabs } from "@/components/base/tabs/tabs";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { ContextResourcesPane } from "./ContextResourcesPane";
import { DirectoryBrowserPane } from "./DirectoryBrowserPane";
import { RichMarkdown, type LocalFileCitation } from "./RichMarkdown";
import type {
  ContextResourcesResponse,
  ResourceEntry,
  WorkspaceFileItem,
  WorkspaceFilesResponse,
  WorkspaceSummary,
} from "../types";
import { formatBytes } from "../utils/attachments";

export type FilesSubTab = "directory" | "attachments" | "workspace_files" | "context_resources";

function isAttachmentFile(file: WorkspaceFileItem): boolean {
  return file.work_item_id !== "__workspace__" || file.relative_path.startsWith(".workspace/attachments/");
}

function isPreviewableText(file: WorkspaceFileItem): boolean {
  const lower = file.filename.toLowerCase();
  return (
    file.mime_type === "text/markdown" ||
    file.mime_type === "text/plain" ||
    lower.endsWith(".md") ||
    lower.endsWith(".markdown") ||
    lower.endsWith(".txt")
  );
}

function isMarkdownFile(file: WorkspaceFileItem): boolean {
  const lower = file.filename.toLowerCase();
  return file.mime_type === "text/markdown" || lower.endsWith(".md") || lower.endsWith(".markdown");
}

export function WorkspaceFilesView({
  workspaces,
  initialWorkspace,
  initialTab = "workspace_files",
  initialDirectoryFile,
  onSelectWorkItem,
  onBack,
  onOpenEmbeddingSettings,
}: {
  workspaces: WorkspaceSummary[];
  initialWorkspace: string;
  initialTab?: FilesSubTab;
  initialDirectoryFile?: LocalFileCitation | null;
  onSelectWorkItem: (itemId: string, workspaceId: string) => void;
  onBack: () => void;
  onOpenEmbeddingSettings?: () => void;
}) {
  const workspaceId = initialWorkspace || workspaces[0]?.id || "";
  const workspaceSummary = workspaces.find((w) => w.id === workspaceId);
  const [activeTab, setActiveTab] = useState<FilesSubTab>(initialTab);
  const [data, setData] = useState<WorkspaceFilesResponse | null>(null);
  const [contextData, setContextData] = useState<ContextResourcesResponse | null>(null);
  const [contextLoading, setContextLoading] = useState(false);
  const [togglingContextKey, setTogglingContextKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [openingFolder, setOpeningFolder] = useState(false);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<{ url: string; alt: string } | null>(null);
  const [docPreview, setDocPreview] = useState<{
    file: WorkspaceFileItem;
    content: string;
    loading: boolean;
    error: string;
  } | null>(null);
  const fade = useScrollFade();
  const workspaceIdRef = useRef(workspaceId);
  workspaceIdRef.current = workspaceId;
  const filesRequestRef = useRef(0);
  const filesAbortRef = useRef<AbortController | null>(null);
  const contextRequestRef = useRef(0);
  const contextAbortRef = useRef<AbortController | null>(null);
  const previewRequestRef = useRef(0);
  const previewAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const fetchContextResources = useCallback(async (wsId: string) => {
    contextAbortRef.current?.abort();
    const requestId = ++contextRequestRef.current;
    if (!wsId) {
      contextAbortRef.current = null;
      setContextData(null);
      setContextLoading(false);
      return;
    }
    const controller = new AbortController();
    contextAbortRef.current = controller;
    setContextLoading(true);
    try {
      const res = await fetch(
        `/api/workspaces/${encodeURIComponent(wsId)}/context-resources`,
        { signal: controller.signal },
      );
      if (!res.ok) return;
      const json: ContextResourcesResponse = await res.json();
      if (
        !controller.signal.aborted &&
        requestId === contextRequestRef.current &&
        workspaceIdRef.current === wsId
      ) {
        setContextData(json);
      }
    } catch {
      // Ignore aborted or transient context resource reads.
    } finally {
      if (requestId === contextRequestRef.current && workspaceIdRef.current === wsId) {
        setContextLoading(false);
      }
    }
  }, []);

  const fetchFiles = useCallback(async (wsId: string) => {
    filesAbortRef.current?.abort();
    const requestId = ++filesRequestRef.current;
    if (!wsId) {
      filesAbortRef.current = null;
      setData(null);
      setError("");
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    filesAbortRef.current = controller;
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/workspaces/${encodeURIComponent(wsId)}/files`, {
        signal: controller.signal,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(err?.error || "Could not load workspace files.");
      }
      const json: WorkspaceFilesResponse = await res.json();
      if (
        !controller.signal.aborted &&
        requestId === filesRequestRef.current &&
        workspaceIdRef.current === wsId
      ) {
        setData(json);
      }
    } catch (err) {
      if (
        !controller.signal.aborted &&
        requestId === filesRequestRef.current &&
        workspaceIdRef.current === wsId
      ) {
        setError(err instanceof Error ? err.message : "Could not load workspace files.");
      }
    } finally {
      if (requestId === filesRequestRef.current && workspaceIdRef.current === wsId) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    setData(null);
    setContextData(null);
    setError("");
    setConfirmKey(null);
    setQuery("");
    setLightbox(null);
    setDocPreview(null);
    previewAbortRef.current?.abort();
    previewAbortRef.current = null;
    void fetchFiles(workspaceId);
    void fetchContextResources(workspaceId);
    return () => {
      filesAbortRef.current?.abort();
      contextAbortRef.current?.abort();
      previewAbortRef.current?.abort();
    };
  }, [workspaceId, fetchFiles, fetchContextResources]);

  const linkedByPath = useMemo(() => {
    const map = new Map<string, ResourceEntry>();
    for (const entry of contextData?.entries ?? []) {
      if (entry.source_kind === "workspace_file" || entry.source_kind === "attachment") {
        map.set(entry.path, entry);
      }
    }
    return map;
  }, [contextData]);

  const toggleFileInContext = async (file: WorkspaceFileItem) => {
    const wsId = workspaceId;
    const key = `${file.work_item_id}:${file.filename}`;
    setTogglingContextKey(key);
    setError("");
    try {
      const existing = linkedByPath.get(file.relative_path);
      if (existing) {
        const res = await fetch(
          `/api/workspaces/${encodeURIComponent(wsId)}/context-resources/${encodeURIComponent(existing.id)}`,
          { method: "DELETE" },
        );
        if (!res.ok && res.status !== 204) {
          const err = await res.json().catch(() => null);
          throw new Error(err?.error || "Could not unlink file from Context Resources.");
        }
      } else {
        const sourceKind = isAttachmentFile(file) ? "attachment" : "workspace_file";
        const res = await fetch(
          `/api/workspaces/${encodeURIComponent(wsId)}/context-resources/link`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              source_kind: sourceKind,
              path: file.relative_path,
            }),
          },
        );
        if (!res.ok) {
          const err = await res.json().catch(() => null);
          throw new Error(err?.error || "Could not include file in Context Resources.");
        }
      }
      if (workspaceIdRef.current === wsId) await fetchContextResources(wsId);
    } catch (err) {
      if (workspaceIdRef.current === wsId) {
        setError(err instanceof Error ? err.message : "Context resource update failed.");
      }
    } finally {
      if (workspaceIdRef.current === wsId) setTogglingContextKey(null);
    }
  };

  useEffect(() => {
    if (!lightbox && !docPreview) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setLightbox(null);
        setDocPreview(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightbox, docPreview]);

  const openDocPreview = async (file: WorkspaceFileItem) => {
    previewAbortRef.current?.abort();
    const controller = new AbortController();
    previewAbortRef.current = controller;
    const requestId = ++previewRequestRef.current;
    const wsId = workspaceId;
    const isCurrent = () =>
      !controller.signal.aborted &&
      requestId === previewRequestRef.current &&
      workspaceIdRef.current === wsId;
    setDocPreview({ file, content: "", loading: true, error: "" });
    try {
      const res = await fetch(file.url, { signal: controller.signal });
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(err?.error || "Could not load file preview.");
      }
      const text = await res.text();
      if (isCurrent()) setDocPreview({ file, content: text, loading: false, error: "" });
    } catch (err) {
      if (isCurrent()) {
        setDocPreview({
          file,
          content: "",
          loading: false,
          error: err instanceof Error ? err.message : "Could not load file preview.",
        });
      }
    }
  };

  const openFolder = async () => {
    if (!workspaceId || openingFolder) return;
    setOpeningFolder(true);
    setError("");
    try {
      const res = await fetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/open-folder`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(err?.error || "Could not open workspace folder.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open workspace folder.");
    } finally {
      setOpeningFolder(false);
    }
  };

  const deleteFile = async (file: WorkspaceFileItem) => {
    const wsId = workspaceId;
    const key = `${file.work_item_id}:${file.filename}`;
    setDeletingKey(key);
    setError("");
    try {
      const res = await fetch(file.url, { method: "DELETE" });
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(err?.error || "Could not delete file.");
      }
      if (workspaceIdRef.current === wsId) {
        setConfirmKey(null);
        await Promise.all([fetchFiles(wsId), fetchContextResources(wsId)]);
      }
    } catch (err) {
      if (workspaceIdRef.current === wsId) {
        setError(err instanceof Error ? err.message : "Could not delete file.");
      }
    } finally {
      if (workspaceIdRef.current === wsId) setDeletingKey(null);
    }
  };

  const allWorkspaceFiles = useMemo(
    () => (data?.files ?? []).filter((f) => !isAttachmentFile(f)),
    [data],
  );
  const allAttachments = useMemo(
    () => (data?.files ?? []).filter((f) => isAttachmentFile(f)),
    [data],
  );

  const filteredFiles = useMemo(() => {
    const base = activeTab === "attachments" ? allAttachments : allWorkspaceFiles;
    const needle = query.trim().toLowerCase();
    if (!needle) return base;
    return base.filter(
      (f) =>
        f.filename.toLowerCase().includes(needle) ||
        f.work_item_id.toLowerCase().includes(needle) ||
        f.work_item_title.toLowerCase().includes(needle),
    );
  }, [activeTab, allAttachments, allWorkspaceFiles, query]);

  if (!workspaceId) {
    return (
      <section className="flex min-h-0 flex-1 flex-col p-4 sm:px-6">
        <h2 className="text-title-2-semibold text-text-primary">Workspace Files</h2>
        <p className="mt-2 text-body-regular text-text-secondary">No registered workspaces.</p>
      </section>
    );
  }

  const totalFiles = data?.files.length ?? 0;
  const artifactsDir = data?.artifacts_dir ?? workspaceSummary?.artifacts_dir ?? "";
  const pendingContextCount =
    (contextData?.counts.unindexed ?? 0) + (contextData?.counts.stale ?? 0);

  const renderFileList = () => (
    <div className="relative min-h-0 flex-1">
      <div onScroll={fade.onScroll} className="h-full overflow-y-auto p-4 sm:px-6">
        {loading && !data ? (
          <p className="text-body-regular text-text-secondary">Loading workspace files…</p>
        ) : filteredFiles.length === 0 ? (
          <p className="text-body-regular text-text-secondary">
            {query.trim()
              ? "No matching files found."
              : activeTab === "attachments"
                ? "No attachments in this workspace yet."
                : "No workspace files yet."}
          </p>
        ) : (
          <ul className="max-w-4xl divide-y divide-separator-border overflow-hidden rounded-3xl border border-border-button-default bg-background-primary-default">
            {filteredFiles.map((file) => {
              const key = `${file.work_item_id}:${file.filename}`;
              const isDeleting = deletingKey === key;
              const isConfirming = confirmKey === key;
              const linkedEntry = linkedByPath.get(file.relative_path);
              const isToggling = togglingContextKey === key;
              return (
                <li key={key} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5">
                  {file.is_image ? (
                    <button
                      type="button"
                      onClick={() => setLightbox({ url: file.url, alt: file.filename })}
                      className="shrink-0 cursor-pointer overflow-hidden rounded-lg border border-separator-border outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                      title="Preview image"
                    >
                      <img
                        src={file.url}
                        alt={file.filename}
                        className="size-10 object-cover"
                      />
                    </button>
                  ) : (
                    <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-separator-border bg-background-secondary-default">
                      <RiFileLine aria-hidden className="size-5 text-foreground-icon-secondary" />
                    </div>
                  )}

                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-body-2-medium text-text-primary">{file.filename}</span>
                      {file.work_item_id === "__workspace__" ? (
                        <Chip variant="caption" color="blue">
                          {file.relative_path.startsWith(".workspace/attachments/")
                            ? "Chat attachment"
                            : "Workspace file"}
                        </Chip>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onSelectWorkItem(file.work_item_id, workspaceId)}
                          className="cursor-pointer rounded-full border border-separator-border bg-background-secondary-default px-2 py-0.5 font-mono text-caption-2-medium text-text-primary hover:bg-background-secondary-hover outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                          title={file.work_item_title}
                        >
                          {file.work_item_id}
                        </button>
                      )}
                      {linkedEntry && (
                        <Chip
                          variant="caption"
                          color={linkedEntry.status === "synced" ? "lime" : "yellow"}
                        >
                          <StatusDot
                            color={linkedEntry.status === "synced" ? "green" : "yellow"}
                            halo={false}
                            className="me-1"
                          />
                          In context
                        </Chip>
                      )}
                      {file.archived && <Chip variant="caption" color="neutral">Archived</Chip>}
                    </div>
                    <span className="truncate font-mono text-caption-1-regular text-text-tertiary" title={file.relative_path} dir="ltr">
                      {file.relative_path} · {formatBytes(file.size)}
                      {file.modified_at ? ` · ${new Date(file.modified_at).toLocaleString()}` : ""}
                    </span>
                    {isConfirming && linkedEntry && (
                      <span className="text-caption-1-regular text-text-error-primary">
                        Linked in Context Resources ({linkedEntry.chunk_count} chunks). Deleting will also unlink it and purge its vectors.
                      </span>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      variant={linkedEntry ? "primary" : "secondary"}
                      size="small"
                      iconOnly
                      leadingIcon={linkedEntry ? RiBookmarkFill : RiBookmarkLine}
                      disabled={isToggling}
                      aria-label={
                        linkedEntry
                          ? `Unlink ${file.filename} from Context Resources`
                          : `Include ${file.filename} in Context Resources`
                      }
                      title={
                        linkedEntry
                          ? "Unlink from Context Resources (keeps original file)"
                          : "Include in Context Resources (no copy/move)"
                      }
                      onClick={() => void toggleFileInContext(file)}
                    />
                    {isPreviewableText(file) && (
                      <Button
                        variant="secondary"
                        size="small"
                        leadingIcon={RiEyeLine}
                        onClick={() => void openDocPreview(file)}
                      >
                        Preview
                      </Button>
                    )}
                    <a
                      href={file.url}
                      download={file.filename}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border-button-default bg-background-primary-default px-2.5 text-caption-1-medium text-text-primary transition-colors hover:bg-background-secondary-hover outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                    >
                      <RiDownloadLine aria-hidden className="size-3.5" />
                      <span>Download</span>
                    </a>

                    {isConfirming ? (
                      <div className="flex items-center gap-1">
                        <Button
                          variant="danger"
                          size="small"
                          disabled={isDeleting}
                          onClick={() => void deleteFile(file)}
                        >
                          {isDeleting ? "Deleting…" : "Confirm"}
                        </Button>
                        <Button
                          variant="secondary"
                          size="small"
                          disabled={isDeleting}
                          onClick={() => setConfirmKey(null)}
                        >
                          Cancel
                        </Button>
                      </div>
                    ) : (
                      <Button
                        variant="secondary"
                        size="small"
                        iconOnly
                        leadingIcon={RiDeleteBinLine}
                        aria-label={`Delete ${file.filename}`}
                        disabled={isDeleting}
                        onClick={() => setConfirmKey(key)}
                      />
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <ScrollFade progress={fade.progress} />
    </div>
  );

  return (
    <section className="relative flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col gap-2 px-4 pt-4 pb-0 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex min-w-0 items-center gap-1.5 text-title-3-semibold text-text-primary">
            {onBack && (
              <>
                <button
                  type="button"
                  onClick={onBack}
                  className="cursor-pointer rounded text-body-medium text-text-tertiary transition-colors hover:text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                >
                  Registered Workspaces
                </button>
                <span aria-hidden className="text-body-regular text-text-tertiary">/</span>
              </>
            )}
            <span className="truncate">{workspaceId} files</span>
          </h2>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              variant="secondary"
              size="small"
              leadingIcon={RiFolderOpenLine}
              disabled={openingFolder}
              onClick={() => void openFolder()}
            >
              {openingFolder ? "Opening…" : "Workspace folder"}
            </Button>
            <Button
              variant="secondary"
              size="small"
              iconOnly
              leadingIcon={RiRefreshLine}
              aria-label="Refresh files"
              title="Refresh"
              disabled={loading}
              onClick={() => {
                void fetchFiles(workspaceId);
                void fetchContextResources(workspaceId);
              }}
            />
          </div>
        </div>

        <p className="truncate font-mono text-caption-1-regular text-text-tertiary" title={artifactsDir} dir="ltr">
          {artifactsDir}
          {data ? ` · ${totalFiles} ${totalFiles === 1 ? "file" : "files"} · ${formatBytes(data.total_size)}` : ""}
        </p>
      </div>

      {error && (
        <p role="alert" className="shrink-0 px-4 pt-2 text-body-regular text-text-error-primary sm:px-6">
          {error}
        </p>
      )}

      <Tabs
        selectedKey={activeTab}
        onSelectionChange={(key) => {
          setConfirmKey(null);
          setActiveTab(String(key) as FilesSubTab);
          if (key === "context_resources") {
            void fetchContextResources(workspaceId);
          }
        }}
        className="min-h-0 flex-1 gap-0 px-4 pt-3 sm:px-6"
      >
        <TabList aria-label="Workspace file views" className="shrink-0">
          <Tab id="directory" icon={RiGitRepositoryLine} count={workspaceSummary?.targets.length ?? 0}>
            Directory
          </Tab>
          <Tab id="attachments" icon={RiAttachmentLine} count={allAttachments.length}>
            Attachments
          </Tab>
          <Tab id="workspace_files" icon={RiFolderLine} count={allWorkspaceFiles.length}>
            Workspace Files
          </Tab>
          <Tab
            id="context_resources"
            icon={RiBookOpenLine}
            count={
              pendingContextCount > 0
                ? `${contextData?.counts.synced ?? 0} · ${pendingContextCount}!`
                : (contextData?.counts.total ?? 0)
            }
          >
            Context Resources
          </Tab>
        </TabList>

        <TabPanel id="directory" className="flex min-h-0 flex-1 pt-4 pb-4">
          <DirectoryBrowserPane
            workspaceId={workspaceId}
            workspaceName={workspaceId}
            initialFile={initialDirectoryFile}
            onContextChanged={() => void fetchContextResources(workspaceId)}
          />
        </TabPanel>

        <TabPanel id="attachments" className="flex min-h-0 flex-1 flex-col pt-3">
          {allAttachments.length > 0 && (
            <div className="max-w-xs pb-2">
              <SearchField
                aria-label="Filter attachments"
                placeholder="Filter by file or work item…"
                value={query}
                onChange={setQuery}
              />
            </div>
          )}
          <div className="-mx-4 flex min-h-0 flex-1 flex-col sm:-mx-6">{renderFileList()}</div>
        </TabPanel>

        <TabPanel id="workspace_files" className="flex min-h-0 flex-1 flex-col pt-3">
          {allWorkspaceFiles.length > 0 && (
            <div className="max-w-xs pb-2">
              <SearchField
                aria-label="Filter workspace files"
                placeholder="Filter workspace files…"
                value={query}
                onChange={setQuery}
              />
            </div>
          )}
          <div className="-mx-4 flex min-h-0 flex-1 flex-col sm:-mx-6">{renderFileList()}</div>
        </TabPanel>

        <TabPanel id="context_resources" className="flex min-h-0 flex-1 pt-4 pb-4">
          <ContextResourcesPane
            workspaceId={workspaceId}
            data={contextData}
            loading={contextLoading}
            onRefresh={() => fetchContextResources(workspaceId)}
            onOpenEmbeddingSettings={onOpenEmbeddingSettings}
          />
        </TabPanel>
      </Tabs>

      {lightbox && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={lightbox.alt}
          onClick={() => setLightbox(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
        >
          <img
            src={lightbox.url}
            alt={lightbox.alt}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[85vh] max-w-[90vw] rounded-xl border border-separator-border bg-background-primary-default object-contain shadow-xl"
          />
        </div>
      )}

      {docPreview && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={docPreview.file.filename}
          onClick={() => setDocPreview(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[85vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-separator-border bg-background-primary-default shadow-xl"
          >
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-separator-border px-5 py-3">
              <div className="min-w-0">
                <h3 className="truncate text-body-medium text-text-primary">
                  {docPreview.file.filename}
                </h3>
                <p className="truncate font-mono text-caption-1-regular text-text-secondary">
                  {docPreview.file.relative_path} · {formatBytes(docPreview.file.size)}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <a
                  href={docPreview.file.url}
                  download={docPreview.file.filename}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border-button-default bg-background-primary-default px-2.5 text-caption-1-medium text-text-primary transition-colors hover:bg-background-secondary-hover outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                >
                  <RiDownloadLine aria-hidden className="size-3.5" />
                  <span>Download</span>
                </a>
                <Button
                  variant="secondary"
                  size="small"
                  iconOnly
                  leadingIcon={RiCloseLine}
                  aria-label="Close preview"
                  onClick={() => setDocPreview(null)}
                />
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
              {docPreview.loading ? (
                <p className="text-body-regular text-text-secondary">Loading preview…</p>
              ) : docPreview.error ? (
                <p role="alert" className="text-body-regular text-text-error-primary">
                  {docPreview.error}
                </p>
              ) : isMarkdownFile(docPreview.file) ? (
                <RichMarkdown
                  content={docPreview.content}
                  stripLeadingH1={false}
                  theme={
                    typeof document !== "undefined" &&
                    document.documentElement.classList.contains("dark")
                      ? "dark"
                      : "light"
                  }
                />
              ) : (
                <pre className="whitespace-pre-wrap break-words font-mono text-caption-1-regular text-text-primary">
                  {docPreview.content}
                </pre>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
