import { useState } from "react";
import { createPolicy } from "../api";
import type { ContextPolicyDef, PolicyScope } from "../types";
import { normalizePolicy } from "./policyDrafts";
import { errorMessage, SLUG_RE } from "./shared";

/** The form for a new policy. What was typed stays when the form is closed. */
export function useNewPolicyForm({
  apiWorkspace,
  hasWorkspace,
  onCreated,
}: {
  apiWorkspace: string;
  hasWorkspace: boolean;
  onCreated: (created: ContextPolicyDef) => Promise<void>;
}) {
  const [isCreating, setIsCreating] = useState(false);
  const [newScope, setNewScope] = useState<PolicyScope>(hasWorkspace ? "workspace" : "global");
  const [newId, setNewId] = useState("");
  const [newName, setNewName] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const resetForWorkspace = () => {
    setNewScope(hasWorkspace ? "workspace" : "global");
    setIsCreating(false);
    setCreateError(null);
  };

  const handleCreatePolicy = async () => {
    const id = newId.trim();
    const name = newName.trim();
    if (!SLUG_RE.test(id)) {
      setCreateError(
        "Policy ID must start with an ASCII letter or digit and use only letters, digits, '-', or '_'.",
      );
      return;
    }
    if (!name) {
      setCreateError("Policy name is required.");
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      const payload: ContextPolicyDef = {
        id,
        scope: newScope,
        name,
        description: newDescription.trim(),
        version: 0,
        mount: [],
        reference: [],
        exclude: [],
        hard_exclude: [],
        targets: [],
        instruction_constraints: [],
      };
      const created = normalizePolicy(
        await createPolicy({ workspace: apiWorkspace, policy: payload }),
      );
      setIsCreating(false);
      setNewId("");
      setNewName("");
      setNewDescription("");
      await onCreated(created);
    } catch (err) {
      setCreateError(errorMessage(err, "Failed to create policy."));
    } finally {
      setCreating(false);
    }
  };

  return {
    hasWorkspace,
    isCreating,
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
    resetForWorkspace,
    handleCreatePolicy,
  };
}

export type NewPolicyFormState = ReturnType<typeof useNewPolicyForm>;
