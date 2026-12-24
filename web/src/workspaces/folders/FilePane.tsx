import { RiArrowLeftLine, RiBookmarkFill, RiBookmarkLine } from "@remixicon/react";
import { Button, IconButton } from "@/ds/Button";
import { Notice } from "@/ds/Notice";
import { Status } from "@/ds/Status";
import type { DirectoryFilePreview, ResourceEntry } from "../../types";
import { formatBytes } from "../../utils/attachments";
import { useAction } from "../../utils/useAction";
import { useLoaded } from "../../utils/useLoaded";
import { previewFile, type FolderPath } from "../api";
import { STATUS } from "../context/resourceText";
import { OWN_FILES, resourceOf, toggleLink } from "./contextLinks";
import { FileText } from "./FileText";

export type OpenFile = (FolderPath | { reference: string }) & { line?: number };

interface FilePaneProps {
  workspace: string;
  file: OpenFile;
  /** Called when the file is read, with its place in the folders if it has one. */
  onLoaded: (place: FolderPath | null) => void;
  /** The context resources. Undefined until they were loaded. */
  context?: ResourceEntry[];
  onContextChanged: () => Promise<void>;
  /** Back to the folders, where there is no room for both. */
  onBack: () => void;
  theme: "light" | "dark";
}

const placeOf = ({ target_id, path }: DirectoryFilePreview): FolderPath => ({ target: target_id, path });

/** One open file. Give it a `key`, so another file starts fresh. */
export function FilePane({ workspace, file, context, onLoaded, onContextChanged, onBack, theme }: FilePaneProps) {
  const linking = useAction();
  const { data, error } = useLoaded(async (signal) => {
    const preview = await previewFile(workspace, file, signal);
    if (!signal.aborted) onLoaded(preview.target_id === OWN_FILES ? null : placeOf(preview));
    return preview;
  });
  const resource = data ? resourceOf(context, placeOf(data)) : undefined;
  const toggle = (place: FolderPath) =>
    linking.run(async () => {
      await toggleLink(workspace, place, resource);
      await onContextChanged();
    });

  return (
    <>
      <div className="flex min-h-14 shrink-0 items-center gap-2 border-b border-line px-4 py-2">
        <IconButton icon={RiArrowLeftLine} label="Back to folders" className="-ms-2 @min-[42rem]/shell:hidden" onPress={onBack} />
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 className="truncate text-label text-ink">{data?.filename ?? "File"}</h2>
          {data && (
            <span title={data.path} className="truncate font-mono text-caption font-normal text-ink-soft">
              {[data.target_id === OWN_FILES ? data.path : `${data.target_id}/${data.path}`, formatBytes(data.size), file.line && `Line ${file.line}`].filter(Boolean).join(" · ")}
            </span>
          )}
        </div>
        {/* An uploaded file lives in the context only: taking it out deletes it, which Context Resources asks about. */}
        {resource && <Status state={STATUS[resource.status].state}>{STATUS[resource.status].label}</Status>}
        {data && context && resource?.source_kind !== "uploaded" && (
          <Button size="small" variant={resource ? "secondary" : "primary"} icon={resource ? RiBookmarkFill : RiBookmarkLine} isPending={linking.isPending} onPress={() => void toggle(placeOf(data))}>
            {resource ? "Unlink from Context" : "Include in Context"}
          </Button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {(error || linking.error) && <Notice tone="error" className="mb-3">{error || linking.error}</Notice>}
        {data ? <FileText file={data} line={file.line} theme={theme} /> : !error && <p role="status" className="text-body text-ink-soft">Loading preview…</p>}
      </div>
    </>
  );
}
