import { RiGitRepositoryLine } from "@remixicon/react";
import { Button as AriaButton } from "react-aria-components";
import { cx } from "@/ds/cx";
import { Status } from "@/ds/Status";
import { focusRing, liftCard } from "@/ds/styles";
import type { BoardWorkItemEntry, ManagedTask } from "../../types";
import { taskStateBadge, workTypeLabel } from "./model";

interface TaskGroupProps {
  entry: BoardWorkItemEntry;
  workspaceId: string;
  /** The tasks of this work item that are in this column. */
  tasks: readonly ManagedTask[];
  showsWorkspace: boolean;
  /** False under the work item's own card, which says the same. */
  hasHeading: boolean;
  onOpenItem: () => void;
  onOpenTask: (taskId: string) => void;
}

/** A work item's tasks in one column, hanging from its card or from a heading that names it. */
export function TaskGroup({ entry, workspaceId, tasks, showsWorkspace, hasHeading, onOpenItem, onOpenTask }: TaskGroupProps) {
  const { work_item: item } = entry;
  return (
    <div className="flex flex-col gap-1.5">
      {hasHeading && (
        <AriaButton
          onPress={onOpenItem}
          isDisabled={!entry.run}
          className={cx(
            "flex w-full cursor-pointer items-center justify-between gap-2 rounded-control px-1.5 py-1 text-start transition-[background-color] duration-150 data-hovered:bg-ink/6",
            focusRing,
          )}
        >
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="shrink-0 font-mono text-micro text-ink-soft">{item.id}</span>
            <span className="truncate text-compact text-ink">{item.title}</span>
          </span>
          <span className="shrink-0 text-micro text-ink-soft tabular-nums">
            {workTypeLabel(item.work_type)} · {tasks.length}/{entry.tasks.length}
          </span>
        </AriaButton>
      )}

      {/* The line ties the tasks to their work item, as chats hang from a workspace. */}
      <ul className="ms-2.5 flex flex-col gap-1.5 border-s border-line-strong ps-2.5">
        {tasks.map((task) => {
          const badge = taskStateBadge(task, entry.execution_state.tasks[task.meta.id], entry.waiting);
          const repo = task.meta.target_repo ?? workspaceId;
          return (
            <li key={task.meta.id}>
              <AriaButton
                onPress={() => onOpenTask(task.meta.id)}
                isDisabled={!entry.run}
                className={cx(
                  "flex w-full cursor-pointer flex-col gap-2 rounded-control p-3 text-start",
                  liftCard,
                  "border-line",
                  badge.state === "attention" && "border-ink/45",
                  badge.state === "failed" && "border-fail/45",
                  focusRing,
                )}
              >
                <span className="flex w-full min-w-0 items-center justify-between gap-2">
                  <span className="truncate font-mono text-micro text-ink-soft">{task.meta.id}</span>
                  <Status state={badge.state}>{badge.label}</Status>
                </span>
                <span className="line-clamp-3 text-compact text-pretty text-ink">{task.meta.title}</span>
                <span className="flex items-center gap-1.5 text-micro text-ink-soft">
                  <RiGitRepositoryLine aria-hidden className="size-3.5 shrink-0" />
                  <span className="truncate">{repo}</span>
                  {showsWorkspace && repo !== workspaceId && <span className="ms-auto shrink-0">{workspaceId}</span>}
                </span>
              </AriaButton>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
