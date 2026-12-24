import { RiBookmarkFill, RiBookmarkLine, RiDeleteBinLine, RiDownloadLine, RiEyeLine, RiFileLine } from "@remixicon/react";
import { Button as AriaButton } from "react-aria-components";
import { IconButton, IconLink } from "@/ds/Button";
import { cx } from "@/ds/cx";
import { focusRing } from "@/ds/styles";
import { Tag } from "@/ds/Tag";
import type { ResourceEntry, WorkspaceFileItem } from "../../types";
import { formatBytes } from "../../utils/attachments";
import { useAction } from "../../utils/useAction";
import { addToContext, removeFromContext } from "../api";
import { canPreview, isAttachment, workItemOf } from "./fileKinds";

interface FileRowProps {
  workspace: string;
  file: WorkspaceFileItem;
  /** Set when agents can find this file. */
  resource?: ResourceEntry;
  onPreview: () => void;
  onDelete: () => void;
  onChanged: () => Promise<void>;
  onOpenWorkItem: (item: string) => void;
}

function detailsOf(file: WorkspaceFileItem): string {
  const changed = file.modified_at && new Date(file.modified_at).toLocaleString();
  return [file.relative_path, formatBytes(file.size), changed].filter(Boolean).join(" · ");
}

export function FileRow({ workspace, file, resource, onPreview, onDelete, onChanged, onOpenWorkItem }: FileRowProps) {
  const context = useAction();
  const item = workItemOf(file);

  const toggleContext = () =>
    context.run(async () => {
      if (resource) await removeFromContext(workspace, resource);
      else await addToContext(workspace, { source_kind: isAttachment(file) ? "attachment" : "workspace_file", path: file.relative_path });
      await onChanged();
    });

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
      {file.is_image ? (
        <img src={file.url} alt="" loading="lazy" className="size-9 shrink-0 rounded-control border border-line object-cover" />
      ) : (
        <span className="flex size-9 shrink-0 items-center justify-center rounded-control border border-line text-ink-soft">
          <RiFileLine aria-hidden className="size-4.5" />
        </span>
      )}
      <div className="flex min-w-40 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-label text-ink">{file.filename}</span>
          {item && (
            <AriaButton
              onPress={() => onOpenWorkItem(item)}
              aria-label={`Open ${item}: ${file.work_item_title}`}
              className={cx("shrink-0 cursor-pointer rounded-md text-caption text-ink-soft underline underline-offset-2 data-hovered:text-ink", focusRing)}
            >
              {item}
            </AriaButton>
          )}
          {resource && <Tag>{resource.status === "synced" ? "In context" : "In context, not indexed"}</Tag>}
          {file.archived && <Tag>Archived</Tag>}
        </div>
        <span title={file.relative_path} className="truncate text-caption font-normal text-ink-soft">{detailsOf(file)}</span>
        {context.error && <span role="alert" className="text-caption text-fail">{context.error}</span>}
      </div>
      <div className="flex shrink-0 items-center">
        {canPreview(file) && <IconButton icon={RiEyeLine} label={`Preview ${file.filename}`} onPress={onPreview} />}
        <IconButton
          icon={resource ? RiBookmarkFill : RiBookmarkLine}
          label={resource ? `Take ${file.filename} out of the context` : `Add ${file.filename} to the context`}
          isPending={context.isPending}
          onPress={() => void toggleContext()}
        />
        <IconLink icon={RiDownloadLine} label={`Download ${file.filename}`} href={file.url} download={file.filename} />
        <IconButton icon={RiDeleteBinLine} label={`Delete ${file.filename}`} onPress={onDelete} />
      </div>
    </li>
  );
}
