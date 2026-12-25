import { RiArrowRightSLine } from "@remixicon/react";
import { Button as AriaButton } from "react-aria-components";
import { cx } from "@/ds/cx";
import { Status } from "@/ds/Status";
import { focusRing, liftCard } from "@/ds/styles";
import type { BoardWorkItemEntry, NodeDef } from "../../types";
import { stepProgress, workItemStatusBadge, workTypeLabel } from "./model";
import { StepStrip } from "./StepStrip";
import { TaskProgress } from "./TaskProgress";

const TAGS_SHOWN = 2;

interface WorkItemCardProps {
  entry: BoardWorkItemEntry;
  /** Shown when the board mixes several workspaces. */
  workspaceId?: string;
  /** The step of the workflow it is at. */
  activeNode: NodeDef | null;
  onOpen: () => void;
}

/** One work item on the board. What needs the reader is the only filled thing on it. */
export function WorkItemCard({ entry, workspaceId, activeNode, onOpen }: WorkItemCardProps) {
  const { work_item: item, tasks } = entry;
  const badge = workItemStatusBadge(entry);
  const tasksDone = tasks.filter((task) => task.meta.status === "done").length;
  const hiddenTags = item.tags.length - TAGS_SHOWN;

  return (
    <AriaButton
      onPress={onOpen}
      className={cx(
        "group flex w-full cursor-pointer flex-col gap-2.5 rounded-card p-3.5 text-start",
        liftCard,
        "border-line",
        badge.state === "attention" && "border-ink/45",
        badge.state === "failed" && "border-fail/45",
        focusRing,
      )}
    >
      <span className="flex w-full min-w-0 items-center justify-between gap-2">
        <span className="flex min-w-0 items-baseline gap-1.5 text-micro text-ink-soft">
          <span className="truncate font-mono">{item.id}</span>
          <span aria-hidden>·</span>
          <span className="shrink-0">{workTypeLabel(item.work_type)}</span>
        </span>
        <Status state={badge.state}>{badge.label}</Status>
      </span>

      <span className="line-clamp-3 text-label text-pretty text-ink">{item.title}</span>

      {(tasks.length > 0 || item.tags.length > 0 || workspaceId) && (
        <span className="flex flex-wrap items-center gap-1.5">
          {tasks.length > 0 && <TaskProgress done={tasksDone} total={tasks.length} />}
          {workspaceId && <span className="rounded-md bg-ink/6 px-1.5 py-0.5 text-micro text-ink-soft">{workspaceId}</span>}
          {item.tags.slice(0, TAGS_SHOWN).map((tag) => (
            <span key={tag} className="max-w-28 truncate rounded-md border border-line px-1.5 py-0.5 text-micro text-ink-soft">
              {tag}
            </span>
          ))}
          {hiddenTags > 0 && <span className="text-micro text-ink-soft tabular-nums">+{hiddenTags}</span>}
        </span>
      )}

      {activeNode && (
        <span className="-mx-3.5 -mb-3.5 flex items-center gap-2.5 rounded-b-card border-t border-line bg-ground/60 px-3.5 py-2 text-caption text-ink-soft">
          <StepStrip steps={stepProgress(entry)} />
          <span className="min-w-0 flex-1 truncate">{activeNode.name}</span>
          <RiArrowRightSLine
            aria-hidden
            className="size-4 shrink-0 opacity-0 transition-[opacity,translate] duration-200 ease-swift group-data-hovered:opacity-100 motion-safe:-translate-x-1 motion-safe:group-data-hovered:translate-x-0 rtl:-scale-x-100"
          />
        </span>
      )}
    </AriaButton>
  );
}
