import { useCallback, useEffect, useMemo, useState } from "react";
import type { WorkspaceSummary } from "../types";
import { readPreference, savePreference } from "../utils/preference";
import { messageOf, requestList } from "../utils/request";

const SELECTED_KEY = "engineer.selectedWorkspaces";

function readSelected(): string[] {
  try {
    const saved: unknown = JSON.parse(readPreference(SELECTED_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** Drops workspaces that are gone. Falls back to the active one, so there is always a selection. */
function keepKnown(selected: string[], workspaces: WorkspaceSummary[]): string[] {
  const known = selected.filter((id) => workspaces.some((workspace) => workspace.id === id));
  if (known.length > 0) return known;
  const fallback = workspaces.find(({ active }) => active) ?? workspaces[0];
  return fallback ? [fallback.id] : [];
}

/** Every workspace, and the ones picked to work with. The picked ones are remembered in this browser. */
export function useWorkspaces() {
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [isLoaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(readSelected);

  /** True when it worked. */
  const refresh = useCallback(async (): Promise<boolean> => {
    try {
      const next = await requestList<WorkspaceSummary>("/api/workspaces", { failure: "Could not load the workspaces." });
      setWorkspaces(next);
      setSelected((prev) => keepKnown(prev, next));
      setLoaded(true);
      setError("");
      return true;
    } catch (cause) {
      setError(messageOf(cause));
      return false;
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (isLoaded) savePreference(SELECTED_KEY, JSON.stringify(selected));
  }, [selected, isLoaded]);

  const include = useCallback((id: string) => {
    setSelected((prev) => (prev.includes(id) ? prev : [...prev, id]));
  }, []);

  /** Picks or drops one workspace. The last one stays picked. */
  const toggle = useCallback((id: string) => {
    setSelected((prev) => {
      if (!prev.includes(id)) return [...prev, id];
      return prev.length === 1 ? prev : prev.filter((other) => other !== id);
    });
  }, []);

  const selectAll = useCallback(() => setSelected(workspaces.map(({ id }) => id)), [workspaces]);

  const primary = selected[0] ?? workspaces[0]?.id ?? "";
  return useMemo(
    () => ({ workspaces, isLoaded, error, selected, primary, refresh, include, toggle, selectAll }),
    [workspaces, isLoaded, error, selected, primary, refresh, include, toggle, selectAll],
  );
}

export type WorkspaceSelection = ReturnType<typeof useWorkspaces>;
