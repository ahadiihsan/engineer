import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useThemeMode } from "@/components/application/theme/theme-toggle";
import { Button } from "@/components/base/buttons/button";
import { AgentChatView, type AgentChatSuggestion } from "../../components/AgentChatView";
import { disconnectChat, EMPTY_CHAT, reduceChat, type ChatEvent } from "../../utils/chatState";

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
      turnActive = Boolean(event.active_turn);
      if (finished) onTurnFinishedRef.current?.();
    };

    return () => {
      closed = true;
      socket.close();
      if (wsRef.current === socket) wsRef.current = null;
    };
  }, [wsUrl, reconnectSeq]);

  const send = useCallback((payload: unknown): boolean => {
    const ws = wsRef.current;
    if (ws?.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(payload));
    return true;
  }, []);

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background-primary-default">
      {notice}
      {pendingPrompt && !readOnly && (
        <div className="flex flex-col gap-2 border-b border-separator-border bg-status-yellow-background/70 px-3 py-2.5 text-caption-1-regular text-status-yellow-text">
          <p className="font-medium">{pendingPrompt.label ?? "Suggested prompt"}</p>
          <p className="line-clamp-3 text-text-secondary">{pendingPrompt.text}</p>
          <div className="flex items-center justify-end gap-1.5">
            <Button size="xs" variant="secondary" onClick={pendingPrompt.onDismiss}>
              Dismiss
            </Button>
            <Button
              size="xs"
              disabled={!connected || chat.activeTurn}
              onClick={() => {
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
        <div className="flex items-center justify-between gap-2 border-b border-separator-border bg-status-yellow-background px-3 py-2 text-body-2-regular text-status-yellow-text">
          <span>{error}</span>
          <Button size="xs" variant="secondary" onClick={() => setReconnectSeq((n) => n + 1)}>
            Reconnect
          </Button>
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col">
        <AgentChatView
          workspace={workspace}
          itemId={itemId}
          sessionId={sessionId}
          theme={theme}
          branch={chat.branch}
          messages={chat.messages}
          pendingApprovals={chat.pendingApprovals}
          approvalLevel={chat.approvalLevel}
          currentModel={chat.currentModel}
          availableModels={chat.availableModels}
          currentRunner={chat.runner}
          availableRunners={["claude", "codex", "gemini", "opencode"]}
          thinkingLevel={chat.thinkingLevel}
          activeTurn={chat.activeTurn}
          liveThinking={chat.liveThinking}
          liveText={chat.liveText}
          liveCitations={chat.liveCitations}
          connected={connected}
          readOnly={readOnly}
          queuedPrompts={chat.queuedPrompts}
          suggestions={suggestions}
          renderToolCall={renderToolCall}
          onSendMessage={(text, attachments, mode) =>
            send({ type: "send_message", text, attachments, mode })
          }
          onAnswerApproval={(request_id, decision, answers) =>
            send({ type: "answer_approval", request_id, decision, answers })
          }
          onChangeApprovalLevel={(level) => {
            setChat((prev) => ({ ...prev, approvalLevel: level }));
            send({ type: "set_approval_level", level });
          }}
          onChangeModel={(model) => {
            setChat((prev) => ({ ...prev, currentModel: model }));
            send({ type: "set_model", model });
          }}
          onChangeRunner={(runner) => {
            send({ type: "switch_runner", runner });
          }}
          onChangeThinkingLevel={(level) => {
            setChat((prev) => ({ ...prev, thinkingLevel: level }));
            send({ type: "set_thinking_level", level });
          }}
          onRemoveQueuedPrompt={(id) => send({ type: "remove_queued_prompt", id })}
          onInterrupt={() => send({ type: "interrupt" })}
        />
      </div>
    </div>
  );
}
