import { RiArrowLeftLine, RiBookmarkFill, RiBookmarkLine } from "@remixicon/react";
import { Button, IconButton } from "@/ds/Button";
import { Notice } from "@/ds/Notice";
import type { DirectoryFilePreview } from "../../types";
import { formatBytes } from "../../utils/attachments";
import { useAction } from "../../utils/useAction";
import { useLoaded } from "../../utils/useLoaded";
import { addToContext, previewFile, removeFromContext, type FolderPath } from "../api";
import { FileText } from "./FileText";

export type OpenFile = (FolderPath | { reference: string }) & { line?: number };

/** The server's name for files of the workspace itself, outside the project folders. */
const OWN_FILES = "__workspace__";

interface FilePaneProps {
  workspace: string;
  file: OpenFile;
  /** Called when the file is read, with its place in the folders if it has one. */
  onLoaded: (place: FolderPath | null) => void;
  onContextChanged: (place: FolderPath) => void;
  /** Back to the folders, where there is no room for both. */
  onBack: () => void;
  theme: "light" | "dark";
}

const placeOf = ({ target_id, path }: DirectoryFilePreview): FolderPath => ({ target: target_id, path });

function toggleContext(workspace: string, { in_context, resource_id, target_id, path }: DirectoryFilePreview) {
  if (in_context && resource_id) return removeFromContext(workspace, { id: resource_id, source_kind: "directory_file" });
  return addToContext(workspace, target_id === OWN_FILES
    ? { source_kind: "workspace_file", path }
    : { source_kind: "directory_file", target_id, path });
}

/** One open file. Give it a `key`, so another file starts fresh. */
export function FilePane({ workspace, file, onLoaded, onContextChanged, onBack, theme }: FilePaneProps) {
  const context = useAction();
  const { data, error, refresh } = useLoaded(async (signal) => {
    const preview = await previewFile(workspace, file, signal);
    if (!signal.aborted) onLoaded(preview.target_id === OWN_FILES ? null : placeOf(preview));
    return preview;
  });
  const toggle = (preview: DirectoryFilePreview) =>
    context.run(async () => {
      await toggleContext(workspace, preview);
      await refresh();
      onContextChanged(placeOf(preview));
    });

  return (
    <>
      <div className="flex min-h-14 shrink-0 items-center gap-2 border-b border-line px-4 py-2">
        <IconButton icon={RiArrowLeftLine} label="Back to folders" className="-ms-2 @min-[42rem]/shell:hidden" onPress={onBack} />
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 className="truncate text-label text-ink">{data?.filename ?? "File"}</h2>
          {data && (
            <span title={data.path} className="truncate text-caption font-normal text-ink-soft">
              {[data.path, formatBytes(data.size), file.line && `Line ${file.line}`].filter(Boolean).join(" · ")}
            </span>
          )}
        </div>
        {data && (
          <Button size="small" icon={data.in_context ? RiBookmarkFill : RiBookmarkLine} isPending={context.isPending} onPress={() => void toggle(data)}>
            {data.in_context ? "Take out of context" : "Add to context"}
          </Button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {(error || context.error) && <Notice tone="error" className="mb-3">{error || context.error}</Notice>}
        {data ? <FileText file={data} line={file.line} theme={theme} /> : !error && <p role="status" className="text-body text-ink-soft">Loading…</p>}
      </div>
    </>
  );
}
