import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatClientMsg } from "../generated/chat";
import type { ChatMessage } from "../types";
import { connectChat, type ChatConnectionState } from "../utils/chatConnection";
import { disconnectChat, EMPTY_CHAT, reduceChat, type ChatEvent } from "../utils/chatState";

export interface OpenChatOptions {
  params: URLSearchParams;
  /** Keep the shown messages until the server sends its own. */
  keepMessages?: boolean;
  /** Called after the chat has taken in the event, for anything the page tracks itself. */
  onEvent?: (event: ChatEvent) => void;
  onTurnEnd?: () => void;
  isSessionClosed: (sessionId: string, signal: AbortSignal) => Promise<boolean>;
  /** The saved messages of a session that has ended, or null if there are none to show. */
  loadMessages: (sessionId: string, signal: AbortSignal) => Promise<ChatMessage[] | null>;
}

/** One chat with an agent: what it shows, and the connection behind it. */
export function useChat() {
  const [chat, setChat] = useState(EMPTY_CHAT);
  const [connection, setConnection] = useState<ChatConnectionState>("idle");
  const socketRef = useRef<WebSocket | null>(null);
  const connectionRef = useRef<ReturnType<typeof connectChat> | null>(null);

  const close = useCallback(() => {
    connectionRef.current?.close();
    connectionRef.current = null;
    setConnection("idle");
    setChat(disconnectChat);
  }, []);

  useEffect(() => () => connectionRef.current?.close(), []);

  /** Shows saved messages without connecting. */
  const show = useCallback((messages: ChatMessage[], runner: string) => {
    close();
    setChat({ ...EMPTY_CHAT, runner, messages });
  }, [close]);

  const send = useCallback((message: ChatClientMsg): boolean => {
    const socket = socketRef.current;
    if (socket?.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify(message));
    return true;
  }, []);

  const open = useCallback(({ params, keepMessages, onEvent, onTurnEnd, isSessionClosed, loadMessages }: OpenChatOptions) => {
    close();
    setChat((prev) => ({
      ...EMPTY_CHAT,
      runner: params.get("runner") ?? EMPTY_CHAT.runner,
      messages: keepMessages ? prev.messages : [],
    }));
    let turnActive = false;
    connectionRef.current = connectChat({
      params,
      socketRef,
      onStateChange: (state) => {
        setConnection(state);
        if (state !== "connecting" && state !== "connected") setChat(disconnectChat);
      },
      onMessage: (event) => {
        setChat((prev) => reduceChat(prev, event));
        onEvent?.(event);
        if (event.type !== "snapshot" && event.type !== "turn_state") return;
        const ended = event.type === "turn_state" && turnActive && !event.active_turn;
        turnActive = event.active_turn;
        if (ended) onTurnEnd?.();
      },
      isSessionClosed,
      onSessionClosed: async (sessionId, signal) => {
        const messages = await loadMessages(sessionId, signal);
        if (messages && !signal.aborted) setChat((prev) => ({ ...prev, messages }));
      },
    });
  }, [close]);

  const retry = useCallback(() => connectionRef.current?.retry(), []);

  return { chat, connection, connected: connection === "connected", open, show, close, retry, send, update: setChat };
}
