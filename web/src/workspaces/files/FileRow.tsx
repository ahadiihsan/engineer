import { useState } from "react";
import { RiBookmarkFill, RiBookmarkLine, RiDeleteBinLine, RiDownloadLine, RiEyeLine, RiFileLine } from "@remixicon/react";
import { Button as AriaButton } from "react-aria-components";
import { Button, ButtonLink, IconButton } from "@/ds/Button";
import { cx } from "@/ds/cx";
import { focusRing } from "@/ds/styles";
import { Tag } from "@/ds/Tag";
import type { ResourceEntry, WorkspaceFileItem } from "../../types";
import { formatBytes } from "../../utils/attachments";
import { useAction } from "../../utils/useAction";
import { canPreviewText, isChatAttachment, workItemOf } from "./fileKinds";

interface FileRowProps {
  file: WorkspaceFileItem;
  /** Set when the file is one of the context resources. */
  resource?: ResourceEntry;
  /** False while nobody knows whether the file is one. */
  canLink?: boolean;
  onPreview: () => void;
  onToggleContext: () => Promise<void>;
  onDelete: () => Promise<void>;
  onOpenWorkItem: (item: string) => void;
}

function detailsOf(file: WorkspaceFileItem): string {
  const changed = file.modified_at && new Date(file.modified_at).toLocaleString();
  return [file.relative_path, formatBytes(file.size), changed].filter(Boolean).join(" · ");
}

function Thumbnail({ file, onPreview }: Pick<FileRowProps, "file" | "onPreview">) {
  const box = "flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-control border border-line";
  if (!file.is_image) return <span className={cx(box, "bg-ground text-ink-soft")}><RiFileLine aria-hidden className="size-5" /></span>;
  return (
    <AriaButton aria-label={`Preview ${file.filename}`} onPress={onPreview} className={cx(box, "cursor-pointer", focusRing)}>
      <img src={file.url} alt="" width={40} height={40} loading="lazy" className="size-10 object-cover" />
    </AriaButton>
  );
}

function Tags({ file, resource, onOpenWorkItem }: Pick<FileRowProps, "file" | "resource" | "onOpenWorkItem">) {
  const item = workItemOf(file);
  return (
    <>
      {item ? (
        <AriaButton
          onPress={() => onOpenWorkItem(item)}
          render={(props) => <button {...props} title={file.work_item_title} />}
          aria-label={`Open ${item}: ${file.work_item_title}`}
          className={cx("shrink-0 cursor-pointer rounded-md border border-line-strong px-1.5 py-px font-mono text-caption text-ink data-hovered:border-ink-soft", focusRing)}
        >
          {item}
        </AriaButton>
      ) : (
        <Tag>{isChatAttachment(file) ? "Chat attachment" : "Workspace file"}</Tag>
      )}
      {resource && <Tag>{resource.status === "synced" ? "In context" : "In context, not synced"}</Tag>}
      {file.archived && <Tag>Archived</Tag>}
    </>
  );
}

/** One file. Deleting asks right in the row. */
export function FileRow({ file, resource, canLink = true, onPreview, onToggleContext, onDelete, onOpenWorkItem }: FileRowProps) {
  const [isAsking, setAsking] = useState(false);
  const [wasAsked, setWasAsked] = useState(false);
  const context = useAction();
  const deleting = useAction();
  const { filename } = file;
  const error = context.error || deleting.error;
  const stop = () => {
    deleting.clearError();
    setWasAsked(true);
    setAsking(false);
  };

  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3">
      <Thumbnail file={file} onPreview={onPreview} />
      <div className="flex min-w-40 flex-1 flex-col gap-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-label text-ink">{filename}</span>
          <Tags file={file} resource={resource} onOpenWorkItem={onOpenWorkItem} />
        </div>
        <span title={file.relative_path} className="truncate font-mono text-caption font-normal text-ink-soft">{detailsOf(file)}</span>
        {isAsking && resource && (
          <span className="text-caption text-fail">
            Linked in Context Resources ({resource.chunk_count} chunks). Deleting will also unlink it and purge its vectors.
          </span>
        )}
        {error && <span role="alert" className="text-caption text-fail">{error}</span>}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <IconButton
          size="small"
          variant={resource ? "primary" : "secondary"}
          icon={resource ? RiBookmarkFill : RiBookmarkLine}
          label={resource ? `Unlink ${filename} from Context Resources` : `Include ${filename} in Context Resources`}
          isPending={context.isPending}
          isDisabled={!canLink}
          onPress={() => void context.run(onToggleContext)}
        />
        {canPreviewText(file) && <Button size="small" icon={RiEyeLine} aria-label={`Preview ${filename}`} onPress={onPreview}>Preview</Button>}
        <ButtonLink size="small" icon={RiDownloadLine} aria-label={`Download ${filename}`} href={file.url} download={filename} target="_blank" rel="noreferrer">Download</ButtonLink>
        {isAsking ? (
          <>
            <Button size="small" variant="danger" aria-label={`Confirm deleting ${filename}`} isPending={deleting.isPending} onPress={() => void deleting.run(onDelete)}>Confirm</Button>
            <Button size="small" autoFocus isDisabled={deleting.isPending} onPress={stop}>Cancel</Button>
          </>
        ) : (
          <IconButton size="small" variant="secondary" autoFocus={wasAsked} icon={RiDeleteBinLine} label={`Delete ${filename}`} onPress={() => setAsking(true)} />
        )}
      </div>
    </li>
  );
}
