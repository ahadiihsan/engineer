import { RiAddLine, RiArrowRightLine, RiNodeTree, RiPlayLine, RiStopLine } from "@remixicon/react";
import * as icmApi from "../../api";
import type { ManagedTask, NodeExecution, RunDetailDto } from "../../types";
import { Button } from "@/ds/Button";
import { Status } from "@/ds/Status";
import { Tag } from "@/ds/Tag";
import { taskActivity } from "../agentActivity";
import { getBlockingDeps } from "./taskModel";
import type { PanelAction } from "./taskPatch";

export interface StepLink {
  name: string;
  onOpen: () => void;
}

/** Whether every step that runs agents on tasks is behind the run, so none can be started any more. */
function areCodingStepsOver({ workflow }: RunDetailDto, executions: ReadonlyMap<string, NodeExecution>): boolean {
  const steps = workflow.nodes.filter(({ profile }) => profile === "execution");
  return steps.length > 0 && steps.every(({ id }) => ["completed", "skipped"].includes(executions.get(id)?.status ?? "pending"));
}

/** Why no agent can be started, or null when one can: agents work only while their step runs. */
function startBlocker({ workflow }: RunDetailDto, executions: ReadonlyMap<string, NodeExecution>): string | null {
  const steps = workflow.nodes.filter(({ profile }) => profile === "execution");
  const find = (...statuses: string[]) => steps.find(({ id }) => statuses.includes(executions.get(id)?.status ?? "pending"));
  if (find("running")) return null;
  const ready = find("ready", "blocked");
  if (ready) return `Start the step “${ready.name}” first.`;
  const later = find("pending");
  if (later) return `The agents can start once the step “${later.name}” is reached.`;
  const held = find("failed", "waiting_human", "awaiting_approval");
  if (held) return `The step “${held.name}” waits for your decision first.`;
  return steps.length ? "The coding steps are over." : "This workflow has no coding step.";
}

/** The run's task progress, and starting, stopping and adding work. */
export function TaskToolbar({ workspaceId, run, tasks, tasksById, executions, sessions, action, map, currentStep, onAddTask }: {
  workspaceId: string;
  run: RunDetailDto;
  tasks: ManagedTask[];
  tasksById: ReadonlyMap<string, ManagedTask>;
  executions: ReadonlyMap<string, NodeExecution>;
  sessions: readonly icmApi.RunSessionSummary[];
  action: PanelAction;
  /** The dependency map this toolbar opens, when there are dependencies to draw. */
  map: { id: string; isOpen: boolean; toggle: () => void } | null;
  /** Where the run is by now, when that is a step someone works on. */
  currentStep: StepLink | null;
  onAddTask: () => void;
}) {
  const doneCount = tasks.filter(({ meta }) => meta.status === "done").length;
  const blockedCount = tasks.filter((task) =>
    task.meta.status !== "done" && task.meta.status !== "cancelled" && getBlockingDeps(task, tasksById).length > 0,
  ).length;
  const waitingCount = tasks.filter(({ meta }) => taskActivity(meta.id, sessions) === "waits").length;
  const running = run.execution_state.active
    || Object.values(run.execution_state.tasks).some((record) => record.status === "running");
  const hasWork = tasks.some(({ meta }) => meta.status === "open" || meta.status === "assigned");
  const isOver = !running && !hasWork && areCodingStepsOver(run, executions);
  const blocker = running ? null : startBlocker(run, executions);
  const query = { work_item_id: run.work_item_id };
  return (
    <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line bg-surface px-4 py-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {waitingCount > 0 && (
          <Status state="attention">
            {waitingCount === 1 ? "1 agent needs your permission" : `${waitingCount} agents need your permission`}
          </Status>
        )}
        {tasks.length > 0 && <Tag tone="soft" className="tabular-nums">{doneCount}/{tasks.length} done</Tag>}
        {blockedCount > 0 && <Tag tone="outline" className="tabular-nums">{blockedCount} blocked</Tag>}
        {blocker && hasWork && <span className="text-caption font-normal text-pretty text-ink-soft">{blocker}</span>}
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
        <Button
          variant="secondary"
          size="small"
          icon={RiAddLine}
          isDisabled={action.busy || !executions.size || ["completed", "cancelled"].includes(run.status)}
          onPress={onAddTask}
        >
          Add task
        </Button>
        {running ? (
          <Button
            variant="secondary"
            size="small"
            icon={RiStopLine}
            isDisabled={action.busy}
            onPress={() => void action.perform(() => icmApi.stopExecution(workspaceId, run.id, {}, query))}
          >
            Stop agents
          </Button>
        ) : isOver ? currentStep && (
          <Button variant="primary" size="small" trailingIcon={RiArrowRightLine} onPress={currentStep.onOpen}>
            Go to {currentStep.name}
          </Button>
        ) : (
          <Button
            variant={hasWork ? "primary" : "secondary"}
            size="small"
            icon={RiPlayLine}
            isDisabled={action.busy || blocker !== null}
            onPress={() => void action.perform(() => icmApi.startExecution(workspaceId, run.id, {}, query))}
          >
            Start agents
          </Button>
        )}
      </div>
    </header>
  );
}
