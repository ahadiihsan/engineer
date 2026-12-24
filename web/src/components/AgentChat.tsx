import type { Dispatch, SetStateAction } from "react";
import type { ChatClientMsg } from "../generated/chat";
import type { ChatState } from "../utils/chatState";
import { AgentChatView, type AgentChatViewProps } from "./AgentChatView";

/** What the chat fills in by itself. */
type Wired =
  | "messages" | "pendingApprovals" | "queuedPrompts" | "approvalLevel" | "currentModel" | "availableModels"
  | "currentRunner" | "thinkingLevel" | "activeTurn" | "liveThinking" | "liveText" | "liveCitations"
  | "onSendMessage" | "onAnswerApproval" | "onChangeApprovalLevel" | "onChangeModel" | "onChangeRunner"
  | "onChangeThinkingLevel" | "onRemoveQueuedPrompt" | "onInterrupt";

interface AgentChatProps extends Omit<AgentChatViewProps, Wired> {
  chat: ChatState;
  update: Dispatch<SetStateAction<ChatState>>;
  /** Sends a message to the server. False when there is no connection. */
  send: (message: ChatClientMsg) => boolean;
  onSent?: (text: string) => void;
  onModelChosen?: (model: string) => void;
}

/** The chat with an agent, the same on every page. */
export function AgentChat({ chat, update, send, onSent, onModelChosen, ...view }: AgentChatProps) {
  const set = (change: Partial<ChatState>, message: ChatClientMsg) => {
    update((prev) => ({ ...prev, ...change }));
    send(message);
  };

  return (
    <AgentChatView
      {...view}
      messages={chat.messages}
      pendingApprovals={chat.pendingApprovals}
      queuedPrompts={chat.queuedPrompts}
      approvalLevel={chat.approvalLevel}
      currentModel={chat.currentModel}
      availableModels={chat.availableModels}
      currentRunner={chat.runner}
      thinkingLevel={chat.thinkingLevel}
      activeTurn={chat.activeTurn}
      liveThinking={chat.liveThinking}
      liveText={chat.liveText}
      liveCitations={chat.liveCitations}
      onSendMessage={(text, attachments, mode) => {
        const sent = send({ type: "send_message", text, attachments, mode });
        if (sent) onSent?.(text);
        return sent;
      }}
      onAnswerApproval={(request_id, decision, answers) => {
        send({ type: "answer_approval", request_id, decision, answers });
      }}
      onChangeApprovalLevel={(level) => set({ approvalLevel: level }, { type: "set_approval_level", level })}
      onChangeModel={(model) => {
        onModelChosen?.(model);
        set({ currentModel: model }, { type: "set_model", model });
      }}
      onChangeThinkingLevel={(level) => set({ thinkingLevel: level }, { type: "set_thinking_level", level })}
      onChangeRunner={(runner) => {
        send({ type: "switch_runner", runner });
      }}
      onRemoveQueuedPrompt={(id) => {
        send({ type: "remove_queued_prompt", id });
      }}
      onInterrupt={() => {
        send({ type: "interrupt" });
      }}
    />
  );
}
