import { useEffect, useMemo, useState } from "react";
import * as icmApi from "../../api";
import type {
  ActorProfile, ApprovalDecision, InternalTaskStatus, NodeContextResponse, NodeDef, NodeExecution, RunDetailDto,
} from "../../types";
import { approverRole, latestExecutions, rememberActor, useActor, useRunAction } from "../runActions";
import { revisionTargets } from "./routes";

export interface StepInput {
  workspaceId: string;
  run: RunDetailDto;
  node: NodeDef;
  execution: NodeExecution;
  actors: ActorProfile[];
  refresh: () => Promise<void>;
}

/** The role this step's own person has, unless the step names who may approve it. */
function suggestedRole({ governance, participant }: NodeDef): string {
  if (governance.approver_roles.length) return "";
  if (participant.kind === "human") return participant.role ?? "";
  return participant.kind === "human_agent" ? participant.human_role ?? "" : "";
}

/** One step of a run: what it was given, who is acting on it, and everything they can do to it. */
export function useStep({ workspaceId, run, node, execution, actors, refresh }: StepInput) {
  const action = useRunAction(refresh);
  const actor = useActor(workspaceId, {
    suggestedId: node.assignee,
    suggestedRole: suggestedRole(node),
    // Where no roles are named, nobody sees which one would be recorded.
    acceptsRole: (role) => node.governance.approver_roles.includes(role),
  });
  const [loaded, setLoaded] = useState<NodeContextResponse | null>(null);
  const [contextError, setContextError] = useState<unknown>(null);
  const [contextRequest, setContextRequest] = useState(0);
  const { attempt } = execution;
  const query = useMemo(() => ({ work_item_id: run.work_item_id, attempt }), [run.work_item_id, attempt]);

  useEffect(() => {
    let active = true;
    icmApi.getNodeContext(workspaceId, run.id, node.id, query).then(
      (context) => { if (active) { setLoaded(context); setContextError(null); } },
      (err: unknown) => { if (active) setContextError(err); },
    );
    return () => { active = false; };
  }, [workspaceId, run, node.id, query, contextRequest]);

  const targets = useMemo(() => revisionTargets(run, node), [run, node]);
  const context = loaded?.attempt === attempt ? loaded : null;
  const digest = execution.result?.candidate_digest || context?.candidate_digest || "";
  const isAwaitingApproval = execution.status === "awaiting_approval";
  const actorId = actor.actorId.trim();
  const approverRoles = node.governance.approver_roles;
  const actorRole = approverRole(actor.role, actors.find(({ id }) => id === actorId), approverRoles);
  const isApproverKnown = Boolean(actorId) && (Boolean(actorRole) || !approverRoles.length);
  const canDecide = Boolean(digest) && isApproverKnown;

  const at = { expected_attempt: attempt };
  const ref = [workspaceId, run.id, node.id] as const;

  async function decide(decision: ApprovalDecision, comment: string) {
    if (!canDecide) return false;
    const ok = await action.perform(() => icmApi.approveNode(...ref, {
      ...at,
      expected_candidate_digest: digest,
      actor_id: actorId,
      actor_role: actorRole,
      decision,
      comment: comment.trim(),
    }, query));
    if (ok) rememberActor(workspaceId, actorId, actorRole);
    return ok;
  }

  return {
    workspaceId,
    run,
    node,
    execution,
    actors,
    query,
    action,
    actor,
    actorId,
    actorRole,
    context,
    contextError,
    digest,
    revisionTargets: targets,
    isAwaitingApproval,
    isStartable: execution.status === "ready" || execution.status === "blocked",
    isApproverKnown,
    canDecide,
    /** Sending back a submission decides on it, so it takes someone who may decide. */
    canSendBack: Boolean(actorId) && (!isAwaitingApproval || canDecide),

    /** Loads the context again: agents write documents without the run itself changing. */
    reloadContext: () => setContextRequest((count) => count + 1),
    start: () => action.perform(() => icmApi.startNode(...ref, at, query)),
    retry: () => action.perform(() => icmApi.retryNode(...ref, at, query)),
    reopen: () => action.perform(() => icmApi.reopenNode(...ref, at, query)),
    /** Reopens a finished step and starts its new attempt, so that its text can be changed at once. */
    reopenForEditing: (onReopened: (attempt: number) => void) => action.perform(async () => {
      const reopened = await icmApi.reopenNode(...ref, at, query);
      const next = latestExecutions(reopened).get(node.id)?.attempt;
      if (next === undefined) return;
      onReopened(next);
      try {
        await icmApi.startNode(...ref, { expected_attempt: next }, { ...query, attempt: next });
      } catch {
        // The step is reopened either way. It then shows as ready, and its own Start says what is wrong.
      }
    }),
    /** `role` replaces the role derived from who the actor is, where only a chosen one may be recorded. */
    complete: (result: { outcome: string; data?: Record<string, unknown>; summary?: string; role?: string }) =>
      action.perform(() => icmApi.completeNode(...ref, {
        ...at,
        outcome: result.outcome,
        data: result.data ?? {},
        summary: result.summary ?? "",
        actor_id: actorId || null,
        actor_role: (result.role ?? actorRole) || null,
      }, query)),
    decide,
    sendBack: ({ targetId, reason, comment }: { targetId: string; reason: string; comment: string }) =>
      isAwaitingApproval
        ? decide({ decision: "revision_requested", target_node_id: targetId, reason: reason.trim() }, comment)
        : action.perform(() => icmApi.requestRevision(...ref, {
            ...at, target_node_id: targetId, reason: reason.trim(), actor_id: actorId,
          }, query)),
    reply: (content: string) => action.perform(() => icmApi.submitHumanInput(...ref, {
      ...at, actor_id: actorId, content: content.trim(),
    }, query)),
    updateTask: (taskId: string, status: InternalTaskStatus, waiver?: { waiver_reason: string; waived_by: string }) =>
      action.perform(() => icmApi.updateInternalTask(...ref, taskId, { ...at, status, ...waiver }, query)),
    saveArtifact: (path: string, content: string) => action.perform(() => icmApi.putArtifact(
      ...ref, path, content, attempt, { workItemId: run.work_item_id, actorKind: "human" },
    )),
    runAutomation: (onOutput: (preview: string) => void) => action.perform(async () => {
      const result = await icmApi.runNodeAutomation(...ref, {
        ...at, actor_id: actorId || null, actor_role: actor.role.trim() || null,
      }, query);
      onOutput(result.output_preview);
    }),
  };
}

export type Step = ReturnType<typeof useStep>;
