import { useCallback, useEffect, useRef, useState } from "react";
import type { WorkspacePullRequests } from "../types";

const FOCUS_REFRESH_MS = 30_000;

export interface PullRequestsState {
  data: WorkspacePullRequests | null;
  loading: boolean;
  error: string;
  /** Increments on every successful load so dependents can refetch details. */
  version: number;
  refresh: () => void;
}

const EMPTY = { key: "", data: null as WorkspacePullRequests | null, error: "", version: 0 };

/**
 * Pull requests for the branches a workspace has checked out. Reloads when the workspace or
 * branch changes, when an agent turn ends, and when the window regains focus.
 */
export function usePullRequests({
  workspace,
  branch,
  enabled,
  activeTurn,
}: {
  workspace: string;
  branch?: string | null;
  enabled: boolean;
  activeTurn: boolean;
}): PullRequestsState {
  const key = JSON.stringify([workspace, branch ?? ""]);
  const [state, setState] = useState(EMPTY);
  const [loading, setLoading] = useState(false);
  const requestRef = useRef<AbortController | null>(null);
  const lastRequestAtRef = useRef(0);

  const refresh = useCallback(() => {
    requestRef.current?.abort();
    if (!workspace) return;
    const request = new AbortController();
    requestRef.current = request;
    lastRequestAtRef.current = Date.now();
    setLoading(true);
    void (async () => {
      try {
        const res = await fetch(`/api/workspaces/${encodeURIComponent(workspace)}/pull-requests`, {
          signal: request.signal,
        });
        const body = await res.json().catch(() => null);
        if (!res.ok || !Array.isArray(body?.pull_requests)) {
          throw new Error(body?.error || "Could not load pull requests.");
        }
        if (request.signal.aborted) return;
        setState((prev) => ({ key, data: body, error: "", version: prev.version + 1 }));
      } catch (err) {
        if (request.signal.aborted) return;
        setState((prev) => ({
          ...prev,
          key,
          data: prev.key === key ? prev.data : null,
          error: err instanceof Error ? err.message : "Could not load pull requests.",
        }));
      } finally {
        if (requestRef.current === request) setLoading(false);
      }
    })();
  }, [workspace, key]);

  useEffect(() => {
    if (!enabled) return;
    refresh();
    const onFocus = () => {
      if (Date.now() - lastRequestAtRef.current >= FOCUS_REFRESH_MS) refresh();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      requestRef.current?.abort();
    };
  }, [enabled, refresh]);

  const wasActiveTurnRef = useRef(activeTurn);
  useEffect(() => {
    const ended = wasActiveTurnRef.current && !activeTurn;
    wasActiveTurnRef.current = activeTurn;
    if (ended && enabled) refresh();
  }, [activeTurn, enabled, refresh]);

  const current = state.key === key;
  return {
    data: current ? state.data : null,
    loading,
    error: current ? state.error : "",
    version: state.version,
    refresh,
  };
}
