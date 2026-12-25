import { RiCloseLine, RiEyeOffLine } from "@remixicon/react";
import { IconButton } from "@/ds/Button";
import { Tag } from "@/ds/Tag";
import { cx } from "@/ds/cx";
import { readable } from "../../fields";
import type { NodeDef } from "../../types";
import { UNGROUPED_COLUMN } from "../boardColumns";
import { KindIcon, kindTileClass, nodeLabels, nodeSubtitles } from "../CustomNodes";
import { routingHelp } from "./inspectorModel";

export function InspectorHeader({ node, onClose }: { node: NodeDef; onClose: () => void }) {
  const { governance } = node;
  const kind = node.kind.type;
  const help = kind === "task" ? null : routingHelp[kind];
  const columnName = node.board_group?.trim() || "";
  const typeLabel = kind === "task" ? `${nodeLabels[kind]} · ${readable(node.profile)}` : nodeSubtitles[kind];

  return (
    <header className="flex flex-col gap-3 px-5 pt-4 pb-3">
      <div className="flex items-start gap-3">
      <span
        aria-hidden
        className={cx("mt-0.5 grid size-9 shrink-0 place-items-center rounded-card", kindTileClass(kind, node.profile))}
      >
        <KindIcon kind={kind} profile={node.profile} className="size-[18px]" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <h3 className="break-words text-title text-ink leading-snug">
            {node.name || nodeLabels[kind]}
          </h3>
          <IconButton icon={RiCloseLine} size="small" label="Close node inspector" onPress={onClose} />
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <Tag tone="outline" className="rounded-full px-2 py-0.5">
            {typeLabel}
          </Tag>
          {columnName ? (
            <Tag className="rounded-full px-2 py-0.5">
              {columnName}
            </Tag>
          ) : (
            <Tag tone="outline" className="gap-1 rounded-full px-2 py-0.5 text-ink-soft">
              <RiEyeOffLine aria-hidden className="size-3" />
              {UNGROUPED_COLUMN}
            </Tag>
          )}
          {governance.approval_required && (
            <Tag tone="strong" className="rounded-full px-2 py-0.5">
              Gate
            </Tag>
          )}
        </div>
      </div>
      </div>
      {help && (
        <p className="text-caption font-normal leading-relaxed text-ink-soft">
          {help}
        </p>
      )}
    </header>
  );
}
