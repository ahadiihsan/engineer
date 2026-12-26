import { useRef, useState } from "react";
import { isIcmApiError } from "../api";
import { Choice, ErrorNotice } from "../fields";
import type { ActorProfile, ManagedTask, NodeExecution, WorkflowRun, WorkflowDef } from "../types";
import { Button } from "@/ds/Button";
import { TextField } from "@/ds/TextField";
import { cx } from "@/ds/cx";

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

/**
 * One action at a time on something that others change too. When it is refused because the page is out
 * of date, `catchUp` brings it up to date: leave out of it what a person has to read before trying again.
 */
export function useRunAction(refresh: () => Promise<void>, catchUp = refresh) {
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
      // What went wrong stays on the page, also when it cannot be brought up to date now.
      if (isIcmApiError(err) && err.isConflict && !committed) await catchUp().catch(() => {});
    } finally {
      locked.current = false;
      setBusy(false);
    }
    return committed;
  }
  return { busy, error, perform, reload: () => perform(async () => {}) };
}

/** For a dialog over a page with actions of its own: what goes wrong shows in the dialog, not behind it too. */
export function useDialogAction(page: Pick<ReturnType<typeof useRunAction>, "reload">) {
  return useRunAction(async () => { await page.reload(); });
}

export function ActionError({ error, refresh, busy }: {
  error: unknown; refresh: () => void; busy?: boolean;
}) {
  if (!error) return null;
  const message = error instanceof Error ? error.message : String(error);
  if (!isIcmApiError(error) || !error.isConflict) return <ErrorNotice message={message} />;
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-card bg-ink/6 p-3 text-compact font-normal text-ink">
      <p className="min-w-0 flex-1 basis-60">
        <span className="font-medium">This could not be done as things are now.</span>{" "}{message}
      </p>
      <Button variant="secondary" size="tiny" isDisabled={busy} onPress={refresh}>Refresh</Button>
    </div>
  );
}

const defaultActorKey = (workspaceId: string) => `engineer.icm.defaultActor.${workspaceId}`;
const defaultRoleKey = (workspaceId: string) => `engineer.icm.defaultActorRole.${workspaceId}`;

/** Keeps the person for next time, unless another default was already chosen, and the role they last had. */
export function rememberActor(workspaceId: string, actorId: string, role: string) {
  try {
    const known = localStorage.getItem(defaultActorKey(workspaceId));
    if (!known) localStorage.setItem(defaultActorKey(workspaceId), actorId);
    if (role && (known ?? actorId) === actorId) localStorage.setItem(defaultRoleKey(workspaceId), role);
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

function rememberedActor(workspaceId: string): { id: string; role: string } {
  try {
    return {
      id: localStorage.getItem(defaultActorKey(workspaceId)) ?? "",
      role: localStorage.getItem(defaultRoleKey(workspaceId)) ?? "",
    };
  } catch {
    return { id: "", role: "" };
  }
}

export function useActor(workspaceId: string, { suggestedId, suggestedRole = "", acceptsRole = () => true }: {
  suggestedId?: string | null;
  suggestedRole?: string;
  /** Whether the role this person had last fits here too. */
  acceptsRole?: (role: string) => boolean;
} = {}) {
  const [remembered] = useState(() => rememberedActor(workspaceId));
  const [actorId, setActorId] = useState(suggestedId || remembered.id);
  // The role goes with the person: someone else's step does not get the role of the last one.
  const isRemembered = actorId === remembered.id && acceptsRole(remembered.role);
  const [role, setRole] = useState(suggestedRole || (isRemembered ? remembered.role : ""));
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
  const profile = actors.find(({ id }) => id === actor.actorId.trim());
  // A step that names its approver roles accepts no others, so only those are offered.
  const roleOptions = roles.length ? roles : profile?.roles ?? [];
  // The role that follows from who it is shows before it is recorded.
  const role = roles.length ? approverRole(actor.role, profile, roles) : actor.role;
  return (
    <div className="flex flex-col gap-2">
      {!!actors.length && <Choice label="Person" value={actor.actorId && actors.some(({ id }) => id === actor.actorId) ? actor.actorId : null}
        placeholder="Choose from the directory" options={actors.map(({ id, name }) => [id, name || id])}
        disabled={disabled} onChange={(id) => {
          actor.setActorId(id);
          const firstRole = actors.find((entry) => entry.id === id)?.roles.find((role) => !roles.length || roles.includes(role));
          if (firstRole) actor.setRole(firstRole);
        }} />}
      <div className={cx("grid gap-2", showRole && "sm:grid-cols-2")}>
        <TextField label="Your name" value={actor.actorId} onChange={actor.setActorId} size="small" isDisabled={disabled} />
        {showRole && !!roleOptions.length && (
          <Choice
            label="Your role"
            value={roleOptions.includes(role) ? role : null}
            placeholder="Choose a role"
            options={roleOptions.map((role) => [role, role])}
            disabled={disabled}
            onChange={actor.setRole}
          />
        )}
        {showRole && !roles.length && (
          <TextField
            label={roleOptions.length ? "Another role" : "Your role"}
            size="small"
            value={actor.role}
            onChange={actor.setRole}
            isDisabled={disabled}
          />
        )}
      </div>
      <p className="text-caption font-normal text-ink-soft">Kept with this decision. ecplane does not check who you are.</p>
    </div>
  );
}
