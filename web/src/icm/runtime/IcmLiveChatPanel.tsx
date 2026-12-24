import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useThemeMode } from "@/components/application/theme/theme-toggle";
import { Button } from "@/components/base/buttons/button";
import { AgentChatView, type AgentChatSuggestion } from "../../components/AgentChatView";
import type {
  ChatApprovalLevel,
  ChatMessage,
  ChatModelOption,
  ChatQueuedPrompt,
  PendingApproval,
} from "../../types";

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
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<PendingApproval[]>([]);
  const [approvalLevel, setApprovalLevel] = useState<ChatApprovalLevel>("auto_edits");
  const [currentModel, setCurrentModel] = useState<string | null>(null);
  const [availableModels, setAvailableModels] = useState<ChatModelOption[]>([]);
  const [currentRunner, setCurrentRunner] = useState<string>("claude");
  const [thinkingLevel, setThinkingLevel] = useState<string | null>(null);
  const [activeTurn, setActiveTurn] = useState(false);
  const [liveThinking, setLiveThinking] = useState("");
  const [liveText, setLiveText] = useState("");
  const [queuedPrompts, setQueuedPrompts] = useState<ChatQueuedPrompt[]>([]);
  const [reconnectSeq, setReconnectSeq] = useState(0);
  const onTurnFinishedRef = useRef(onTurnFinished);
  onTurnFinishedRef.current = onTurnFinished;

  useEffect(() => {
    let closed = false;
    setError(null);
    setConnected(false);

    const socket = new WebSocket(wsUrl);
    wsRef.current = socket;

    socket.onopen = () => {
      if (!closed) setConnected(true);
    };
    socket.onerror = () => {
      if (!closed) setError("Could not connect to agent session WebSocket.");
    };
    socket.onclose = () => {
      if (!closed) {
        setConnected(false);
        setActiveTurn(false);
      }
    };
    socket.onmessage = (ev) => {
      if (closed) return;
      try {
        const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
        switch (msg.type) {
          case "snapshot":
            setMessages((msg.messages as ChatMessage[]) ?? []);
            setPendingApprovals((msg.pending_approvals as PendingApproval[]) ?? []);
            setQueuedPrompts((msg.queued_prompts as ChatQueuedPrompt[]) ?? []);
            if (typeof msg.approval_level === "string") {
              setApprovalLevel(msg.approval_level as ChatApprovalLevel);
            }
            if (typeof msg.runner === "string") setCurrentRunner(msg.runner);
            setCurrentModel((msg.current_model as string | null) ?? null);
            setThinkingLevel((msg.current_thinking_level as string | null) ?? null);
            setAvailableModels((msg.available_models as ChatModelOption[]) ?? []);
            setActiveTurn(Boolean(msg.active_turn));
            setLiveThinking(typeof msg.live_thinking === "string" ? msg.live_thinking : "");
            setLiveText(typeof msg.live_text === "string" ? msg.live_text : "");
            break;
          case "message":
            if (msg.message) {
              setMessages((prev) => [...prev, msg.message as ChatMessage]);
              setLiveThinking("");
              setLiveText("");
            }
            break;
          case "delta":
            if (msg.kind === "thinking" && typeof msg.delta === "string") {
              setLiveThinking((prev) => prev + msg.delta);
            } else if (typeof msg.delta === "string") {
              setLiveText((prev) => prev + msg.delta);
            }
            break;
          case "approval_request":
            if (msg.approval) {
              setPendingApprovals((prev) => [...prev, msg.approval as PendingApproval]);
            }
            break;
          case "approval_resolved":
            if (typeof msg.request_id === "string") {
              setPendingApprovals((prev) => prev.filter((a) => a.request_id !== msg.request_id));
            }
            break;
          case "queued_prompts":
            setQueuedPrompts((msg.queued_prompts as ChatQueuedPrompt[]) ?? []);
            break;
          case "models":
            setAvailableModels((msg.models as ChatModelOption[]) ?? []);
            if (typeof msg.current_model === "string") setCurrentModel(msg.current_model);
            break;
          case "turn_state": {
            const active = Boolean(msg.active_turn);
            setActiveTurn((prev) => {
              if (prev && !active) onTurnFinishedRef.current?.();
              return active;
            });
            if (!active) {
              setLiveThinking("");
              setLiveText("");
            }
            break;
          }
          case "error":
            if (typeof msg.message === "string") setError(msg.message);
            break;
        }
      } catch {
        // Ignore malformed non-JSON frames.
      }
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
              disabled={!connected || activeTurn}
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
      <div className="min-h-0 flex-1">
        <AgentChatView
          workspace={workspace}
          itemId={itemId}
          sessionId={sessionId}
          theme={theme}
          messages={messages}
          pendingApprovals={pendingApprovals}
          approvalLevel={approvalLevel}
          currentModel={currentModel}
          availableModels={availableModels}
          currentRunner={currentRunner}
          availableRunners={["claude", "codex", "gemini", "opencode"]}
          thinkingLevel={thinkingLevel}
          activeTurn={activeTurn}
          liveThinking={liveThinking}
          liveText={liveText}
          connected={connected}
          readOnly={readOnly}
          queuedPrompts={queuedPrompts}
          suggestions={suggestions}
          renderToolCall={renderToolCall}
          onSendMessage={(text, attachments, mode) =>
            send({ type: "send_message", text, attachments, mode })
          }
          onAnswerApproval={(request_id, decision, answers) =>
            send({ type: "answer_approval", request_id, decision, answers })
          }
          onChangeApprovalLevel={(level) => {
            setApprovalLevel(level);
            send({ type: "set_approval_level", level });
          }}
          onChangeModel={(model) => {
            setCurrentModel(model);
            send({ type: "set_model", model });
          }}
          onChangeRunner={(runner) => {
            setCurrentRunner(runner);
            send({ type: "switch_runner", runner });
          }}
          onChangeThinkingLevel={(level) => {
            setThinkingLevel(level);
            send({ type: "set_thinking_level", level });
          }}
          onRemoveQueuedPrompt={(id) => send({ type: "remove_queued_prompt", id })}
          onInterrupt={() => send({ type: "interrupt" })}
        />
      </div>
    </div>
  );
}
