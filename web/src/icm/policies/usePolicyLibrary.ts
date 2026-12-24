import { useCallback, useEffect, useMemo, useState } from "react";
import { listPolicies, publishPolicy, savePolicyDraft } from "../api";
import type { ContextPolicyDef, PolicyScope, PolicySummary } from "../types";
import { useScrollFade } from "@/ds/ScrollFade";
import { normalizePolicy, type PolicyKey } from "./policyDrafts";
import { errorMessage } from "./shared";
import { useNewPolicyForm } from "./useNewPolicyForm";
import { usePolicyDraft } from "./usePolicyDraft";

export type ScopeFilter = "all" | PolicyScope;

/**
 * The policies tab: the list, the selected policy and its draft, and the form for a new one.
 * Called above the tabs, because a tab is unmounted while the other one is shown and its unsaved edits must stay.
 */
export function usePolicyLibrary(workspaceId: string) {
  const hasWorkspace = Boolean(workspaceId);
  const apiWorkspace = workspaceId || "__global__";

  const [policies, setPolicies] = useState<PolicySummary[]>([]);
  const [loadingPolicies, setLoadingPolicies] = useState(true);
  const [policiesError, setPoliciesError] = useState<string | null>(null);
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedKey, setSelectedKey] = useState<PolicyKey | null>(null);
  const [savingDraft, setSavingDraft] = useState(false);
  const [publishing, setPublishing] = useState(false);

  const listFade = useScrollFade();
  const editorFade = useScrollFade();

  const editor = usePolicyDraft(apiWorkspace);
  const { effectiveDraft, isPolicyDirty, showDraft, setDraftError, setPolicyFeedback, loadPolicyDraftFor } = editor;

  const selectedSummary = useMemo(() => {
    if (!selectedKey) return null;
    return (
      policies.find(
        (p) => p.scope === selectedKey.scope && p.id === selectedKey.id,
      ) ?? null
    );
  }, [policies, selectedKey]);

  const filteredPolicies = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return policies.filter((p) => {
      if (scopeFilter !== "all" && p.scope !== scopeFilter) return false;
      if (!q) return true;
      return (
        p.id.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q)
      );
    });
  }, [policies, scopeFilter, searchQuery]);

  const refreshPolicies = useCallback(
    async (preferredSelection?: PolicyKey | null) => {
      setLoadingPolicies(true);
      setPoliciesError(null);
      try {
        const list = await listPolicies(apiWorkspace);
        setPolicies(list);
        const target =
          preferredSelection !== undefined ? preferredSelection : selectedKey;
        if (
          target &&
          list.some((p) => p.scope === target.scope && p.id === target.id)
        ) {
          setSelectedKey(target);
        } else if (list.length > 0 && preferredSelection === undefined && !selectedKey) {
          const first: PolicyKey = { scope: list[0].scope, id: list[0].id };
          setSelectedKey(first);
          void loadPolicyDraftFor(first);
        }
      } catch (err) {
        setPoliciesError(errorMessage(err, "Failed to load context policies."));
      } finally {
        setLoadingPolicies(false);
      }
    },
    [apiWorkspace, selectedKey, loadPolicyDraftFor],
  );

  const showCreatedPolicy = async (created: ContextPolicyDef) => {
    const nextKey: PolicyKey = { scope: created.scope, id: created.id };
    if (scopeFilter !== "all" && scopeFilter !== created.scope) {
      setScopeFilter("all");
    }
    setSearchQuery("");
    setSelectedKey(nextKey);
    showDraft(created);
    setDraftError(null);
    setPolicyFeedback({
      tone: "success",
      message: `Created draft policy ${created.scope}:${created.id}.`,
    });
    await refreshPolicies(nextKey);
  };

  const form = useNewPolicyForm({ apiWorkspace, hasWorkspace, onCreated: showCreatedPolicy });

  // Initial load and reload when workspaceId changes
  useEffect(() => {
    setSelectedKey(null);
    editor.clearDraft();
    form.resetForWorkspace();

    let cancelled = false;
    setLoadingPolicies(true);
    setPoliciesError(null);
    listPolicies(apiWorkspace)
      .then((list) => {
        if (cancelled) return;
        setPolicies(list);
        if (list.length > 0) {
          const first: PolicyKey = { scope: list[0].scope, id: list[0].id };
          setSelectedKey(first);
          void loadPolicyDraftFor(first);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setPoliciesError(errorMessage(err, "Failed to load context policies."));
      })
      .finally(() => {
        if (!cancelled) setLoadingPolicies(false);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId]);

  const handleSelectPolicy = (summary: PolicySummary) => {
    const nextKey: PolicyKey = { scope: summary.scope, id: summary.id };
    if (
      selectedKey &&
      selectedKey.scope === nextKey.scope &&
      selectedKey.id === nextKey.id
    ) {
      return;
    }
    setSelectedKey(nextKey);
    editorFade.reset();
    void loadPolicyDraftFor(nextKey);
  };

  const handleSaveDraft = async () => {
    if (!effectiveDraft) return;
    if (!effectiveDraft.name.trim()) {
      setPolicyFeedback({ tone: "error", message: "Policy name is required." });
      return;
    }
    setSavingDraft(true);
    setPolicyFeedback(null);
    try {
      const saved = normalizePolicy(
        await savePolicyDraft(
          apiWorkspace,
          effectiveDraft.scope,
          effectiveDraft.id,
          effectiveDraft,
        ),
      );
      showDraft(saved);
      setPolicyFeedback({
        tone: "success",
        message: `Saved draft for ${saved.scope}:${saved.id}.`,
      });
      await refreshPolicies({ scope: saved.scope, id: saved.id });
    } catch (err) {
      setPolicyFeedback({
        tone: "error",
        message: errorMessage(err, "Failed to save policy draft."),
      });
    } finally {
      setSavingDraft(false);
    }
  };

  const handlePublish = async () => {
    if (!effectiveDraft) return;
    if (!effectiveDraft.name.trim()) {
      setPolicyFeedback({ tone: "error", message: "Policy name is required." });
      return;
    }
    setPublishing(true);
    setPolicyFeedback(null);
    try {
      let savedBeforePublish = false;
      let current = effectiveDraft;
      if (isPolicyDirty) {
        const saved = normalizePolicy(
          await savePolicyDraft(
            apiWorkspace,
            effectiveDraft.scope,
            effectiveDraft.id,
            effectiveDraft,
          ),
        );
        current = saved;
        showDraft(saved);
        savedBeforePublish = true;
      }
      const published = await publishPolicy(
        apiWorkspace,
        current.scope,
        current.id,
      );
      setPolicyFeedback({
        tone: "success",
        message: savedBeforePublish
          ? `Saved draft and published immutable version v${published.version}.`
          : `Published immutable version v${published.version}.`,
      });
      await refreshPolicies({ scope: current.scope, id: current.id });
    } catch (err) {
      setPolicyFeedback({
        tone: "error",
        message: errorMessage(err, "Failed to publish policy version."),
      });
    } finally {
      setPublishing(false);
    }
  };

  const handleRefresh = () => {
    void refreshPolicies();
    if (selectedKey) {
      void loadPolicyDraftFor(selectedKey);
    }
  };

  const busyPolicy = savingDraft || publishing;

  return {
    policies,
    filteredPolicies,
    loadingPolicies,
    policiesError,
    refreshPolicies,
    scopeFilter,
    setScopeFilter,
    searchQuery,
    setSearchQuery,
    selectedKey,
    selectedSummary,
    handleSelectPolicy,
    form,
    editor,
    savingDraft,
    publishing,
    busyPolicy,
    handleSaveDraft,
    handlePublish,
    handleRefresh,
    listFade,
    editorFade,
  };
}

export type PolicyLibrary = ReturnType<typeof usePolicyLibrary>;
