import { useRef, useState } from "react";
import type { SessionRecord, WorkspaceSummary } from "../types";
import { messageOf } from "../utils/request";
import { archiveSession, deleteSession } from "./sessionsApi";
import { useSessions } from "./useSessions";
import { useWorkspaceChat } from "./useWorkspaceChat";

const IN_USE = ["connecting", "connected", "reconnecting"];

/** The chats of every workspace, the open one, and what can be done with them. */
export function useChats(workspaces: WorkspaceSummary[], firstWorkspace: string, isVisible: boolean) {
  const sessions = useSessions(workspaces, isVisible);
  const open = useWorkspaceChat(sessions, firstWorkspace);
  const [error, setError] = useState("");
  const { workspace, sessionId, connection, openWorkspace } = open;

  // Another chat may be opened while one is archived or deleted.
  const shown = useRef({ workspace, sessionId });
  shown.current = { workspace, sessionId };
  const closeIfOpen = (id: string, session: SessionRecord) => {
    if (shown.current.workspace === id && shown.current.sessionId === session.id) openWorkspace(id);
  };

  return {
    open, error,
    clearError: () => setError(""),
    byWorkspace: sessions.byWorkspace,
    failed: sessions.failed,
    /** Moves to another workspace. The open chat stays when it is already there. */
    select: (id: string) => {
      if (id !== workspace) openWorkspace(id);
    },
    /** A chat that is still connected is only shown again. */
    openSession: (id: string, session: SessionRecord) => {
      if (id === workspace && session.id === sessionId && IN_USE.includes(connection)) return;
      void open.openSession(id, session);
    },
    archive: async (id: string, session: SessionRecord, archived: boolean) => {
      setError("");
      try {
        await archiveSession(id, session.id, archived);
        closeIfOpen(id, session);
        await sessions.refresh(id);
      } catch (cause) {
        setError(messageOf(cause));
      }
    },
    remove: async (id: string, session: SessionRecord) => {
      await deleteSession(id, session.id);
      closeIfOpen(id, session);
      sessions.forget(id, session.id);
    },
  };
}
