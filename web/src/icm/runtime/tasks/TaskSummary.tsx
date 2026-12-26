import { readable } from "../../fields";
import { Status } from "@/ds/Status";
import { Tag } from "@/ds/Tag";
import { ACTIVITY, type AgentActivity } from "../agentActivity";
import { execStatusTone, formatAgentSummary, taskStatusTone, type TaskView } from "./taskModel";

export function TaskBadges({ view: { task, record }, activity }: { view: TaskView; activity: AgentActivity }) {
  const isRunning = record?.status === "running";
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {task.meta.task_group && <Tag tone="outline">{task.meta.task_group}</Tag>}
      {isRunning ? <Status state={ACTIVITY[activity].state}>{ACTIVITY[activity].label}</Status> : (
        <Tag tone={taskStatusTone(task.meta.status)}>
          {readable(task.meta.status)}
        </Tag>
      )}
      {record && !isRunning && (
        <Tag tone={execStatusTone(record.status)}>
          {readable(record.status)}
        </Tag>
      )}
    </div>
  );
}

export function TaskSummary({ view }: { view: TaskView }) {
  const { meta } = view.task;
  const { owner, severity, autoWork, agentConfig, blockingDeps } = view;
  const hasBlockingDeps = blockingDeps.length > 0;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 ps-6 text-caption font-normal text-ink-soft">
      <span className="inline-flex items-center gap-1">
        Priority <strong className="font-medium text-ink">{readable(meta.priority)}</strong>
      </span>
      <span className="inline-flex items-center gap-1">
        Severity <strong className="font-medium text-ink">{readable(severity)}</strong>
      </span>
      {meta.order != null && (
        <span className="font-mono text-ink">#{meta.order}</span>
      )}
      <span>{owner ? owner.name : "No step works on it"}</span>
      {!autoWork && (
        <Tag>Manual only</Tag>
      )}
      {agentConfig.mode === "custom" && agentConfig.agent && (
        <Tag>{formatAgentSummary(agentConfig)}</Tag>
      )}
      {hasBlockingDeps && (
        <Tag tone="strong" title={`Waiting on: ${blockingDeps.join(", ")}`}>
          Blocked by {blockingDeps.length}
        </Tag>
      )}
      {!hasBlockingDeps && meta.depends_on.length > 0 && (
        <Tag>
          {meta.depends_on.length} dep{meta.depends_on.length === 1 ? "" : "s"} done
        </Tag>
      )}
    </div>
  );
}

/** Why the last attempt ended without a result, and what it left behind. */
export function TaskProblems({ record }: { record: TaskView["record"] }) {
  if (!record) return null;
  return <>
    {record.last_error && (
      <p className="break-all ps-6 text-compact font-normal text-fail">{record.last_error}</p>
    )}

    {record.status === "interrupted" && (
      <div className="ms-6 flex flex-col gap-1 rounded-card bg-ink/6 p-3 text-compact font-normal text-ink">
        <p>Worktree: {record.dirty_worktree ? "Uncommitted changes" : "No uncommitted changes recorded"}</p>
        {record.worktree_path && <p className="break-all font-mono">{record.worktree_path}</p>}
        <p>Existing commits: {record.existing_commits.join(", ") || "None recorded"}</p>
      </div>
    )}
  </>;
}
