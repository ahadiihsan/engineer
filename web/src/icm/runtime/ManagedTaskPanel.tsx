import { useCallback, useEffect, useId, useMemo, useState } from "react";
import {
  RiAddLine,
  RiArrowDownSLine,
  RiCheckboxCircleFill,
  RiCloseLine,
  RiEditLine,
  RiErrorWarningLine,
  RiGitBranchLine,
  RiLockLine,
  RiNodeTree,
  RiPlayLine,
  RiStopLine,
  RiTerminalBoxLine,
  RiTimeLine,
} from "@remixicon/react";
import { Select } from "@/ds/Select";
import { useThemeMode } from "@/src/utils/theme";
import { agentLabel } from "../../components/AgentIcon";
import { AgentSelector, DEFAULT_CHAT_RUNNERS } from "../../components/AgentSelector";
import { useAgentModels } from "../../components/AgentSettings";
import { ModelSelector } from "../../components/ModelSelector";
import { RichMarkdown } from "../../components/RichMarkdown";
import * as icmApi from "../api";
import { Choice, Lines, readable } from "../fields";
import type {
  ActorProfile,
  IntegrateMode,
  ManagedTask,
  ManagedTaskAgentConfig,
  ManagedTaskPriority,
  ManagedTaskSeverity,
  NodeExecution,
  ReconcileTaskAction,
  RunDetailDto,
  TaskDiffResponse,
  TaskExecRecord,
  TrunkState,
  UpdateManagedTaskRequest,
  WorkspaceCatalogDto,
} from "../types";
import { ActionError, ActorFields, taskOwner, useActor, useRunAction } from "./runActions";
import { Button } from "@/ds/Button";
import { ButtonGroup, GroupButton } from "@/ds/ButtonGroup";
import { DialogBody, DialogFooter, DialogFrame, DialogHeader } from "@/ds/Dialog";
import { ScrollFade, useScrollFade } from "@/ds/ScrollFade";
import { Spinner } from "@/ds/Spinner";
import { Switch } from "@/ds/Switch";
import { Tag, type TagTone } from "@/ds/Tag";
import { TextField } from "@/ds/TextField";
import { cx } from "@/ds/cx";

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
/** The last attempt ended without a result, so the task can run again. */
const stoppedExecStates = new Set(["failed", "interrupted"]);
const lockingExecStates = new Set(["running", "awaiting_review", "conflict", "merged"]);

const priorityRank: Record<ManagedTaskPriority, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

const severityRank: Record<ManagedTaskSeverity, number> = {
  critical: 0,
  major: 1,
  minor: 2,
  trivial: 3,
};

const PRIORITY_OPTIONS: ReadonlyArray<readonly [ManagedTaskPriority, string]> = [
  ["critical", "Critical"],
  ["high", "High"],
  ["medium", "Medium"],
  ["low", "Low"],
];

const SEVERITY_OPTIONS: ReadonlyArray<readonly [ManagedTaskSeverity, string]> = [
  ["critical", "Critical"],
  ["major", "Major"],
  ["minor", "Minor"],
  ["trivial", "Trivial"],
];

function effectiveSeverity(task: ManagedTask): ManagedTaskSeverity {
  return task.meta.severity ?? "minor";
}

function effectiveAutoWork(task: ManagedTask): boolean {
  return task.meta.auto_work ?? true;
}

function effectiveAgentConfig(task: ManagedTask): ManagedTaskAgentConfig {
  return task.meta.agent_config ?? { mode: "default" };
}

function sortTasksBySchedule(tasks: ManagedTask[]): ManagedTask[] {
  return [...tasks].sort((a, b) => {
    const pDiff = (priorityRank[a.meta.priority] ?? 9) - (priorityRank[b.meta.priority] ?? 9);
    if (pDiff !== 0) return pDiff;
    const sDiff = (severityRank[effectiveSeverity(a)] ?? 9) - (severityRank[effectiveSeverity(b)] ?? 9);
    if (sDiff !== 0) return sDiff;
    const oA = a.meta.order ?? Number.MAX_SAFE_INTEGER;
    const oB = b.meta.order ?? Number.MAX_SAFE_INTEGER;
    if (oA !== oB) return oA - oB;
    return a.meta.id.localeCompare(b.meta.id);
  });
}

function isTaskStopped(task: ManagedTask, record?: TaskExecRecord): boolean {
  return task.meta.status === "in_progress" && Boolean(record && stoppedExecStates.has(record.status));
}

function isTaskLocked(task: ManagedTask, record?: TaskExecRecord): boolean {
  if (task.meta.status !== "open" && task.meta.status !== "assigned") {
    return !isTaskStopped(task, record);
  }
  return Boolean(record && lockingExecStates.has(record.status));
}

function taskLockReason(task: ManagedTask, record?: TaskExecRecord): string {
  if (record && lockingExecStates.has(record.status)) {
    return `Locked · ${readable(record.status)}`;
  }
  return `Locked · ${readable(task.meta.status)}`;
}

function priorityTone(priority: ManagedTaskPriority): TagTone {
  if (priority === "critical") return "fail";
  return priority === "high" ? "strong" : priority === "medium" ? "outline" : "soft";
}

function severityTone(severity: ManagedTaskSeverity): TagTone {
  if (severity === "critical") return "fail";
  return severity === "major" ? "strong" : "soft";
}

function taskStatusTone(status: ManagedTask["meta"]["status"]): TagTone {
  if (status === "blocked") return "fail";
  if (status === "in_review" || status === "reconciliation_required") return "strong";
  return status === "in_progress" ? "outline" : "soft";
}

function execStatusTone(status: TaskExecRecord["status"]): TagTone {
  if (status === "conflict" || status === "failed") return "fail";
  if (status === "awaiting_review" || status === "interrupted") return "strong";
  return status === "running" ? "outline" : "soft";
}

function formatTimestamp(iso?: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function nodeIdForMermaid(id: string): string {
  return id.replace(/[^a-zA-Z0-9_]/g, "_");
}

function buildDependencyMermaid(tasks: ManagedTask[]): string {
  const known = new Set(tasks.map((t) => t.meta.id));
  const nodes = tasks.map((t) => {
    const label = t.meta.title.replace(/"/g, "'").slice(0, 32);
    return `  ${nodeIdForMermaid(t.meta.id)}["${t.meta.id}: ${label}"]`;
  });
  const edges = tasks.flatMap((t) =>
    t.meta.depends_on.map((dep) => {
      const from = nodeIdForMermaid(dep);
      const to = nodeIdForMermaid(t.meta.id);
      if (!known.has(dep)) {
        return `  ${from}["${dep} (missing)"] -.-> ${to}`;
      }
      return `  ${from} --> ${to}`;
    }),
  );
  return ["```mermaid", "flowchart LR", ...nodes, ...edges, "```"].join("\n");
}

/** Returns true if adding `taskId -> candidateDepId` introduces a dependency cycle. */
function wouldCreateCycle(tasks: ManagedTask[], taskId: string, candidateDepId: string): boolean {
  if (taskId === candidateDepId) return true;
  const byId = new Map(tasks.map((t) => [t.meta.id, t]));
  const visited = new Set<string>();
  const stack = [candidateDepId];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || visited.has(cur)) continue;
    if (cur === taskId) return true;
    visited.add(cur);
    const node = byId.get(cur);
    if (!node) continue;
    for (const next of node.meta.depends_on) {
      if (!visited.has(next)) stack.push(next);
    }
  }
  return false;
}

function getBlockingDeps(task: ManagedTask, byId: ReadonlyMap<string, ManagedTask>): string[] {
  return task.meta.depends_on.filter((depId) => byId.get(depId)?.meta.status !== "done");
}

function formatAgentSummary(config: ManagedTaskAgentConfig): string {
  if (config.mode !== "custom" || !config.agent) return "Default";
  const parts = [agentLabel(config.agent)];
  if (config.model) parts.push(config.model);
  if (config.thinking_level) parts.push(readable(config.thinking_level));
  return parts.join(" · ");
}

function StructuredDiffView({ diffText, flush = false }: { diffText: string; flush?: boolean }) {
  const lines = diffText.split("\n");
  return (
    <div
      dir="ltr"
      className={cx(
        "overflow-auto rounded-card border border-line bg-ground font-mono text-caption font-normal",
        !flush && "max-h-96",
      )}
    >
      {lines.map((line, i) => {
        const cls = line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff --git")
          ? "bg-surface font-semibold text-ink px-3 py-0.5"
          : line.startsWith("@@")
            ? "bg-ink/2 text-ink px-3 py-0.5"
            : line.startsWith("+")
              ? "bg-ink/3 text-ink px-3"
              : line.startsWith("-")
                ? "bg-fail/4 text-fail px-3"
                : "text-ink-soft px-3";
        return <div key={i} className={`whitespace-pre ${cls}`}>{line || " "}</div>;
      })}
    </div>
  );
}

export function TaskBadges({ task, record }: { task: ManagedTask; record?: TaskExecRecord }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {task.meta.task_group && <Tag tone="outline">{task.meta.task_group}</Tag>}
      <Tag tone={taskStatusTone(task.meta.status)}>
        {readable(task.meta.status)}
      </Tag>
      {record && (
        <Tag tone={execStatusTone(record.status)}>
          {readable(record.status)}
        </Tag>
      )}
    </div>
  );
}

function TaskAgentConfigField({
  value,
  catalog,
  disabled,
  onChange,
}: {
  value: ManagedTaskAgentConfig;
  catalog: WorkspaceCatalogDto | null;
  disabled?: boolean;
  onChange: (next: ManagedTaskAgentConfig) => void;
}) {
  const enabledRunners = useMemo(() => {
    const enabled = (catalog?.agents ?? []).filter((a) => a.enabled).map((a) => a.id);
    const list = enabled.length > 0 ? [...enabled] : [...DEFAULT_CHAT_RUNNERS];
    if (catalog?.default_runner && !list.includes(catalog.default_runner)) {
      list.unshift(catalog.default_runner);
    }
    if (value.agent && !list.includes(value.agent)) {
      list.unshift(value.agent);
    }
    return list;
  }, [catalog, value.agent]);

  const effectiveRunner = value.agent || catalog?.default_runner || enabledRunners[0] || "claude";
  const isCustom = value.mode === "custom";
  const { models, loadingModels } = useAgentModels(effectiveRunner, isCustom);
  const defaultModelLabel = effectiveRunner === catalog?.default_runner && catalog?.default_model
    ? `Default (${catalog.default_model})`
    : "Runner default";

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <span className="text-caption text-ink-soft">Agent</span>
        <ButtonGroup>
          <GroupButton
            isSelected={!isCustom}
            isDisabled={disabled}
            onPress={() => {
              if (isCustom) onChange({ mode: "default", agent: null, model: null, thinking_level: null });
            }}
          >
            Default
          </GroupButton>
          <GroupButton
            isSelected={isCustom}
            isDisabled={disabled}
            onPress={() => {
              if (!isCustom) {
                onChange({
                  mode: "custom",
                  agent: effectiveRunner,
                  model: null,
                  thinking_level: null,
                });
              }
            }}
          >
            Custom
          </GroupButton>
        </ButtonGroup>
        {isCustom ? (
          <div className="flex flex-wrap items-center gap-2">
            <AgentSelector
              currentRunner={effectiveRunner}
              availableRunners={enabledRunners}
              disabled={disabled}
              onChangeRunner={(agent) =>
                onChange({ mode: "custom", agent, model: null, thinking_level: null })
              }
            />
            <ModelSelector
              currentModel={value.model ?? null}
              availableModels={models}
              thinkingLevel={value.thinking_level ?? null}
              loading={loadingModels}
              disabled={disabled}
              defaultLabel={defaultModelLabel}
              placement="bottom start"
              triggerClassName="max-w-full"
              onChangeModel={(model) => onChange({ ...value, mode: "custom", agent: effectiveRunner, model })}
              onChangeThinkingLevel={(thinking_level) =>
                onChange({ ...value, mode: "custom", agent: effectiveRunner, thinking_level })
              }
              onSelectDefault={() =>
                onChange({ mode: "custom", agent: effectiveRunner, model: null, thinking_level: null })
              }
            />
          </div>
        ) : (
          <span className="text-caption font-normal text-ink-soft">
            Inherits workspace default ({agentLabel(catalog?.default_runner || "claude")})
          </span>
        )}
      </div>
    </div>
  );
}

function DependencyChip({
  depId,
  target,
  onJump,
  onRemove,
  removable,
  disabled,
}: {
  depId: string;
  target?: ManagedTask;
  onJump?: (id: string) => void;
  onRemove?: (id: string) => void;
  removable?: boolean;
  disabled?: boolean;
}) {
  const status = target?.meta.status;
  const satisfied = status === "done";
  const missing = !target;
  const cancelled = status === "cancelled";

  return (
    <span
      className={cx(
        "inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-caption transition-colors",
        satisfied
          ? "border-line bg-ink/2 text-ink"
          : missing || cancelled
            ? "border-line bg-fail/3 text-fail"
            : "border-line bg-ground text-ink",
      )}
    >
      {satisfied ? (
        <RiCheckboxCircleFill aria-hidden className="size-3.5 shrink-0" />
      ) : missing || cancelled ? (
        <RiErrorWarningLine aria-hidden className="size-3.5 shrink-0" />
      ) : (
        <RiTimeLine aria-hidden className="size-3.5 shrink-0 text-ink-soft" />
      )}
      {onJump && target ? (
        <button
          type="button"
          onClick={() => onJump(depId)}
          title={target.meta.title}
          className="cursor-pointer truncate font-mono outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ink"
        >
          {depId}
        </button>
      ) : (
        <span className="truncate font-mono">{depId}</span>
      )}
      <span className="text-micro font-normal opacity-80">
        {missing ? "missing" : cancelled ? "cancelled (blocks)" : readable(status!)}
      </span>
      {removable && onRemove && (
        <button
          type="button"
          disabled={disabled}
          aria-label={`Remove dependency ${depId}`}
          onClick={() => onRemove(depId)}
          className="ms-0.5 inline-flex cursor-pointer items-center rounded-full p-0.5 text-current opacity-70 hover:opacity-100 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <RiCloseLine aria-hidden className="size-3" />
        </button>
      )}
    </span>
  );
}

function TaskDependencyPicker({
  taskId,
  allTasks,
  selected,
  editable,
  disabled,
  onChange,
  onJump,
}: {
  taskId: string | null;
  allTasks: ManagedTask[];
  selected: string[];
  editable: boolean;
  disabled?: boolean;
  onChange: (next: string[]) => void;
  onJump?: (id: string) => void;
}) {
  const byId = useMemo(() => new Map(allTasks.map((t) => [t.meta.id, t])), [allTasks]);
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const candidates = useMemo(
    () =>
      allTasks.filter((t) => {
        if (taskId && t.meta.id === taskId) return false;
        if (selectedSet.has(t.meta.id)) return false;
        return true;
      }),
    [allTasks, taskId, selectedSet],
  );

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="me-1 text-caption text-ink-soft">Dependencies</span>
        {selected.length === 0 ? (
          <span className="text-caption font-normal text-ink-soft">None</span>
        ) : (
          selected.map((depId) => (
            <DependencyChip
              key={depId}
              depId={depId}
              target={byId.get(depId)}
              removable={editable}
              disabled={disabled}
              onJump={onJump}
              onRemove={(id) => onChange(selected.filter((d) => d !== id))}
            />
          ))
        )}
      </div>
      {editable && candidates.length > 0 && (
        <div className="max-w-xs">
          <Select
            label="Add dependency"
            isLabelHidden
            size="small"
            value={null}
            placeholder="+ Add dependency…"
            isDisabled={disabled}
            options={candidates.map((cand) => {
              const isCyclic = Boolean(taskId && wouldCreateCycle(allTasks, taskId, cand.meta.id));
              return {
                id: cand.meta.id,
                label: cand.meta.id,
                description: `${isCyclic ? "Creates a cycle" : readable(cand.meta.status)} · ${cand.meta.title}`,
                isDisabled: isCyclic,
              };
            })}
            onChange={(key) => {
              if (taskId && wouldCreateCycle(allTasks, taskId, key)) return;
              onChange([...selected, key]);
            }}
          />
        </div>
      )}
    </div>
  );
}

function AddTaskModal({
  workspaceId,
  run,
  tasks,
  executions,
  catalog,
  refresh,
  onClose,
}: Pick<PanelProps, "workspaceId" | "run" | "tasks" | "executions" | "refresh"> & {
  catalog: WorkspaceCatalogDto | null;
  onClose: () => void;
}) {
  const [originId, setOriginId] = useState<string | null>(() =>
    run.workflow.nodes.find((node) => node.task_policy.managed_tasks?.generates_tasks && executions.get(node.id)?.status === "running")?.id
      ?? run.workflow.nodes.find(({ id }) => executions.has(id))?.id
      ?? null,
  );
  const [executor, setExecutor] = useState("auto");
  const [group, setGroup] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [priority, setPriority] = useState<ManagedTaskPriority>("medium");
  const [severity, setSeverity] = useState<ManagedTaskSeverity>("minor");
  const [orderText, setOrderText] = useState("");
  const [autoWork, setAutoWork] = useState(true);
  const [agentConfig, setAgentConfig] = useState<ManagedTaskAgentConfig>({ mode: "default" });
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
  const parsedOrder = orderText.trim() === "" ? null : Number.parseInt(orderText.trim(), 10);
  const validOrder = parsedOrder === null || (Number.isFinite(parsedOrder) && parsedOrder >= 0);

  return (
    <DialogFrame size="medium" isOpen onOpenChange={(open) => { if (!open && !action.busy) onClose(); }}>
      <DialogHeader title="New Managed Task" description="Create a run-scoped task with scheduling, agent, and dependency rules." />
      <DialogBody className="flex flex-col gap-4">
        <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
        <div className="flex flex-col gap-3">
          <TextField label="Title" size="small" placeholder="Implement token refresh endpoint" value={title} onChange={setTitle} isDisabled={action.busy} />
          <TextField label="Task description" size="small" rows={4} placeholder="Acceptance criteria, technical notes, and scope details…" value={body} onChange={setBody} isDisabled={action.busy} />
        </div>

        <div className="flex flex-col gap-3 border-t border-line pt-3.5">
          <span className="text-caption font-semibold text-ink-soft">Scheduling</span>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Choice<ManagedTaskPriority> label="Priority" value={priority} options={PRIORITY_OPTIONS} onChange={setPriority} disabled={action.busy} />
            <Choice<ManagedTaskSeverity> label="Severity" value={severity} options={SEVERITY_OPTIONS} onChange={setSeverity} disabled={action.busy} />
            <TextField
              label="Order (optional)"
              size="small"
              type="number"
              placeholder="Auto"
              value={orderText}
              onChange={setOrderText}
              isDisabled={action.busy}
              isInvalid={!validOrder}
            />
          </div>
          <div className="flex items-center justify-between gap-3 pt-1">
            <div className="flex flex-col">
              <span className="text-compact text-ink">Auto-work</span>
              <span className="text-micro font-normal text-ink-soft">
                Allow the execution runner to pick up this task automatically once dependencies are satisfied.
              </span>
            </div>
            <Switch
              aria-label="Enable auto-work"
              isSelected={autoWork}
              isDisabled={action.busy}
              onChange={setAutoWork}
            />
          </div>
        </div>

        <div className="flex flex-col gap-3 border-t border-line pt-3.5">
          <span className="text-caption font-semibold text-ink-soft">Routing & Agent</span>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Choice label="Origin node" value={originId} options={nodeOptions} onChange={setOriginId} disabled={action.busy} />
            <Choice
              label="Executor"
              value={executor}
              options={[
                ["auto", "Resolve from task group or origin"],
                ...executors.map(({ id, name }): [string, string] => [`node:${id}`, name]),
              ]}
              onChange={setExecutor}
              disabled={action.busy}
            />
          </div>
          <TextField label="Task group" size="small" value={taskGroup} onChange={setGroup} isDisabled={action.busy} />
          <TaskAgentConfigField value={agentConfig} catalog={catalog} disabled={action.busy} onChange={setAgentConfig} />
        </div>

        <div className="flex flex-col gap-3 border-t border-line pt-3.5">
          <span className="text-caption font-semibold text-ink-soft">Dependencies & Scope</span>
          <TaskDependencyPicker
            taskId={null}
            allTasks={tasks}
            selected={dependsOn}
            editable
            disabled={action.busy}
            onChange={setDependsOn}
          />
          <TextField
            label="Target repository"
            hint="Leave blank when the executor has one target."
            size="small"
            value={repo}
            onChange={setRepo}
            isDisabled={action.busy}
          />
          <div inert={action.busy}>
            <Lines label="Target paths" value={paths} onChange={setPaths} />
          </div>
        </div>
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" isDisabled={action.busy} onPress={onClose}>Cancel</Button>
        <Button
          variant="primary"
          isDisabled={!title.trim() || !originExecution || !validOrder || action.busy}
          onPress={async () => {
            if (!originExecution || !validOrder) return;
            const success = await action.perform(() =>
              icmApi.createTask(
                workspaceId,
                run.id,
                {
                  title: title.trim(),
                  body,
                  priority,
                  severity,
                  order: parsedOrder,
                  auto_work: autoWork,
                  agent_config: agentConfig,
                  origin_node_id: originExecution.node_id,
                  expected_attempt: originExecution.attempt,
                  executor_node_id: executorId,
                  task_group: taskGroup.trim() || null,
                  target_repo: repo.trim() || null,
                  target_paths: paths.map((path) => path.trim()).filter(Boolean),
                  depends_on: dependsOn,
                },
                { work_item_id: run.work_item_id },
              ),
            );
            if (success) onClose();
          }}
        >
          Create Task
        </Button>
      </DialogFooter>
    </DialogFrame>
  );
}

export function TaskDiffPanel({
  workspaceId,
  run,
  task,
  execution,
  actors,
  refresh,
  onClose,
}: Pick<PanelProps, "workspaceId" | "run" | "actors" | "refresh"> & {
  task: ManagedTask;
  execution?: NodeExecution;
  onClose: () => void;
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
    setLoading(true);
    setReadError(null);
    setDiff(null);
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
    <div className="flex min-h-0 flex-1 flex-col bg-surface">
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="flex flex-col gap-3">
          <ActionError error={action.error ?? readError} busy={action.busy} refresh={() => void action.reload()} />
          {loading && <Spinner size="small" label="Loading task diff" />}
          {diff && (
            <>
              <div className="flex flex-wrap items-center gap-2 text-compact font-normal">
                <span className="font-mono text-caption font-normal text-ink-soft">
                  {diff.task_branch} → {diff.trunk_branch}
                </span>
                <span className="tabular-nums">
                  {diff.files_changed} files · <span className="text-ink">+{diff.additions}</span>{" "}
                  <span className="text-fail">−{diff.deletions}</span>
                </span>
                <Tag>Task exec {diff.task_exec_attempt}</Tag>
                <Tag>Node attempt {diff.executor_attempt}</Tag>
              </div>
              {!current && (
                <p className="text-compact font-normal text-ink">
                  This diff does not match the current execution. Refresh before merging.
                </p>
              )}
              {diff.changed_files.length > 0 && (
                <ul className="flex flex-col gap-1 border-t border-line pt-2.5 text-caption font-normal font-mono text-ink-soft">
                  {diff.changed_files.map((path) => (
                    <li className="break-all" key={path}>{path}</li>
                  ))}
                </ul>
              )}
            </>
          )}
          {!!violations.length && (
            <div role="alert" className="flex flex-col gap-2 rounded-card bg-fail/8 p-3 text-fail">
              <h3 className="text-label">Scope Violations Block Merge</h3>
              <ul className="list-disc ps-5 text-compact font-normal">
                {violations.map((path) => <li key={path} className="break-all">{path}</li>)}
              </ul>
            </div>
          )}
          {diff?.diff_text && <StructuredDiffView diffText={diff.diff_text} flush />}
          {!!task.meta.scope_exceptions.length && (
            <section className="flex flex-col gap-1.5 border-t border-line pt-3">
              <h3 className="text-caption font-semibold uppercase tracking-wide text-ink-soft">Recorded Scope Revisions</h3>
              {task.meta.scope_exceptions.map((entry, index) => (
                <div key={index} className="text-caption font-normal text-ink-soft">
                  {entry.actor_id} ({entry.actor_role}) · {entry.reason} · {entry.added_paths.join(", ")}
                </div>
              ))}
            </section>
          )}
          <div className="border-t border-line pt-3">
            <ActorFields actors={actors} actor={actor} showRole disabled={action.busy} />
          </div>
        </div>
      </div>

      <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line bg-surface px-4 py-2.5">
        <Button variant="secondary" size="small" isDisabled={loading || action.busy} onPress={() => void loadLatest()}>
          Refresh Diff
        </Button>
        {!!violations.length && (
          <Button
            variant="secondary"
            size="small"
            isDisabled={!current || immutableTaskStates.has(task.meta.status) || action.busy}
            onPress={() => { setPaths(violations); setReason(""); setRevising(true); }}
          >
            Revise Scope
          </Button>
        )}
        <Button
          variant="primary"
          size="small"
          isDisabled={!canMerge || loading || action.busy || !actor.actorId.trim() || !actor.role.trim()}
          onPress={async () => {
            if (!canMerge || !diff) return;
            const ok = await action.perform(() => icmApi.mergeTask(workspaceId, run.id, taskId, {
              expected_attempt: diff.executor_attempt,
              expected_task_exec_attempt: diff.task_exec_attempt,
              actor_id: actor.actorId.trim(),
              actor_role: actor.role.trim(),
            }, { work_item_id }));
            if (ok) onClose();
          }}
        >
          Merge
        </Button>
      </footer>

      {revising && (
        <DialogFrame isOpen onOpenChange={(open) => { if (!open && !action.busy) setRevising(false); }} size="small">
          <DialogHeader title="Revise Task Scope" description="Record a reason for each scope expansion. Repository target rules and hard exclusions still apply." />
          <DialogBody className="flex flex-col gap-3">
            <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
            <ActorFields actors={actors} actor={actor} showRole disabled={action.busy} />
            <div inert={action.busy}><Lines label="Paths to add" value={paths} onChange={setPaths} /></div>
            <TextField label="Reason" rows={3} size="small" value={reason} onChange={setReason} isDisabled={action.busy} />
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" isDisabled={action.busy} onPress={() => setRevising(false)}>Cancel</Button>
            <Button
              variant="primary"
              isDisabled={!current || action.busy || !reason.trim() || !actor.actorId.trim() || !actor.role.trim()
                || !paths.some((path) => path.trim())}
              onPress={async () => {
                if (!current || !diff) return;
                const ok = await action.perform(() => icmApi.reviseTaskScope(workspaceId, run.id, taskId, {
                  expected_attempt: diff.executor_attempt,
                  added_paths: paths.map((path) => path.trim()).filter(Boolean),
                  actor_id: actor.actorId.trim(),
                  actor_role: actor.role.trim(),
                  reason: reason.trim(),
                }, { work_item_id }));
                if (ok) setRevising(false);
              }}
            >
              Apply Scope Revision
            </Button>
          </DialogFooter>
        </DialogFrame>
      )}
    </div>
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
    <DialogFrame isOpen onOpenChange={(open) => { if (!open && !action.busy) onClose(); }} size="small">
      <DialogHeader
        title={merge ? "Integrate Trunk" : "Record PR Handoff"}
        description={merge ? `Merge ${trunk.trunk_branch} into ${trunk.base_branch} in ${trunk.repo}.` : `Record the pull request for ${trunk.trunk_branch}.`}
      />
      <DialogBody className="flex flex-col gap-3">
        <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
        <ActorFields actor={actor} actors={actors} disabled={action.busy} />
        {!merge && <TextField label="Pull request URL" size="small" type="url" value={url} onChange={setUrl} isDisabled={action.busy} />}
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" onPress={onClose} isDisabled={action.busy}>Cancel</Button>
        <Button
          variant="primary"
          isDisabled={action.busy || !actor.actorId.trim() || (!merge && !webUrl(url.trim()))}
          onPress={async () => {
          const success = await action.perform(() => icmApi.integrateTrunk(workspaceId, run.id, trunk.repo, {
            mode, actor_id: actor.actorId.trim(), handoff_pr_url: merge ? null : webUrl(url.trim()),
          }, { work_item_id: run.work_item_id }));
          if (success) onClose();
        }}
        >{merge ? "Integrate (Merge)" : "Record PR Handoff"}</Button>
      </DialogFooter>
    </DialogFrame>
  );
}

function ManagedTaskCard({
  workspaceId,
  run,
  task,
  allTasks,
  tasksById,
  record,
  hasSession,
  executions,
  catalog,
  theme,
  expanded,
  highlighted,
  action,
  onToggle,
  onJumpToTask,
  onWatch,
  onReview,
  onReconcile,
}: {
  workspaceId: string;
  run: RunDetailDto;
  task: ManagedTask;
  allTasks: ManagedTask[];
  tasksById: ReadonlyMap<string, ManagedTask>;
  record?: TaskExecRecord;
  hasSession: boolean;
  executions: ReadonlyMap<string, NodeExecution>;
  catalog: WorkspaceCatalogDto | null;
  theme: "light" | "dark";
  expanded: boolean;
  highlighted: boolean;
  action: PanelAction;
  onToggle: () => void;
  onJumpToTask: (id: string) => void;
  onWatch: () => void;
  onReview: () => void;
  onReconcile: (decision: ReconcileTaskAction) => void;
}) {
  const { meta } = task;
  const owner = taskOwner(run.workflow, task);
  const originNode = run.workflow.nodes.find((n) => n.id === meta.origin_node_id);
  const executors = useMemo(() => run.workflow.nodes.filter((n) => n.profile === "execution"), [run.workflow.nodes]);
  const execution = owner && executions.get(owner.id);
  const locked = isTaskLocked(task, record);
  const severity = effectiveSeverity(task);
  const autoWork = effectiveAutoWork(task);
  const agentConfig = effectiveAgentConfig(task);
  const blockingDeps = useMemo(() => getBlockingDeps(task, tasksById), [task, tasksById]);
  const hasBlockingDeps = blockingDeps.length > 0;
  const stopped = isTaskStopped(task, record);
  const waitingToRun = meta.status === "open" || meta.status === "assigned";
  const canRun = Boolean(
    (waitingToRun || stopped)
      && execution
      && owner?.profile === "execution"
      && execution.status === "running"
      && !immutableTaskStates.has(meta.status)
      && !["running", "awaiting_review", "conflict"].includes(record?.status ?? "")
      && !hasBlockingDeps,
  );
  const showActiveSession = meta.status === "in_progress" || record?.status === "running";
  const showDoneSession = meta.status === "done";
  const query = { work_item_id: run.work_item_id };

  const [editingSpec, setEditingSpec] = useState(false);
  const [draftTitle, setDraftTitle] = useState(meta.title);
  const [draftBody, setDraftBody] = useState(task.body);
  const [orderInput, setOrderInput] = useState(meta.order != null ? String(meta.order) : "");
  const [groupInput, setGroupInput] = useState(meta.task_group ?? "");

  useEffect(() => {
    setOrderInput(meta.order != null ? String(meta.order) : "");
  }, [meta.order]);

  useEffect(() => {
    setGroupInput(meta.task_group ?? "");
  }, [meta.task_group]);

  useEffect(() => {
    if (!editingSpec) {
      setDraftTitle(meta.title);
      setDraftBody(task.body);
    }
  }, [meta.title, task.body, editingSpec]);

  useEffect(() => {
    if (locked && editingSpec) setEditingSpec(false);
  }, [locked, editingSpec]);

  const patchTask = useCallback(
    (payload: UpdateManagedTaskRequest) =>
      action.perform(() => icmApi.updateTask(workspaceId, run.id, meta.id, payload, query)),
    [action, workspaceId, run.id, meta.id, run.work_item_id],
  );

  const commitOrder = () => {
    const trimmed = orderInput.trim();
    if (trimmed === "") {
      if (meta.order != null) void patchTask({ order: null });
      return;
    }
    const parsed = Number.parseInt(trimmed, 10);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed !== meta.order) {
      void patchTask({ order: parsed });
    } else {
      setOrderInput(meta.order != null ? String(meta.order) : "");
    }
  };

  const commitGroup = () => {
    const trimmed = groupInput.trim();
    if (trimmed !== (meta.task_group ?? "")) {
      void patchTask({ task_group: trimmed });
    }
  };

  const diffStats = record?.diff_stats;

  return (
    <article
      id={`icm-task-${meta.id}`}
      className={cx(
        "flex flex-col rounded-panel border bg-surface transition-colors",
        highlighted ? "border-ink ring-1 ring-ink/15" : "border-line",
      )}
    >
      {/* Header row */}
      <div className="flex flex-col gap-2 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={onToggle}
            className="group/task flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-ink"
          >
            <RiArrowDownSLine
              aria-hidden
              className={cx(
                "size-4 shrink-0 text-ink-soft transition-[transform,color] duration-150 group-hover/task:text-ink",
                !expanded && "-rotate-90",
              )}
            />
            <span className="truncate text-heading text-ink">{meta.title}</span>
            <span className="shrink-0 font-mono text-caption text-ink-soft">{meta.id}</span>
          </button>
          <div className="flex flex-wrap items-center gap-1.5">
            {diffStats && (
              <span className="inline-flex items-center gap-1 rounded-full border border-line bg-ground px-2 py-0.5 font-mono text-micro tabular-nums text-ink-soft">
                {diffStats.files_changed}f
                <span className="text-ink">+{diffStats.additions}</span>
                <span className="text-fail">−{diffStats.deletions}</span>
              </span>
            )}
            <TaskBadges task={task} record={record} />
          </div>
        </div>

        {/* Summary meta row */}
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
          <span>{owner ? owner.name : "Executor unresolved"}</span>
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

        {record?.last_error && (
          <p className="break-all ps-6 text-compact font-normal text-fail">{record.last_error}</p>
        )}

        {record?.status === "interrupted" && (
          <div className="ms-6 flex flex-col gap-1 rounded-card bg-ink/6 p-3 text-compact font-normal text-ink">
            <p>Worktree: {record.dirty_worktree ? "Uncommitted changes" : "No uncommitted changes recorded"}</p>
            {record.worktree_path && <p className="break-all font-mono">{record.worktree_path}</p>}
            <p>Existing commits: {record.existing_commits.join(", ") || "None recorded"}</p>
          </div>
        )}

        {/* Action row */}
        <div className="flex flex-wrap items-center gap-2 ps-6 pt-0.5">
          {meta.status === "reconciliation_required" ? (
            (["retain", "rework", "cancel"] as const).map((decision) => (
              <Button key={decision} variant="secondary" size="small" isDisabled={action.busy} onPress={() => onReconcile(decision)}>
                {readable(decision)}
              </Button>
            ))
          ) : showActiveSession ? (
            <Button
              variant="secondary"
              size="small"
              icon={RiTerminalBoxLine}
              isDisabled={!hasSession}
              tip={!hasSession ? "No active session recorded for this task" : undefined}
              onPress={onWatch}
            >
              {stopped ? "Task Session" : "Active Session"}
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
              Task Session
            </Button>
          ) : null}
          {(waitingToRun || stopped) && (
            <Button
              variant="secondary"
              size="small"
              icon={RiPlayLine}
              isDisabled={action.busy || !canRun}
              tip={hasBlockingDeps ? `Blocked by: ${blockingDeps.join(", ")}` : undefined}
              onPress={() => {
                if (execution) {
                  void action.perform(() =>
                    icmApi.executeTask(workspaceId, run.id, meta.id, { expected_attempt: execution.attempt }, query),
                  );
                }
              }}
            >
              {stopped ? "Run again" : "Run"}
            </Button>
          )}
          {record?.branch && (
            <Button variant="secondary" size="small" icon={RiGitBranchLine} onPress={onReview}>
              {record.status === "awaiting_review" || record.status === "conflict" ? "View Diff & Merge" : "View Diff"}
            </Button>
          )}
        </div>
      </div>

      {/* Expanded detail */}
      {expanded && (
        <div className="flex flex-col border-t border-line">
          {/* Settings section */}
          <section className="flex flex-col gap-3 px-4 py-3.5 sm:px-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-caption font-semibold uppercase tracking-wide text-ink-soft">
                Task settings
              </h4>
              {locked ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-line bg-ground px-2.5 py-0.5 text-micro text-ink-soft">
                  <RiLockLine aria-hidden className="size-3.5 shrink-0" />
                  {taskLockReason(task, record)}
                </span>
              ) : (
                <span className="text-micro font-normal text-ink-soft">
                  Editable until execution starts
                </span>
              )}
            </div>

            {locked ? (
              <div className="flex flex-col gap-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Tag tone={priorityTone(meta.priority)}>
                    Priority: {readable(meta.priority)}
                  </Tag>
                  <Tag tone={severityTone(severity)}>
                    Severity: {readable(severity)}
                  </Tag>
                  {meta.order != null && (
                    <Tag>Order: {meta.order}</Tag>
                  )}
                  <Tag>
                    Auto-work: {autoWork ? "On" : "Off"}
                  </Tag>
                  <Tag>
                    Executor: {owner?.name ?? meta.executor_node_id ?? "Unassigned"}
                  </Tag>
                  <Tag>
                    Agent: {formatAgentSummary(agentConfig)}
                  </Tag>
                </div>
                <TaskDependencyPicker
                  taskId={meta.id}
                  allTasks={allTasks}
                  selected={meta.depends_on}
                  editable={false}
                  onChange={() => undefined}
                  onJump={onJumpToTask}
                />
              </div>
            ) : (
              <div className="flex flex-col gap-3.5">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <Choice<ManagedTaskPriority>
                    label="Priority"
                    value={meta.priority}
                    options={PRIORITY_OPTIONS}
                    disabled={action.busy}
                    onChange={(priority) => void patchTask({ priority })}
                  />
                  <Choice<ManagedTaskSeverity>
                    label="Severity"
                    value={severity}
                    options={SEVERITY_OPTIONS}
                    disabled={action.busy}
                    onChange={(nextSeverity) => void patchTask({ severity: nextSeverity })}
                  />
                  <TextField
                    label="Order"
                    size="small"
                    type="number"
                    placeholder="Auto"
                    value={orderInput}
                    isDisabled={action.busy}
                    onChange={setOrderInput}
                    onBlur={commitOrder}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
                    }}
                  />
                  <div className="flex flex-col justify-end gap-1.5 pb-1">
                    <span className="text-caption text-ink-soft">Auto-work</span>
                    <div className="flex h-8 items-center gap-2">
                      <Switch
                        aria-label={`Toggle auto-work for ${meta.id}`}
                        isSelected={autoWork}
                        isDisabled={action.busy}
                        onChange={(checked) => void patchTask({ auto_work: checked })}
                      />
                      <span className="text-caption font-normal text-ink-soft">
                        {autoWork ? "Auto" : "Manual"}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Choice
                    label="Executor"
                    value={meta.executor_node_id ?? ""}
                    options={[
                      ["", "Unassigned"],
                      ...executors.map(({ id, name }): [string, string] => [id, name]),
                    ]}
                    disabled={action.busy}
                    onChange={(executor_node_id) => void patchTask({ executor_node_id })}
                  />
                  <TextField
                    label="Task group"
                    size="small"
                    placeholder="Optional group"
                    value={groupInput}
                    isDisabled={action.busy}
                    onChange={setGroupInput}
                    onBlur={commitGroup}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
                    }}
                  />
                </div>

                <TaskAgentConfigField
                  value={agentConfig}
                  catalog={catalog}
                  disabled={action.busy}
                  onChange={(nextConfig) => void patchTask({ agent_config: nextConfig })}
                />

                <TaskDependencyPicker
                  taskId={meta.id}
                  allTasks={allTasks}
                  selected={meta.depends_on}
                  editable
                  disabled={action.busy}
                  onChange={(depends_on) => void patchTask({ depends_on })}
                  onJump={onJumpToTask}
                />
              </div>
            )}
          </section>

          {/* Specification section */}
          <section className="flex flex-col gap-3 border-t border-line px-4 py-3.5 sm:px-6">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-caption font-semibold uppercase tracking-wide text-ink-soft">
                Specification
              </h4>
              {!locked && !editingSpec && (
                <Button
                  variant="secondary"
                  size="small"
                  icon={RiEditLine}
                  isDisabled={action.busy}
                  onPress={() => {
                    setDraftTitle(meta.title);
                    setDraftBody(task.body);
                    setEditingSpec(true);
                  }}
                >
                  Edit
                </Button>
              )}
            </div>

            {editingSpec ? (
              <div className="flex flex-col gap-3">
                <TextField
                  label="Title"
                  size="small"
                  value={draftTitle}
                  isDisabled={action.busy}
                  onChange={setDraftTitle}
                />
                <TextField
                  label="Description (Markdown)"
                  size="small"
                  rows={8}
                  value={draftBody}
                  isDisabled={action.busy}
                  onChange={setDraftBody}
                />
                <div className="flex items-center justify-end gap-2">
                  <Button
                    variant="secondary"
                    size="small"
                    isDisabled={action.busy}
                    onPress={() => {
                      setDraftTitle(meta.title);
                      setDraftBody(task.body);
                      setEditingSpec(false);
                    }}
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    size="small"
                    isDisabled={action.busy || !draftTitle.trim()}
                    onPress={async () => {
                      const ok = await patchTask({
                        title: draftTitle.trim(),
                        body: draftBody,
                      });
                      if (ok) setEditingSpec(false);
                    }}
                  >
                    Save
                  </Button>
                </div>
              </div>
            ) : task.body.trim() ? (
              <RichMarkdown content={task.body} theme={theme} />
            ) : (
              <p className="text-compact font-normal text-ink-soft">No task description provided.</p>
            )}
          </section>

          {/* Details metadata section */}
          <section className="flex flex-col gap-2.5 border-t border-line px-4 py-3.5 sm:px-6">
            <h4 className="text-caption font-semibold uppercase tracking-wide text-ink-soft">
              Details
            </h4>
            <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5 text-caption font-normal sm:grid-cols-[auto_1fr_auto_1fr]">
              <dt className="text-ink-soft">Origin</dt>
              <dd className="text-ink">
                {originNode?.name ?? meta.origin_node_id} (attempt {meta.origin_attempt}, epoch {meta.origin_epoch})
              </dd>
              <dt className="text-ink-soft">Executor</dt>
              <dd className="text-ink">{owner?.name ?? meta.executor_node_id ?? "Unassigned"}</dd>
              {meta.target_repo && (
                <>
                  <dt className="text-ink-soft">Target repo</dt>
                  <dd className="font-mono text-ink">{meta.target_repo}</dd>
                </>
              )}
              {record?.branch && (
                <>
                  <dt className="text-ink-soft">Branch</dt>
                  <dd className="break-all font-mono text-ink">{record.branch}</dd>
                </>
              )}
              {record && (
                <>
                  <dt className="text-ink-soft">Exec attempt</dt>
                  <dd className="tabular-nums text-ink">
                    {record.task_exec_attempt} (node attempt {record.executor_attempt})
                  </dd>
                </>
              )}
              <dt className="text-ink-soft">Created</dt>
              <dd className="tabular-nums text-ink">{formatTimestamp(meta.created_at)}</dd>
              <dt className="text-ink-soft">Updated</dt>
              <dd className="tabular-nums text-ink">{formatTimestamp(meta.updated_at)}</dd>
            </dl>
            {meta.target_paths.length > 0 && (
              <div className="flex flex-col gap-1 pt-1">
                <span className="text-caption font-normal text-ink-soft">Target paths</span>
                <div className="flex flex-wrap gap-1.5">
                  {meta.target_paths.map((p) => (
                    <span
                      key={p}
                      className="break-all rounded-md border border-line bg-ground px-2 py-0.5 font-mono text-micro font-normal text-ink"
                    >
                      {p}
                    </span>
                  ))}
                </div>
              </div>
            )}
            {meta.scope_exceptions.length > 0 && (
              <div className="flex flex-col gap-1 border-t border-line pt-2.5 text-caption font-normal">
                <span className="font-semibold text-ink-soft">Scope revisions</span>
                {meta.scope_exceptions.map((entry, idx) => (
                  <span key={idx} className="text-ink-soft">
                    {entry.actor_id} ({entry.actor_role}) — {entry.reason} [{entry.added_paths.join(", ")}]
                  </span>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </article>
  );
}

export function ManagedTaskPanel({
  workspaceId,
  run,
  tasks,
  executions,
  actors,
  refresh,
  highlightTaskId,
  onOpenTaskSession,
  onOpenTaskDiff,
}: PanelProps & {
  highlightTaskId?: string | null;
  onOpenTaskSession?: (taskId: string) => void;
  onOpenTaskDiff?: (taskId: string) => void;
}) {
  const theme = useThemeMode();
  const [create, setCreate] = useState(false);
  const [mapOpen, setMapOpen] = useState(false);
  const mapId = useId();
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [focusedTaskId, setFocusedTaskId] = useState<string | null>(highlightTaskId ?? null);
  const [reconcile, setReconcile] = useState<{ task: ManagedTask; decision: ReconcileTaskAction } | null>(null);
  const [delivery, setDelivery] = useState<{ trunk: TrunkState; mode: IntegrateMode } | null>(null);
  const [catalog, setCatalog] = useState<WorkspaceCatalogDto | null>(null);
  const [sessionTaskIds, setSessionTaskIds] = useState<Set<string>>(() => new Set());
  const actor = useActor(workspaceId);
  const action = useRunAction(refresh);
  const fade = useScrollFade();
  const query = { work_item_id: run.work_item_id };

  useEffect(() => {
    let active = true;
    icmApi.getWorkspaceCatalog(workspaceId).then(
      (res) => { if (active) setCatalog(res); },
      () => { if (active) setCatalog(null); },
    );
    return () => { active = false; };
  }, [workspaceId]);

  useEffect(() => {
    let active = true;
    icmApi.listRunSessions(workspaceId, run.id, { work_item_id: run.work_item_id }).then(
      (list) => {
        if (!active) return;
        const ids = new Set<string>();
        for (const sess of list) {
          if (sess.task_id) ids.add(sess.task_id);
        }
        setSessionTaskIds(ids);
      },
      () => { if (active) setSessionTaskIds(new Set()); },
    );
    return () => { active = false; };
  }, [workspaceId, run.id, run.work_item_id, run.updated_at]);

  const sortedTasks = useMemo(() => sortTasksBySchedule(tasks), [tasks]);
  const tasksById = useMemo(() => new Map(tasks.map((t) => [t.meta.id, t])), [tasks]);
  const hasDependencies = useMemo(() => tasks.some((t) => t.meta.depends_on.length > 0), [tasks]);
  const doneCount = useMemo(() => tasks.filter((t) => t.meta.status === "done").length, [tasks]);
  const blockedCount = useMemo(
    () =>
      tasks.filter(
        (t) => t.meta.status !== "done" && t.meta.status !== "cancelled" && getBlockingDeps(t, tasksById).length > 0,
      ).length,
    [tasks, tasksById],
  );

  const runnerActive = run.execution_state.active;
  const records = run.execution_state.tasks;
  const running = runnerActive || Object.values(records).some((record) => record.status === "running");
  const canStart = run.workflow.nodes.some((node) => node.profile === "execution" && executions.get(node.id)?.status === "running");
  const trunks = Object.values(run.execution_state.trunks);

  const jumpToTask = useCallback((id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: true }));
    setFocusedTaskId(id);
    requestAnimationFrame(() => {
      document.getElementById(`icm-task-${id}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
  }, []);

  useEffect(() => {
    if (!highlightTaskId) return;
    jumpToTask(highlightTaskId);
  }, [highlightTaskId, jumpToTask]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <Tag tone={running ? "outline" : "outline"}>
            {running ? "Execution active" : "Execution idle"}
          </Tag>
          {tasks.length > 0 && (
            <Tag tone={doneCount === tasks.length ? "soft" : "soft"} className="tabular-nums">
              {doneCount}/{tasks.length} done
            </Tag>
          )}
          {blockedCount > 0 && (
            <Tag tone="strong" className="tabular-nums">
              {blockedCount} blocked
            </Tag>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {hasDependencies && (
            <Button
              variant="secondary"
              size="small"
              icon={RiNodeTree}
              aria-controls={mapId}
              aria-expanded={mapOpen}
              onPress={() => setMapOpen((open) => !open)}
            >
              Dependency map
            </Button>
          )}
          {running ? (
            <Button
              variant="secondary"
              size="small"
              icon={RiStopLine}
              isDisabled={action.busy}
              onPress={() => void action.perform(() => icmApi.stopExecution(workspaceId, run.id, {}, query))}
            >
              Stop Execution
            </Button>
          ) : (
            <Button
              variant="secondary"
              size="small"
              icon={RiPlayLine}
              isDisabled={action.busy || !canStart}
              onPress={() => void action.perform(() => icmApi.startExecution(workspaceId, run.id, {}, query))}
            >
              Start Execution
            </Button>
          )}
          <Button
            variant="primary"
            size="small"
            icon={RiAddLine}
            isDisabled={action.busy || !executions.size || ["completed", "cancelled"].includes(run.status)}
            onPress={() => setCreate(true)}
          >
            Add Task
          </Button>
        </div>
      </header>
      <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
      <div className="relative min-h-0 flex-1">
        <div onScroll={fade.onScroll} className="h-full overflow-auto px-4 py-4 sm:px-6">
          <div className="mx-auto flex max-w-5xl flex-col gap-4">
            {hasDependencies && mapOpen && (
              <div id={mapId} className="rounded-panel border border-line bg-ground/40 p-4">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-caption font-semibold text-ink-soft">Task dependency map</span>
                  <span className="text-micro font-normal text-ink-soft">Queue sorted by Priority → Severity → Order → ID</span>
                </div>
                <RichMarkdown content={buildDependencyMermaid(sortedTasks)} theme={theme} stripLeadingH1={false} />
              </div>
            )}
            {!sortedTasks.length && (
              <p className="text-body text-ink-soft">No managed tasks in this run.</p>
            )}
            {sortedTasks.map((task) => (
              <ManagedTaskCard
                key={task.meta.id}
                workspaceId={workspaceId}
                run={run}
                task={task}
                allTasks={sortedTasks}
                tasksById={tasksById}
                record={records[task.meta.id]}
                hasSession={Boolean(records[task.meta.id]) || sessionTaskIds.has(task.meta.id)}
                executions={executions}
                catalog={catalog}
                theme={theme}
                expanded={Boolean(expandedIds[task.meta.id])}
                highlighted={focusedTaskId === task.meta.id}
                action={action}
                onToggle={() =>
                  setExpandedIds((prev) => ({ ...prev, [task.meta.id]: !prev[task.meta.id] }))
                }
                onJumpToTask={jumpToTask}
                onWatch={() => onOpenTaskSession?.(task.meta.id)}
                onReview={() => onOpenTaskDiff?.(task.meta.id)}
                onReconcile={(decision) => setReconcile({ task, decision })}
              />
            ))}
            <section className="flex flex-col gap-3 border-t border-line pt-4">
              <h3 className="text-title text-ink">Delivery / Trunk Integration</h3>
              {!trunks.length && (
                <p className="text-compact font-normal text-ink-soft">No delivery trunks have been created.</p>
              )}
              {trunks.map((trunk) => {
                const link = trunk.handoff_pr_url && webUrl(trunk.handoff_pr_url);
                return (
                  <article key={trunk.repo} className="flex flex-col gap-2 rounded-panel border border-line bg-surface p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="text-label text-ink">{trunk.repo}</h4>
                      <Tag tone={trunk.integrated ? "soft" : "outline"}>
                        {trunk.integrated ? "Integrated" : "Pending integration"}
                      </Tag>
                    </div>
                    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-compact font-normal">
                      <dt className="text-ink-soft">Base branch</dt>
                      <dd className="break-all font-mono text-ink">{trunk.base_branch}</dd>
                      <dt className="text-ink-soft">Trunk branch</dt>
                      <dd className="break-all font-mono text-ink">{trunk.trunk_branch}</dd>
                      <dt className="text-ink-soft">Merged tasks</dt>
                      <dd className="break-all text-ink">{trunk.merged_tasks.join(", ") || "None"}</dd>
                      <dt className="text-ink-soft">PR handoff</dt>
                      <dd className="break-all text-ink">
                        {link ? (
                          <a href={link} target="_blank" rel="noreferrer" className="text-ink underline">
                            {trunk.handoff_pr_url}
                          </a>
                        ) : (
                          trunk.handoff_pr_url || "None"
                        )}
                      </dd>
                    </dl>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="secondary"
                        size="small"
                        isDisabled={action.busy || trunk.integrated}
                        onPress={() => setDelivery({ trunk, mode: "merge" })}
                      >
                        Integrate (Merge)
                      </Button>
                      <Button
                        variant="secondary"
                        size="small"
                        isDisabled={action.busy}
                        onPress={() => setDelivery({ trunk, mode: "pr_export" })}
                      >
                        Record PR Handoff
                      </Button>
                    </div>
                  </article>
                );
              })}
            </section>
          </div>
        </div>
        <ScrollFade progress={fade.progress} on="ground" />
      </div>
      {create && (
        <AddTaskModal
          workspaceId={workspaceId}
          run={run}
          tasks={sortedTasks}
          executions={executions}
          catalog={catalog}
          refresh={refresh}
          onClose={() => setCreate(false)}
        />
      )}
      {delivery && (
        <DeliveryModal
          selection={delivery}
          workspaceId={workspaceId}
          run={run}
          actors={actors}
          action={action}
          onClose={() => setDelivery(null)}
        />
      )}
      {reconcile && (
        <DialogFrame isOpen onOpenChange={(open) => { if (!open && !action.busy) setReconcile(null); }} size="small">
          <DialogHeader title={`${readable(reconcile.decision)} Managed Task`} description={reconcile.task.meta.title} />
          <DialogBody className="flex flex-col gap-3">
            <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
            <ActorFields actors={actors} actor={actor} disabled={action.busy} />
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" isDisabled={action.busy} onPress={() => setReconcile(null)}>Close</Button>
            <Button
              variant="primary"
              isDisabled={action.busy || !actor.actorId.trim()}
              onPress={async () => {
                const ok = await action.perform(() =>
                  icmApi.reconcileTask(
                    workspaceId,
                    run.id,
                    reconcile.task.meta.id,
                    { action: reconcile.decision, actor_id: actor.actorId.trim() },
                    query,
                  ),
                );
                if (ok) setReconcile(null);
              }}
            >
              {reconcile.decision === "cancel" ? "Cancel Task" : readable(reconcile.decision)}
            </Button>
          </DialogFooter>
        </DialogFrame>
      )}
    </div>
  );
}
