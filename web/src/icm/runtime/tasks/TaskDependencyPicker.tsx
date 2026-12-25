import { useMemo } from "react";
import { RiCheckboxCircleFill, RiCloseLine, RiErrorWarningLine, RiTimeLine } from "@remixicon/react";
import { readable } from "../../fields";
import type { ManagedTask } from "../../types";
import { Select } from "@/ds/Select";
import { cx } from "@/ds/cx";
import { wouldCreateCycle } from "./taskModel";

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

export function TaskDependencyPicker({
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
