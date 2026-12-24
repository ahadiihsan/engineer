import { RiDeleteBinLine, RiLinkUnlinkM, RiRefreshLine } from "@remixicon/react";
import { IconButton } from "@/ds/Button";
import { Status } from "@/ds/Status";
import type { ResourceEntry } from "../../types";
import { formatBytes } from "../../utils/attachments";
import { canIndex, SOURCE, STATUS } from "./resourceText";

interface ResourceRowProps {
  resource: ResourceEntry;
  canIndexNow: boolean;
  onIndex: () => void;
  onRemove: () => void;
}

export function ResourceRow({ resource, canIndexNow, onIndex, onRemove }: ResourceRowProps) {
  const { display_name: name, target_id, path, source_kind, size_bytes, last_error, status } = resource;
  const isUpload = source_kind === "uploaded";
  const place = target_id ? `${target_id}/${path}` : path;
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5 ps-4 pe-2">
      <div className="flex min-w-40 flex-1 flex-col gap-0.5">
        <span className="truncate text-label text-ink">{name}</span>
        <span title={place} className="truncate text-caption font-normal text-ink-soft">
          {SOURCE[source_kind]} · {place} · {formatBytes(size_bytes)}
        </span>
        {last_error && <span className="wrap-anywhere text-caption text-fail">{last_error}</span>}
      </div>
      <Status state={STATUS[status].state}>{STATUS[status].label}</Status>
      <div className="flex shrink-0 items-center">
        {canIndex(resource) && <IconButton icon={RiRefreshLine} label={`Index ${name}`} isDisabled={!canIndexNow} onPress={onIndex} />}
        <IconButton
          icon={isUpload ? RiDeleteBinLine : RiLinkUnlinkM}
          label={isUpload ? `Delete ${name}` : `Take ${name} out of the context`}
          onPress={onRemove}
        />
      </div>
    </li>
  );
}
