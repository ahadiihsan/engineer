import { useMemo, useState } from "react";
import type { NodeDef } from "../../types";
import type { EditRoute } from "./access";
import { parityPrompt, type RewindPrompt } from "./parityPrompt";
import { useArtifactBodies } from "./useArtifactBodies";
import type { Step } from "./useStep";

export type DocumentMode = "preview" | "raw";

/** The step's documents as the page shows them: which are open, their text, and the one being edited. */
export function useStepDocuments(step: Step, { editRoute, proposeEdit }: {
  editRoute: EditRoute;
  /** Asks the later step that holds the work whether an edit here is fine. */
  proposeEdit: (prompt: (holder: NodeDef) => RewindPrompt) => void;
}) {
  const { workspaceId, run, node, query, context, digest, isAwaitingApproval } = step;
  const [modes, setModes] = useState<Record<string, DocumentMode>>({});
  const [toggled, setToggled] = useState<Record<string, { open: boolean; version: string }>>({});
  const [editingPath, setEditingPath] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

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
    return path === editingPath || path === (existing[0] ?? paths[0]) || isAwaitingApproval;
  };
  const { bodies, setText } = useArtifactBodies({
    workspaceId, run, nodeId: node.id, query, version: digest,
    paths: existing.filter((path) => isAwaitingApproval || isOpen(path)),
  });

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
      isLoading: exists && !body,
      mode: modes[path] ?? "preview",
      text: body && "text" in body ? body.text : "",
      error: body && "error" in body ? body.error : "",
    };
  }

  return {
    editRoute,
    editingPath,
    draft,
    setDraft,
    review,
    documents: paths.map(document),
    toggle: (path: string) => {
      const open = !isOpen(path);
      setToggled((prev) => ({ ...prev, [path]: { open, version: digest } }));
    },
    preview: (path: string) => {
      setMode(path, "preview");
      if (editingPath === path) setEditingPath(null);
    },
    showRaw: (path: string) => setMode(path, "raw"),
    edit: async (path: string, text: string) => {
      if (editRoute === "reopen" && !await step.reopen()) return;
      setMode(path, "raw");
      setDraft(text);
      setEditingPath(path);
    },
    cancel: () => setEditingPath(null),
    save: async (path: string, previous: string) => {
      if (editRoute === "propose") {
        setEditingPath(null);
        if (draft !== previous) proposeEdit((holder) => parityPrompt({ node, holder, path, previous, proposed: draft }));
        return;
      }
      if (!await step.saveArtifact(path, draft)) return;
      setText(path, draft);
      setEditingPath(null);
    },
  };
}

export type StepDocuments = ReturnType<typeof useStepDocuments>;
export type StepDocument = StepDocuments["documents"][number];
