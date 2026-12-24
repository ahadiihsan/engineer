import { useState } from "react";
import { Button } from "@/ds/Button";
import { ConfirmDialog } from "@/ds/Dialog";
import { EmptyState } from "@/ds/EmptyState";
import { Notice } from "@/ds/Notice";
import { SearchField } from "@/ds/TextField";
import type { ResourceEntry, WorkspaceFileItem } from "../../types";
import { useAction } from "../../utils/useAction";
import { deleteFile } from "../api";
import { FilePreviewDialog } from "./FilePreviewDialog";
import { FileRow } from "./FileRow";

interface FilesTabProps {
  workspace: string;
  files: WorkspaceFileItem[];
  context: ResourceEntry[];
  isLoading: boolean;
  error: string;
  /** What belongs here, shown while there is nothing. */
  emptyText: string;
  onChanged: () => Promise<void>;
  onOpenWorkItem: (item: string) => void;
  theme: "light" | "dark";
}

const matches = (query: string) => (file: WorkspaceFileItem) =>
  [file.filename, file.work_item_id, file.work_item_title].some((text) => text.toLowerCase().includes(query));

export function FilesTab({ workspace, files, context, isLoading, error, emptyText, onChanged, onOpenWorkItem, theme }: FilesTabProps) {
  const [query, setQuery] = useState("");
  const [preview, setPreview] = useState<WorkspaceFileItem | null>(null);
  const [doomed, setDoomed] = useState<WorkspaceFileItem | null>(null);
  const deleting = useAction();

  const resourceOf = (file: WorkspaceFileItem) =>
    context.find(({ path, source_kind }) => path === file.relative_path && (source_kind === "workspace_file" || source_kind === "attachment"));
  const shown = files.filter(matches(query.trim().toLowerCase()));

  const closeDelete = () => {
    deleting.clearError();
    setDoomed(null);
  };
  const confirmDelete = (file: WorkspaceFileItem) =>
    deleting.run(async () => {
      await deleteFile(file.url);
      closeDelete();
      await onChanged();
    });

  if (isLoading) return <p role="status" className="p-4 text-body text-ink-soft">Loading files…</p>;
  if (files.length === 0 && !error) return <EmptyState title="No files yet">{emptyText}</EmptyState>;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
      <div className="flex flex-col gap-3">
        {error && <Notice tone="error" action={<Button size="small" onPress={() => void onChanged()}>Try again</Button>}>{error}</Notice>}
        {files.length > 0 && (
          <div className="max-w-sm">
            <SearchField label="Search files" placeholder="Search files or work items…" value={query} onChange={setQuery} />
          </div>
        )}
        {shown.length > 0 && (
          <ul className="divide-y divide-line rounded-card border border-line">
            {shown.map((file) => (
              <FileRow
                key={file.url}
                workspace={workspace}
                file={file}
                resource={resourceOf(file)}
                onPreview={() => setPreview(file)}
                onDelete={() => setDoomed(file)}
                onChanged={onChanged}
                onOpenWorkItem={onOpenWorkItem}
              />
            ))}
          </ul>
        )}
        {files.length > 0 && shown.length === 0 && (
          <p role="status" className="text-body text-ink-soft">No file matches “{query}”.</p>
        )}
      </div>
      <FilePreviewDialog file={preview} theme={theme} onClose={() => setPreview(null)} />
      <ConfirmDialog
        isOpen={doomed !== null}
        onClose={closeDelete}
        onConfirm={() => doomed && void confirmDelete(doomed)}
        title={`Delete ${doomed?.filename ?? "file"}?`}
        description={
          doomed && resourceOf(doomed)
            ? "The file is deleted from disk and agents can no longer find it. This can't be undone."
            : "The file is deleted from disk. This can't be undone."
        }
        confirmLabel="Delete"
        isDanger
        isPending={deleting.isPending}
        error={deleting.error}
      />
    </div>
  );
}
