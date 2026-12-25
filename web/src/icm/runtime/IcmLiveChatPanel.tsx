import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useThemeMode } from "@/src/utils/theme";
import { AgentChat } from "../../components/AgentChat";
import type { AgentChatSuggestion } from "../../components/AgentChatView";
import type { ChatClientMsg } from "../../generated/chat";
import { disconnectChat, EMPTY_CHAT, reduceChat, type ChatEvent } from "../../utils/chatState";
import { Button } from "@/ds/Button";

interface IcmLiveChatPanelProps {
  workspace: string;
  itemId: string;
  sessionId: string;
  wsUrl: string;
  readOnly?: boolean;
  notice?: ReactNode;
  pendingPrompt?: { text: string; label?: string; onDismiss: () => void } | null;
  suggestions?: AgentChatSuggestion[];
  renderToolCall?: (call: { call_id: string; name: string; input: unknown }) => ReactNode;
  onTurnFinished?: () => void;
}

export function IcmLiveChatPanel({
  workspace,
  itemId,
  sessionId,
  wsUrl,
  readOnly = false,
  notice,
  pendingPrompt,
  suggestions,
  renderToolCall,
  onTurnFinished,
}: IcmLiveChatPanelProps) {
  const theme = useThemeMode();
  const wsRef = useRef<WebSocket | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chat, setChat] = useState(EMPTY_CHAT);
  const [reconnectSeq, setReconnectSeq] = useState(0);
  const onTurnFinishedRef = useRef(onTurnFinished);
  onTurnFinishedRef.current = onTurnFinished;

  useEffect(() => {
    let closed = false;
    let turnActive = false;
    setError(null);
    setConnected(false);

    const socket = new WebSocket(wsUrl);
    wsRef.current = socket;

    socket.onopen = () => {
      if (!closed) setConnected(true);
    };
    socket.onclose = () => {
      if (closed) return;
      setConnected(false);
      setChat(disconnectChat);
      setError("The connection to the agent session was lost.");
    };
    socket.onmessage = (ev) => {
      if (closed) return;
      let event: ChatEvent;
      try {
        event = JSON.parse(String(ev.data)) as ChatEvent;
      } catch {
        return; // Not a chat event.
      }
      setChat((prev) => reduceChat(prev, event));
      if (event.type !== "snapshot" && event.type !== "turn_state") return;
      const finished = turnActive && !event.active_turn;
      turnActive = event.active_turn;
      if (finished) onTurnFinishedRef.current?.();
    };

    return () => {
      closed = true;
      socket.close();
      if (wsRef.current === socket) wsRef.current = null;
    };
  }, [wsUrl, reconnectSeq]);

  const send = useCallback((payload: ChatClientMsg): boolean => {
    const ws = wsRef.current;
    if (ws?.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(payload));
    return true;
  }, []);

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-surface">
      {notice}
      {pendingPrompt && !readOnly && (
        <div className="flex flex-col gap-2 border-b border-line bg-ink/4 px-3 py-2.5 text-caption font-normal text-ink">
          <p className="font-medium">{pendingPrompt.label ?? "Suggested prompt"}</p>
          <p className="line-clamp-3 text-ink-soft">{pendingPrompt.text}</p>
          <div className="flex items-center justify-end gap-1.5">
            <Button size="tiny" variant="secondary" onPress={pendingPrompt.onDismiss}>
              Dismiss
            </Button>
            <Button
              variant="primary"
              size="tiny"
              isDisabled={!connected || chat.activeTurn}
              onPress={() => {
                send({ type: "send_message", text: pendingPrompt.text });
                pendingPrompt.onDismiss();
              }}
            >
              Send to session
            </Button>
          </div>
        </div>
      )}
      {error && (
        <div className="flex items-center justify-between gap-2 border-b border-line bg-ink/6 px-3 py-2 text-compact font-normal text-ink">
          <span>{error}</span>
          <Button size="tiny" variant="secondary" onPress={() => setReconnectSeq((n) => n + 1)}>
            Reconnect
          </Button>
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col">
        <AgentChat
          chat={chat}
          update={setChat}
          send={send}
          workspace={workspace}
          itemId={itemId}
          sessionId={sessionId}
          theme={theme}
          branch={chat.branch}
          availableRunners={["claude", "codex", "gemini", "opencode"]}
          connected={connected}
          readOnly={readOnly}
          suggestions={suggestions}
          renderToolCall={renderToolCall}
        />
      </div>
    </div>
  );
}
