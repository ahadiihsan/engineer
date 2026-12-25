import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { useThemeMode } from "@/src/utils/theme";
import { RichMarkdown } from "../../../components/RichMarkdown";
import * as icmApi from "../../api";
import type {
  ActorProfile, ManagedTask, NodeExecution, ReconcileTaskAction, RunDetailDto, WorkspaceCatalogDto,
} from "../../types";
import { ActionError, useActor, useRunAction } from "../runActions";
import { ScrollFade, useScrollFade } from "@/ds/ScrollFade";
import { AddTaskModal } from "./AddTaskModal";
import { ManagedTaskCard } from "./ManagedTaskCard";
import { ReconcileTaskDialog } from "./ReconcileTaskDialog";
import { buildDependencyMermaid, sortTasksBySchedule, taskView } from "./taskModel";
import { taskPatch } from "./taskPatch";
import { TaskToolbar } from "./TaskToolbar";
import { TrunkList } from "./TrunkList";

interface ManagedTaskPanelProps {
  workspaceId: string;
  run: RunDetailDto;
  tasks: ManagedTask[];
  executions: ReadonlyMap<string, NodeExecution>;
  actors: ActorProfile[];
  refresh: () => Promise<void>;
  highlightTaskId?: string | null;
  onOpenTaskSession?: (taskId: string) => void;
  onOpenTaskDiff?: (taskId: string) => void;
}

function useWorkspaceCatalog(workspaceId: string) {
  const [catalog, setCatalog] = useState<WorkspaceCatalogDto | null>(null);
  useEffect(() => {
    let active = true;
    icmApi.getWorkspaceCatalog(workspaceId).then(
      (loaded) => { if (active) setCatalog(loaded); },
      () => { if (active) setCatalog(null); },
    );
    return () => { active = false; };
  }, [workspaceId]);
  return catalog;
}

/** The tasks that have a recorded agent session. */
function useTasksWithSession(workspaceId: string, { id: runId, work_item_id, updated_at }: RunDetailDto) {
  const [taskIds, setTaskIds] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    let active = true;
    icmApi.listRunSessions(workspaceId, runId, { work_item_id }).then(
      (sessions) => { if (active) setTaskIds(new Set(sessions.flatMap(({ task_id }) => task_id ?? []))); },
      () => { if (active) setTaskIds(new Set()); },
    );
    return () => { active = false; };
  }, [workspaceId, runId, work_item_id, updated_at]);
  return taskIds;
}

/** Which cards are open, and which one was asked for last. */
function useTaskFocus(highlightTaskId: string | null) {
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [focusedId, setFocusedId] = useState(highlightTaskId);

  const jumpTo = useCallback((id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: true }));
    setFocusedId(id);
    requestAnimationFrame(() => {
      document.getElementById(`icm-task-${id}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
  }, []);

  useEffect(() => {
    if (highlightTaskId) jumpTo(highlightTaskId);
  }, [highlightTaskId, jumpTo]);

  return {
    focusedId,
    jumpTo,
    isExpanded: (id: string) => Boolean(expandedIds[id]),
    toggle: (id: string) => setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] })),
  };
}

export function ManagedTaskPanel({
  workspaceId, run, tasks, executions, actors, refresh, highlightTaskId, onOpenTaskSession, onOpenTaskDiff,
}: ManagedTaskPanelProps) {
  const theme = useThemeMode();
  const catalog = useWorkspaceCatalog(workspaceId);
  const tasksWithSession = useTasksWithSession(workspaceId, run);
  const focus = useTaskFocus(highlightTaskId ?? null);
  const action = useRunAction(refresh);
  const actor = useActor(workspaceId);
  const fade = useScrollFade();
  const mapId = useId();
  const [isMapOpen, setMapOpen] = useState(false);
  const [isAdding, setAdding] = useState(false);
  const [reconcile, setReconcile] = useState<{ task: ManagedTask; decision: ReconcileTaskAction } | null>(null);
  const sortedTasks = useMemo(() => sortTasksBySchedule(tasks), [tasks]);
  const tasksById = useMemo(() => new Map(tasks.map((task) => [task.meta.id, task])), [tasks]);
  const hasDependencies = tasks.some(({ meta }) => meta.depends_on.length > 0);
  const query = { work_item_id: run.work_item_id };

  function renderTask(task: ManagedTask) {
    const { id } = task.meta;
    const view = taskView({ task, run, executions, tasksById });
    const { execution } = view;
    return (
      <ManagedTaskCard
        key={id}
        view={view}
        allTasks={sortedTasks}
        catalog={catalog}
        hasSession={Boolean(view.record) || tasksWithSession.has(id)}
        expanded={focus.isExpanded(id)}
        highlighted={focus.focusedId === id}
        busy={action.busy}
        patch={taskPatch(action, { workspaceId, runId: run.id, taskId: id, workItemId: run.work_item_id })}
        onToggle={() => focus.toggle(id)}
        onJumpToTask={focus.jumpTo}
        onRun={() => {
          if (!execution) return;
          void action.perform(() =>
            icmApi.executeTask(workspaceId, run.id, id, { expected_attempt: execution.attempt }, query));
        }}
        onWatch={() => onOpenTaskSession?.(id)}
        onReview={() => onOpenTaskDiff?.(id)}
        onReconcile={(decision) => setReconcile({ task, decision })}
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <TaskToolbar
        workspaceId={workspaceId}
        run={run}
        tasks={tasks}
        tasksById={tasksById}
        executions={executions}
        action={action}
        map={hasDependencies ? { id: mapId, isOpen: isMapOpen, toggle: () => setMapOpen((open) => !open) } : null}
        onAddTask={() => setAdding(true)}
      />
      <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
      <div className="relative min-h-0 flex-1">
        <div onScroll={fade.onScroll} className="h-full overflow-auto px-4 py-4 sm:px-6">
          <div className="mx-auto flex max-w-5xl flex-col gap-4">
            {hasDependencies && isMapOpen && (
              <div id={mapId} className="rounded-panel border border-line bg-ground/40 p-4">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-caption font-semibold text-ink-soft">Task dependency map</span>
                  <span className="text-micro font-normal text-ink-soft">Queue sorted by Priority → Severity → Order → ID</span>
                </div>
                <RichMarkdown content={buildDependencyMermaid(sortedTasks)} theme={theme} stripLeadingH1={false} />
              </div>
            )}
            {!sortedTasks.length && <p className="text-body text-ink-soft">No managed tasks in this run.</p>}
            {sortedTasks.map(renderTask)}
            <TrunkList workspaceId={workspaceId} run={run} actors={actors} action={action} />
          </div>
        </div>
        <ScrollFade progress={fade.progress} on="ground" />
      </div>
      {isAdding && (
        <AddTaskModal
          workspaceId={workspaceId}
          run={run}
          tasks={sortedTasks}
          executions={executions}
          catalog={catalog}
          refresh={refresh}
          onClose={() => setAdding(false)}
        />
      )}
      {reconcile && (
        <ReconcileTaskDialog
          {...reconcile}
          workspaceId={workspaceId}
          run={run}
          actors={actors}
          actor={actor}
          action={action}
          onClose={() => setReconcile(null)}
        />
      )}
    </div>
  );
}
