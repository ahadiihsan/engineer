import { RiGitBranchLine, RiPlayLine, RiTerminalBoxLine } from "@remixicon/react";
import { readable } from "../../fields";
import type { ReconcileTaskAction } from "../../types";
import { Button } from "@/ds/Button";
import type { AgentActivity } from "../agentActivity";
import { reviewExecStates, type TaskView } from "./taskModel";

export interface TaskCommands {
  onRun: () => void;
  onWatch: () => void;
  onReview: () => void;
  onReconcile: (decision: ReconcileTaskAction) => void;
}

/** What can be done with a task right now: run it, watch it, review its changes, or settle it. */
export function TaskActions({ view, activity, hasSession, busy, onRun, onWatch, onReview, onReconcile }: TaskCommands & {
  view: TaskView;
  activity: AgentActivity;
  hasSession: boolean;
  busy: boolean;
}) {
  const { record, stopped, waitingToRun, canRun, blockingDeps } = view;
  const { meta } = view.task;
  const showActiveSession = meta.status === "in_progress" || record?.status === "running";
  const showDoneSession = meta.status === "done";
  const hasBlockingDeps = blockingDeps.length > 0;
  const needsReview = record !== undefined && reviewExecStates.has(record.status);
  return (
    <div className="flex flex-wrap items-center gap-2 ps-6 pt-0.5">
      {meta.status === "reconciliation_required" ? (
        (["retain", "rework", "cancel"] as const).map((decision) => (
          <Button key={decision} variant="secondary" size="small" isDisabled={busy} onPress={() => onReconcile(decision)}>
            {readable(decision)}
          </Button>
        ))
      ) : showActiveSession ? (
        <Button
          variant={activity === "waits" ? "primary" : "secondary"}
          size="small"
          icon={RiTerminalBoxLine}
          isDisabled={!hasSession}
          tip={!hasSession ? "No active session recorded for this task" : undefined}
          onPress={onWatch}
        >
          {activity === "waits" ? "Answer the agent" : "Open session"}
        </Button>
      ) : showDoneSession ? (
        <Button
          variant="secondary"
          size="small"
          icon={RiTerminalBoxLine}
          isDisabled={!hasSession}
          tip={!hasSession ? "No execution session recorded for this task" : undefined}
          onPress={onWatch}
        >
          Open session
        </Button>
      ) : null}
      {(waitingToRun || stopped) && (
        <Button
          variant="secondary"
          size="small"
          icon={RiPlayLine}
          isDisabled={busy || !canRun}
          tip={hasBlockingDeps ? `Blocked by: ${blockingDeps.join(", ")}` : undefined}
          onPress={onRun}
        >
          {stopped ? "Run again" : "Run"}
        </Button>
      )}
      {record?.branch && (
        <Button variant={needsReview ? "primary" : "secondary"} size="small" icon={RiGitBranchLine} onPress={onReview}>
          {needsReview ? "Review changes" : "View changes"}
        </Button>
      )}
    </div>
  );
}
