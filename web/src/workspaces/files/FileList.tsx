import { useState } from "react";
import { SearchField } from "@/ds/TextField";
import type { ResourceEntry, WorkspaceFileItem } from "../../types";
import { addToContext, deleteFile, removeFromContext } from "../api";
import { FilePreviewDialog } from "./FilePreviewDialog";
import { FileRow } from "./FileRow";
import { isAttachment } from "./fileKinds";

interface FileListProps {
  workspace: string;
  files: WorkspaceFileItem[];
  /** The context resources. Undefined until they were loaded. */
  context?: ResourceEntry[];
  isLoading: boolean;
  filterLabel: string;
  emptyText: string;
  onChanged: () => Promise<void>;
  onOpenWorkItem: (item: string) => void;
  theme: "light" | "dark";
}

const matches = (query: string) => (file: WorkspaceFileItem) =>
  [file.filename, file.work_item_id, file.work_item_title].some((text) => text.toLowerCase().includes(query));

/** Files of a workspace that can be read, downloaded, deleted, or given to agents. */
export function FileList({ workspace, files, context, isLoading, filterLabel, emptyText, onChanged, onOpenWorkItem, theme }: FileListProps) {
  const [query, setQuery] = useState("");
  const [preview, setPreview] = useState<WorkspaceFileItem | null>(null);

  const resourceOf = (file: WorkspaceFileItem) =>
    context?.find(({ path, source_kind }) => path === file.relative_path && (source_kind === "workspace_file" || source_kind === "attachment"));
  const toggleContext = async (file: WorkspaceFileItem) => {
    const resource = resourceOf(file);
    if (resource) await removeFromContext(workspace, resource);
    else await addToContext(workspace, { source_kind: isAttachment(file) ? "attachment" : "workspace_file", path: file.relative_path });
    await onChanged();
  };
  const remove = async (file: WorkspaceFileItem) => {
    await deleteFile(file.url);
    await onChanged();
  };

  const shown = files.filter(matches(query.trim().toLowerCase()));
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
      {files.length > 0 && (
        <div className="w-full max-w-xs shrink-0">
          <SearchField label={filterLabel} placeholder={filterLabel} value={query} onChange={setQuery} />
        </div>
      )}
      {shown.length > 0 ? (
        <ul className="max-w-4xl shrink-0 divide-y divide-line rounded-panel border border-line bg-surface shadow-rest">
          {shown.map((file) => (
            <FileRow
              key={file.url}
              file={file}
              resource={resourceOf(file)}
              canLink={context !== undefined}
              onPreview={() => setPreview(file)}
              onToggleContext={() => toggleContext(file)}
              onDelete={() => remove(file)}
              onOpenWorkItem={onOpenWorkItem}
            />
          ))}
        </ul>
      ) : (
        <p role="status" className="text-body text-ink-soft">{isLoading ? "Loading workspace files…" : files.length > 0 ? "No matching files found." : emptyText}</p>
      )}
      <FilePreviewDialog file={preview} theme={theme} onClose={() => setPreview(null)} />
    </div>
  );
}
