import { useRef, useState } from "react";
import { Button } from "@/components/base/buttons/button";
import { Chip } from "@/components/base/badges/chip";
import { Input } from "@/components/base/input/input";
import { isIcmApiError } from "../api";
import { Choice, ErrorNotice } from "../fields";
import type { ActorProfile, ManagedTask, NodeExecution, WorkflowRun, WorkflowDef } from "../types";

export function latestExecutions(run: WorkflowRun) {
  const latest = new Map<string, NodeExecution>();
  for (const execution of run.executions) {
    if (execution.attempt > (latest.get(execution.node_id)?.attempt ?? -1)) latest.set(execution.node_id, execution);
  }
  return latest;
}

/** The step that works on a task. Follows `owning_node` in `engineer-icm`. */
export function taskOwner(workflow: WorkflowDef, task: ManagedTask) {
  if (task.meta.executor_node_id) return workflow.nodes.find(({ id }) => id === task.meta.executor_node_id);
  const origin = workflow.nodes.find(({ id }) => id === task.meta.origin_node_id);
  if (task.meta.task_group == null) return origin;
  const coding = workflow.nodes.filter((node) =>
    node.profile === "execution" && node.task_policy.managed_tasks?.task_group === task.meta.task_group,
  );
  if (!coding.length) return origin;
  return coding.length === 1 ? coding[0] : coding.find((node) => node === origin);
}

export function useRunAction(refresh: () => Promise<void>) {
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function perform(action: () => Promise<unknown>) {
    if (locked.current) return false;
    locked.current = true;
    setBusy(true);
    setError(null);
    let committed = false;
    try {
      await action();
      committed = true;
      await refresh();
    } catch (err) {
      setError(err);
    } finally {
      locked.current = false;
      setBusy(false);
    }
    return committed;
  }
  return { busy, error, perform, reload: () => perform(async () => {}) };
}

export function ActionError({ error, refresh, busy }: {
  error: unknown; refresh: () => void; busy?: boolean;
}) {
  if (!error) return null;
  const message = error instanceof Error ? error.message : String(error);
  if (!isIcmApiError(error) || !error.isConflict) return <ErrorNotice message={message} />;
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-status-yellow-background p-3 text-body-2-regular text-status-yellow-text">
      <p>Conflict (409) · {message}</p>
      <Button variant="secondary" size="xs" disabled={busy} onClick={refresh}>Refresh</Button>
    </div>
  );
}

const defaultActorKey = (workspaceId: string) => `engineer.icm.defaultActor.${workspaceId}`;

/** Keeps the actor for next time, unless a default was already chosen. */
export function rememberActor(workspaceId: string, actorId: string) {
  try {
    if (!localStorage.getItem(defaultActorKey(workspaceId))) {
      localStorage.setItem(defaultActorKey(workspaceId), actorId);
    }
  } catch {
    // Storage is unavailable: the actor is simply asked for again next time.
  }
}

/**
 * The role a decision is recorded under: the chosen one, else one that follows from who the
 * actor is. Empty when it would be a guess, or when the role may not approve this step.
 */
export function approverRole(chosen: string, profile: ActorProfile | undefined, approverRoles: string[]) {
  const allowed = (role: string) => !approverRoles.length || approverRoles.includes(role);
  if (chosen.trim()) return allowed(chosen.trim()) ? chosen.trim() : "";
  if (profile) return profile.roles.find(allowed) ?? "";
  return approverRoles.length === 1 ? approverRoles[0] : "";
}

export function useActor(workspaceId: string, suggestedId?: string | null, suggestedRole = "") {
  const [actorId, setActorId] = useState(() => {
    try {
      return suggestedId || localStorage.getItem(defaultActorKey(workspaceId)) || "";
    } catch {
      return suggestedId ?? "";
    }
  });
  const [role, setRole] = useState(suggestedRole);
  return {
    actorId,
    role,
    setActorId: (id: string) => { setActorId(id); setRole(""); },
    setRole,
  };
}

export function ActorFields({ actors, actor, showRole, disabled, roles = [] }: {
  actors: ActorProfile[];
  actor: ReturnType<typeof useActor>;
  showRole?: boolean;
  disabled?: boolean;
  roles?: string[];
}) {
  // A step that names its approver roles accepts no others, so only those are offered.
  const roleOptions = roles.length ? roles : actors.find(({ id }) => id === actor.actorId)?.roles ?? [];
  return (
    <div className="flex flex-col gap-2">
      <Chip variant="caption" color="yellow" className="self-start">AdvisoryLocal</Chip>
      {!!actors.length && <Choice label="Local actor" value={actor.actorId && actors.some(({ id }) => id === actor.actorId) ? actor.actorId : null}
        placeholder="Choose from the actor directory" options={actors.map(({ id, name }) => [id, name || id])}
        disabled={disabled} onChange={(id) => {
          actor.setActorId(id);
          const firstRole = actors.find((entry) => entry.id === id)?.roles.find((role) => !roles.length || roles.includes(role));
          if (firstRole) actor.setRole(firstRole);
        }} />}
      <Input label="Actor ID" value={actor.actorId} onChange={actor.setActorId} size="small" isDisabled={disabled} />
      {showRole && <>
        {!!roleOptions.length && <Choice label="Local role" value={roleOptions.includes(actor.role) ? actor.role : null}
          placeholder="Choose a role" options={roleOptions.map((role) => [role, role])} disabled={disabled} onChange={actor.setRole} />}
        {!roles.length && <Input label="Actor role" size="small" value={actor.role} onChange={actor.setRole} isDisabled={disabled} />}
      </>}
    </div>
  );
}
