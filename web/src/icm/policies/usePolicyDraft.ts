import { useCallback, useMemo, useRef, useState } from "react";
import { getPolicyDraft } from "../api";
import type { ContextPolicyDef, TargetAccessRule } from "../types";
import type { Feedback } from "./FeedbackBanner";
import {
  buildBuffers,
  buildPolicyFromDraft,
  normalizePolicy,
  policyComparableJson,
  type PolicyEditorBuffers,
  type PolicyKey,
} from "./policyDrafts";
import { errorMessage, makeClientKey } from "./shared";

/** The draft of the selected policy: loading it, editing it, and what is not saved yet. */
export function usePolicyDraft(apiWorkspace: string) {
  const [draft, setDraft] = useState<ContextPolicyDef | null>(null);
  const [buffers, setBuffers] = useState<PolicyEditorBuffers>({
    mount: [],
    reference: [],
    targets: [],
  });
  const [draftBaseline, setDraftBaseline] = useState<ContextPolicyDef | null>(null);
  const [loadingDraft, setLoadingDraft] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [policyFeedback, setPolicyFeedback] = useState<Feedback | null>(null);

  const loadDraftSeqRef = useRef(0);
  const openedRef = useRef<PolicyKey | null>(null);

  const effectiveDraft = useMemo(() => {
    if (!draft) return null;
    return buildPolicyFromDraft(draft, buffers);
  }, [draft, buffers]);

  const isPolicyDirty = useMemo(() => {
    if (!effectiveDraft || !draftBaseline) return false;
    return policyComparableJson(effectiveDraft) !== policyComparableJson(draftBaseline);
  }, [effectiveDraft, draftBaseline]);

  /** Shows a policy as the server has it, with nothing left to save, and ignores one that is still on its way. */
  const openDraft = (policy: ContextPolicyDef) => {
    loadDraftSeqRef.current += 1;
    openedRef.current = policy;
    setLoadingDraft(false);
    setDraftError(null);
    setDraft(policy);
    setBuffers(buildBuffers(policy));
    setDraftBaseline(policy);
  };

  /** Whether this policy is the open one right now, also when asked after an answer that took a while. */
  const isOpen = ({ scope, id }: PolicyKey) => openedRef.current?.scope === scope && openedRef.current.id === id;

  /** Shows no draft and ignores one that is still on its way. */
  const clearDraft = () => {
    loadDraftSeqRef.current += 1;
    openedRef.current = null;
    setDraft(null);
    setBuffers({ mount: [], reference: [], targets: [] });
    setDraftBaseline(null);
    setDraftError(null);
    setPolicyFeedback(null);
  };

  const loadPolicyDraftFor = useCallback(
    async (target: PolicyKey) => {
      const seq = loadDraftSeqRef.current + 1;
      loadDraftSeqRef.current = seq;
      openedRef.current = target;
      setLoadingDraft(true);
      setDraftError(null);
      setPolicyFeedback(null);
      try {
        const loaded = normalizePolicy(
          await getPolicyDraft(apiWorkspace, target.scope, target.id),
        );
        if (loadDraftSeqRef.current !== seq) return;
        setDraft(loaded);
        setBuffers(buildBuffers(loaded));
        setDraftBaseline(loaded);
      } catch (err) {
        if (loadDraftSeqRef.current !== seq) return;
        setDraft(null);
        setBuffers({ mount: [], reference: [], targets: [] });
        setDraftBaseline(null);
        setDraftError(errorMessage(err, "Failed to load policy draft."));
      } finally {
        if (loadDraftSeqRef.current === seq) {
          setLoadingDraft(false);
        }
      }
    },
    [apiWorkspace],
  );

  const handleRevertDraft = () => {
    if (!draftBaseline) return;
    setDraft(draftBaseline);
    setBuffers(buildBuffers(draftBaseline));
    setPolicyFeedback(null);
  };

  const handleAddTargetRule = () => {
    setBuffers((prev) => ({
      ...prev,
      targets: [
        ...prev.targets,
        {
          key: makeClientKey("tgt"),
          value: {
            repo: "",
            mode: "read_only",
            allowed_paths: [],
            excluded_paths: [],
          },
        },
      ],
    }));
  };

  const updateTargetRule = (
    key: string,
    updater: (prev: TargetAccessRule) => TargetAccessRule,
  ) => {
    setBuffers((prev) => ({
      ...prev,
      targets: prev.targets.map((entry) =>
        entry.key === key ? { ...entry, value: updater(entry.value) } : entry,
      ),
    }));
  };

  const removeTargetRule = (key: string) => {
    setBuffers((prev) => ({
      ...prev,
      targets: prev.targets.filter((entry) => entry.key !== key),
    }));
  };

  return {
    draft,
    setDraft,
    buffers,
    setBuffers,
    effectiveDraft,
    isPolicyDirty,
    loadingDraft,
    draftError,
    policyFeedback,
    setPolicyFeedback,
    openDraft,
    isOpen,
    clearDraft,
    loadPolicyDraftFor,
    handleRevertDraft,
    handleAddTargetRule,
    updateTargetRule,
    removeTargetRule,
  };
}

export type PolicyDraftEditor = ReturnType<typeof usePolicyDraft>;
