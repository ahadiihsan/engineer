import type { ReactNode } from "react";
import * as icmApi from "../../api";
import type { ManagedTask, NodeExecStatus, RunDetailDto } from "../../types";
import { IcmLiveChatPanel } from "../IcmLiveChatPanel";
import type { useRunAction } from "../runActions";
import { Button } from "@/ds/Button";
import type { SessionPaneState } from "./useSessionPane";

type StageSession = NonNullable<SessionPaneState["stage"]>;

const SHIELDED: ReadonlySet<NodeExecStatus> = new Set([
  "awaiting_approval", "completed", "failed", "cancelled", "superseded",
]);

function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="border-b border-line bg-ground px-3 py-2 text-caption font-normal text-ink-soft">
      <p><span className="font-medium text-ink">{title}</span>{" "}{children}</p>
    </div>
  );
}

export function isTaskLive(run: RunDetailDto, { meta }: ManagedTask): boolean {
  return meta.status === "in_progress" || run.execution_state.tasks[meta.id]?.status === "running";
}

/** A task's session: live while its agent works, a transcript after that. */
export function TaskSessionChat({ workspaceId, run, task, onTurnFinished }: {
  workspaceId: string;
  run: RunDetailDto;
  task: ManagedTask;
  onTurnFinished: () => void;
}) {
  const { id } = task.meta;
  const isLive = isTaskLive(run, task);
  return (
    <IcmLiveChatPanel
      key={`${run.id}:task:${id}:${run.execution_state.tasks[id]?.task_exec_attempt ?? 0}`}
      workspace={workspaceId}
      itemId={run.work_item_id}
      sessionId={id}
      wsUrl={icmApi.taskChatWsUrl(workspaceId, run.id, id, run.work_item_id)}
      readOnly={!isLive}
      notice={isLive ? undefined : (
        <Notice title="Read-only task transcript:">
          Showing the recorded execution session for <span className="font-mono">{id}</span>.
        </Notice>
      )}
      onTurnFinished={onTurnFinished}
    />
  );
}

/** A step's session, or how to get one when the step has none yet. */
export function StageSessionChat({ workspaceId, run, stage, action, onDismissPrompt, onTurnFinished }: {
  workspaceId: string;
  run: RunDetailDto;
  stage: StageSession;
  action: ReturnType<typeof useRunAction>;
  onDismissPrompt: () => void;
  onTurnFinished: () => void;
}) {
  const { node, execution, attempt, sessionId, prompt } = stage;
  const isHumanOnly = node.participant.kind === "human";
  if (!stage.canChat) return <NoStageSession workspaceId={workspaceId} run={run} stage={stage} action={action} />;
  return (
    <IcmLiveChatPanel
      key={`${run.id}:${sessionId}`}
      workspace={workspaceId}
      itemId={run.work_item_id}
      sessionId={sessionId}
      wsUrl={icmApi.nodeChatWsUrl(workspaceId, run.id, node.id, {
        work_item_id: run.work_item_id,
        attempt,
        session_id: stage.pickedSessionId,
      })}
      notice={isHumanOnly ? (
        <Notice title="Q&A only:">
          This stage is owned by a human. The agent cannot edit artifacts — ask questions or draft ideas here.
        </Notice>
      ) : undefined}
      pendingPrompt={prompt && { text: prompt.text, label: prompt.label, onDismiss: onDismissPrompt }}
      suggestions={SHIELDED.has(execution.status) ? [] : [{
        label: `Start ${node.name}`,
        prompt: isHumanOnly
          ? `Help me work through "${node.name}" using the mounted context. Ask clarifying questions and suggest points I can write into the artifact.`
          : `Inspect the mounted context and begin work on "${node.name}". Produce the required output artifacts and let me know when ready.`,
      }]}
      onTurnFinished={onTurnFinished}
    />
  );
}

function NoStageSession({ workspaceId, run, stage: { node, execution }, action }: {
  workspaceId: string;
  run: RunDetailDto;
  stage: StageSession;
  action: ReturnType<typeof useRunAction>;
}) {
  const isStartable = execution.status === "ready" || execution.status === "blocked";
  const hint = !isStartable
    ? `No active session for "${node.name}" yet. Check History to view past sessions.`
    : node.participant.kind === "human"
      ? `Start "${node.name}" to open a read-only Q&A session bounded to this stage's context.`
      : `Start "${node.name}" to open a live, context-bounded agent session.`;
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
      <p className="max-w-xs text-compact font-normal text-ink-soft">{hint}</p>
      {isStartable && (
        <Button
          variant="primary"
          size="small"
          isDisabled={action.busy}
          onPress={() => void action.perform(() => icmApi.startNode(
            workspaceId, run.id, node.id, { expected_attempt: execution.attempt },
            { work_item_id: run.work_item_id, attempt: execution.attempt },
          ))}
        >
          Start {node.name}
        </Button>
      )}
    </div>
  );
}
