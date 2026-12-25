import { RiDeleteBinLine, RiLinkUnlinkM, RiRefreshLine } from "@remixicon/react";
import { IconButton } from "@/ds/Button";
import { cx } from "@/ds/cx";
import { EmptyState } from "@/ds/EmptyState";
import { Status } from "@/ds/Status";
import { Tag } from "@/ds/Tag";
import type { ResourceEntry } from "../../types";
import { formatBytes } from "../../utils/attachments";
import { canSync, SOURCE, STATUS } from "./resourceText";

interface ResourceTableProps {
  resources: ResourceEntry[];
  canSyncNow: boolean;
  onSync: (resource: ResourceEntry) => void;
  onRemove: (resource: ResourceEntry) => void;
}

const COLUMNS = [
  { name: "File" }, { name: "Source" }, { name: "Status" },
  { name: "Chunks", isEnd: true }, { name: "Size", isEnd: true }, { name: "Action", isEnd: true },
];
const CELL = "px-3 py-3 first:ps-5 last:pe-5";

function Row({ resource, canSyncNow, onSync, onRemove }: Omit<ResourceTableProps, "resources"> & { resource: ResourceEntry }) {
  const { display_name: name, target_id, path, source_kind, chunk_count, size_bytes, last_error, status } = resource;
  const isUpload = source_kind === "uploaded";
  const place = target_id ? `${target_id}/${path}` : path;
  return (
    <tr className="border-b border-line transition-colors last:border-b-0 hover:bg-ink/5">
      <td className={cx(CELL, "max-w-70")}>
        <p className="truncate text-label text-ink">{name}</p>
        <p title={place} className="truncate font-mono text-caption font-normal text-ink-soft">{place}</p>
        {last_error && <p title={last_error} className="truncate text-caption text-fail">{last_error}</p>}
      </td>
      <td className={CELL}><Tag>{SOURCE[source_kind]}</Tag></td>
      <td className={CELL}><Status state={STATUS[status].state}>{STATUS[status].label}</Status></td>
      <td className={cx(CELL, "text-end text-body tabular-nums text-ink-soft")}>{chunk_count}</td>
      <td className={cx(CELL, "text-end text-body whitespace-nowrap tabular-nums text-ink-soft")}>{formatBytes(size_bytes)}</td>
      <td className={cx(CELL, "text-end whitespace-nowrap")}>
        {canSync(resource) && <IconButton size="small" icon={RiRefreshLine} label={`Sync ${name}`} isDisabled={!canSyncNow} onPress={() => onSync(resource)} />}
        <IconButton size="small" icon={isUpload ? RiDeleteBinLine : RiLinkUnlinkM} label={`${isUpload ? "Delete" : "Unlink"} ${name}`} onPress={() => onRemove(resource)} />
      </td>
    </tr>
  );
}

/** The files agents can search. */
export function ResourceTable({ resources, ...actions }: ResourceTableProps) {
  const synced = resources.filter(({ status }) => status === "synced").length;
  return (
    <section aria-label="Tracked resources" className="flex min-h-72 min-w-0 flex-col overflow-hidden rounded-panel border border-line bg-surface shadow-rest">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-5 py-3">
        <h3 className="text-label text-ink">Tracked resources</h3>
        <span className="text-caption tabular-nums text-ink-soft">{resources.length} total · {synced} synced</span>
      </div>
      {resources.length === 0 ? (
        <EmptyState title="No context resources yet">
          Upload standalone files here, drop them into the resources folder, or link files from Directory and Workspace Files.
        </EmptyState>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          <table className="w-full border-collapse">
            <thead>
              <tr className="border-b border-line text-caption text-ink-soft">
                {COLUMNS.map(({ name, isEnd }) => (
                  <th key={name} scope="col" className={cx("px-3 py-2.5 font-medium first:ps-5 last:pe-5", isEnd ? "text-end" : "text-start")}>{name}</th>
                ))}
              </tr>
            </thead>
            <tbody>{resources.map((resource) => <Row key={resource.id} resource={resource} {...actions} />)}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}
