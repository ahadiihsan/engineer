import { useCallback, useEffect, useRef, useState } from "react";
import { useChat } from "../hooks/useChat";
import type { SessionRecord } from "../types";
import { titleUpdate, type ChatEvent } from "../utils/chatState";
import { messageOf } from "../utils/request";
import type { ChatPurpose, NewChat } from "./chatRequest";
import { loadMessages, renameSession } from "./sessionsApi";
import { isIntake } from "./sessionText";
import type { Sessions } from "./useSessions";

const TITLE_LENGTH = 48;

type Start = NewChat & { workspace: string; resume?: string };

function paramsOf({ workspace, runner, purpose, resume, model, thinkingLevel, title }: Start): URLSearchParams {
  const optional = { resume_session: resume, model, thinking_level: thinkingLevel, title };
  const given = Object.entries(optional).filter((entry): entry is [string, string] => Boolean(entry[1]));
  return new URLSearchParams([["scope", "workspace"], ["workspace", workspace], ["runner", runner], ["purpose", purpose], ...given]);
}

const purposeOf = (session: SessionRecord): ChatPurpose => (isIntake(session) ? "intake" : "general");

/** The open chat: its workspace, its session, and the connection to its agent. */
export function useWorkspaceChat({ byWorkspace, refresh, rename }: Sessions, firstWorkspace: string) {
  const [workspace, setWorkspace] = useState(firstWorkspace);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [purpose, setPurpose] = useState<ChatPurpose>("general");
  const [error, setError] = useState("");
  const { chat, connection, connected, open, show, close, retry, send, update } = useChat();
  const session = byWorkspace[workspace]?.find(({ id }) => id === sessionId) ?? null;

  /** Goes up whenever another chat is opened, so a late answer for the previous one is ignored. */
  const selection = useRef(0);
  const disconnect = useCallback(() => {
    selection.current += 1;
    close();
  }, [close]);
  useEffect(() => disconnect, [disconnect]);

  const select = useCallback((next: { workspace: string; sessionId: string | null; purpose: ChatPurpose }) => {
    disconnect();
    setError("");
    setWorkspace(next.workspace);
    setSessionId(next.sessionId);
    setPurpose(next.purpose);
  }, [disconnect]);

  /** Shows a workspace without an open chat. */
  const openWorkspace = useCallback((id: string) => {
    select({ workspace: id, sessionId: null, purpose: "general" });
    show([], "claude");
  }, [select, show]);

  const start = useCallback((options: Start) => {
    select({ workspace: options.workspace, sessionId: options.resume ?? null, purpose: options.purpose });
    let waiting = options.firstMessage;

    const follow = (event: ChatEvent) => {
      if (event.type === "snapshot") {
        if (typeof event.session_id === "string") setSessionId(event.session_id);
        setError("");
        void refresh(options.workspace);
        if (waiting && send({ type: "send_message", ...waiting })) waiting = undefined;
      }
      if (event.type === "runner_switched") void refresh(options.workspace);
      if (event.type === "error") {
        // The chat shows all of it; the header has room for one line.
        setError(typeof event.message === "string" ? event.message.split("\n", 1)[0] : "The chat stopped with an error.");
      }
      const renamed = titleUpdate(event);
      if (renamed) rename(options.workspace, renamed.sessionId, renamed.title);
    };

    open({
      params: paramsOf(options),
      keepMessages: Boolean(options.resume),
      onEvent: follow,
      isSessionClosed: async (id, signal) =>
        (await refresh(options.workspace, signal))?.some((entry) => entry.id === id && entry.status === "closed") ?? false,
      loadMessages: (id, signal) => loadMessages(options.workspace, id, signal),
    });
  }, [select, open, refresh, rename, send]);

  const resume = useCallback((id: string, entry: SessionRecord) => {
    start({ workspace: id, runner: entry.runner, purpose: purposeOf(entry), resume: entry.id });
  }, [start]);

  /** Shows what was said before, then connects to the agent. */
  const openSession = useCallback(async (id: string, entry: SessionRecord) => {
    select({ workspace: id, sessionId: entry.id, purpose: purposeOf(entry) });
    show([], entry.runner);
    const current = selection.current;
    let failure = "";
    try {
      const messages = await loadMessages(id, entry.id);
      if (selection.current !== current) return;
      show(messages, entry.runner);
    } catch (cause) {
      if (selection.current !== current) return;
      failure = messageOf(cause);
    }
    if (!entry.archived) resume(id, entry);
    if (failure) setError(failure);
  }, [select, show, resume]);

  /** A chat without a title gets one from its first message. */
  const nameAfter = (text: string) => {
    const title = text.trim().slice(0, TITLE_LENGTH);
    if (!title || !session || session.title) return;
    renameSession(workspace, session.id, title)
      .then(() => refresh(workspace))
      .catch(() => {}); // Only a nicer name: the chat goes on without it.
  };

  return {
    workspace, session, sessionId, purpose, error,
    chat, connection, connected, send, update, retry,
    openWorkspace, start, resume, openSession, nameAfter,
  };
}

export type WorkspaceChat = ReturnType<typeof useWorkspaceChat>;
