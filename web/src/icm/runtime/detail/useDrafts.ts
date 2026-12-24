import { useCallback, useState } from "react";
import type { DraftChange, StepDraft } from "../step/drafts";

/** The unsaved text of every step in a run, by step. */
export function useDrafts() {
  const [drafts, setDrafts] = useState<Readonly<Record<string, StepDraft | undefined>>>({});
  const change = useCallback((nodeId: string, apply: DraftChange) => {
    setDrafts((prev) => ({ ...prev, [nodeId]: apply(prev[nodeId]) }));
  }, []);
  return { drafts, change };
}
