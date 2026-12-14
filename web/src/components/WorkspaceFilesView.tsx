import { useCallback, useEffect, useMemo, useState } from "react";
import {
  RiDeleteBinLine,
  RiDownloadLine,
  RiFileLine,
  RiFolderOpenLine,
  RiRefreshLine,
} from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Chip } from "@/components/base/badges/chip";
import { SearchField } from "@/components/base/search-field/search-field";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import type { WorkspaceFileItem, WorkspaceFilesResponse, WorkspaceSummary } from "../types";
import { formatBytes } from "../utils/attachments";

export function WorkspaceFilesView({
  workspaces,
  initialWorkspace,
  onSelectWorkItem,
  onBack,
}: {
  workspaces: WorkspaceSummary[];
  initialWorkspace: string;
  onSelectWorkItem: (itemId: string, workspaceId: string) => void;
  onBack?: () => void;
}) {
  const workspaceId = initialWorkspace || workspaces[0]?.id || "";
  const workspaceSummary = workspaces.find((w) => w.id === workspaceId);
  const [data, setData] = useState<WorkspaceFilesResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [openingFolder, setOpeningFolder] = useState(false);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<{ url: string; alt: string } | null>(null);
  const fade = useScrollFade();

  const fetchFiles = useCallback(async (wsId: string) => {
    if (!wsId) {
      setData(null);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/workspaces/${encodeURIComponent(wsId)}/files`);
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(err?.error || "Could not load workspace files.");
      }
      const json: WorkspaceFilesResponse = await res.json();
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load workspace files.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setConfirmKey(null);
    setQuery("");
    void fetchFiles(workspaceId);
  }, [workspaceId, fetchFiles]);

  useEffect(() => {
    if (!lightbox) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightbox(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightbox]);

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
    const key = `${file.work_item_id}:${file.filename}`;
    setDeletingKey(key);
    setError("");
    try {
      const url =
        file.work_item_id === "__workspace__"
          ? `/api/workspaces/${encodeURIComponent(workspaceId)}/attachments/${encodeURIComponent(file.filename)}`
          : `/api/work-items/${encodeURIComponent(file.work_item_id)}/attachments/${encodeURIComponent(file.filename)}?workspace=${encodeURIComponent(workspaceId)}`;
      const res = await fetch(url, { method: "DELETE" });
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(err?.error || "Could not delete file.");
      }
      setConfirmKey(null);
      await fetchFiles(workspaceId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete file.");
    } finally {
      setDeletingKey(null);
    }
  };

  const filteredFiles = useMemo(() => {
    const files = data?.files ?? [];
    const needle = query.trim().toLowerCase();
    if (!needle) return files;
    return files.filter(
      (f) =>
        f.filename.toLowerCase().includes(needle) ||
        f.work_item_id.toLowerCase().includes(needle) ||
        f.work_item_title.toLowerCase().includes(needle),
    );
  }, [data, query]);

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

  return (
    <section className="relative flex min-h-0 flex-1 flex-col">
      <div className="flex max-w-4xl shrink-0 flex-col gap-2 px-4 pt-4 pb-2 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex min-w-0 items-center gap-2 text-title-2-semibold text-text-primary">
            {onBack && (
              <>
                <button
                  type="button"
                  onClick={onBack}
                  className="cursor-pointer text-text-secondary transition-colors hover:text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring rounded"
                >
                  Registered Workspaces
                </button>
                <span aria-hidden className="text-text-tertiary">/</span>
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
              {openingFolder ? "Opening…" : "Open in Explorer"}
            </Button>
            <Button
              variant="secondary"
              size="small"
              iconOnly
              leadingIcon={RiRefreshLine}
              aria-label="Refresh files"
              title="Refresh"
              disabled={loading}
              onClick={() => void fetchFiles(workspaceId)}
            />
          </div>
        </div>

        <p className="truncate font-mono text-caption-1-regular text-text-secondary" title={artifactsDir}>
          {artifactsDir}
          {data ? ` · ${totalFiles} ${totalFiles === 1 ? "file" : "files"} · ${formatBytes(data.total_size)}` : ""}
        </p>

        {totalFiles > 0 && (
          <div className="max-w-xs pt-1">
            <SearchField
              aria-label="Filter files"
              placeholder="Filter by file or work item…"
              value={query}
              onChange={setQuery}
            />
          </div>
        )}
      </div>

      {error && (
        <p role="alert" className="shrink-0 px-4 pt-2 text-body-regular text-text-error-primary sm:px-6">
          {error}
        </p>
      )}

      <div className="relative min-h-0 flex-1">
        <div onScroll={fade.onScroll} className="h-full overflow-y-auto p-4 sm:px-6">
          {loading && !data ? (
            <p className="text-body-regular text-text-secondary">Loading workspace files…</p>
          ) : filteredFiles.length === 0 ? (
            <p className="text-body-regular text-text-secondary">
              {query.trim()
                ? "No matching files found."
                : "No attached files in this workspace yet."}
            </p>
          ) : (
            <ul className="max-w-4xl divide-y divide-separator-border overflow-hidden rounded-3xl border border-border-button-default bg-background-primary-default">
              {filteredFiles.map((file) => {
                const key = `${file.work_item_id}:${file.filename}`;
                const isDeleting = deletingKey === key;
                const isConfirming = confirmKey === key;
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
                        <span className="truncate text-body-medium text-text-primary">{file.filename}</span>
                        {file.work_item_id === "__workspace__" ? (
                          <Chip variant="caption" color="blue">Workspace chat</Chip>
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
                        {file.archived && <Chip variant="caption" color="neutral">Archived</Chip>}
                      </div>
                      <span className="truncate font-mono text-caption-1-regular text-text-secondary" title={file.relative_path}>
                        {file.relative_path} · {formatBytes(file.size)}
                        {file.modified_at ? ` · ${new Date(file.modified_at).toLocaleString()}` : ""}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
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
    </section>
  );
}
