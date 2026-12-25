import { useState } from "react";
import { Button } from "@/ds/Button";
import { TextField } from "@/ds/TextField";
import type { NodeDef } from "../../types";
import { SwitchWithTip } from "./SwitchWithTip";

export function InternalTaskRow({
  task,
  update,
}: {
  task: NodeDef["task_policy"]["internal_tasks"][number];
  update: (next: NodeDef["task_policy"]["internal_tasks"][number]) => void;
}) {
  const [editingId, setEditingId] = useState(false);
  return (
    <div className="flex flex-col gap-2.5">
      <TextField
        label="Title"
        size="small"
        placeholder="e.g., Verify rollback steps"
        value={task.title}
        onChange={(title) => update({ ...task, title })}
      />
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <SwitchWithTip
          isSelected={task.required}
          onChange={(required) => update({ ...task, required })}
          label="Required"
          tip="Must be completed (or waived if allowed) before finishing this step."
        />
        <SwitchWithTip
          isSelected={task.allow_waiver}
          onChange={(allow_waiver) => update({ ...task, allow_waiver })}
          label="Allow waiver"
          tip="Allows completing this step by waiving this item with a written reason."
        />
      </div>
      {editingId ? (
        <div className="flex items-end gap-2 pt-0.5">
          <TextField
            label="Task ID"
            size="small"
            className="min-w-0 flex-1"
            isMono
            value={task.id}
            onChange={(id) => update({ ...task, id })}
          />
          <Button size="tiny" variant="quiet" onPress={() => setEditingId(false)}>
            Done
          </Button>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2 pt-0.5 text-micro font-normal text-ink-soft">
          <span className="truncate font-mono">ID: {task.id}</span>
          <button
            type="button"
            onClick={() => setEditingId(true)}
            className="shrink-0 cursor-pointer text-micro text-ink-soft hover:text-ink hover:underline outline-none focus-visible:ring-2 focus-visible:ring-ink"
          >
            Edit ID
          </button>
        </div>
      )}
    </div>
  );
}
