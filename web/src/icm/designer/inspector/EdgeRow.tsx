import { RiArrowLeftLine, RiArrowRightLine, RiArrowRightSLine } from "@remixicon/react";
import { Tag } from "@/ds/Tag";
import type { EdgeDef, NodeDef } from "../../types";
import { summarizeCondition } from "./conditionSummary";

export function EdgeRow({
  edge,
  outgoing,
  nodes,
  orderBadge,
  showCondition,
  onClick,
}: {
  edge: EdgeDef;
  outgoing: boolean;
  nodes: NodeDef[];
  orderBadge?: string;
  showCondition?: boolean;
  onClick: () => void;
}) {
  const adjacent = outgoing ? edge.to : edge.from;
  const name = nodes.find(({ id }) => id === adjacent)?.name ?? adjacent;
  const DirectionIcon = outgoing ? RiArrowRightLine : RiArrowLeftLine;
  const conditionText = showCondition ? summarizeCondition(edge.condition, edge.is_default, edge.kind) : null;

  return (
    <button
      type="button"
      onClick={onClick}
      className="group/conn flex w-full cursor-pointer items-center gap-2.5 rounded-card border border-line bg-surface px-3 py-2 text-start transition-colors duration-150 hover:border-ink/35 hover:bg-ground outline-none focus-visible:ring-2 focus-visible:ring-ink"
    >
      <span
        aria-hidden
        className="grid size-6 shrink-0 place-items-center rounded-md bg-ground text-ink-soft"
      >
        <DirectionIcon className="size-3.5" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          {orderBadge && (
            <span className="inline-flex h-4.5 min-w-5 shrink-0 items-center justify-center rounded-md bg-ground px-1.5 text-micro font-semibold text-ink-soft tabular-nums">
              {orderBadge}
            </span>
          )}
          <span className="text-caption text-ink-soft">
            {outgoing ? "To" : "From"}
          </span>
          <span className="truncate text-compact text-ink">{name}</span>
          {edge.kind === "revision" && (
            <Tag tone="strong" className="rounded-full px-1.5 py-0.5">
              Revision
            </Tag>
          )}
          {edge.is_default && edge.kind === "forward" && (
            <Tag tone="outline" className="rounded-full px-1.5 py-0.5">
              Default
            </Tag>
          )}
        </div>
        {(edge.label || conditionText) && (
          <span className="mt-0.5 block truncate text-caption font-normal text-ink-soft">
            {edge.label ? (conditionText ? `${edge.label} · ${conditionText}` : edge.label) : conditionText}
          </span>
        )}
      </div>
      <RiArrowRightSLine aria-hidden className="size-4 shrink-0 text-ink-soft opacity-60 transition-opacity duration-150 group-hover/conn:opacity-100" />
    </button>
  );
}
