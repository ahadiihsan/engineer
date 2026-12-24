import { RiCloseLine } from "@remixicon/react";
import { readable } from "../../fields";
import type { ActorProfile, ManagedTask, NodeExecution, RunDetailDto } from "../../types";
import { taskOwner } from "../runActions";
import { TaskDiffPanel } from "../tasks/TaskDiffPanel";
import { Button, IconButton } from "@/ds/Button";

export function TaskDiffPane({ workspaceId, run, task, executions, actors, refresh, onShowSession, onClose }: {
  workspaceId: string;
  run: RunDetailDto;
  task: ManagedTask;
  executions: ReadonlyMap<string, NodeExecution>;
  actors: ActorProfile[];
  refresh: () => Promise<void>;
  onShowSession: () => void;
  onClose: () => void;
}) {
  const owner = taskOwner(run.workflow, task);
  const execution = owner && executions.get(owner.id);
  return (
    <>
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-ground px-4 py-2.5">
        <div className="min-w-0">
          <p className="truncate text-compact font-semibold text-ink">
            Task Diff · {task.meta.title}
          </p>
          <p className="text-micro font-normal text-ink-soft">
            {task.meta.id} · {readable(task.meta.status)}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            size="tiny"
            variant="secondary"
            onPress={onShowSession}
          >
            {task.meta.status === "in_progress" ? "Active Session" : "Session"}
          </Button>
          <IconButton
            icon={RiCloseLine}
            size="tiny"
            label="Close diff panel"
            onPress={onClose}
          />
        </div>
      </div>
      <TaskDiffPanel
        key={task.meta.id}
        workspaceId={workspaceId}
        run={run}
        task={task}
        execution={execution}
        actors={actors}
        refresh={refresh}
        onClose={onClose}
      />
    </>
  );
}
