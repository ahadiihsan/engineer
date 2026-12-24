import type { PolicyScope } from "../types";
import { Button } from "@/ds/Button";
import { Select } from "@/ds/Select";
import { TextField } from "@/ds/TextField";
import type { NewPolicyFormState } from "./useNewPolicyForm";

export function NewPolicyForm({ form }: { form: NewPolicyFormState }) {
  const {
    hasWorkspace,
    setIsCreating,
    newScope,
    setNewScope,
    newId,
    setNewId,
    newName,
    setNewName,
    newDescription,
    setNewDescription,
    createError,
    setCreateError,
    creating,
    handleCreatePolicy,
  } = form;

  return (
    <div
      className="flex flex-col gap-2.5 rounded-panel border border-line-strong bg-ground p-3"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          setIsCreating(false);
          setCreateError(null);
        }
      }}
    >
      <div className="flex items-center justify-between">
        <span className="text-caption font-semibold text-ink">
          Create Policy Draft
        </span>
      </div>

      <Select<PolicyScope>
        label="Scope"
        size="small"
        value={newScope}
        isDisabled={creating}
        options={[
          { id: "workspace", label: "Workspace", isDisabled: !hasWorkspace },
          { id: "global", label: "Global" },
        ]}
        onChange={setNewScope}
      />

      <TextField
        label="Policy ID"
        placeholder="docs-only"
        size="small"
        inputClassName="font-mono text-caption font-normal [direction:ltr]"
        isRequired
        isDisabled={creating}
        value={newId}
        onChange={setNewId}
      />

      <TextField
        label="Name"
        placeholder="Docs Only Context"
        size="small"
        isRequired
        isDisabled={creating}
        value={newName}
        onChange={setNewName}
      />

      <TextField
        label="Description"
        placeholder="Optional summary"
        size="small"
        isDisabled={creating}
        value={newDescription}
        onChange={setNewDescription}
      />

      {createError && (
        <p
          role="alert"
          className="rounded-control border border-fail bg-fail/8 px-2.5 py-1.5 text-caption font-normal text-fail"
        >
          {createError}
        </p>
      )}

      <div className="flex items-center justify-end gap-2 pt-1">
        <Button
          variant="secondary"
          size="tiny"
          isDisabled={creating}
          onPress={() => {
            setIsCreating(false);
            setCreateError(null);
          }}
        >
          Cancel
        </Button>
        <Button
          variant="primary"
          size="tiny"
          isDisabled={creating}
          onPress={() => void handleCreatePolicy()}
        >
          {creating ? "Creating…" : "Create Draft"}
        </Button>
      </div>
    </div>
  );
}
