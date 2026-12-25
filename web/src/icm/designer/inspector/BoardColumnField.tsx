import { useState } from "react";
import { RiAddLine, RiEyeOffLine } from "@remixicon/react";
import { Select } from "@/ds/Select";
import { TipLabel } from "../../fields";
import { isUngroupedColumn, UNGROUPED_COLUMN } from "../boardColumns";
import { NewNameForm } from "./NewNameForm";

const UNGROUPED_VALUE = "__ungrouped__";
const NEW_COLUMN_VALUE = "__new_column__";

export function BoardColumnField({
  value,
  boardGroups,
  onChange,
  onAddBoardGroup,
}: {
  value: string | null | undefined;
  boardGroups: string[];
  onChange: (next: string | null) => void;
  onAddBoardGroup?: (name: string) => void;
}) {
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [error, setError] = useState("");

  const currentGroup = value?.trim() || "";
  const namedGroups = boardGroups.filter((group) => !isUngroupedColumn(group));
  if (currentGroup && !namedGroups.includes(currentGroup)) {
    namedGroups.push(currentGroup);
  }

  function cancelCreate() {
    setCreating(false);
    setNewName("");
    setError("");
  }

  function commitCreate() {
    const trimmed = newName.trim();
    if (!trimmed) {
      setError("Enter a column name.");
      return;
    }
    if (isUngroupedColumn(trimmed)) {
      setError(`"${UNGROUPED_COLUMN}" is reserved.`);
      return;
    }
    const existing = namedGroups.find((group) => group === trimmed);
    if (existing) {
      onChange(existing);
      cancelCreate();
      return;
    }
    onAddBoardGroup?.(trimmed);
    cancelCreate();
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex min-w-0 flex-col gap-1.5">
        <span className="text-label text-ink">
          <TipLabel
            text="Board column"
            tip="Groups this step into a column on the editor canvas and the Runs board. Choose No group to keep it ungrouped (marked not visible)."
          />
        </span>
        <Select
          label="Board column"
          isLabelHidden
          size="small"
          value={currentGroup || UNGROUPED_VALUE}
          options={[
            {
              id: UNGROUPED_VALUE,
              label: `${UNGROUPED_COLUMN} (not visible)`,
              icon: <RiEyeOffLine aria-hidden className="size-3.5 shrink-0 text-ink-soft" />,
            },
            ...namedGroups.map((group) => ({ id: group, label: group })),
            ...(onAddBoardGroup
              ? [{ id: NEW_COLUMN_VALUE, label: "New column…", icon: <RiAddLine aria-hidden className="size-3.5 shrink-0" /> }]
              : []),
          ]}
          onChange={(key) => {
            if (key === NEW_COLUMN_VALUE) {
              setCreating(true);
              setNewName("");
              setError("");
              return;
            }
            onChange(key === UNGROUPED_VALUE ? null : key);
          }}
        />
      </div>
      {creating && (
        <NewNameForm
          label="New column name"
          placeholder="e.g., Discovery"
          value={newName}
          error={error}
          onChange={(next) => {
            setNewName(next);
            if (error) setError("");
          }}
          onCommit={commitCreate}
          onCancel={cancelCreate}
        />
      )}
    </div>
  );
}
