import { RiCheckLine } from "@remixicon/react";
import { TextField } from "@/ds/TextField";
import { cx } from "@/ds/cx";
import { Choice, InfoTip, TipLabel } from "../../fields";
import type { ManagedTaskPolicy, TaskPolicy } from "../../types";
import { getManagedRole, initialManaged, managedRoleOptions, withManagedRole, type ManagedRole } from "./managedTasks";
import { NumberField } from "./NumberField";
import { SwitchWithTip } from "./SwitchWithTip";

function ManagedTaskSettings({ managed, role, existingGroups, updateManaged }: {
  managed: ManagedTaskPolicy;
  role: ManagedRole;
  existingGroups: string[];
  updateManaged: (patch: Partial<ManagedTaskPolicy>) => void;
}) {
  const showsCreate = role === "create" || role === "both";
  const showsRun = role === "run" || role === "both";

  return (
    <div className="flex flex-col gap-3 border-t border-line pt-3">
      <div className="flex flex-col gap-1.5">
        <TextField
          label={
            <TipLabel
              text="Task group (optional)"
              tip="Scopes tasks to a named group (e.g., backend or frontend) so parallel execution steps only pick up their own tasks. Leave blank to only pick up tasks that name this step."
            />
          }
          size="small"
          placeholder="e.g., backend"
          value={managed.task_group ?? ""}
          onChange={(task_group) => updateManaged({ task_group: task_group.trim() || null })}
        />
        {existingGroups.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-micro font-normal text-ink-soft">Existing:</span>
            {existingGroups.map((group) => {
              const selected = managed.task_group?.trim() === group;
              return (
                <button
                  key={group}
                  type="button"
                  onClick={() => updateManaged({ task_group: selected ? null : group })}
                  className={cx(
                    "cursor-pointer rounded-full border px-2 py-0.5 text-micro transition-colors duration-150",
                    selected
                      ? "border-ink bg-ink/4 text-ink"
                      : "border-line bg-surface text-ink-soft hover:border-ink/35 hover:text-ink",
                  )}
                >
                  {group}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className={cx("grid gap-3", showsCreate && showsRun ? "grid-cols-2" : "grid-cols-1")}>
        {showsCreate && (
          <NumberField
            label="Minimum tasks"
            tip="Minimum number of sub-tasks this step must create before it can finish."
            value={managed.min_tasks_required}
            min={0}
            onChange={(min_tasks_required) => updateManaged({ min_tasks_required })}
          />
        )}
        {showsRun && (
          <NumberField
            label="Max parallel tasks"
            tip="How many sub-tasks can execute concurrently in isolated worktrees."
            value={managed.max_parallel_tasks}
            min={1}
            onChange={(max_parallel_tasks) => updateManaged({ max_parallel_tasks })}
          />
        )}
      </div>

      <Choice<ManagedTaskPolicy["completion_rule"]["mode"]>
        label="When is this step done?"
        tip="Controls how this step decides its managed task work is complete."
        value={managed.completion_rule.mode}
        options={[
          ["all_done", "All done", "Completes automatically once every task in scope finishes."],
          ["explicit_complete", "Explicit complete", "Waits until the step is explicitly marked complete."],
        ]}
        onChange={(mode) => updateManaged({ completion_rule: mode === "all_done" ? { mode, allow_zero_done: false } : { mode } })}
      />
      {showsRun && managed.completion_rule.mode === "all_done" && (
        <SwitchWithTip
          isSelected={!!managed.completion_rule.allow_zero_done}
          onChange={(allow_zero_done) => updateManaged({ completion_rule: { mode: "all_done", allow_zero_done } })}
          label="Allow zero done"
          tip="When off, All done requires at least 1 completed task before this step can finish."
        />
      )}
    </div>
  );
}

/** Whether this step breaks work into sub-tasks, runs them, or both. */
export function ManagedTasksCard({ tasks, existingGroups, onChange }: {
  tasks: TaskPolicy;
  existingGroups: string[];
  onChange: (next: TaskPolicy) => void;
}) {
  const managed = tasks.managed_tasks;
  const role = getManagedRole(managed);

  function updateManaged(patch: Partial<ManagedTaskPolicy>) {
    onChange({
      ...tasks,
      managed_tasks: { ...initialManaged, ...managed, ...patch },
    });
  }

  return (
    <div className="flex flex-col gap-2.5 rounded-card border border-line bg-ground/30 p-3.5">
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <h4 className="text-compact text-ink">Sub-tasks (Managed tasks)</h4>
          <InfoTip
            label="About Sub-tasks"
            text="Use this when one step breaks work into multiple tickets (Creates tasks) and another step executes them in isolated worktrees (Runs tasks)."
          />
        </div>
        <p className="mt-0.5 text-caption font-normal text-ink-soft">
          Choose whether this step breaks work into sub-tasks, executes them, or both.
        </p>
      </div>

      <div role="radiogroup" aria-label="Managed task role" className="grid grid-cols-2 gap-2">
        {managedRoleOptions.map((option) => {
          const active = role === option.id;
          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => onChange(withManagedRole(tasks, option.id))}
              className={cx(
                "flex cursor-pointer flex-col gap-0.5 rounded-card border p-2.5 text-start transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ink",
                active
                  ? "border-ink bg-ink/2"
                  : "border-line bg-surface hover:border-ink/35",
              )}
            >
              <div className="flex items-center justify-between gap-1.5">
                <span className={cx("text-caption font-semibold", active ? "text-ink" : "text-ink-soft")}>
                  {option.title}
                </span>
                {active && <RiCheckLine aria-hidden className="size-3.5 shrink-0 text-ink" />}
              </div>
              <span className="text-micro font-normal leading-snug text-ink-soft">
                {option.description}
              </span>
            </button>
          );
        })}
      </div>

      {managed && (
        <ManagedTaskSettings managed={managed} role={role} existingGroups={existingGroups} updateManaged={updateManaged} />
      )}
    </div>
  );
}
