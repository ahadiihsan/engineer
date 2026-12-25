import { RiAddLine, RiNodeTree, RiPlayLine, RiStopLine } from "@remixicon/react";
import * as icmApi from "../../api";
import type { ManagedTask, NodeExecution, RunDetailDto } from "../../types";
import { Button } from "@/ds/Button";
import { Tag } from "@/ds/Tag";
import { getBlockingDeps } from "./taskModel";
import type { PanelAction } from "./taskPatch";

/** The run's task progress, and starting, stopping and adding work. */
export function TaskToolbar({ workspaceId, run, tasks, tasksById, executions, action, map, onAddTask }: {
  workspaceId: string;
  run: RunDetailDto;
  tasks: ManagedTask[];
  tasksById: ReadonlyMap<string, ManagedTask>;
  executions: ReadonlyMap<string, NodeExecution>;
  action: PanelAction;
  /** The dependency map this toolbar opens, when there are dependencies to draw. */
  map: { id: string; isOpen: boolean; toggle: () => void } | null;
  onAddTask: () => void;
}) {
  const doneCount = tasks.filter(({ meta }) => meta.status === "done").length;
  const blockedCount = tasks.filter((task) =>
    task.meta.status !== "done" && task.meta.status !== "cancelled" && getBlockingDeps(task, tasksById).length > 0,
  ).length;
  const running = run.execution_state.active
    || Object.values(run.execution_state.tasks).some((record) => record.status === "running");
  const canStart = run.workflow.nodes.some((node) =>
    node.profile === "execution" && executions.get(node.id)?.status === "running");
  return (
    <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <Tag tone="outline">
          {running ? "Execution active" : "Execution idle"}
        </Tag>
        {tasks.length > 0 && (
          <Tag tone="soft" className="tabular-nums">
            {doneCount}/{tasks.length} done
          </Tag>
        )}
        {blockedCount > 0 && (
          <Tag tone="strong" className="tabular-nums">
            {blockedCount} blocked
          </Tag>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {map && (
          <Button
            variant="secondary"
            size="small"
            icon={RiNodeTree}
            aria-controls={map.id}
            aria-expanded={map.isOpen}
            onPress={map.toggle}
          >
            Dependency map
          </Button>
        )}
        {running ? (
          <Button
            variant="secondary"
            size="small"
            icon={RiStopLine}
            isDisabled={action.busy}
            onPress={() => void action.perform(() => icmApi.stopExecution(workspaceId, run.id, {}, { work_item_id: run.work_item_id }))}
          >
            Stop Execution
          </Button>
        ) : (
          <Button
            variant="secondary"
            size="small"
            icon={RiPlayLine}
            isDisabled={action.busy || !canStart}
            onPress={() => void action.perform(() => icmApi.startExecution(workspaceId, run.id, {}, { work_item_id: run.work_item_id }))}
          >
            Start Execution
          </Button>
        )}
        <Button
          variant="primary"
          size="small"
          icon={RiAddLine}
          isDisabled={action.busy || !executions.size || ["completed", "cancelled"].includes(run.status)}
          onPress={onAddTask}
        >
          Add Task
        </Button>
      </div>
    </header>
  );
}
