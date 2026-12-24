/** Unsaved text for one attempt at a step. It outlives the page, so looking elsewhere loses nothing. */
export interface StepDraft {
  attempt: number;
  /** The document open in the editor. */
  openPath: string | null;
  /** Each document's unsaved text, and the saved text it was started from. */
  texts: Readonly<Record<string, { text: string; base: string }>>;
}

export type DraftChange = (draft: StepDraft | undefined) => StepDraft | undefined;

/** Where the page keeps its unsaved text. */
export interface DraftStore {
  draft: StepDraft | undefined;
  onDraftChange: (change: DraftChange) => void;
}

/** Opens a document in the editor. Unsaved text comes back, unless the document has changed since. */
export function openDraft(attempt: number, path: string, saved: string): DraftChange {
  return (draft) => {
    const texts = draft?.attempt === attempt ? draft.texts : {};
    const kept = texts[path]?.base === saved ? texts[path] : { text: saved, base: saved };
    return { attempt, openPath: path, texts: { ...texts, [path]: kept } };
  };
}

/**
 * Carries unsaved text over to the attempt that reopening a step begins, where nothing is saved
 * yet, and opens `path` with `text`.
 */
export function carryDraft(attempt: number, path: string, text: string): DraftChange {
  return (draft) => {
    const unsaved = Object.entries(draft?.texts ?? {})
      .filter(([, written]) => written.text !== written.base)
      .map(([other, written]) => [other, { text: written.text, base: "" }]);
    return { attempt, openPath: path, texts: { ...Object.fromEntries(unsaved), [path]: { text, base: "" } } };
  };
}

export function writeDraft(path: string, text: string): DraftChange {
  return (draft) => {
    const written = draft?.texts[path];
    return draft && written ? { ...draft, texts: { ...draft.texts, [path]: { ...written, text } } } : draft;
  };
}

/** Closes the editor and keeps its text. */
export function closeDraft(path: string): DraftChange {
  return (draft) => (draft?.openPath === path ? { ...draft, openPath: null } : draft);
}

/** Closes the editor and drops its text. */
export function discardDraft(path: string): DraftChange {
  return (draft) => {
    if (!draft) return draft;
    const { [path]: _dropped, ...texts } = draft.texts;
    return { ...draft, openPath: draft.openPath === path ? null : draft.openPath, texts };
  };
}
