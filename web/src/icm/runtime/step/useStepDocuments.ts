import { useEffect, useMemo, useState } from "react";
import type { NodeDef } from "../../types";
import type { EditRoute } from "./access";
import { carryDraft, closeDraft, discardDraft, type DraftStore, openDraft, writeDraft } from "./drafts";
import { parityPrompt, type RewindPrompt } from "./parityPrompt";
import { useArtifactBodies } from "./useArtifactBodies";
import type { Step } from "./useStep";

export type DocumentMode = "preview" | "raw";

/** The step's documents as the page shows them: which are open, their text, and the one being edited. */
export function useStepDocuments(step: Step, { editRoute, proposeEdit, draft, onDraftChange }: DraftStore & {
  editRoute: EditRoute;
  /** Asks the later step that holds the work whether an edit here is fine. */
  proposeEdit: (prompt: (holder: NodeDef) => RewindPrompt) => void;
}) {
  const { workspaceId, run, node, query, context, digest, isAwaitingApproval } = step;
  const { attempt } = step.execution;
  const own = draft?.attempt === attempt ? draft : undefined;
  const openPath = own?.openPath ?? null;
  // An editor left open on an earlier visit. It opens again once the saved text is known to be the
  // one it was started from, so that it cannot overwrite what was written in the meantime.
  const [resumingPath, setResumingPath] = useState(openPath);
  const editingPath = openPath === resumingPath ? null : openPath;
  const [modes, setModes] = useState<Record<string, DocumentMode>>({});
  const [toggled, setToggled] = useState<Record<string, { open: boolean; version: string }>>({});

  const existing = context?.artifacts ?? [];
  const paths = useMemo(
    () => [...new Set([...context?.artifacts ?? [], ...node.outputs.map((output) => output.path)])],
    [context?.artifacts, node.outputs],
  );
  // Every submitted document starts open, and a new submission opens them all again, so none
  // can be approved without having been shown.
  const isOpen = (path: string) => {
    const choice = toggled[path];
    if (choice?.version === digest) return choice.open;
    return path === openPath || path === (existing[0] ?? paths[0]) || isAwaitingApproval;
  };
  const { bodies, setText } = useArtifactBodies({
    workspaceId, run, nodeId: node.id, query, version: digest,
    paths: existing.filter((path) => isAwaitingApproval || isOpen(path)),
  });

  const resumed = resumingPath === null ? undefined : bodies[resumingPath];
  const savedText = resumingPath === null || !context ? null
    : !existing.includes(resumingPath) ? ""
    : resumed && "text" in resumed ? resumed.text : null;
  useEffect(() => {
    if (resumingPath === null || savedText === null) return;
    const canWrite = editRoute === "direct" || editRoute === "propose";
    if (!canWrite || !paths.includes(resumingPath) || own?.texts[resumingPath]?.base !== savedText) {
      onDraftChange(closeDraft(resumingPath));
    }
    setResumingPath(null);
  }, [resumingPath, savedText, editRoute, paths, own, onDraftChange]);

  const setMode = (path: string, mode: DocumentMode) => setModes((prev) => ({ ...prev, [path]: mode }));

  // An approval covers one exact version, so that version has to be the one on screen.
  const submitted = existing.map((path) => bodies[path]);
  const hasChanged = isAwaitingApproval && Boolean(context?.submission_changed);
  const review = {
    hasChanged,
    hasFailed: submitted.some((body) => body && "error" in body),
    isReady: Boolean(digest) && !hasChanged && context?.candidate_digest === digest && editingPath === null
      && submitted.every((body) => body && "text" in body && body.version === digest),
  };

  function document(path: string) {
    const exists = existing.includes(path);
    const body = bodies[path];
    return {
      path,
      exists,
      isOpen: isOpen(path),
      isEditing: editingPath === path,
      draft: own?.texts[path]?.text ?? "",
      isLoading: exists && !body,
      mode: editingPath === path ? "raw" : modes[path] ?? "preview",
      text: body && "text" in body ? body.text : "",
      error: body && "error" in body ? body.error : "",
    };
  }

  return {
    editRoute,
    editingPath,
    write: (path: string, text: string) => onDraftChange(writeDraft(path, text)),
    review,
    documents: paths.map(document),
    toggle: (path: string) => {
      const open = !isOpen(path);
      setToggled((prev) => ({ ...prev, [path]: { open, version: digest } }));
    },
    preview: (path: string) => {
      setMode(path, "preview");
      onDraftChange(closeDraft(path));
    },
    showRaw: (path: string) => setMode(path, "raw"),
    edit: async (path: string, text: string) => {
      if (editRoute === "reopen") {
        const unsaved = own?.texts[path];
        const carried = unsaved?.base === text ? unsaved.text : text;
        await step.reopenForEditing((next) => onDraftChange(carryDraft(next, path, carried)));
        return;
      }
      setMode(path, "raw");
      onDraftChange(openDraft(attempt, path, text));
    },
    cancel: (path: string) => onDraftChange(discardDraft(path)),
    save: async (path: string, previous: string) => {
      const proposed = own?.texts[path]?.text ?? previous;
      if (editRoute === "propose") {
        onDraftChange(discardDraft(path));
        if (proposed !== previous) proposeEdit((holder) => parityPrompt({ node, holder, path, previous, proposed }));
        return;
      }
      if (!await step.saveArtifact(path, proposed)) return;
      setText(path, proposed);
      onDraftChange(discardDraft(path));
    },
  };
}

export type StepDocuments = ReturnType<typeof useStepDocuments>;
export type StepDocument = StepDocuments["documents"][number];
