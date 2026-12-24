import { useCallback, useEffect, useState } from "react";
import { RiArrowDownSLine } from "@remixicon/react";
import { useThemeMode } from "@/components/application/theme/theme-toggle";
import { Button } from "@/components/base/buttons/button";
import { Chip } from "@/components/base/badges/chip";
import { Input } from "@/components/base/input/input";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { Spinner } from "@/components/base/spinner/spinner";
import { Textarea } from "@/components/base/textarea/textarea";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { cx } from "@/utils/cx";
import { RichMarkdown } from "../../components/RichMarkdown";
import * as icmApi from "../api";
import { Choice, Lines, readable } from "../fields";
import type {
  ActorProfile, IntegrateMode, ManagedTask, ManagedTaskPriority, NodeExecution, ReconcileTaskAction,
  RunDetailDto, TaskDiffResponse, TaskExecRecord, TrunkState,
} from "../types";
import { ActionError, ActorFields, taskOwner, useActor, useRunAction } from "./runActions";
import { IcmLiveChatPanel } from "./IcmLiveChatPanel";

function StructuredDiffView({ diffText }: { diffText: string }) {
  const lines = diffText.split("\n");
  return (
    <div dir="ltr" className="max-h-96 overflow-auto rounded-xl border border-separator-border bg-background-secondary-default font-mono text-caption-1-regular">
      {lines.map((line, i) => {
        const cls = line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff --git")
          ? "bg-background-primary-default font-semibold text-text-primary px-3 py-0.5"
          : line.startsWith("@@")
            ? "bg-status-blue-background/40 text-status-blue-text px-3 py-0.5"
            : line.startsWith("+")
              ? "bg-status-lime-background/50 text-status-lime-text px-3"
              : line.startsWith("-")
                ? "bg-status-rose-background/50 text-status-rose-text px-3"
                : "text-text-secondary px-3";
        return <div key={i} className={`whitespace-pre ${cls}`}>{line || " "}</div>;
      })}
    </div>
  );
}

type PanelProps = {
  workspaceId: string;
  run: RunDetailDto;
  tasks: ManagedTask[];
  executions: ReadonlyMap<string, NodeExecution>;
  actors: ActorProfile[];
  refresh: () => Promise<void>;
};

type PanelAction = ReturnType<typeof useRunAction>;
const immutableTaskStates = new Set(["done", "cancelled", "reconciliation_required"]);

export function TaskBadges({ task, record }: { task: ManagedTask; record?: TaskExecRecord }) {
  return <div className="flex flex-wrap items-center gap-1.5">
    {task.meta.task_group && <Chip variant="caption" color="cyan">{task.meta.task_group}</Chip>}
    <Chip variant="caption" color={task.meta.status === "reconciliation_required" ? "yellow" : "neutral"}>
      {readable(task.meta.status)}
    </Chip>
    {record && <Chip variant="caption" color={record.status === "interrupted" ? "orange" : "soft"}>{readable(record.status)}</Chip>}
  </div>;
}

function AddTaskModal({ workspaceId, run, executions, refresh, onClose }: Pick<PanelProps, "workspaceId" | "run" | "executions" | "refresh"> & {
  onClose: () => void;
}) {
  const [originId, setOriginId] = useState<string | null>(() =>
    run.workflow.nodes.find((node) => node.task_policy.managed_tasks?.generates_tasks && executions.get(node.id)?.status === "running")?.id ?? null,
  );
  const [executor, setExecutor] = useState("auto");
  const [group, setGroup] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [priority, setPriority] = useState<ManagedTaskPriority>("medium");
  const [repo, setRepo] = useState("");
  const [paths, setPaths] = useState<string[]>([]);
  const [dependsOn, setDependsOn] = useState<string[]>([]);
  const action = useRunAction(refresh);
  const origin = run.workflow.nodes.find(({ id }) => id === originId);
  const executors = run.workflow.nodes.filter((node) => node.profile === "execution");
  const executorId = executor.startsWith("node:") ? executor.slice(5) : null;
  const execNode = executors.find(({ id }) => id === executorId);
  const taskGroup = group ?? origin?.task_policy.managed_tasks?.task_group ?? execNode?.task_policy.managed_tasks?.task_group ?? "";
  const originExecution = origin && executions.get(origin.id);
  const nodeOptions = run.workflow.nodes.filter(({ id }) => executions.has(id)).map(({ id, name }): [string, string] => [id, name]);
  return (
    <Modal size="lg" isOpen onOpenChange={(open) => { if (!open && !action.busy) onClose(); }}>
      <ModalHeader title="Add Managed Task" />
      <ModalBody className="flex flex-col gap-3">
        <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
        <Input label="Title" size="small" value={title} onChange={setTitle} isDisabled={action.busy} />
        <Textarea label="Task description" size="small" rows={4} value={body} onChange={setBody} isDisabled={action.busy} />
        <Choice label="Origin node" value={originId} options={nodeOptions} onChange={setOriginId} disabled={action.busy} />
        <Choice label="Executor" value={executor} options={[["auto", "Resolve from task group or origin"],
          ...executors.map(({ id, name }): [string, string] => [`node:${id}`, name])]} onChange={setExecutor} disabled={action.busy} />
        <Input label="Task group" size="small" value={taskGroup} onChange={setGroup} isDisabled={action.busy} />
        <Choice<ManagedTaskPriority> label="Priority" value={priority} options={[
          ["critical", "Critical"], ["high", "High"], ["medium", "Medium"], ["low", "Low"],
        ]} onChange={setPriority} disabled={action.busy} />
        <Input label="Target repository" hint="Leave blank when the executor has one target." size="small"
          value={repo} onChange={setRepo} isDisabled={action.busy} />
        <div inert={action.busy} className="flex flex-col gap-2">
          <Lines label="Target paths" value={paths} onChange={setPaths} />
          <Lines label="Dependencies (task IDs)" value={dependsOn} onChange={setDependsOn} />
        </div>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" disabled={action.busy} onClick={onClose}>Cancel</Button>
        <Button disabled={!title.trim() || !originExecution || action.busy} onClick={async () => {
          if (!originExecution) return;
          const success = await action.perform(() => icmApi.createTask(workspaceId, run.id, {
            title: title.trim(), body, priority, origin_node_id: originExecution.node_id,
            expected_attempt: originExecution.attempt, executor_node_id: executorId, task_group: taskGroup.trim() || null,
            target_repo: repo.trim() || null, target_paths: paths.map((path) => path.trim()).filter(Boolean),
            depends_on: dependsOn.map((id) => id.trim()).filter(Boolean),
          }, { work_item_id: run.work_item_id }));
          if (success) onClose();
        }}>Add Task</Button>
      </ModalFooter>
    </Modal>
  );
}

function TaskDiffModal({ workspaceId, run, task, execution, actors, refresh, onClose }: Pick<PanelProps, "workspaceId" | "run" | "actors" | "refresh"> & {
  task: ManagedTask; execution?: NodeExecution; onClose: () => void;
}) {
  const [diff, setDiff] = useState<TaskDiffResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState<unknown>(null);
  const [revising, setRevising] = useState(false);
  const [paths, setPaths] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const actor = useActor(workspaceId);
  const { id: runId, work_item_id } = run;
  const record = run.execution_state.tasks[task.meta.id];
  const taskId = task.meta.id;
  const load = useCallback(() => icmApi.getTaskDiff(workspaceId, runId, taskId, { work_item_id }), [workspaceId, runId, taskId, work_item_id]);

  async function loadLatest() {
    setLoading(true);
    setReadError(null);
    try {
      setDiff(await load());
    } catch (err) {
      setDiff(null);
      setReadError(err);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let active = true;
    load().then(
      (result) => { if (active) { setDiff(result); setLoading(false); } },
      (err: unknown) => { if (active) { setReadError(err); setLoading(false); } },
    );
    return () => { active = false; };
  }, [load]);

  const action = useRunAction(async () => {
    await loadLatest();
    await refresh();
  });
  const violations = [...new Set([...(diff?.scope_violations ?? []), ...(record?.scope_violations ?? [])])];
  const current = diff && execution && record && diff.task_exec_attempt === record.task_exec_attempt
    && diff.executor_attempt === execution.attempt && record.executor_attempt === execution.attempt;
  const canMerge = current && ["awaiting_review", "conflict"].includes(record.status)
    && !immutableTaskStates.has(task.meta.status) && violations.length === 0;
  return (
    <Modal size="xl" isOpen onOpenChange={(open) => { if (!open && !action.busy) onClose(); }}>
      <ModalHeader title={`Task Diff · ${task.meta.title}`} description={diff && `${diff.task_branch} → ${diff.trunk_branch}`} />
      <ModalBody className="flex flex-col gap-3">
        <ActionError error={action.error ?? readError} busy={action.busy} refresh={() => void action.reload()} />
        {loading && <Spinner size="sm" aria-label="Loading task diff" />}
        {diff && <>
          <div className="flex flex-wrap items-center gap-2 text-body-2-regular">
            <span>{diff.files_changed} files · <span className="text-status-lime-text">+{diff.additions}</span> <span className="text-status-rose-text">−{diff.deletions}</span></span>
            <Chip variant="caption" color="soft">Task execution {diff.task_exec_attempt}</Chip>
            <Chip variant="caption" color="soft">Node attempt {diff.executor_attempt}</Chip>
          </div>
          {!current && <p className="text-body-2-regular text-status-yellow-text">This diff does not match the current execution. Refresh before merging.</p>}
          {diff.changed_files.length > 0 && <ul className="list-disc ps-5 text-body-2-regular">
            {diff.changed_files.map((path) => <li className="break-all" key={path}>{path}</li>)}
          </ul>}
        </>}
        {!!violations.length && (
          <div role="alert" className="flex flex-col gap-2 rounded-xl bg-notification-error-background p-3 text-notification-error-foreground">
            <h3 className="text-body-medium">Scope Violations Block Merge</h3>
            <ul className="list-disc ps-5 text-body-2-regular">
              {violations.map((path) => <li key={path} className="break-all">{path}</li>)}
            </ul>
          </div>
        )}
        {diff?.diff_text && <StructuredDiffView diffText={diff.diff_text} />}
        {!!task.meta.scope_exceptions.length && <section className="flex flex-col gap-2">
          <h3 className="text-headline-semibold">Recorded Scope Revisions</h3>
          {task.meta.scope_exceptions.map((entry, index) => <div key={index} className="text-body-2-regular">
            {entry.actor_id} ({entry.actor_role}) · {entry.reason} · {entry.added_paths.join(", ")}
          </div>)}
        </section>}
        <ActorFields actors={actors} actor={actor} showRole disabled={action.busy} />
      </ModalBody>
      <ModalFooter className="flex-wrap">
        <Button variant="secondary" disabled={loading || action.busy} onClick={() => void action.reload()}>Refresh Diff</Button>
        {!!violations.length && <Button variant="secondary" disabled={!current || immutableTaskStates.has(task.meta.status) || action.busy}
          onClick={() => { setPaths(violations); setReason(""); setRevising(true); }}>Revise Scope</Button>}
        <Button disabled={!canMerge || loading || action.busy || !actor.actorId.trim() || !actor.role.trim()}
          onClick={async () => {
            if (!canMerge || !diff) return;
            const ok = await action.perform(() => icmApi.mergeTask(workspaceId, run.id, taskId, {
              expected_attempt: diff.executor_attempt, expected_task_exec_attempt: diff.task_exec_attempt,
              actor_id: actor.actorId.trim(), actor_role: actor.role.trim(),
            }, { work_item_id }));
            if (ok) onClose();
          }}>Merge</Button>
      </ModalFooter>
      {revising && <Modal isOpen onOpenChange={(open) => { if (!open && !action.busy) setRevising(false); }}>
        <ModalHeader title="Revise Task Scope" description="Record a reason for each scope expansion. Repository target rules and hard exclusions still apply." />
        <ModalBody className="flex flex-col gap-3">
          <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
          <ActorFields actors={actors} actor={actor} showRole disabled={action.busy} />
          <div inert={action.busy}><Lines label="Paths to add" value={paths} onChange={setPaths} /></div>
          <Textarea label="Reason" rows={3} size="small" value={reason} onChange={setReason} isDisabled={action.busy} />
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" disabled={action.busy} onClick={() => setRevising(false)}>Cancel</Button>
          <Button disabled={!current || action.busy || !reason.trim() || !actor.actorId.trim() || !actor.role.trim()
            || !paths.some((path) => path.trim())} onClick={async () => {
            if (!current || !diff) return;
            const ok = await action.perform(() => icmApi.reviseTaskScope(workspaceId, run.id, taskId, {
              expected_attempt: diff.executor_attempt, added_paths: paths.map((path) => path.trim()).filter(Boolean),
              actor_id: actor.actorId.trim(), actor_role: actor.role.trim(), reason: reason.trim(),
            }, { work_item_id }));
            if (ok) setRevising(false);
          }}>Apply Scope Revision</Button>
        </ModalFooter>
      </Modal>}
    </Modal>
  );
}

function webUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : "";
  } catch {
    return "";
  }
}

export function DeliveryModal({ selection, workspaceId, run, actors, action, onClose }: Pick<PanelProps, "workspaceId" | "run" | "actors"> & {
  selection: { trunk: TrunkState; mode: IntegrateMode }; action: PanelAction; onClose: () => void;
}) {
  const { trunk, mode } = selection;
  const [url, setUrl] = useState(trunk.handoff_pr_url ?? "");
  const actor = useActor(workspaceId);
  const merge = mode === "merge";
  return (
    <Modal isOpen onOpenChange={(open) => { if (!open && !action.busy) onClose(); }}>
      <ModalHeader title={merge ? "Integrate Trunk" : "Record PR Handoff"}
        description={merge ? `Merge ${trunk.trunk_branch} into ${trunk.base_branch} in ${trunk.repo}.` : `Record the pull request for ${trunk.trunk_branch}.`} />
      <ModalBody className="flex flex-col gap-3">
        <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
        <ActorFields actor={actor} actors={actors} disabled={action.busy} />
        {!merge && <Input label="Pull request URL" size="small" type="url" value={url} onChange={setUrl} isDisabled={action.busy} />}
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose} disabled={action.busy}>Cancel</Button>
        <Button disabled={action.busy || !actor.actorId.trim() || (!merge && !webUrl(url.trim()))} onClick={async () => {
          const success = await action.perform(() => icmApi.integrateTrunk(workspaceId, run.id, trunk.repo, {
            mode, actor_id: actor.actorId.trim(), handoff_pr_url: merge ? null : webUrl(url.trim()),
          }, { work_item_id: run.work_item_id }));
          if (success) onClose();
        }}>{merge ? "Integrate (Merge)" : "Record PR Handoff"}</Button>
      </ModalFooter>
    </Modal>
  );
}

export function ManagedTaskPanel({ workspaceId, run, tasks, executions, actors, refresh, highlightTaskId }: PanelProps & {
  highlightTaskId?: string | null;
}) {
  const theme = useThemeMode();
  const [create, setCreate] = useState(false);
  const [reviewId, setReviewId] = useState<string | null>(null);
  const [watchTaskId, setWatchTaskId] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [reconcile, setReconcile] = useState<{ task: ManagedTask; decision: ReconcileTaskAction } | null>(null);
  const [delivery, setDelivery] = useState<{ trunk: TrunkState; mode: IntegrateMode } | null>(null);
  const actor = useActor(workspaceId);
  const action = useRunAction(refresh);
  const fade = useScrollFade();
  const query = { work_item_id: run.work_item_id };
  const selected = tasks.find(({ meta }) => meta.id === reviewId);
  const selectedOwner = selected && taskOwner(run.workflow, selected);
  const runnerActive = run.execution_state.active;
  const records = run.execution_state.tasks;
  const running = runnerActive || Object.values(records).some((record) => record.status === "running");
  const canStart = run.workflow.nodes.some((node) => node.profile === "execution" && executions.get(node.id)?.status === "running");
  const trunks = Object.values(run.execution_state.trunks);
  useEffect(() => {
    if (!highlightTaskId) return;
    setExpandedIds((prev) => ({ ...prev, [highlightTaskId]: true }));
    document.getElementById(`icm-task-${highlightTaskId}`)?.scrollIntoView({ block: "nearest" });
  }, [highlightTaskId]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-separator-border bg-background-primary-default p-3">
        <Chip variant="caption" color={running ? "blue" : "neutral"}>{running ? "Execution active" : "Execution idle"}</Chip>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="small" disabled={action.busy || !canStart || runnerActive}
            onClick={() => void action.perform(() => icmApi.startExecution(workspaceId, run.id, {}, query))}>Start Execution</Button>
          <Button variant="secondary" size="small" disabled={action.busy || !running}
            onClick={() => void action.perform(() => icmApi.stopExecution(workspaceId, run.id, {}, query))}>Stop Execution</Button>
          <Button size="small" disabled={action.busy || !executions.size || ["completed", "cancelled"].includes(run.status)}
            onClick={() => setCreate(true)}>+ Add Managed Task</Button>
        </div>
      </header>
      <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
      <div className="relative min-h-0 flex-1">
        <div onScroll={fade.onScroll} className="h-full overflow-auto px-4 py-3">
          <div className="mx-auto flex max-w-5xl flex-col gap-4">
            {!tasks.length && <p className="text-body-regular text-text-secondary">No managed tasks in this run.</p>}
            {tasks.map((task) => {
              const { meta } = task;
              const record = records[meta.id];
              const owner = taskOwner(run.workflow, task);
              const originNode = run.workflow.nodes.find((n) => n.id === meta.origin_node_id);
              const execution = owner && executions.get(owner.id);
              const expanded = Boolean(expandedIds[meta.id]);
              const isHighlighted = highlightTaskId === meta.id;
              const canRun = !!execution && owner?.profile === "execution" && execution.status === "running"
                && !immutableTaskStates.has(meta.status) && !["running", "awaiting_review", "conflict"].includes(record?.status ?? "");
              return <article
                id={`icm-task-${meta.id}`}
                key={meta.id}
                className={cx(
                  "flex flex-col gap-2.5 rounded-2xl border bg-background-primary-default p-4",
                  isHighlighted ? "border-text-primary ring-1 ring-text-primary/15" : "border-separator-border",
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setExpandedIds((prev) => ({ ...prev, [meta.id]: !expanded }))}
                    className="group/task flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                  >
                    <RiArrowDownSLine
                      aria-hidden
                      className={cx(
                        "size-4 shrink-0 text-foreground-icon-tertiary transition-[transform,color] duration-150 group-hover/task:text-text-primary",
                        !expanded && "-rotate-90",
                      )}
                    />
                    <h3 className="truncate text-headline-semibold text-text-primary">{meta.title}</h3>
                  </button>
                  <TaskBadges task={task} record={record} />
                </div>
                <p className="break-all text-body-2-regular text-text-secondary">
                  {meta.id} · {readable(meta.priority)}{owner ? ` · ${owner.name}` : " · Executor unresolved"}
                  {meta.target_repo ? ` · ${meta.target_repo}` : ""}
                  {record ? ` · Attempt ${record.task_exec_attempt}` : ""}
                </p>
                {expanded && (
                  <div className="flex flex-col gap-3 rounded-xl border border-separator-border bg-background-secondary-default/40 p-3.5 text-body-2-regular">
                    {task.body.trim() ? (
                      <RichMarkdown content={task.body} theme={theme} />
                    ) : (
                      <p className="text-text-tertiary">No task description provided.</p>
                    )}
                    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 border-t border-separator-border pt-2.5 text-caption-1-regular">
                      <dt className="text-text-tertiary">Origin</dt>
                      <dd className="text-text-primary">{originNode?.name ?? meta.origin_node_id} (attempt {meta.origin_attempt})</dd>
                      <dt className="text-text-tertiary">Executor</dt>
                      <dd className="text-text-primary">{owner?.name ?? meta.executor_node_id ?? "Unassigned"}</dd>
                      {meta.target_repo && (
                        <>
                          <dt className="text-text-tertiary">Target repo</dt>
                          <dd className="font-mono text-text-primary">{meta.target_repo}</dd>
                        </>
                      )}
                      {meta.target_paths.length > 0 && (
                        <>
                          <dt className="text-text-tertiary">Target paths</dt>
                          <dd className="break-all font-mono text-text-primary">{meta.target_paths.join(", ")}</dd>
                        </>
                      )}
                      {meta.depends_on.length > 0 && (
                        <>
                          <dt className="text-text-tertiary">Depends on</dt>
                          <dd className="font-mono text-text-primary">{meta.depends_on.join(", ")}</dd>
                        </>
                      )}
                      {record?.branch && (
                        <>
                          <dt className="text-text-tertiary">Branch</dt>
                          <dd className="break-all font-mono text-text-primary">{record.branch}</dd>
                        </>
                      )}
                    </dl>
                    {meta.scope_exceptions.length > 0 && (
                      <div className="flex flex-col gap-1 border-t border-separator-border pt-2 text-caption-1-regular">
                        <span className="font-semibold text-text-secondary">Scope revisions</span>
                        {meta.scope_exceptions.map((entry, idx) => (
                          <span key={idx} className="text-text-secondary">
                            {entry.actor_id} ({entry.actor_role}) — {entry.reason} [{entry.added_paths.join(", ")}]
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {record?.last_error && <p className="break-all text-body-2-regular text-text-error-primary">{record.last_error}</p>}
                {record?.status === "interrupted" && <div className="flex flex-col gap-1 rounded-xl bg-status-yellow-background p-3 text-body-2-regular text-status-yellow-text">
                  <p>Worktree: {record.dirty_worktree ? "Uncommitted changes" : "No uncommitted changes recorded"}</p>
                  {record.worktree_path && <p className="break-all font-mono">{record.worktree_path}</p>}
                  <p>Existing commits: {record.existing_commits.join(", ") || "None recorded"}</p>
                </div>}
                <div className="flex flex-wrap gap-2">
                  {meta.status === "reconciliation_required" ? (["retain", "rework", "cancel"] as const).map((decision) =>
                    <Button key={decision} variant="secondary" size="small" disabled={action.busy}
                      onClick={() => setReconcile({ task, decision })}>{readable(decision)}</Button>) : <>
                      <Button variant="secondary" size="small" disabled={action.busy || !canRun} onClick={() => {
                        if (execution) void action.perform(() => icmApi.executeTask(workspaceId, run.id, meta.id, { expected_attempt: execution.attempt }, query));
                      }}>Run</Button>
                    </>}
                  {record?.status === "running" && (
                    <Button variant="secondary" size="small" onClick={() => setWatchTaskId(meta.id)}>
                      Watch Live
                    </Button>
                  )}
                  {record?.branch && <Button variant="secondary" size="small" onClick={() => setReviewId(meta.id)}>
                    {record.status === "awaiting_review" || record.status === "conflict" ? "View Diff & Merge" : "View Diff"}
                  </Button>}
                </div>
              </article>;
            })}
            <section className="flex flex-col gap-3 border-t border-separator-border pt-4">
              <h3 className="text-title-3-semibold">Delivery / Trunk Integration</h3>
              {!trunks.length && <p className="text-body-2-regular text-text-secondary">No delivery trunks have been created.</p>}
              {trunks.map((trunk) => {
                const link = trunk.handoff_pr_url && webUrl(trunk.handoff_pr_url);
                return <article key={trunk.repo} className="flex flex-col gap-2 rounded-3xl border border-separator-border bg-background-primary-default p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="text-body-medium">{trunk.repo}</h4>
                    <Chip variant="caption" color={trunk.integrated ? "lime" : "neutral"}>{trunk.integrated ? "Integrated" : "Pending integration"}</Chip>
                  </div>
                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-body-2-regular">
                    <dt>Base branch</dt><dd className="break-all font-mono">{trunk.base_branch}</dd>
                    <dt>Trunk branch</dt><dd className="break-all font-mono">{trunk.trunk_branch}</dd>
                    <dt>Merged tasks</dt><dd className="break-all">{trunk.merged_tasks.join(", ") || "None"}</dd>
                    <dt>PR handoff</dt><dd className="break-all">{link
                      ? <a href={link} target="_blank" rel="noreferrer" className="text-accent-600 underline">{trunk.handoff_pr_url}</a>
                      : trunk.handoff_pr_url || "None"}</dd>
                  </dl>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="secondary" size="small" disabled={action.busy || trunk.integrated}
                      onClick={() => setDelivery({ trunk, mode: "merge" })}>Integrate (Merge)</Button>
                    <Button variant="secondary" size="small" disabled={action.busy}
                      onClick={() => setDelivery({ trunk, mode: "pr_export" })}>Record PR Handoff</Button>
                  </div>
                </article>;
              })}
            </section>
          </div>
        </div>
        <ScrollFade progress={fade.progress} surfaceClassName="from-background-full" />
      </div>
      {create && <AddTaskModal workspaceId={workspaceId} run={run} executions={executions} refresh={refresh} onClose={() => setCreate(false)} />}
      {watchTaskId && (
        <Modal size="xl" isOpen onOpenChange={(open) => { if (!open) setWatchTaskId(null); }}>
          <ModalHeader title={`Live Coding Session · ${tasks.find((t) => t.meta.id === watchTaskId)?.meta.title ?? watchTaskId}`} />
          <ModalBody className="flex min-h-[480px] flex-col">
            <IcmLiveChatPanel
              workspace={workspaceId}
              itemId={run.work_item_id}
              sessionId={watchTaskId}
              wsUrl={icmApi.taskChatWsUrl(workspaceId, run.id, watchTaskId, run.work_item_id)}
              readOnly
              onTurnFinished={() => void refresh()}
            />
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" onClick={() => setWatchTaskId(null)}>Close</Button>
          </ModalFooter>
        </Modal>
      )}
      {selected && <TaskDiffModal key={selected.meta.id} workspaceId={workspaceId} run={run} task={selected}
        execution={selectedOwner && executions.get(selectedOwner.id)} actors={actors} refresh={refresh} onClose={() => setReviewId(null)} />}
      {delivery && <DeliveryModal selection={delivery} workspaceId={workspaceId} run={run} actors={actors} action={action} onClose={() => setDelivery(null)} />}
      {reconcile && <Modal isOpen onOpenChange={(open) => { if (!open && !action.busy) setReconcile(null); }}>
        <ModalHeader title={`${readable(reconcile.decision)} Managed Task`} description={reconcile.task.meta.title} />
        <ModalBody className="flex flex-col gap-3">
          <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
          <ActorFields actors={actors} actor={actor} disabled={action.busy} />
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" disabled={action.busy} onClick={() => setReconcile(null)}>Close</Button>
          <Button disabled={action.busy || !actor.actorId.trim()} onClick={async () => {
            const ok = await action.perform(() => icmApi.reconcileTask(workspaceId, run.id, reconcile.task.meta.id, {
              action: reconcile.decision, actor_id: actor.actorId.trim(),
            }, query));
            if (ok) setReconcile(null);
          }}>{reconcile.decision === "cancel" ? "Cancel Task" : readable(reconcile.decision)}</Button>
        </ModalFooter>
      </Modal>}
    </div>
  );
}
