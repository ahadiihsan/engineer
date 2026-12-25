import { useEffect, useMemo, useState } from "react";
import {
  RiArrowDownSLine,
  RiArrowGoBackLine,
  RiCheckLine,
  RiCheckboxBlankLine,
  RiCheckboxFill,
  RiCloseLine,
  RiCodeSSlashLine,
  RiEditLine,
  RiEyeLine,
  RiFileTextLine,
  RiInformationLine,
  RiLockLine,
  RiPlayLine,
  RiRefreshLine,
} from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { ButtonGroup, ButtonGroupItem } from "@/components/base/buttons/button-group";
import { Chip } from "@/components/base/badges/chip";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { Spinner } from "@/components/base/spinner/spinner";
import { Textarea } from "@/components/base/textarea/textarea";
import { useThemeMode } from "@/components/application/theme/theme-toggle";
import { MarkdownEditor } from "../../components/MarkdownEditor";
import { RichMarkdown } from "../../components/RichMarkdown";
import { cx } from "@/utils/cx";
import * as icmApi from "../api";
import { Choice, ErrorNotice, readable } from "../fields";
import type {
  ActorProfile,
  IntegrateMode,
  InternalTaskStatus,
  NodeContextResponse,
  NodeDef,
  NodeExecution,
  RunDetailDto,
  TrunkState,
} from "../types";
import { DeliveryModal } from "./ManagedTaskPanel";
import { NodeDetailDrawer } from "./NodeDetailDrawer";
import { NodeStatus } from "./RunGraphCanvas";
import { TrunkCheckChip } from "./TrunkCheckChip";
import {
  ActionError, ActorFields, approverRole, latestExecutions, rememberActor, useActor, useRunAction,
} from "./runActions";
import { useArtifactBodies } from "./useArtifactBodies";

export function findDownstreamActiveNode(
  run: RunDetailDto,
  nodeId: string,
  executions: Map<string, NodeExecution>,
): NodeDef | null {
  const visited = new Set<string>();
  const queue: string[] = [];
  const depth = new Map<string, number>();
  for (const edge of run.workflow.edges) {
    if (edge.kind === "forward" && edge.from === nodeId) {
      queue.push(edge.to);
      depth.set(edge.to, 1);
    }
  }
  const active: Array<{ node: NodeDef; d: number; priority: number }> = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const d = depth.get(id) ?? 1;
    const target = run.workflow.nodes.find((n) => n.id === id);
    const st = executions.get(id)?.status;
    if (target && !["decision", "split", "join", "start", "end"].includes(target.kind.type)) {
      if (st === "running" || st === "waiting_human" || st === "awaiting_approval" || st === "blocked") {
        active.push({ node: target, d, priority: 3 });
      } else if (st === "failed") {
        active.push({ node: target, d, priority: 2 });
      } else if (st === "completed") {
        active.push({ node: target, d, priority: 1 });
      }
    }
    for (const edge of run.workflow.edges) {
      if (edge.kind === "forward" && edge.from === id && !visited.has(edge.to)) {
        queue.push(edge.to);
        depth.set(edge.to, d + 1);
      }
    }
  }
  if (active.length === 0) return null;
  active.sort((a, b) => (b.priority - a.priority) || (b.d - a.d));
  return active[0].node;
}

function getRevisionTargets(run: RunDetailDto, node: NodeDef): NodeDef[] {
  const targets = new Set(
    run.workflow.edges
      .filter((edge) => edge.kind === "revision" && edge.from === node.id)
      .map((edge) => edge.to),
  );
  if (node.governance.allow_unlisted_ancestor_revision) {
    const visited = new Set([node.id]);
    const queue = [node.id];
    for (let i = 0; i < queue.length; i++) {
      for (const edge of run.workflow.edges) {
        if (edge.kind !== "forward" || edge.to !== queue[i] || visited.has(edge.from)) continue;
        targets.add(edge.from);
        visited.add(edge.from);
        queue.push(edge.from);
      }
    }
  }
  return run.workflow.nodes.filter(({ id }) => targets.has(id));
}

function getDecisionOutcomeOptions(run: RunDetailDto, node: NodeDef): string[] {
  const outcomes = new Set<string>();
  const direct = run.workflow.edges.filter((e) => e.kind === "forward" && e.from === node.id);
  const visited = new Set<string>();
  const queue = direct.map((e) => e.to);
  while (queue.length > 0) {
    const nextId = queue.shift()!;
    if (visited.has(nextId)) continue;
    visited.add(nextId);
    const nextNode = run.workflow.nodes.find((n) => n.id === nextId);
    if (!nextNode || nextNode.kind.type !== "decision") continue;
    for (const edge of run.workflow.edges) {
      if (edge.kind !== "forward" || edge.from !== nextNode.id) continue;
      const cond = edge.condition;
      if (cond?.type === "compare" && cond.field === "result.outcome" && typeof cond.value === "string") {
        outcomes.add(cond.value);
      } else if (cond?.type === "all" || cond?.type === "any") {
        for (const sub of cond.conditions) {
          if (sub.type === "compare" && sub.field === "result.outcome" && typeof sub.value === "string") {
            outcomes.add(sub.value);
          }
        }
      } else if (edge.is_default && edge.label?.trim()) {
        outcomes.add(edge.label.trim());
      }
    }
  }
  return [...outcomes];
}

export function StageWorkView({
  workspaceId,
  run,
  node,
  execution,
  actors,
  refresh,
  onOpenAgent,
  onRequestRewindPrompt,
}: {
  workspaceId: string;
  run: RunDetailDto;
  node: NodeDef;
  execution: NodeExecution;
  actors: ActorProfile[];
  refresh: () => Promise<void>;
  onOpenAgent?: () => void;
  onRequestRewindPrompt?: (
    activeDownstream: NodeDef,
    targetNode: NodeDef,
    customPrompt?: { label: string; text: string },
  ) => void;
}) {
  const theme = useThemeMode();
  const action = useRunAction(refresh);
  const actor = useActor(
    workspaceId,
    node.assignee,
    node.governance.approver_roles.length
      ? ""
      : node.participant.kind === "human" ? node.participant.role ?? "" : node.participant.kind === "human_agent" ? node.participant.human_role ?? "" : "",
  );

  const [context, setContext] = useState<NodeContextResponse | null>(null);
  const [contextError, setContextError] = useState<unknown>(null);
  const [artifactModes, setArtifactModes] = useState<Record<string, "preview" | "raw">>({});
  const [toggledPaths, setToggledPaths] = useState<Record<string, { open: boolean; version: string }>>({});
  const [editingPath, setEditingPath] = useState<string | null>(null);
  const [artifactDraft, setArtifactDraft] = useState("");

  const [comment, setComment] = useState("");
  const [reply, setReply] = useState("");
  const [selectedOutcome, setSelectedOutcome] = useState<string | null>(null);
  const [reviseOpen, setReviseOpen] = useState(false);
  const [reviseTargetId, setReviseTargetId] = useState<string | null>(null);
  const [reviseReason, setReviseReason] = useState("");
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [deliverySelection, setDeliverySelection] = useState<{ trunk: TrunkState; mode: IntegrateMode } | null>(null);
  const trunks = Object.values(run.execution_state.trunks);
  const isDeliveryStage = node.id === "delivery" || node.board_group?.trim().toLowerCase() === "delivery";

  const query = useMemo(
    () => ({ work_item_id: run.work_item_id, attempt: execution.attempt }),
    [run.work_item_id, execution.attempt],
  );

  useEffect(() => {
    let active = true;
    icmApi.getNodeContext(workspaceId, run.id, node.id, query).then(
      (res) => { if (active) { setContext(res); setContextError(null); } },
      (err: unknown) => { if (active) setContextError(err); },
    );
    return () => { active = false; };
  }, [workspaceId, run, node.id, query]);

  const current = context?.attempt === execution.attempt ? context : null;
  const digest = execution.result?.candidate_digest ?? current?.candidate_digest ?? "";
  const artifactList = useMemo(() => {
    const names = new Set<string>(current?.artifacts ?? []);
    for (const out of node.outputs) names.add(out.path);
    return [...names];
  }, [current?.artifacts, node.outputs]);

  const existingArtifacts = current?.artifacts ?? [];
  const defaultExpandedPath = existingArtifacts[0] ?? artifactList[0] ?? null;
  // Every submitted document starts open, and a new submission opens them all again, so none
  // can be approved without having been shown.
  const isPathExpanded = (path: string) => {
    const toggled = toggledPaths[path];
    if (toggled?.version === digest) return toggled.open;
    return path === editingPath || path === defaultExpandedPath || execution.status === "awaiting_approval";
  };
  const getPathMode = (path: string) => artifactModes[path] ?? "preview";
  const toggleExpanded = (path: string) => {
    const open = !isPathExpanded(path);
    setToggledPaths((prev) => ({ ...prev, [path]: { open, version: digest } }));
  };

  const loadedPaths = existingArtifacts.filter(
    (path) => execution.status === "awaiting_approval" || isPathExpanded(path),
  );
  const { bodies: artifactBodies, setText: setArtifactText } = useArtifactBodies({
    workspaceId, run, nodeId: node.id, query, paths: loadedPaths, version: digest,
  });

  const revisionTargets = useMemo(() => getRevisionTargets(run, node), [run, node]);
  const outcomeOptions = useMemo(() => getDecisionOutcomeOptions(run, node), [run, node]);
  const isWaitingApproval = execution.status === "awaiting_approval";
  const isWaitingHuman = execution.status === "waiting_human";
  const isReady = execution.status === "ready" || execution.status === "blocked";
  const isRunning = execution.status === "running";
  const isCompleted = execution.status === "completed";
  const isFailed = execution.status === "failed";
  const isSkipped = execution.status === "skipped";
  const isHumanOnly = node.participant.kind === "human";
  const isAgentOnly = node.participant.kind === "agent";
  const isShielded = isWaitingApproval || isCompleted || isFailed || execution.status === "cancelled" || execution.status === "superseded";
  const actorId = actor.actorId.trim();
  const approverRoles = node.governance.approver_roles;
  const actorRole = approverRole(actor.role, actors.find(({ id }) => id === actorId), approverRoles);
  const approverKnown = Boolean(actorId) && (Boolean(actorRole) || !approverRoles.length);
  const [askActor, setAskActor] = useState(!actorId);
  // An approval covers one exact version, so that version has to be the one on screen.
  const submittedBodies = existingArtifacts.map((path) => artifactBodies[path]);
  const reviewFailed = submittedBodies.some((body) => body && "error" in body);
  const submissionChanged = isWaitingApproval && Boolean(current?.submission_changed);
  const reviewReady = Boolean(digest)
    && !submissionChanged
    && current?.candidate_digest === digest
    && editingPath === null
    && submittedBodies.every((body) => body && "text" in body && body.version === digest);
  // Participant write rules:
  // - agent: written by agent only (human intervenes via session / review)
  // - human_agent: collaborative (both agent and human may edit)
  // - human: written by human only (agent is Q&A read-only)
  const canEditDirect = !isAgentOnly && !isShielded && (isRunning || isWaitingHuman);
  const canToggleChecklist = !isShielded && (isRunning || isWaitingHuman);
  const latestMap = useMemo(() => latestExecutions(run), [run]);
  const downstreamActiveNode = useMemo(
    () => (isCompleted ? findDownstreamActiveNode(run, node.id, latestMap) : null),
    [isCompleted, run, node.id, latestMap],
  );
  // Completed stages allow Edit to trigger reopen (if not passed) or parity check (if already passed).
  const canReopenToEdit = !isAgentOnly && isCompleted && !downstreamActiveNode;
  const canProposeEditForParity = !isAgentOnly && isCompleted && Boolean(downstreamActiveNode) && Boolean(onRequestRewindPrompt);
  const canEdit = canEditDirect || canReopenToEdit || canProposeEditForParity;
  const participantLabel = isAgentOnly
    ? "Written by agent"
    : isHumanOnly
      ? "Written by human · Agent Q&A only"
      : node.participant.kind === "human_agent"
        ? "Collaborative (human & agent)"
        : null;

  async function saveArtifact(path: string, previousBody: string) {
    if (canProposeEditForParity && downstreamActiveNode && onRequestRewindPrompt) {
      if (artifactDraft === previousBody) {
        setEditingPath(null);
        return;
      }
      setEditingPath(null);
      onRequestRewindPrompt(downstreamActiveNode, node, {
        label: `Check parity in ${downstreamActiveNode.name} for proposed edit to ${path}`,
        text: [
          `A human proposed an edit to the completed artifact \`${path}\` on **${node.name}** (\`${node.id}\`), which has already passed to **${downstreamActiveNode.name}**.`,
          ``,
          `Please check **parity** against the current work in **${downstreamActiveNode.name}** and tell us:`,
          `1. Does this edit require a **rewind** back to \`${node.id}\` (call \`icm_request_revision\` or ask to confirm), or`,
          `2. Is it a minor / non-breaking change that keeps parity without rewinding?`,
          ``,
          `### Previous (\`${path}\`, locked)`,
          "```markdown",
          previousBody.trim() || "(empty)",
          "```",
          ``,
          `### Proposed edit`,
          "```markdown",
          artifactDraft.trim() || "(empty)",
          "```",
        ].join("\n"),
      });
      return;
    }

    const ok = await action.perform(() => icmApi.putArtifact(
      workspaceId,
      run.id,
      node.id,
      path,
      artifactDraft,
      execution.attempt,
      { workItemId: run.work_item_id, actorKind: "human" },
    ));
    if (ok) {
      setArtifactText(path, artifactDraft);
      setEditingPath(null);
    }
  }

  async function startEditing(path: string, body: string) {
    if (canReopenToEdit) {
      const ok = await action.perform(() => icmApi.reopenNode(
        workspaceId,
        run.id,
        node.id,
        { expected_attempt: execution.attempt },
        query,
      ));
      if (!ok) return;
      setArtifactModes((prev) => ({ ...prev, [path]: "raw" }));
      setArtifactDraft(body);
      setEditingPath(path);
      return;
    }
    setArtifactModes((prev) => ({ ...prev, [path]: "raw" }));
    setArtifactDraft(body);
    setEditingPath(path);
  }

  async function toggleInternalTask(taskId: string, currentStatus: InternalTaskStatus) {
    const nextStatus: InternalTaskStatus = currentStatus === "done" ? "pending" : "done";
    await action.perform(() => icmApi.updateInternalTask(
      workspaceId,
      run.id,
      node.id,
      taskId,
      { expected_attempt: execution.attempt, status: nextStatus },
      query,
    ));
  }

  async function decide(decision: "approved" | "rejected") {
    if (!digest || !approverKnown || (decision === "approved" && !reviewReady)) return;
    const ok = await action.perform(() => icmApi.approveNode(
      workspaceId,
      run.id,
      node.id,
      {
        expected_attempt: execution.attempt,
        expected_candidate_digest: digest,
        actor_id: actorId,
        actor_role: actorRole,
        decision: { decision },
        comment: comment.trim(),
      },
      query,
    ));
    if (!ok) return;
    rememberActor(workspaceId, actorId);
    setComment("");
  }

  async function submitAgain() {
    await action.perform(() => icmApi.completeNode(
      workspaceId,
      run.id,
      node.id,
      {
        expected_attempt: execution.attempt,
        outcome: execution.result?.outcome ?? "done",
        data: execution.result?.data ?? {},
        summary: execution.result?.summary ?? "",
        actor_id: actorId || null,
        actor_role: actorRole || null,
      },
      query,
    ));
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background-primary-default">
      {/* Pinned stage state header */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-separator-border bg-background-primary-default px-4 sm:px-5">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="truncate text-body-semibold text-text-primary">{node.name}</h3>
          <NodeStatus execution={execution} />
          {participantLabel && (
            <span className="hidden truncate text-caption-2-regular text-text-tertiary sm:inline">
              {participantLabel}
            </span>
          )}
        </div>
      </div>

      {/* Main calm document canvas */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
        <div className="flex w-full flex-col gap-5">
          <ActionError error={action.error ?? contextError} busy={action.busy} refresh={() => void action.reload()} />

          {execution.blocked_reason && (
            <div className="rounded-xl bg-notification-error-background px-4 py-3 text-body-2-regular text-notification-error-foreground">
              {execution.blocked_reason}
            </div>
          )}

          {isSkipped && (
            <div className="rounded-xl border border-dashed border-separator-border-strong bg-background-secondary-default/60 px-5 py-8 text-center">
              <p className="text-body-medium text-text-primary">This step was skipped</p>
              <p className="mt-1 text-body-2-regular text-text-secondary">
                The workflow took another path for this work item.
              </p>
            </div>
          )}

          {isShielded && !isSkipped && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-separator-border bg-background-secondary-default/70 px-4 py-3 text-body-2-regular text-text-secondary">
              <div className="flex min-w-0 flex-1 items-start gap-2">
                <RiLockLine aria-hidden className="mt-0.5 size-4 shrink-0 text-foreground-icon-secondary" />
                <p className="min-w-0">
                  {isWaitingApproval
                    ? "Artifact is shielded while awaiting approval. Send back or reject to make changes."
                    : isFailed
                      ? "Artifact is shielded because this attempt failed. Retry to start a new editable attempt."
                      : isCompleted && downstreamActiveNode
                        ? `Passed by ${downstreamActiveNode.name}. To change ${node.name}, ask ${downstreamActiveNode.name}'s session to propose a rewind.`
                        : "Artifact is shielded because this step is completed. Reopen to make changes."}
                </p>
              </div>
              {isFailed && (
                <Button
                  size="small"
                  variant="secondary"
                  leadingIcon={RiRefreshLine}
                  disabled={action.busy}
                  onClick={() => void action.perform(() => icmApi.retryNode(
                    workspaceId,
                    run.id,
                    node.id,
                    { expected_attempt: execution.attempt },
                    query,
                  ))}
                >
                  Retry step
                </Button>
              )}
              {isCompleted && !downstreamActiveNode && (
                <Button
                  size="small"
                  variant="secondary"
                  leadingIcon={RiRefreshLine}
                  disabled={action.busy}
                  onClick={() => void action.perform(() => icmApi.reopenNode(
                    workspaceId,
                    run.id,
                    node.id,
                    { expected_attempt: execution.attempt },
                    query,
                  ))}
                >
                  Reopen step
                </Button>
              )}
              {isCompleted && downstreamActiveNode && onRequestRewindPrompt && (
                <Button
                  size="small"
                  variant="secondary"
                  leadingIcon={RiArrowGoBackLine}
                  onClick={() => onRequestRewindPrompt(downstreamActiveNode, node)}
                >
                  Ask {downstreamActiveNode.name} to rewind
                </Button>
              )}
            </div>
          )}

          {/* Collapsible Unified Artifact Cards */}
          {!isSkipped && (
            artifactList.length > 0 ? (
              <div className="flex flex-col gap-3">
                {artifactList.map((path) => {
                  const exists = existingArtifacts.includes(path);
                  const expanded = isPathExpanded(path);
                  const mode = getPathMode(path);
                  const loaded = artifactBodies[path];
                  const body = loaded && "text" in loaded ? loaded.text : "";
                  const loadError = loaded && "error" in loaded ? loaded.error : "";
                  const loading = exists && !loaded;
                  const isEditing = editingPath === path;

                  return (
                    <section
                      key={path}
                      className="flex flex-col overflow-hidden rounded-xl border border-separator-border bg-background-primary-default"
                    >
                      <div
                        className={cx(
                          "flex flex-wrap items-center justify-between gap-2 bg-background-secondary-default/40 px-3 py-2",
                          expanded && "border-b border-separator-border",
                        )}
                      >
                        <button
                          type="button"
                          aria-expanded={expanded}
                          onClick={() => toggleExpanded(path)}
                          className="group/art flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md py-0.5 text-start outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                        >
                          <RiArrowDownSLine
                            aria-hidden
                            className={cx(
                              "size-4 shrink-0 text-foreground-icon-tertiary transition-[transform,color] duration-150 group-hover/art:text-text-primary",
                              !expanded && "-rotate-90",
                            )}
                          />
                          <RiFileTextLine aria-hidden className="size-3.5 shrink-0 text-foreground-icon-secondary" />
                          <span className="truncate text-caption-1-semibold text-text-primary">{path}</span>
                          {!exists && (
                            <span className="shrink-0 text-caption-2-regular text-text-tertiary">(empty)</span>
                          )}
                        </button>

                        {expanded && (
                          <div className="flex shrink-0 items-center gap-2">
                            <ButtonGroup size="small">
                              <ButtonGroupItem
                                size="small"
                                iconOnly
                                selected={mode === "preview"}
                                leadingIcon={RiEyeLine}
                                aria-label={`Preview ${path}`}
                                title="Preview"
                                onClick={() => {
                                  setArtifactModes((prev) => ({ ...prev, [path]: "preview" }));
                                  if (isEditing) setEditingPath(null);
                                }}
                              />
                              <ButtonGroupItem
                                size="small"
                                iconOnly
                                selected={mode === "raw"}
                                leadingIcon={RiCodeSSlashLine}
                                aria-label={`Raw Markdown ${path}`}
                                title="Raw Markdown"
                                onClick={() => {
                                  setArtifactModes((prev) => ({ ...prev, [path]: "raw" }));
                                }}
                              />
                            </ButtonGroup>

                            {canEdit && (
                              <div className="flex shrink-0 items-center gap-1.5">
                                {isEditing ? (
                                  <>
                                    <Button
                                      size="small"
                                      variant="secondary"
                                      disabled={action.busy}
                                      onClick={() => {
                                        setArtifactDraft(body);
                                        setEditingPath(null);
                                      }}
                                    >
                                      Cancel
                                    </Button>
                                    <Button
                                      size="small"
                                      disabled={action.busy}
                                      onClick={() => void saveArtifact(path, body)}
                                    >
                                      {canProposeEditForParity ? "Check parity" : "Save"}
                                    </Button>
                                  </>
                                ) : (
                                  <Button
                                    size="small"
                                    variant="secondary"
                                    leadingIcon={RiEditLine}
                                    disabled={action.busy || loading || Boolean(loadError)}
                                    onClick={() => void startEditing(path, body)}
                                  >
                                    {canReopenToEdit
                                      ? "Reopen & edit"
                                      : canProposeEditForParity
                                        ? "Edit (parity check)"
                                        : exists
                                          ? "Edit"
                                          : "Write"}
                                  </Button>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </div>

                      {expanded && (
                        isEditing ? (
                          <div className="bg-background-primary-default">
                            <MarkdownEditor
                              value={artifactDraft}
                              onChange={setArtifactDraft}
                              theme={theme}
                              placeholder={`Write ${path} in Markdown…`}
                            />
                          </div>
                        ) : loading ? (
                          <div className="grid place-items-center py-10">
                            <Spinner size="sm" aria-label={`Loading ${path}`} />
                          </div>
                        ) : loadError ? (
                          <div className="flex flex-col items-start gap-3 p-5">
                            <ErrorNotice message={`Could not load ${path}: ${loadError}`} />
                            <Button
                              size="small"
                              variant="secondary"
                              leadingIcon={RiRefreshLine}
                              disabled={action.busy}
                              onClick={() => void action.reload()}
                            >
                              Try again
                            </Button>
                          </div>
                        ) : exists && body.trim() ? (
                          mode === "raw" ? (
                            <pre className="overflow-x-auto whitespace-pre-wrap bg-background-secondary-default/25 p-5 font-mono text-body-2-regular text-text-primary">
                              {body}
                            </pre>
                          ) : (
                            <article className="p-5 sm:p-6">
                              <RichMarkdown content={body} theme={theme} />
                            </article>
                          )
                        ) : (
                          <div className="flex flex-col items-center gap-3 px-6 py-8 text-center">
                            <RiFileTextLine aria-hidden className="size-5 text-foreground-icon-tertiary" />
                            <div className="flex flex-col gap-1">
                              <p className="text-body-2-medium text-text-primary">
                                {isReady ? "Ready to start" : "No deliverable yet"}
                              </p>
                              <p className="max-w-sm text-caption-1-regular text-text-secondary">
                                {node.description || (isReady
                                  ? "Start this step to begin drafting or open the session."
                                  : "Draft content directly or open the session to generate it.")}
                              </p>
                            </div>
                            <div className="flex flex-wrap justify-center gap-2">
                              {isReady && (
                                <Button
                                  size="small"
                                  leadingIcon={RiPlayLine}
                                  disabled={action.busy}
                                  onClick={() => void action.perform(() => icmApi.startNode(
                                    workspaceId,
                                    run.id,
                                    node.id,
                                    { expected_attempt: execution.attempt },
                                    query,
                                  ))}
                                >
                                  Start step
                                </Button>
                              )}
                              {isRunning && onOpenAgent && (
                                <Button size="small" variant="secondary" onClick={onOpenAgent}>
                                  {isHumanOnly ? "Ask agent (Q&A)" : "Open session"}
                                </Button>
                              )}
                            </div>
                          </div>
                        )
                      )}
                    </section>
                  );
                })}
              </div>
            ) : (
              <section className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-separator-border-strong bg-background-secondary-default/40 px-6 py-10 text-center">
                <RiFileTextLine aria-hidden className="size-6 text-foreground-icon-tertiary" />
                <div className="flex flex-col gap-1">
                  <p className="text-body-medium text-text-primary">
                    {isReady ? "Ready to start" : "No deliverables declared"}
                  </p>
                  <p className="max-w-sm text-body-2-regular text-text-secondary">
                    {node.description || (isReady
                      ? "Start this step to begin or open the session."
                      : "This step has no declared output artifacts.")}
                  </p>
                </div>
                <div className="flex flex-wrap justify-center gap-2">
                  {isReady && (
                    <Button
                      size="small"
                      leadingIcon={RiPlayLine}
                      disabled={action.busy}
                      onClick={() => void action.perform(() => icmApi.startNode(
                        workspaceId,
                        run.id,
                        node.id,
                        { expected_attempt: execution.attempt },
                        query,
                      ))}
                    >
                      Start step
                    </Button>
                  )}
                  {isRunning && onOpenAgent && (
                    <Button size="small" variant="secondary" onClick={onOpenAgent}>
                      {isHumanOnly ? "Ask agent (Q&A)" : "Open session"}
                    </Button>
                  )}
                </div>
              </section>
            )
          )}

          {/* Internal checklist (only when node defines any) */}
          {!isSkipped && execution.internal_tasks.length > 0 && (
            <section className="flex flex-col gap-2">
              <h3 className="text-body-2-semibold text-text-primary">Checklist</h3>
              <ul className="flex flex-col divide-y divide-separator-border rounded-xl border border-separator-border bg-background-primary-default">
                {execution.internal_tasks.map((task) => {
                  const done = task.status === "done";
                  return (
                    <li key={task.id}>
                      <button
                        type="button"
                        disabled={!canToggleChecklist || action.busy}
                        onClick={() => void toggleInternalTask(task.id, task.status)}
                        className="flex w-full cursor-pointer items-center gap-2.5 px-3.5 py-2.5 text-start text-body-2-regular transition-colors hover:bg-background-secondary-default/60 disabled:cursor-default"
                      >
                        {done ? (
                          <RiCheckboxFill aria-hidden className="size-4 shrink-0 text-notification-success-foreground" />
                        ) : (
                          <RiCheckboxBlankLine aria-hidden className="size-4 shrink-0 text-foreground-icon-tertiary" />
                        )}
                        <span className={cx("flex-1", done ? "text-text-tertiary line-through" : "text-text-primary")}>
                          {task.title}
                        </span>
                        {task.status === "skipped" && (
                          <Chip variant="caption" color="neutral">Skipped</Chip>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {/* Human input / Q&A (only when waiting_human or decisions exist) */}
          {!isSkipped && (isWaitingHuman || (current?.decisions?.trim() ?? "").length > 0) && (
            <section className="flex flex-col gap-3 rounded-xl border border-separator-border bg-background-secondary-default/50 p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-body-2-semibold text-text-primary">
                  {isWaitingHuman ? "Input requested" : "Notes & decisions"}
                </h3>
                {isWaitingHuman && <Chip variant="caption" color="yellow">Needs input</Chip>}
              </div>
              {current?.decisions?.trim() && (
                <div className="rounded-lg border border-separator-border bg-background-primary-default p-3.5 text-body-2-regular">
                  <RichMarkdown content={current.decisions} theme={theme} />
                </div>
              )}
              {isWaitingHuman && (
                <div className="flex flex-col gap-2">
                  <Textarea
                    label=""
                    placeholder="Write your reply…"
                    size="small"
                    rows={3}
                    value={reply}
                    onChange={setReply}
                    isDisabled={action.busy}
                  />
                  {askActor && <ActorFields actors={actors} actor={actor} disabled={action.busy} />}
                  <div className="flex justify-end">
                    <Button
                      size="small"
                      disabled={action.busy || !reply.trim() || !actorId}
                      onClick={async () => {
                        const ok = await action.perform(() => icmApi.submitHumanInput(
                          workspaceId,
                          run.id,
                          node.id,
                          { expected_attempt: execution.attempt, actor_id: actorId, content: reply.trim() },
                          query,
                        ));
                        if (ok) setReply("");
                      }}
                    >
                      Send reply
                    </Button>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Trunk integration section on Delivery stage */}
          {!isSkipped && isDeliveryStage && trunks.length > 0 && (
            <section className="flex flex-col gap-2.5">
              <h3 className="text-body-2-semibold text-text-primary">Trunk integration</h3>
              <div className="flex flex-col gap-2">
                {trunks.map((trunk) => (
                  <div
                    key={trunk.repo}
                    className="flex flex-col gap-2.5 rounded-xl border border-separator-border bg-background-secondary-default/40 p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="text-body-2-semibold text-text-primary">{trunk.repo}</span>
                        <span className="truncate font-mono text-caption-1-regular text-text-secondary">
                          {trunk.trunk_branch} → {trunk.base_branch}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Chip variant="caption" color={trunk.integrated ? "lime" : "neutral"}>
                          {trunk.integrated ? "Integrated" : "Pending integration"}
                        </Chip>
                        {!trunk.integrated && <TrunkCheckChip check={run.trunk_checks[trunk.repo]} />}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-caption-1-regular text-text-secondary">
                      <span>
                        Merged tasks: {trunk.merged_tasks.length > 0 ? trunk.merged_tasks.join(", ") : "None"}
                        {trunk.handoff_pr_url ? ` · PR: ${trunk.handoff_pr_url}` : ""}
                      </span>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="small"
                          variant="secondary"
                          disabled={action.busy || trunk.integrated}
                          onClick={() => setDeliverySelection({ trunk, mode: "merge" })}
                        >
                          Integrate (Merge)
                        </Button>
                        <Button
                          size="small"
                          variant="secondary"
                          disabled={action.busy}
                          onClick={() => setDeliverySelection({ trunk, mode: "pr_export" })}
                        >
                          Record PR Handoff
                        </Button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Approval history (only when past approvals exist) */}
          {execution.approvals.length > 0 && (
            <section className="flex flex-col gap-2">
              <h3 className="text-body-2-semibold text-text-primary">Review history</h3>
              <ul className="flex flex-col gap-1.5">
                {execution.approvals.map((item, idx) => (
                  <li key={idx} className="flex flex-wrap items-center gap-2 rounded-lg border border-separator-border bg-background-secondary-default/40 px-3 py-2 text-caption-1-regular">
                    <Chip variant="caption" color={item.decision.decision === "approved" ? "lime" : "rose"}>
                      {readable(item.decision.decision)}
                    </Chip>
                    <span className="font-medium text-text-primary">{item.actor_id}</span>
                    {item.comment && <span className="text-text-secondary">— {item.comment}</span>}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>

      {/* Dedicated Review & Approval footer when awaiting approval; compact bar otherwise */}
      {!isSkipped && (
        isWaitingApproval ? (
          <footer className="flex shrink-0 flex-col gap-3 border-t border-separator-border bg-background-primary-default px-5 py-3.5">
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center gap-2">
                <h3 className="text-body-2-semibold text-text-primary">Review &amp; Approval</h3>
                <Chip variant="caption" color="yellow">Action required</Chip>
              </div>
              <p className="text-caption-1-regular text-text-secondary">
                {submissionChanged
                  ? "A deliverable changed after it was submitted. Submit it again to review the new version."
                  : editingPath !== null
                  ? "Switch the open editor to Preview to see the submitted version."
                  : reviewFailed
                  ? "A deliverable could not be loaded, so it cannot be approved yet."
                  : digest && !reviewReady
                    ? "Loading the submitted version…"
                    : "Review the deliverable above and approve to advance the workflow."}
                {approverKnown && !askActor && (
                  <>
                    {` Recorded as ${actorId}${actorRole ? ` (${actorRole})` : ""}. `}
                    <button type="button" className="cursor-pointer underline" onClick={() => setAskActor(true)}>Change</button>
                  </>
                )}
              </p>
            </div>
            {(askActor || !approverKnown) && (
              <ActorFields actors={actors} actor={actor} showRole roles={approverRoles} disabled={action.busy} />
            )}
            <textarea
              rows={2}
              placeholder="Add optional review comment or reason…"
              aria-label="Approval comment"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              disabled={action.busy}
              className="w-full resize-none rounded-lg border border-border-button-default bg-background-primary-default px-3 py-2 text-body-2-regular text-text-primary placeholder:text-text-tertiary outline-none focus:border-border-button-active focus:ring-2 focus:ring-border-focus-ring"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setDetailsOpen(true)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-caption-1-medium text-text-tertiary transition-colors hover:bg-background-secondary-default hover:text-text-secondary"
              >
                <RiInformationLine aria-hidden className="size-3.5" />
                <span>Technical details</span>
              </button>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button
                  size="small"
                  variant="secondary"
                  leadingIcon={RiCloseLine}
                  disabled={action.busy || !digest || !approverKnown}
                  onClick={() => void decide("rejected")}
                >
                  Reject
                </Button>
                {revisionTargets.length > 0 && (
                  <Button
                    size="small"
                    variant="secondary"
                    leadingIcon={RiArrowGoBackLine}
                    disabled={action.busy}
                    onClick={() => { setReviseTargetId(revisionTargets[0]?.id ?? null); setReviseReason(""); setReviseOpen(true); }}
                  >
                    Send back
                  </Button>
                )}
                {submissionChanged && (
                  <Button
                    size="small"
                    variant="secondary"
                    leadingIcon={RiRefreshLine}
                    disabled={action.busy}
                    onClick={() => void submitAgain()}
                  >
                    Submit again
                  </Button>
                )}
                <Button
                  size="small"
                  leadingIcon={RiCheckLine}
                  disabled={action.busy || !reviewReady || !approverKnown}
                  onClick={() => void decide("approved")}
                >
                  Approve
                </Button>
              </div>
            </div>
          </footer>
        ) : (
          <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-separator-border bg-background-primary-default px-5 py-3">
            <button
              type="button"
              onClick={() => setDetailsOpen(true)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-caption-1-medium text-text-tertiary transition-colors hover:bg-background-secondary-default hover:text-text-secondary"
            >
              <RiInformationLine aria-hidden className="size-3.5" />
              <span>Technical details</span>
            </button>

            <div className="flex flex-1 flex-wrap items-center justify-end gap-2">

            {isRunning && (
              <>
                {outcomeOptions.length > 0 && (
                  <div className="w-40">
                    <Choice
                      label=""
                      value={selectedOutcome ?? outcomeOptions[0]}
                      options={outcomeOptions.map((o) => [o, readable(o)])}
                      onChange={setSelectedOutcome}
                      disabled={action.busy}
                    />
                  </div>
                )}
                {revisionTargets.length > 0 && (
                  <Button
                    size="small"
                    variant="secondary"
                    leadingIcon={RiArrowGoBackLine}
                    disabled={action.busy}
                    onClick={() => { setReviseTargetId(revisionTargets[0]?.id ?? null); setReviseReason(""); setReviseOpen(true); }}
                  >
                    Send back
                  </Button>
                )}
                <Button
                  size="small"
                  leadingIcon={RiCheckLine}
                  disabled={action.busy}
                  onClick={() => void action.perform(() => icmApi.completeNode(
                    workspaceId,
                    run.id,
                    node.id,
                    {
                      expected_attempt: execution.attempt,
                      outcome: (selectedOutcome ?? outcomeOptions[0] ?? "done"),
                      data: {},
                      summary: "",
                      actor_id: actorId || null,
                      actor_role: actorRole || null,
                    },
                    query,
                  ))}
                >
                  Mark complete
                </Button>
              </>
            )}

            {isReady && (
              <Button
                size="small"
                leadingIcon={RiPlayLine}
                disabled={action.busy}
                onClick={() => void action.perform(() => icmApi.startNode(
                  workspaceId,
                  run.id,
                  node.id,
                  { expected_attempt: execution.attempt },
                  query,
                ))}
              >
                Start step
              </Button>
            )}

            {isCompleted && (
              <>
                <span className="inline-flex items-center gap-1.5 text-body-2-medium text-notification-success-foreground">
                  <RiCheckLine aria-hidden className="size-4" />
                  Completed
                </span>
                {revisionTargets.length > 0 && (
                  <Button
                    size="small"
                    variant="secondary"
                    leadingIcon={RiArrowGoBackLine}
                    disabled={action.busy}
                    onClick={() => { setReviseTargetId(revisionTargets[0]?.id ?? null); setReviseReason(""); setReviseOpen(true); }}
                  >
                    Send back
                  </Button>
                )}
              </>
            )}
            </div>
          </footer>
        )
      )}

      {/* Send back / Revision modal */}
      {reviseOpen && (
        <Modal isOpen onOpenChange={(open) => { if (!open && !action.busy) setReviseOpen(false); }}>
          <ModalHeader
            title={`Send back from ${node.name}`}
            description="Choose an earlier step to revise. Downstream steps will rerun once updated."
          />
          <ModalBody className="flex flex-col gap-3">
            <Choice
              label="Send back to"
              value={reviseTargetId}
              options={revisionTargets.map((t) => [t.id, t.name])}
              onChange={setReviseTargetId}
              disabled={action.busy}
            />
            <Textarea
              label="What needs to change?"
              size="small"
              rows={3}
              value={reviseReason}
              onChange={setReviseReason}
              isDisabled={action.busy}
            />
            {askActor && <ActorFields actors={actors} actor={actor} disabled={action.busy} />}
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" disabled={action.busy} onClick={() => setReviseOpen(false)}>Cancel</Button>
            <Button
              disabled={action.busy || !reviseTargetId || !reviseReason.trim() || !actorId}
              onClick={async () => {
                if (!reviseTargetId) return;
                const ok = await action.perform(() => icmApi.requestRevision(
                  workspaceId,
                  run.id,
                  node.id,
                  {
                    expected_attempt: execution.attempt,
                    target_node_id: reviseTargetId,
                    reason: reviseReason.trim(),
                    actor_id: actorId,
                  },
                  query,
                ));
                if (ok) setReviseOpen(false);
              }}
            >
              Send back
            </Button>
          </ModalFooter>
        </Modal>
      )}

      {/* Delivery trunk merge / PR handoff modal */}
      {deliverySelection && (
        <DeliveryModal
          selection={deliverySelection}
          workspaceId={workspaceId}
          run={run}
          actors={actors}
          action={action}
          onClose={() => setDeliverySelection(null)}
        />
      )}

      {/* Opt-in Technical Details drawer (policies, digests, input resolution, drift) */}
      {detailsOpen && (
        <NodeDetailDrawer
          workspaceId={workspaceId}
          run={run}
          node={node}
          execution={execution}
          actors={actors}
          refresh={refresh}
          onClose={() => setDetailsOpen(false)}
        />
      )}
    </div>
  );
}
