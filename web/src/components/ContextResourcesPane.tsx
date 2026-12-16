import { useRef, useState } from "react";
import {
  RiAlertLine,
  RiDeleteBinLine,
  RiFolderOpenLine,
  RiLinkUnlinkM,
  RiRefreshLine,
  RiUploadCloud2Line,
} from "@remixicon/react";
import { Chip } from "@/components/base/badges/chip";
import { StatusDot } from "@/components/base/badges/status-dot";
import { Button } from "@/components/base/buttons/button";
import { Spinner } from "@/components/base/spinner/spinner";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { cx } from "@/utils/cx";
import type {
  ContextResourcesResponse,
  ResourceEntry,
  ResourceSourceKind,
  ResourceVectorStatus,
} from "../types";
import { formatBytes } from "../utils/attachments";

function sourceLabel(kind: ResourceSourceKind): string {
  switch (kind) {
    case "uploaded":
      return "Uploaded";
    case "workspace_file":
      return "Workspace File";
    case "directory_file":
      return "Directory";
    case "attachment":
      return "Attachment";
  }
}

function statusChip(status: ResourceVectorStatus): {
  label: string;
  dot: "green" | "yellow" | "indigo";
} {
  switch (status) {
    case "synced":
      return { label: "Synced", dot: "green" };
    case "indexing":
      return { label: "Indexing", dot: "indigo" };
    case "stale":
      return { label: "Stale", dot: "yellow" };
    case "missing":
      return { label: "Missing", dot: "yellow" };
    case "error":
      return { label: "Error", dot: "yellow" };
    default:
      return { label: "Unindexed", dot: "yellow" };
  }
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function formatTimestamp(iso?: string | null): string {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

export function ContextResourcesPane({
  workspaceId,
  data,
  loading,
  onRefresh,
  onOpenEmbeddingSettings,
}: {
  workspaceId: string;
  data: ContextResourcesResponse | null;
  loading: boolean;
  onRefresh: () => Promise<void>;
  onOpenEmbeddingSettings?: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [promptSyncCount, setPromptSyncCount] = useState(0);
  const [confirmTarget, setConfirmTarget] = useState<ResourceEntry | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const tableFade = useScrollFade();

  const pendingCount = (data?.counts.unindexed ?? 0) + (data?.counts.stale ?? 0);

  const handleUploadFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    setError("");
    let uploaded = 0;
    try {
      for (const file of Array.from(files)) {
        const data_base64 = await fileToBase64(file);
        const res = await fetch(
          `/api/workspaces/${encodeURIComponent(workspaceId)}/context-resources/upload`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ filename: file.name, data_base64 }),
          },
        );
        if (!res.ok) {
          const err = await res.json().catch(() => null);
          throw new Error(err?.error || `Failed to upload ${file.name}.`);
        }
        uploaded += 1;
      }
      if (uploaded > 0) {
        setPromptSyncCount((prev) => prev + uploaded);
      }
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  const handleSync = async (resourceIds?: string[], forceRebuild = false) => {
    setSyncing(true);
    setError("");
    try {
      const res = await fetch(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/context-resources/sync`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            resource_ids: resourceIds,
            force_rebuild: forceRebuild,
          }),
        },
      );
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(err?.error || "Vector sync failed.");
      }
      setPromptSyncCount(0);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Vector sync failed.");
    } finally {
      setSyncing(false);
    }
  };

  const handleConfirmRemove = async (entry: ResourceEntry) => {
    setRemovingId(entry.id);
    setError("");
    try {
      const qs = entry.source_kind === "uploaded" ? "?delete_file=true" : "";
      const res = await fetch(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/context-resources/${encodeURIComponent(entry.id)}${qs}`,
        { method: "DELETE" },
      );
      if (!res.ok && res.status !== 204) {
        const err = await res.json().catch(() => null);
        throw new Error(err?.error || "Could not remove context resource.");
      }
      setConfirmTarget(null);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove context resource.");
    } finally {
      setRemovingId(null);
    }
  };

  const handlePruneMissing = async () => {
    setError("");
    try {
      const res = await fetch(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/context-resources/prune-missing`,
        { method: "POST" },
      );
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(err?.error || "Could not prune missing entries.");
      }
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not prune missing entries.");
    }
  };

  const handleOpenFolder = async () => {
    setError("");
    try {
      const res = await fetch(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/context-resources/open-folder`,
        { method: "POST" },
      );
      if (!res.ok && res.status !== 204) {
        throw new Error("Could not open resources folder.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open resources folder.");
    }
  };

  const isBusy = syncing || data?.sync_in_progress;
  const embeddingsMissing = Boolean(data && !data.embedding_ready);
  const syncDisabled = Boolean(isBusy) || embeddingsMissing;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={inputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => void handleUploadFiles(e.target.files)}
          />
          <Button
            size="small"
            variant="primary"
            leadingIcon={RiUploadCloud2Line}
            disabled={uploading}
            onClick={() => inputRef.current?.click()}
          >
            {uploading ? "Uploading…" : "Upload files"}
          </Button>
          <Button
            size="small"
            variant="secondary"
            leadingIcon={RiFolderOpenLine}
            onClick={() => void handleOpenFolder()}
          >
            Resources folder
          </Button>
          <Button
            size="small"
            variant={pendingCount > 0 ? "primary" : "secondary"}
            leadingIcon={RiRefreshLine}
            disabled={syncDisabled}
            title={embeddingsMissing ? "Configure an embedding model first" : undefined}
            onClick={() => void handleSync()}
          >
            {isBusy
              ? "Syncing…"
              : pendingCount > 0
                ? `Sync vectors (${pendingCount})`
                : "Sync vectors"}
          </Button>
          {(data?.counts.missing ?? 0) > 0 && (
            <Button size="small" variant="secondary" onClick={() => void handlePruneMissing()}>
              Prune missing ({data?.counts.missing})
            </Button>
          )}
        </div>

        {data && (
          <Chip
            variant="caption"
            color={data.embedding_ready ? "soft" : "neutral"}
            className="max-w-full truncate font-mono"
          >
            {data.embedding_ready
              ? `${data.configured_model.backend === "open_ai_compat" ? "openai-compatible" : data.configured_model.backend} · ${data.configured_model.model} · ${data.configured_model.dimensions}d`
              : "No embedding model · keyword only"}
          </Chip>
        )}
      </div>

      {/* Embedding setup guide */}
      {embeddingsMissing && (
        <div className="flex flex-col gap-3 rounded-xl border border-border-button-default bg-background-secondary-default px-4 py-3">
          <div className="flex items-start gap-2">
            <RiAlertLine className="mt-0.5 size-4 shrink-0 text-foreground-icon-secondary" aria-hidden />
            <div className="min-w-0">
              <p className="text-body-medium text-text-primary">Set up an embedding model</p>
              <p className="mt-0.5 text-body-2-regular text-text-secondary">
                Semantic search is off. Keyword-only search can miss relevant matches. We recommend
                EmbeddingGemma 300M (Q8).
              </p>
              {data?.embedding_setup_message && (
                <p className="mt-1 text-caption-1-regular text-text-tertiary">
                  {data.embedding_setup_message}
                </p>
              )}
            </div>
          </div>
          {onOpenEmbeddingSettings && (
            <div className="flex justify-end">
              <Button size="small" variant="primary" onClick={onOpenEmbeddingSettings}>
                Open embedding settings
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Error */}
      {error && (
        <div className="rounded-xl border border-border-error-default bg-background-secondary-default px-4 py-2.5 text-caption-1-medium text-text-error-primary">
          {error}
        </div>
      )}

      {/* Post-upload sync prompt */}
      {promptSyncCount > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-button-default bg-background-secondary-default px-4 py-3">
          <p className="text-body-regular text-text-primary">
            Uploaded {promptSyncCount} {promptSyncCount === 1 ? "file" : "files"} to Context
            Resources. Start vector sync now?
          </p>
          <div className="flex items-center gap-2">
            <Button size="small" variant="secondary" onClick={() => setPromptSyncCount(0)}>
              Not now
            </Button>
            <Button
              size="small"
              variant="primary"
              disabled={syncDisabled}
              title={embeddingsMissing ? "Configure an embedding model first" : undefined}
              onClick={() => void handleSync()}
            >
              Start sync
            </Button>
          </div>
        </div>
      )}

      {/* Model mismatch warning */}
      {data?.model_mismatch && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-button-default bg-background-secondary-default px-4 py-3">
          <div className="flex items-center gap-2 text-body-regular text-text-primary">
            <RiAlertLine className="size-4 shrink-0 text-foreground-icon-secondary" aria-hidden />
            <span>
              Index was built with <strong>{data.active_model.model}</strong>, but config now uses{" "}
              <strong>{data.configured_model.model}</strong>. Rebuild vectors to avoid mixing
              models.
            </span>
          </div>
          <Button
            size="small"
            variant="primary"
            disabled={syncDisabled}
            title={embeddingsMissing ? "Configure an embedding model first" : undefined}
            onClick={() => void handleSync(undefined, true)}
          >
            Rebuild vectors
          </Button>
        </div>
      )}

      {/* Inline confirm dialog (Unlink vs Delete) */}
      {confirmTarget && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-error-default bg-background-secondary-default px-4 py-3">
          <div className="min-w-0">
            <p className="text-body-medium text-text-primary">
              {confirmTarget.source_kind === "uploaded" ? "Delete" : "Unlink"}{" "}
              {confirmTarget.display_name}?
            </p>
            <p className="text-caption-1-regular text-text-secondary">
              {confirmTarget.source_kind === "uploaded"
                ? "Permanently deletes this uploaded file and its vectors from disk."
                : "Removes this file from Context Resources and deletes its vectors. The original file stays intact."}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button size="small" variant="secondary" onClick={() => setConfirmTarget(null)}>
              Cancel
            </Button>
            <Button
              size="small"
              variant="danger"
              disabled={removingId === confirmTarget.id}
              onClick={() => void handleConfirmRemove(confirmTarget)}
            >
              {confirmTarget.source_kind === "uploaded" ? "Delete file" : "Unlink"}
            </Button>
          </div>
        </div>
      )}

      {/* Main split: resource table + Vector Log */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 xl:grid-cols-[1fr_320px]">
        {/* Resource table */}
        <div className="flex min-h-0 flex-col overflow-hidden rounded-3xl border border-border-button-default bg-background-primary-default">
          <div className="flex items-center justify-between border-b border-separator-border px-5 py-3">
            <h3 className="text-body-semibold text-text-primary">Tracked resources</h3>
            <span className="text-caption-1-medium text-text-tertiary tabular-nums">
              {data?.counts.total ?? 0} total · {data?.counts.synced ?? 0} synced
            </span>
          </div>
          <div className="relative min-h-0 flex-1">
            <ScrollFade progress={tableFade.progress} />
            <div onScroll={tableFade.onScroll} className="h-full overflow-auto">
              {loading && !data ? (
                <div className="flex items-center justify-center gap-2 p-10 text-body-2-regular text-text-tertiary">
                  <Spinner size="sm" />
                  Loading resources…
                </div>
              ) : !data || data.entries.length === 0 ? (
                <div className="flex h-full min-h-[260px] flex-col items-center justify-center gap-2 px-6 py-12 text-center">
                  <RiUploadCloud2Line
                    className="size-8 text-foreground-icon-quaternary"
                    aria-hidden
                  />
                  <p className="text-body-medium text-text-primary">
                    No context resources yet
                  </p>
                  <p className="max-w-md text-body-2-regular text-text-secondary">
                    Upload standalone files here, drop them into the resources folder, or link files
                    from Directory and Workspace Files.
                  </p>
                </div>
              ) : (
                <table className="w-full border-collapse text-start">
                  <thead>
                    <tr className="border-b border-separator-border text-caption-1-medium text-text-tertiary">
                      <th className="px-5 py-2.5 text-start font-medium">File</th>
                      <th className="px-3 py-2.5 text-start font-medium">Source</th>
                      <th className="px-3 py-2.5 text-start font-medium">Status</th>
                      <th className="px-3 py-2.5 text-end font-medium">Chunks</th>
                      <th className="px-3 py-2.5 text-end font-medium">Size</th>
                      <th className="px-5 py-2.5 text-end font-medium">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.entries.map((entry) => {
                      const chip = statusChip(entry.status);
                      return (
                        <tr
                          key={entry.id}
                          className="border-b border-separator-border last:border-b-0 hover:bg-background-secondary-hover"
                        >
                          <td className="max-w-[280px] px-5 py-3">
                            <p className="truncate text-body-2-medium text-text-primary">
                              {entry.display_name}
                            </p>
                            <p
                              className="truncate font-mono text-caption-1-regular text-text-tertiary"
                              dir="ltr"
                            >
                              {entry.target_id ? `${entry.target_id}/` : ""}
                              {entry.path}
                            </p>
                            {entry.last_error && (
                              <p className="mt-0.5 truncate text-caption-1-regular text-text-error-primary">
                                {entry.last_error}
                              </p>
                            )}
                          </td>
                          <td className="px-3 py-3">
                            <Chip variant="caption" color="neutral">
                              {sourceLabel(entry.source_kind)}
                            </Chip>
                          </td>
                          <td className="px-3 py-3">
                            <span className="inline-flex items-center gap-1.5 text-caption-1-medium text-text-primary">
                              <StatusDot color={chip.dot} halo={false} />
                              {chip.label}
                            </span>
                          </td>
                          <td className="px-3 py-3 text-end text-body-2-regular tabular-nums text-text-secondary">
                            {entry.chunk_count}
                          </td>
                          <td className="px-3 py-3 text-end text-body-2-regular tabular-nums text-text-secondary">
                            {formatBytes(entry.size_bytes)}
                          </td>
                          <td className="px-5 py-3 text-end">
                            <div className="inline-flex items-center gap-1">
                              {(entry.status === "unindexed" ||
                                entry.status === "stale" ||
                                entry.status === "error") && (
                                <button
                                  type="button"
                                  disabled={syncDisabled}
                                  onClick={() => void handleSync([entry.id])}
                                  title={
                                    embeddingsMissing
                                      ? "Configure an embedding model first"
                                      : "Sync this file"
                                  }
                                  aria-label={`Sync ${entry.display_name}`}
                                  className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-foreground-icon-secondary transition-colors duration-150 hover:bg-background-tertiary-default hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                                >
                                  <RiRefreshLine className="size-4" aria-hidden />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setConfirmTarget(entry)}
                                title={
                                  entry.source_kind === "uploaded"
                                    ? "Delete uploaded file"
                                    : "Unlink from Context Resources"
                                }
                                aria-label={
                                  entry.source_kind === "uploaded"
                                    ? `Delete ${entry.display_name}`
                                    : `Unlink ${entry.display_name}`
                                }
                                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-foreground-icon-secondary transition-colors duration-150 hover:bg-background-tertiary-default hover:text-text-error-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                              >
                                {entry.source_kind === "uploaded" ? (
                                  <RiDeleteBinLine className="size-4" aria-hidden />
                                ) : (
                                  <RiLinkUnlinkM className="size-4" aria-hidden />
                                )}
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>

        {/* User-facing Vector Log */}
        <aside className="flex min-h-0 flex-col overflow-hidden rounded-3xl border border-border-button-default bg-background-primary-default">
          <div className="border-b border-separator-border px-5 py-3">
            <h3 className="text-body-semibold text-text-primary">Vector log</h3>
            <p className="mt-0.5 text-caption-1-regular text-text-tertiary tabular-nums">
              Last sync: {formatTimestamp(data?.last_sync_at)}
              {data?.last_sync_duration_ms != null ? ` (${data.last_sync_duration_ms} ms)` : ""}
            </p>
          </div>
          <div className="flex flex-1 flex-col gap-5 overflow-y-auto p-5">
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-xl border border-separator-border bg-background-secondary-default px-3 py-2.5">
                <p className="text-caption-1-medium text-text-tertiary">Vectorized</p>
                <p className="mt-0.5 text-title-2-semibold tabular-nums text-text-primary">
                  {data?.counts.synced ?? 0}
                </p>
              </div>
              <div className="rounded-xl border border-separator-border bg-background-secondary-default px-3 py-2.5">
                <p className="text-caption-1-medium text-text-tertiary">Pending</p>
                <p className="mt-0.5 text-title-2-semibold tabular-nums text-text-primary">
                  {pendingCount}
                </p>
              </div>
            </div>

            <div>
              <p className="mb-2 text-caption-1-semibold text-text-secondary">
                Vectorized files
              </p>
              {(data?.entries ?? []).filter((e) => e.status === "synced").length === 0 ? (
                <p className="text-body-2-regular text-text-tertiary">
                  No files synced yet.
                </p>
              ) : (
                <ul className="flex flex-col gap-1.5">
                  {(data?.entries ?? [])
                    .filter((e) => e.status === "synced")
                    .map((e) => (
                      <li
                        key={e.id}
                        className="flex items-center justify-between gap-2 rounded-lg bg-background-secondary-default px-2.5 py-1.5 text-body-2-regular"
                      >
                        <span className="truncate text-text-primary">{e.display_name}</span>
                        <span className="shrink-0 text-caption-1-medium tabular-nums text-text-tertiary">
                          {e.chunk_count}c
                        </span>
                      </li>
                    ))}
                </ul>
              )}
            </div>

            <div>
              <p className="mb-2 text-caption-1-semibold text-text-secondary">Recent runs</p>
              {(data?.recent_runs ?? []).length === 0 ? (
                <p className="text-body-2-regular text-text-tertiary">No runs recorded yet.</p>
              ) : (
                <ul className="flex flex-col gap-1.5">
                  {(data?.recent_runs ?? []).slice(0, 10).map((run, idx) => (
                    <li
                      key={`${run.started_at}-${idx}`}
                      className={cx(
                        "rounded-md border border-separator-border px-2.5 py-1.5 text-caption-1-regular",
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-caption-1-semibold text-text-primary capitalize">
                          {run.action.replace("_", " ")}
                        </span>
                        <span className="text-text-tertiary">{run.status}</span>
                      </div>
                      <p className="text-text-tertiary">
                        {formatTimestamp(run.finished_at)}
                      </p>
                      <p className="text-text-secondary">
                        +{run.files_processed} synced · −{run.files_removed} removed ·{" "}
                        {run.chunks_written} chunks
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
