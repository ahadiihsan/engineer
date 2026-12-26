import { RiTaskLine } from "@remixicon/react";
import { Button } from "@/ds/Button";
import type { ManagedTask } from "../../types";
import { reviewExecStates, stoppedExecStates } from "../tasks/taskModel";
import type { Step } from "./useStep";

const some = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
const RUNNING: ReadonlySet<string> = new Set(["running"]);

/** What the step waits for: first what only a person can do. */
function nextInTasks({ run, isStartable }: Step, tasks: ManagedTask[]): string {
  if (tasks.length === 0) return "It has no coding tasks yet. An earlier step can plan them, or you add them yourself.";
  if (isStartable) return "Start the step, then its agents.";
  const count = (states: ReadonlySet<string>) =>
    tasks.filter(({ meta }) => states.has(run.execution_state.tasks[meta.id]?.status ?? "")).length;
  const toReview = count(reviewExecStates);
  if (toReview) return `${some(toReview, "task waits", "tasks wait")} for your review.`;
  const stopped = count(stoppedExecStates);
  if (stopped) return `${some(stopped, "agent", "agents")} stopped before the work was done.`;
  const working = count(RUNNING);
  if (working) return `${some(working, "task is", "tasks are")} being worked on.`;
  return tasks.every(({ meta }) => meta.status === "done") ? "Every task is merged." : "Its agents have not been started yet.";
}

/** A coding step has no page of its own to write: its work is its tasks. */
export function StepTasks({ step, tasks, onOpenTasks }: { step: Step; tasks: ManagedTask[]; onOpenTasks?: () => void }) {
  const doneCount = tasks.filter(({ meta }) => meta.status === "done").length;
  const isOpen = doneCount < tasks.length;
  const finishesItself = step.node.task_policy.managed_tasks?.completion_rule?.mode === "all_done";
  return (
    <section className="flex flex-col items-center gap-3 rounded-card border border-line bg-ground/40 px-6 py-10 text-center">
      <RiTaskLine aria-hidden className="size-6 text-ink-soft" />
      <div className="flex max-w-sm flex-col gap-1">
        <p className="text-label text-ink tabular-nums">
          {tasks.length ? `${doneCount} of ${some(tasks.length, "coding task", "coding tasks")} merged` : "Coding tasks"}
        </p>
        {step.node.description && <p className="text-compact font-normal text-pretty text-ink-soft">{step.node.description}</p>}
        <p className="text-compact font-normal text-pretty text-ink-soft">
          {nextInTasks(step, tasks)}
          {finishesItself && isOpen && " The step finishes by itself once all of them are merged."}
        </p>
      </div>
      {onOpenTasks && !step.isStartable && (
        <Button variant={isOpen ? "primary" : "secondary"} size="small" onPress={onOpenTasks}>Open tasks</Button>
      )}
    </section>
  );
}
