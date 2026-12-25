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
import { useThemeMode } from "@/components/application/theme/theme-toggle";
import { Chip } from "@/components/base/badges/chip";
import { Button } from "@/components/base/buttons/button";
import { ButtonGroup, ButtonGroupItem } from "@/components/base/buttons/button-group";
import { Input } from "@/components/base/input/input";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { Select, SelectItem } from "@/components/base/select/select";
import { Spinner } from "@/components/base/spinner/spinner";
import { Switch } from "@/components/base/switch/switch";
import { Textarea } from "@/components/base/textarea/textarea";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { cx } from "@/utils/cx";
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
import { TrunkCheckChip } from "./TrunkCheckChip";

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

function priorityColor(priority: ManagedTaskPriority) {
  switch (priority) {
    case "critical": return "rose" as const;
    case "high": return "orange" as const;
    case "medium": return "neutral" as const;
    case "low": return "soft" as const;
  }
}

function severityColor(severity: ManagedTaskSeverity) {
  switch (severity) {
    case "critical": return "rose" as const;
    case "major": return "yellow" as const;
    case "minor": return "soft" as const;
    case "trivial": return "soft" as const;
  }
}

function taskStatusColor(status: ManagedTask["meta"]["status"]) {
  switch (status) {
    case "done": return "lime" as const;
    case "in_progress": return "blue" as const;
    case "in_review": return "purple" as const;
    case "reconciliation_required": return "yellow" as const;
    case "blocked": return "orange" as const;
    case "cancelled": return "soft" as const;
    default: return "neutral" as const;
  }
}

function execStatusColor(status: TaskExecRecord["status"]) {
  switch (status) {
    case "running": return "blue" as const;
    case "awaiting_review": return "purple" as const;
    case "merged": return "lime" as const;
    case "conflict":
    case "failed": return "rose" as const;
    case "interrupted": return "orange" as const;
    default: return "soft" as const;
  }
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
        "overflow-auto rounded-xl border border-separator-border bg-background-secondary-default font-mono text-caption-1-regular",
        !flush && "max-h-96",
      )}
    >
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

export function TaskBadges({ task, record }: { task: ManagedTask; record?: TaskExecRecord }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {task.meta.task_group && <Chip variant="caption" color="cyan">{task.meta.task_group}</Chip>}
      <Chip variant="caption" color={taskStatusColor(task.meta.status)}>
        {readable(task.meta.status)}
      </Chip>
      {record && (
        <Chip variant="caption" color={execStatusColor(record.status)}>
          {readable(record.status)}
        </Chip>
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
        <span className="text-caption-1-medium text-text-secondary">Agent</span>
        <ButtonGroup size="small">
          <ButtonGroupItem
            size="small"
            selected={!isCustom}
            disabled={disabled}
            onClick={() => {
              if (isCustom) onChange({ mode: "default", agent: null, model: null, thinking_level: null });
            }}
          >
            Default
          </ButtonGroupItem>
          <ButtonGroupItem
            size="small"
            selected={isCustom}
            disabled={disabled}
            onClick={() => {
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
          </ButtonGroupItem>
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
          <span className="text-caption-1-regular text-text-tertiary">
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
        "inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-caption-1-medium transition-colors",
        satisfied
          ? "border-separator-border bg-notification-success-background/40 text-notification-success-foreground"
          : missing || cancelled
            ? "border-separator-border bg-status-rose-background/40 text-status-rose-text"
            : "border-separator-border bg-background-secondary-default text-text-primary",
      )}
    >
      {satisfied ? (
        <RiCheckboxCircleFill aria-hidden className="size-3.5 shrink-0" />
      ) : missing || cancelled ? (
        <RiErrorWarningLine aria-hidden className="size-3.5 shrink-0" />
      ) : (
        <RiTimeLine aria-hidden className="size-3.5 shrink-0 text-foreground-icon-tertiary" />
      )}
      {onJump && target ? (
        <button
          type="button"
          onClick={() => onJump(depId)}
          title={target.meta.title}
          className="cursor-pointer truncate font-mono outline-none hover:underline focus-visible:ring-2 focus-visible:ring-border-focus-ring"
        >
          {depId}
        </button>
      ) : (
        <span className="truncate font-mono">{depId}</span>
      )}
      <span className="text-caption-2-regular opacity-80">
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
        <span className="me-1 text-caption-1-medium text-text-secondary">Dependencies</span>
        {selected.length === 0 ? (
          <span className="text-caption-1-regular text-text-tertiary">None</span>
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
            aria-label="Add dependency"
            size="sm"
            selectedKey={null}
            placeholder="+ Add dependency…"
            isDisabled={disabled}
            onSelectionChange={(key) => {
              if (typeof key !== "string" || !key) return;
              if (taskId && wouldCreateCycle(allTasks, taskId, key)) return;
              onChange([...selected, key]);
            }}
          >
            {candidates.map((cand) => {
              const cyclic = Boolean(taskId && wouldCreateCycle(allTasks, taskId, cand.meta.id));
              return (
                <SelectItem
                  key={cand.meta.id}
                  id={cand.meta.id}
                  isDisabled={cyclic}
                  textValue={`${cand.meta.id} ${cand.meta.title}`}
                >
                  <div className="flex flex-col gap-0.5 py-0.5">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-caption-1-medium text-text-primary">{cand.meta.id}</span>
                      <span className="text-caption-2-regular text-text-tertiary">
                        {cyclic ? "creates cycle" : readable(cand.meta.status)}
                      </span>
                    </div>
                    <span className="truncate text-caption-1-regular text-text-secondary">
                      {cand.meta.title}
                    </span>
                  </div>
                </SelectItem>
              );
            })}
          </Select>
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
    <Modal size="lg" isOpen onOpenChange={(open) => { if (!open && !action.busy) onClose(); }}>
      <ModalHeader title="New Managed Task" description="Create a run-scoped task with scheduling, agent, and dependency rules." />
      <ModalBody className="flex flex-col gap-4">
        <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
        <div className="flex flex-col gap-3">
          <Input label="Title" size="small" placeholder="Implement token refresh endpoint" value={title} onChange={setTitle} isDisabled={action.busy} />
          <Textarea label="Task description" size="small" rows={4} placeholder="Acceptance criteria, technical notes, and scope details…" value={body} onChange={setBody} isDisabled={action.busy} />
        </div>

        <div className="flex flex-col gap-3 border-t border-separator-border pt-3.5">
          <span className="text-caption-1-semibold text-text-secondary">Scheduling</span>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Choice<ManagedTaskPriority> label="Priority" value={priority} options={PRIORITY_OPTIONS} onChange={setPriority} disabled={action.busy} />
            <Choice<ManagedTaskSeverity> label="Severity" value={severity} options={SEVERITY_OPTIONS} onChange={setSeverity} disabled={action.busy} />
            <Input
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
              <span className="text-body-2-medium text-text-primary">Auto-work</span>
              <span className="text-caption-2-regular text-text-tertiary">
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

        <div className="flex flex-col gap-3 border-t border-separator-border pt-3.5">
          <span className="text-caption-1-semibold text-text-secondary">Routing & Agent</span>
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
          <Input label="Task group" size="small" value={taskGroup} onChange={setGroup} isDisabled={action.busy} />
          <TaskAgentConfigField value={agentConfig} catalog={catalog} disabled={action.busy} onChange={setAgentConfig} />
        </div>

        <div className="flex flex-col gap-3 border-t border-separator-border pt-3.5">
          <span className="text-caption-1-semibold text-text-secondary">Dependencies & Scope</span>
          <TaskDependencyPicker
            taskId={null}
            allTasks={tasks}
            selected={dependsOn}
            editable
            disabled={action.busy}
            onChange={setDependsOn}
          />
          <Input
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
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" disabled={action.busy} onClick={onClose}>Cancel</Button>
        <Button
          disabled={!title.trim() || !originExecution || !validOrder || action.busy}
          onClick={async () => {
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
      </ModalFooter>
    </Modal>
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
    <div className="flex min-h-0 flex-1 flex-col bg-background-primary-default">
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="flex flex-col gap-3">
          <ActionError error={action.error ?? readError} busy={action.busy} refresh={() => void action.reload()} />
          {loading && <Spinner size="sm" aria-label="Loading task diff" />}
          {diff && (
            <>
              <div className="flex flex-wrap items-center gap-2 text-body-2-regular">
                <span className="font-mono text-caption-1-regular text-text-secondary">
                  {diff.task_branch} → {diff.trunk_branch}
                </span>
                <span className="tabular-nums">
                  {diff.files_changed} files · <span className="text-status-lime-text">+{diff.additions}</span>{" "}
                  <span className="text-status-rose-text">−{diff.deletions}</span>
                </span>
                <Chip variant="caption" color="soft">Task exec {diff.task_exec_attempt}</Chip>
                <Chip variant="caption" color="soft">Node attempt {diff.executor_attempt}</Chip>
              </div>
              {!current && (
                <p className="text-body-2-regular text-status-yellow-text">
                  This diff does not match the current execution. Refresh before merging.
                </p>
              )}
              {diff.changed_files.length > 0 && (
                <ul className="flex flex-col gap-1 border-t border-separator-border pt-2.5 text-caption-1-regular font-mono text-text-secondary">
                  {diff.changed_files.map((path) => (
                    <li className="break-all" key={path}>{path}</li>
                  ))}
                </ul>
              )}
            </>
          )}
          {!!violations.length && (
            <div role="alert" className="flex flex-col gap-2 rounded-xl bg-notification-error-background p-3 text-notification-error-foreground">
              <h3 className="text-body-medium">Scope Violations Block Merge</h3>
              <ul className="list-disc ps-5 text-body-2-regular">
                {violations.map((path) => <li key={path} className="break-all">{path}</li>)}
              </ul>
            </div>
          )}
          {diff?.diff_text && <StructuredDiffView diffText={diff.diff_text} flush />}
          {!!task.meta.scope_exceptions.length && (
            <section className="flex flex-col gap-1.5 border-t border-separator-border pt-3">
              <h3 className="text-caption-1-semibold uppercase tracking-wide text-text-tertiary">Recorded Scope Revisions</h3>
              {task.meta.scope_exceptions.map((entry, index) => (
                <div key={index} className="text-caption-1-regular text-text-secondary">
                  {entry.actor_id} ({entry.actor_role}) · {entry.reason} · {entry.added_paths.join(", ")}
                </div>
              ))}
            </section>
          )}
          <div className="border-t border-separator-border pt-3">
            <ActorFields actors={actors} actor={actor} showRole disabled={action.busy} />
          </div>
        </div>
      </div>

      <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-separator-border bg-background-primary-default px-4 py-2.5">
        <Button variant="secondary" size="small" disabled={loading || action.busy} onClick={() => void loadLatest()}>
          Refresh Diff
        </Button>
        {!!violations.length && (
          <Button
            variant="secondary"
            size="small"
            disabled={!current || immutableTaskStates.has(task.meta.status) || action.busy}
            onClick={() => { setPaths(violations); setReason(""); setRevising(true); }}
          >
            Revise Scope
          </Button>
        )}
        <Button
          size="small"
          disabled={!canMerge || loading || action.busy || !actor.actorId.trim() || !actor.role.trim()}
          onClick={async () => {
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
        <Modal isOpen onOpenChange={(open) => { if (!open && !action.busy) setRevising(false); }}>
          <ModalHeader title="Revise Task Scope" description="Record a reason for each scope expansion. Repository target rules and hard exclusions still apply." />
          <ModalBody className="flex flex-col gap-3">
            <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
            <ActorFields actors={actors} actor={actor} showRole disabled={action.busy} />
            <div inert={action.busy}><Lines label="Paths to add" value={paths} onChange={setPaths} /></div>
            <Textarea label="Reason" rows={3} size="small" value={reason} onChange={setReason} isDisabled={action.busy} />
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" disabled={action.busy} onClick={() => setRevising(false)}>Cancel</Button>
            <Button
              disabled={!current || action.busy || !reason.trim() || !actor.actorId.trim() || !actor.role.trim()
                || !paths.some((path) => path.trim())}
              onClick={async () => {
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
          </ModalFooter>
        </Modal>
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
        "flex flex-col rounded-2xl border bg-background-primary-default transition-colors",
        highlighted ? "border-text-primary ring-1 ring-text-primary/15" : "border-separator-border",
      )}
    >
      {/* Header row */}
      <div className="flex flex-col gap-2 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={onToggle}
            className="group/task flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
          >
            <RiArrowDownSLine
              aria-hidden
              className={cx(
                "size-4 shrink-0 text-foreground-icon-tertiary transition-[transform,color] duration-150 group-hover/task:text-text-primary",
                !expanded && "-rotate-90",
              )}
            />
            <span className="truncate text-headline-semibold text-text-primary">{meta.title}</span>
            <span className="shrink-0 font-mono text-caption-1-medium text-text-tertiary">{meta.id}</span>
          </button>
          <div className="flex flex-wrap items-center gap-1.5">
            {diffStats && (
              <span className="inline-flex items-center gap-1 rounded-full border border-separator-border bg-background-secondary-default px-2 py-0.5 font-mono text-caption-2-medium tabular-nums text-text-secondary">
                {diffStats.files_changed}f
                <span className="text-status-lime-text">+{diffStats.additions}</span>
                <span className="text-status-rose-text">−{diffStats.deletions}</span>
              </span>
            )}
            <TaskBadges task={task} record={record} />
          </div>
        </div>

        {/* Summary meta row */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 ps-6 text-caption-1-regular text-text-secondary">
          <span className="inline-flex items-center gap-1">
            Priority <strong className="font-medium text-text-primary">{readable(meta.priority)}</strong>
          </span>
          <span className="inline-flex items-center gap-1">
            Severity <strong className="font-medium text-text-primary">{readable(severity)}</strong>
          </span>
          {meta.order != null && (
            <span className="font-mono text-text-primary">#{meta.order}</span>
          )}
          <span>{owner ? owner.name : "Executor unresolved"}</span>
          {!autoWork && (
            <Chip variant="caption" color="soft">Manual only</Chip>
          )}
          {agentConfig.mode === "custom" && agentConfig.agent && (
            <Chip variant="caption" color="soft">{formatAgentSummary(agentConfig)}</Chip>
          )}
          {hasBlockingDeps && (
            <Chip variant="caption" color="orange" title={`Waiting on: ${blockingDeps.join(", ")}`}>
              Blocked by {blockingDeps.length}
            </Chip>
          )}
          {!hasBlockingDeps && meta.depends_on.length > 0 && (
            <Chip variant="caption" color="lime">
              {meta.depends_on.length} dep{meta.depends_on.length === 1 ? "" : "s"} done
            </Chip>
          )}
        </div>

        {record?.last_error && (
          <p className="break-all ps-6 text-body-2-regular text-text-error-primary">{record.last_error}</p>
        )}

        {record?.status === "interrupted" && (
          <div className="ms-6 flex flex-col gap-1 rounded-xl bg-status-yellow-background p-3 text-body-2-regular text-status-yellow-text">
            <p>Worktree: {record.dirty_worktree ? "Uncommitted changes" : "No uncommitted changes recorded"}</p>
            {record.worktree_path && <p className="break-all font-mono">{record.worktree_path}</p>}
            <p>Existing commits: {record.existing_commits.join(", ") || "None recorded"}</p>
          </div>
        )}

        {/* Action row */}
        <div className="flex flex-wrap items-center gap-2 ps-6 pt-0.5">
          {meta.status === "reconciliation_required" ? (
            (["retain", "rework", "cancel"] as const).map((decision) => (
              <Button key={decision} variant="secondary" size="small" disabled={action.busy} onClick={() => onReconcile(decision)}>
                {readable(decision)}
              </Button>
            ))
          ) : showActiveSession ? (
            <Button
              variant="secondary"
              size="small"
              leadingIcon={RiTerminalBoxLine}
              disabled={!hasSession}
              title={!hasSession ? "No active session recorded for this task" : undefined}
              onClick={onWatch}
            >
              {stopped ? "Task Session" : "Active Session"}
            </Button>
          ) : showDoneSession ? (
            <Button
              variant="secondary"
              size="small"
              leadingIcon={RiTerminalBoxLine}
              disabled={!hasSession}
              title={!hasSession ? "No execution session recorded for this task" : undefined}
              onClick={onWatch}
            >
              Task Session
            </Button>
          ) : null}
          {(waitingToRun || stopped) && (
            <Button
              variant="secondary"
              size="small"
              leadingIcon={RiPlayLine}
              disabled={action.busy || !canRun}
              title={hasBlockingDeps ? `Blocked by: ${blockingDeps.join(", ")}` : undefined}
              onClick={() => {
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
            <Button variant="secondary" size="small" leadingIcon={RiGitBranchLine} onClick={onReview}>
              {record.status === "awaiting_review" || record.status === "conflict" ? "View Diff & Merge" : "View Diff"}
            </Button>
          )}
        </div>
      </div>

      {/* Expanded detail */}
      {expanded && (
        <div className="flex flex-col border-t border-separator-border">
          {/* Settings section */}
          <section className="flex flex-col gap-3 px-4 py-3.5 sm:px-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-caption-1-semibold uppercase tracking-wide text-text-tertiary">
                Task settings
              </h4>
              {locked ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-separator-border bg-background-secondary-default px-2.5 py-0.5 text-caption-2-medium text-text-secondary">
                  <RiLockLine aria-hidden className="size-3.5 shrink-0" />
                  {taskLockReason(task, record)}
                </span>
              ) : (
                <span className="text-caption-2-regular text-text-tertiary">
                  Editable until execution starts
                </span>
              )}
            </div>

            {locked ? (
              <div className="flex flex-col gap-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Chip variant="caption" color={priorityColor(meta.priority)}>
                    Priority: {readable(meta.priority)}
                  </Chip>
                  <Chip variant="caption" color={severityColor(severity)}>
                    Severity: {readable(severity)}
                  </Chip>
                  {meta.order != null && (
                    <Chip variant="caption" color="soft">Order: {meta.order}</Chip>
                  )}
                  <Chip variant="caption" color="soft">
                    Auto-work: {autoWork ? "On" : "Off"}
                  </Chip>
                  <Chip variant="caption" color="soft">
                    Executor: {owner?.name ?? meta.executor_node_id ?? "Unassigned"}
                  </Chip>
                  <Chip variant="caption" color="soft">
                    Agent: {formatAgentSummary(agentConfig)}
                  </Chip>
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
                  <Input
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
                    <span className="text-caption-1-medium text-text-secondary">Auto-work</span>
                    <div className="flex h-8 items-center gap-2">
                      <Switch
                        aria-label={`Toggle auto-work for ${meta.id}`}
                        isSelected={autoWork}
                        isDisabled={action.busy}
                        onChange={(checked) => void patchTask({ auto_work: checked })}
                      />
                      <span className="text-caption-1-regular text-text-secondary">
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
                  <Input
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
          <section className="flex flex-col gap-3 border-t border-separator-border px-4 py-3.5 sm:px-6">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-caption-1-semibold uppercase tracking-wide text-text-tertiary">
                Specification
              </h4>
              {!locked && !editingSpec && (
                <Button
                  variant="secondary"
                  size="small"
                  leadingIcon={RiEditLine}
                  disabled={action.busy}
                  onClick={() => {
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
                <Input
                  label="Title"
                  size="small"
                  value={draftTitle}
                  isDisabled={action.busy}
                  onChange={setDraftTitle}
                />
                <Textarea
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
                    disabled={action.busy}
                    onClick={() => {
                      setDraftTitle(meta.title);
                      setDraftBody(task.body);
                      setEditingSpec(false);
                    }}
                  >
                    Cancel
                  </Button>
                  <Button
                    size="small"
                    disabled={action.busy || !draftTitle.trim()}
                    onClick={async () => {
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
              <p className="text-body-2-regular text-text-tertiary">No task description provided.</p>
            )}
          </section>

          {/* Details metadata section */}
          <section className="flex flex-col gap-2.5 border-t border-separator-border px-4 py-3.5 sm:px-6">
            <h4 className="text-caption-1-semibold uppercase tracking-wide text-text-tertiary">
              Details
            </h4>
            <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5 text-caption-1-regular sm:grid-cols-[auto_1fr_auto_1fr]">
              <dt className="text-text-tertiary">Origin</dt>
              <dd className="text-text-primary">
                {originNode?.name ?? meta.origin_node_id} (attempt {meta.origin_attempt}, epoch {meta.origin_epoch})
              </dd>
              <dt className="text-text-tertiary">Executor</dt>
              <dd className="text-text-primary">{owner?.name ?? meta.executor_node_id ?? "Unassigned"}</dd>
              {meta.target_repo && (
                <>
                  <dt className="text-text-tertiary">Target repo</dt>
                  <dd className="font-mono text-text-primary">{meta.target_repo}</dd>
                </>
              )}
              {record?.branch && (
                <>
                  <dt className="text-text-tertiary">Branch</dt>
                  <dd className="break-all font-mono text-text-primary">{record.branch}</dd>
                </>
              )}
              {record && (
                <>
                  <dt className="text-text-tertiary">Exec attempt</dt>
                  <dd className="tabular-nums text-text-primary">
                    {record.task_exec_attempt} (node attempt {record.executor_attempt})
                  </dd>
                </>
              )}
              <dt className="text-text-tertiary">Created</dt>
              <dd className="tabular-nums text-text-primary">{formatTimestamp(meta.created_at)}</dd>
              <dt className="text-text-tertiary">Updated</dt>
              <dd className="tabular-nums text-text-primary">{formatTimestamp(meta.updated_at)}</dd>
            </dl>
            {meta.target_paths.length > 0 && (
              <div className="flex flex-col gap-1 pt-1">
                <span className="text-caption-1-regular text-text-tertiary">Target paths</span>
                <div className="flex flex-wrap gap-1.5">
                  {meta.target_paths.map((p) => (
                    <span
                      key={p}
                      className="break-all rounded-md border border-separator-border bg-background-secondary-default px-2 py-0.5 font-mono text-caption-2-regular text-text-primary"
                    >
                      {p}
                    </span>
                  ))}
                </div>
              </div>
            )}
            {meta.scope_exceptions.length > 0 && (
              <div className="flex flex-col gap-1 border-t border-separator-border pt-2.5 text-caption-1-regular">
                <span className="font-semibold text-text-secondary">Scope revisions</span>
                {meta.scope_exceptions.map((entry, idx) => (
                  <span key={idx} className="text-text-secondary">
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
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-separator-border bg-background-primary-default px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <Chip variant="caption" color={running ? "blue" : "neutral"}>
            {running ? "Execution active" : "Execution idle"}
          </Chip>
          {tasks.length > 0 && (
            <Chip variant="caption" color={doneCount === tasks.length ? "lime" : "soft"} className="tabular-nums">
              {doneCount}/{tasks.length} done
            </Chip>
          )}
          {blockedCount > 0 && (
            <Chip variant="caption" color="orange" className="tabular-nums">
              {blockedCount} blocked
            </Chip>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {hasDependencies && (
            <Button
              variant="secondary"
              size="small"
              leadingIcon={RiNodeTree}
              aria-controls={mapId}
              aria-expanded={mapOpen}
              onClick={() => setMapOpen((open) => !open)}
            >
              Dependency map
            </Button>
          )}
          {running ? (
            <Button
              variant="secondary"
              size="small"
              leadingIcon={RiStopLine}
              disabled={action.busy}
              onClick={() => void action.perform(() => icmApi.stopExecution(workspaceId, run.id, {}, query))}
            >
              Stop Execution
            </Button>
          ) : (
            <Button
              variant="secondary"
              size="small"
              leadingIcon={RiPlayLine}
              disabled={action.busy || !canStart}
              onClick={() => void action.perform(() => icmApi.startExecution(workspaceId, run.id, {}, query))}
            >
              Start Execution
            </Button>
          )}
          <Button
            size="small"
            leadingIcon={RiAddLine}
            disabled={action.busy || !executions.size || ["completed", "cancelled"].includes(run.status)}
            onClick={() => setCreate(true)}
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
              <div id={mapId} className="rounded-2xl border border-separator-border bg-background-secondary-default/40 p-4">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-caption-1-semibold text-text-secondary">Task dependency map</span>
                  <span className="text-caption-2-regular text-text-tertiary">Queue sorted by Priority → Severity → Order → ID</span>
                </div>
                <RichMarkdown content={buildDependencyMermaid(sortedTasks)} theme={theme} stripLeadingH1={false} />
              </div>
            )}
            {!sortedTasks.length && (
              <p className="text-body-regular text-text-secondary">No managed tasks in this run.</p>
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
            <section className="flex flex-col gap-3 border-t border-separator-border pt-4">
              <h3 className="text-title-3-semibold text-text-primary">Delivery / Trunk Integration</h3>
              {!trunks.length && (
                <p className="text-body-2-regular text-text-secondary">No delivery trunks have been created.</p>
              )}
              {trunks.map((trunk) => {
                const link = trunk.handoff_pr_url && webUrl(trunk.handoff_pr_url);
                return (
                  <article key={trunk.repo} className="flex flex-col gap-2 rounded-2xl border border-separator-border bg-background-primary-default p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="text-body-medium text-text-primary">{trunk.repo}</h4>
                      <Chip variant="caption" color={trunk.integrated ? "lime" : "neutral"}>
                        {trunk.integrated ? "Integrated" : "Pending integration"}
                      </Chip>
                      {!trunk.integrated && <TrunkCheckChip check={run.trunk_checks[trunk.repo]} />}
                    </div>
                    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-body-2-regular">
                      <dt className="text-text-tertiary">Base branch</dt>
                      <dd className="break-all font-mono text-text-primary">{trunk.base_branch}</dd>
                      <dt className="text-text-tertiary">Trunk branch</dt>
                      <dd className="break-all font-mono text-text-primary">{trunk.trunk_branch}</dd>
                      <dt className="text-text-tertiary">Merged tasks</dt>
                      <dd className="break-all text-text-primary">{trunk.merged_tasks.join(", ") || "None"}</dd>
                      <dt className="text-text-tertiary">PR handoff</dt>
                      <dd className="break-all text-text-primary">
                        {link ? (
                          <a href={link} target="_blank" rel="noreferrer" className="text-accent-600 underline">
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
                        disabled={action.busy || trunk.integrated}
                        onClick={() => setDelivery({ trunk, mode: "merge" })}
                      >
                        Integrate (Merge)
                      </Button>
                      <Button
                        variant="secondary"
                        size="small"
                        disabled={action.busy}
                        onClick={() => setDelivery({ trunk, mode: "pr_export" })}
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
        <ScrollFade progress={fade.progress} surfaceClassName="from-background-full" />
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
        <Modal isOpen onOpenChange={(open) => { if (!open && !action.busy) setReconcile(null); }}>
          <ModalHeader title={`${readable(reconcile.decision)} Managed Task`} description={reconcile.task.meta.title} />
          <ModalBody className="flex flex-col gap-3">
            <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
            <ActorFields actors={actors} actor={actor} disabled={action.busy} />
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" disabled={action.busy} onClick={() => setReconcile(null)}>Close</Button>
            <Button
              disabled={action.busy || !actor.actorId.trim()}
              onClick={async () => {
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
          </ModalFooter>
        </Modal>
      )}
    </div>
  );
}
