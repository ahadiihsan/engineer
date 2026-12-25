import { useEffect, useState } from "react";
import { RiLockLine } from "@remixicon/react";
import { Choice, readable } from "../../fields";
import type { ManagedTask, ManagedTaskPriority, ManagedTaskSeverity, WorkspaceCatalogDto } from "../../types";
import { Switch } from "@/ds/Switch";
import { Tag } from "@/ds/Tag";
import { TextField } from "@/ds/TextField";
import { TaskAgentConfigField } from "./TaskAgentConfigField";
import { TaskDependencyPicker } from "./TaskDependencyPicker";
import {
  formatAgentSummary, PRIORITY_OPTIONS, priorityTone, SEVERITY_OPTIONS, severityTone, taskLockReason, type TaskView,
} from "./taskModel";
import type { TaskPatch } from "./taskPatch";

interface TaskSettingsProps {
  view: TaskView;
  allTasks: ManagedTask[];
  catalog: WorkspaceCatalogDto | null;
  busy: boolean;
  patch: TaskPatch;
  onJumpToTask: (id: string) => void;
}

/** How a task is scheduled and who works on it. Fixed once its work has started. */
export function TaskSettings(props: TaskSettingsProps) {
  const { task, record, locked } = props.view;
  return (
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
      {locked ? <LockedSettings {...props} /> : <EditableSettings {...props} />}
    </section>
  );
}

function LockedSettings({ view, allTasks, onJumpToTask }: TaskSettingsProps) {
  const { meta } = view.task;
  const { severity, autoWork, owner, agentConfig } = view;
  return (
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
  );
}

function EditableSettings({ view, allTasks, catalog, busy, patch, onJumpToTask }: TaskSettingsProps) {
  const { meta } = view.task;
  const { severity, autoWork, agentConfig, executors } = view;
  const [orderInput, setOrderInput] = useState(meta.order != null ? String(meta.order) : "");
  const [groupInput, setGroupInput] = useState(meta.task_group ?? "");

  useEffect(() => {
    setOrderInput(meta.order != null ? String(meta.order) : "");
  }, [meta.order]);

  useEffect(() => {
    setGroupInput(meta.task_group ?? "");
  }, [meta.task_group]);

  const commitOrder = () => {
    const trimmed = orderInput.trim();
    if (trimmed === "") {
      if (meta.order != null) void patch({ order: null });
      return;
    }
    const parsed = Number.parseInt(trimmed, 10);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed !== meta.order) {
      void patch({ order: parsed });
    } else {
      setOrderInput(meta.order != null ? String(meta.order) : "");
    }
  };

  const commitGroup = () => {
    const trimmed = groupInput.trim();
    if (trimmed !== (meta.task_group ?? "")) {
      void patch({ task_group: trimmed });
    }
  };

  return (
    <div className="flex flex-col gap-3.5">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Choice<ManagedTaskPriority>
          label="Priority"
          value={meta.priority}
          options={PRIORITY_OPTIONS}
          disabled={busy}
          onChange={(priority) => void patch({ priority })}
        />
        <Choice<ManagedTaskSeverity>
          label="Severity"
          value={severity}
          options={SEVERITY_OPTIONS}
          disabled={busy}
          onChange={(nextSeverity) => void patch({ severity: nextSeverity })}
        />
        <TextField
          label="Order"
          size="small"
          type="number"
          placeholder="Auto"
          value={orderInput}
          isDisabled={busy}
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
              isDisabled={busy}
              onChange={(checked) => void patch({ auto_work: checked })}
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
          disabled={busy}
          onChange={(executor_node_id) => void patch({ executor_node_id })}
        />
        <TextField
          label="Task group"
          size="small"
          placeholder="Optional group"
          value={groupInput}
          isDisabled={busy}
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
        disabled={busy}
        onChange={(nextConfig) => void patch({ agent_config: nextConfig })}
      />

      <TaskDependencyPicker
        taskId={meta.id}
        allTasks={allTasks}
        selected={meta.depends_on}
        editable
        disabled={busy}
        onChange={(depends_on) => void patch({ depends_on })}
        onJump={onJumpToTask}
      />
    </div>
  );
}
