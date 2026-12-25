import { RiArrowDownSLine } from "@remixicon/react";
import type { ManagedTask, WorkspaceCatalogDto } from "../../types";
import { cx } from "@/ds/cx";
import type { AgentActivity } from "../agentActivity";
import { TaskActions, type TaskCommands } from "./TaskActions";
import { TaskDetails } from "./TaskDetails";
import type { TaskView } from "./taskModel";
import { TaskSettings } from "./TaskSettings";
import { TaskSpecification, useSpecDraft } from "./TaskSpecification";
import { TaskBadges, TaskProblems, TaskSummary } from "./TaskSummary";
import type { TaskPatch } from "./taskPatch";

interface ManagedTaskCardProps extends TaskCommands {
  view: TaskView;
  allTasks: ManagedTask[];
  catalog: WorkspaceCatalogDto | null;
  /** What the agent of this task does. */
  activity: AgentActivity;
  hasSession: boolean;
  expanded: boolean;
  highlighted: boolean;
  busy: boolean;
  patch: TaskPatch;
  onToggle: () => void;
  onJumpToTask: (id: string) => void;
}

export function ManagedTaskCard({
  view, allTasks, catalog, activity, hasSession, expanded, highlighted, busy, patch, onToggle, onJumpToTask, ...commands
}: ManagedTaskCardProps) {
  const { task, record } = view;
  const { meta } = task;
  const diffStats = record?.diff_stats;
  // Kept here, so that collapsing the card does not lose a half-written description.
  const draft = useSpecDraft(task, view.locked);

  return (
    <article
      id={`icm-task-${meta.id}`}
      className={cx(
        "flex flex-col rounded-panel border bg-surface transition-colors",
        highlighted ? "border-ink ring-1 ring-ink/15" : "border-line",
      )}
    >
      <div className="flex flex-col gap-2 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={onToggle}
            className="group/task flex min-w-0 grow basis-60 cursor-pointer items-center gap-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-ink"
          >
            <RiArrowDownSLine
              aria-hidden
              className={cx(
                "size-4 shrink-0 text-ink-soft transition-[transform,color] duration-150 group-hover/task:text-ink",
                !expanded && "-rotate-90",
              )}
            />
            <span className="min-w-0 wrap-anywhere text-heading text-balance text-ink">{meta.title}</span>
            <span className="shrink-0 font-mono text-caption text-ink-soft">{meta.id}</span>
          </button>
          <div className="flex flex-wrap items-center gap-1.5">
            {diffStats && (
              <span className="inline-flex items-center gap-1 rounded-full border border-line bg-ground px-2 py-0.5 font-mono text-micro tabular-nums text-ink-soft">
                {diffStats.files_changed}f
                <span className="text-ink">+{diffStats.additions}</span>
                <span className="text-fail">−{diffStats.deletions}</span>
              </span>
            )}
            <TaskBadges view={view} activity={activity} />
          </div>
        </div>
        <TaskSummary view={view} />
        <TaskProblems record={record} />
        <TaskActions view={view} activity={activity} hasSession={hasSession} busy={busy} {...commands} />
      </div>
      {expanded && (
        <div className="flex flex-col border-t border-line">
          <TaskSettings
            view={view}
            allTasks={allTasks}
            catalog={catalog}
            busy={busy}
            patch={patch}
            onJumpToTask={onJumpToTask}
          />
          <TaskSpecification view={view} draft={draft} busy={busy} patch={patch} />
          <TaskDetails view={view} />
        </div>
      )}
    </article>
  );
}
