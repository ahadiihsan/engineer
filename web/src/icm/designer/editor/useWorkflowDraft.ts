import { useState } from "react";
import * as icmApi from "../../api";
import type { ValidationResponse, WorkflowDef, WorkflowSummary } from "../../types";

export type WorkflowDraft = ReturnType<typeof useWorkflowDraft>;

/** The edited workflow with its validation, and how it is saved and published. */
export function useWorkflowDraft(workspaceId: string, initialWorkflow: WorkflowDef, summary?: WorkflowSummary) {
  const [draft, setDraft] = useState(initialWorkflow);
  const [dirty, setDirty] = useState(false);
  const [hasDraft, setHasDraft] = useState(summary?.has_draft ?? true);
  const [latestVersion, setLatestVersion] = useState(summary?.latest_version ?? initialWorkflow.version);
  const [issuesVisible, setIssuesVisible] = useState(true);
  const [validation, setValidation] = useState<ValidationResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function runAction(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function updateDraft(update: (current: WorkflowDef) => WorkflowDef, affectsValidation = true) {
    setDraft(update);
    setDirty(true);
    setNotice("");
    if (affectsValidation) setValidation(null);
  }

  async function persist(current: WorkflowDef) {
    const saved = await icmApi.saveWorkflowDraft(workspaceId, current.scope, current.id, current);
    setDraft(saved);
    setDirty(false);
    setHasDraft(true);
    return saved;
  }

  async function validate(current: WorkflowDef) {
    const result = await icmApi.validateWorkflow(workspaceId, current.scope, current.id, current);
    setValidation(result);
    setIssuesVisible(result.issues.length > 0);
    if (result.valid && result.issues.length === 0) setNotice("Valid");
    return result.valid;
  }

  function validateDraft() {
    void runAction(async () => { await validate(draft); });
  }

  function saveDraft() {
    void runAction(async () => { await persist(draft); setNotice("Saved"); });
  }

  function publishDraft() {
    void runAction(async () => {
      if (!await validate(draft)) return;
      if (dirty || !hasDraft) await persist(draft);
      const published = await icmApi.publishWorkflow(workspaceId, draft.scope, draft.id);
      setDraft(published);
      setLatestVersion(published.version);
      setHasDraft(false);
      setNotice(`Published v${published.version}`);
    });
  }

  const issues = validation?.issues ?? [];
  const errorCount = issues.filter((issue) => issue.severity === "error").length;
  const hasStart = draft.nodes.some((node) => node.kind.type === "start");

  return {
    draft, updateDraft, dirty, latestVersion, hasStart, busy, error, setError, notice,
    validation, issues, errorCount, issuesVisible, setIssuesVisible, validateDraft, saveDraft, publishDraft,
  };
}
