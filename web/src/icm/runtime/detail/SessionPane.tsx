import { RiCloseLine } from "@remixicon/react";
import type { RunSessionSummary } from "../../api";
import { readable } from "../../fields";
import type { NodeExecution, RunDetailDto } from "../../types";
import type { useRunAction } from "../runActions";
import { Button, IconButton } from "@/ds/Button";
import { isTaskLive, StageSessionChat, TaskSessionChat } from "./SessionChat";
import { SessionHistory } from "./SessionHistory";
import { hasOwnSession, type SessionPaneState } from "./useSessionPane";

interface SessionPaneProps {
  workspaceId: string;
  run: RunDetailDto;
  executions: ReadonlyMap<string, NodeExecution>;
  pane: SessionPaneState;
  action: ReturnType<typeof useRunAction>;
  onPickSession: (session: RunSessionSummary) => void;
}

function heading(run: RunDetailDto, { view, task, stage, sessions }: SessionPaneState): { title: string; detail: string } {
  if (view === "history") {
    return { title: "Session history", detail: `${sessions.length} session${sessions.length === 1 ? "" : "s"}` };
  }
  if (task) {
    const record = run.execution_state.tasks[task.meta.id];
    return {
      title: `${isTaskLive(run, task) ? "Active Session" : "Task Session"} · ${task.meta.title}`,
      detail: `${task.meta.id} · ${readable(task.meta.status)}${record ? ` · Attempt ${record.task_exec_attempt}` : ""}`,
    };
  }
  if (!stage) return { title: "", detail: "" };
  return {
    title: `${stage.node.participant.kind === "human" ? "Q&A" : "Session"} · ${stage.node.name}`,
    detail: `Attempt ${stage.attempt} · ${readable(stage.execution.status)}`,
  };
}

export function SessionPane({ workspaceId, run, executions, pane, action, onPickSession }: SessionPaneProps) {
  const { task, stage, stageNode } = pane;
  const isHistory = pane.view === "history";
  const { title, detail } = heading(run, pane);
  const onTurnFinished = () => {
    void action.reload();
    void pane.reload();
  };
  return (
    <>
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-ground px-4 py-2.5">
        <div className="min-w-0">
          <p className="truncate text-compact font-semibold text-ink">{title}</p>
          <p className="text-micro font-normal text-ink-soft">{detail}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {task && !isHistory && run.execution_state.tasks[task.meta.id]?.branch && (
            <Button size="tiny" variant="secondary" onPress={() => pane.showDiff(task.meta.id)}>View Diff</Button>
          )}
          <Button size="tiny" variant={isHistory ? "primary" : "secondary"} onPress={pane.toggleHistory}>
            {isHistory ? "Back to chat" : `History (${pane.sessionCount})`}
          </Button>
          <IconButton icon={RiCloseLine} size="tiny" label="Close sessions panel" onPress={pane.close} />
        </div>
      </div>

      {isHistory ? (
        <SessionHistory
          run={run}
          sessions={pane.sessions}
          isLoading={pane.isLoading}
          filter={pane.filter}
          onFilterChange={pane.setFilter}
          current={stageNode && hasOwnSession(executions.get(stageNode.id)?.status) ? {
            label: stageNode.participant.kind === "human" ? "Open Q&A" : "Current session",
            onShow: pane.showStageSession,
          } : null}
          isSelected={(session) => (session.task_id ? session.task_id === task?.meta.id : !task && session.id === stage?.sessionId)}
          onPick={onPickSession}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {task ? (
            <TaskSessionChat workspaceId={workspaceId} run={run} task={task} onTurnFinished={onTurnFinished} />
          ) : stage && (
            <StageSessionChat
              workspaceId={workspaceId}
              run={run}
              stage={stage}
              action={action}
              onDismissPrompt={pane.dismissPrompt}
              onTurnFinished={onTurnFinished}
            />
          )}
        </div>
      )}
    </>
  );
}
