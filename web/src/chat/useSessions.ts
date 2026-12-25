import { useCallback, useEffect, useRef, useState } from "react";
import type { SessionRecord, WorkspaceSummary } from "../types";
import { listSessions } from "./sessionsApi";

const REFRESH_MS = 1000;

/** The chats of every workspace, kept fresh while the page is open. */
export function useSessions(workspaces: WorkspaceSummary[], isVisible: boolean) {
  const [byWorkspace, setByWorkspace] = useState<Record<string, SessionRecord[]>>({});
  const [failed, setFailed] = useState<readonly string[]>([]);
  const running = useRef(new Map<string, AbortController>());

  const change = useCallback((workspace: string, update: (sessions: SessionRecord[]) => SessionRecord[]) => {
    setByWorkspace((prev) => {
      const current = prev[workspace];
      const next = update(current ?? []);
      // The list is read every second and rarely changes; then nothing needs to be drawn again.
      return current && JSON.stringify(current) === JSON.stringify(next) ? prev : { ...prev, [workspace]: next };
    });
  }, []);

  /** Reads the list of one workspace. Undefined when that failed or a newer read took over. */
  const refresh = useCallback(async (workspace: string, signal?: AbortSignal): Promise<SessionRecord[] | undefined> => {
    running.current.get(workspace)?.abort();
    const controller = new AbortController();
    running.current.set(workspace, controller);
    const signals = AbortSignal.any(signal ? [signal, controller.signal] : [controller.signal]);
    try {
      const sessions = await listSessions(workspace, signals);
      if (signals.aborted) return undefined;
      change(workspace, () => sessions);
      return sessions;
    } catch {
      // The next read, a second later, tries again.
      if (!signals.aborted) setFailed((prev) => (prev.includes(workspace) ? prev : [...prev, workspace]));
      return undefined;
    } finally {
      if (running.current.get(workspace) === controller) running.current.delete(workspace);
    }
  }, [change]);

  useEffect(() => {
    if (!isVisible) return;
    const refreshIdle = () => {
      if (document.hidden) return;
      for (const { id } of workspaces) if (!running.current.has(id)) void refresh(id);
    };
    refreshIdle();
    const timer = window.setInterval(refreshIdle, REFRESH_MS);
    document.addEventListener("visibilitychange", refreshIdle);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshIdle);
    };
  }, [isVisible, workspaces, refresh]);

  const rename = useCallback((workspace: string, id: string, title: string) => {
    change(workspace, (sessions) => sessions.map((session) => (session.id === id ? { ...session, title } : session)));
  }, [change]);

  const forget = useCallback((workspace: string, id: string) => {
    change(workspace, (sessions) => sessions.filter((session) => session.id !== id));
  }, [change]);

  return { byWorkspace, failed, refresh, rename, forget };
}

export type Sessions = ReturnType<typeof useSessions>;
