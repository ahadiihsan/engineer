import type { ChatServerEvent } from "../generated/chat";
import type {
  ChatApprovalLevel,
  ChatCitation,
  ChatMessage,
  ChatModelOption,
  ChatQueuedPrompt,
  PendingApproval,
} from "../types";
import { reduceActivity } from "./chatActivity";

export interface ChatState {
  branch?: string;
  runner: string;
  messages: ChatMessage[];
  pendingApprovals: PendingApproval[];
  queuedPrompts: ChatQueuedPrompt[];
  approvalLevel: ChatApprovalLevel;
  currentModel: string | null;
  availableModels: ChatModelOption[];
  thinkingLevel: string | null;
  activeTurn: boolean;
  liveThinking: string;
  liveText: string;
  liveCitations: ChatCitation[];
}

export const EMPTY_CHAT: ChatState = {
  runner: "claude",
  messages: [],
  pendingApprovals: [],
  queuedPrompts: [],
  approvalLevel: "ask",
  currentModel: null,
  availableModels: [],
  thinkingLevel: null,
  activeTurn: false,
  liveThinking: "",
  liveText: "",
  liveCitations: [],
};

type FieldOf<T> = T extends unknown ? keyof T : never;
type WithEveryField<T, All extends PropertyKey> = T extends unknown
  ? T & { [Field in Exclude<All, keyof T>]?: undefined }
  : never;

/** What the server sends. Fields of other event types read as undefined. */
export type ChatEvent = WithEveryField<ChatServerEvent, FieldOf<ChatServerEvent>>;

const NOTHING_LIVE = { liveThinking: "", liveText: "", liveCitations: [] };

/** Applies one server event to the chat. Events it does not know leave the chat unchanged. */
export function reduceChat(state: ChatState, event: ChatServerEvent): ChatState {
  switch (event.type) {
    case "snapshot":
      return {
        branch: event.branch ?? undefined,
        runner: event.runner,
        messages: event.messages,
        pendingApprovals: event.pending_approvals,
        queuedPrompts: event.queued_prompts,
        approvalLevel: event.approval_level,
        currentModel: event.current_model,
        availableModels: event.available_models,
        thinkingLevel: event.current_thinking_level ?? null,
        activeTurn: event.active_turn,
        liveThinking: event.live_thinking,
        liveText: event.live_text,
        liveCitations: event.live_citations ?? [],
      };
    case "user_message":
      return { ...state, ...NOTHING_LIVE, messages: [...state.messages, event.message] };
    case "assistant_delta":
      return event.kind === "reasoning"
        ? { ...state, liveThinking: state.liveThinking + event.delta }
        : { ...state, liveText: state.liveText + event.delta };
    case "citations_updated":
      return { ...state, liveCitations: event.citations };
    case "assistant_message":
      return {
        ...state,
        messages: [...state.messages, event.message],
        liveThinking: "",
        liveText: "",
        liveCitations: state.liveCitations.filter((citation) => citation.citation_marker),
      };
    case "tool_call":
    case "tool_result":
    case "activity_updated":
      return { ...state, messages: reduceActivity(state.messages, event) };
    case "approval_request":
      return { ...state, pendingApprovals: [...state.pendingApprovals, event.approval] };
    case "approval_resolved":
      return {
        ...state,
        pendingApprovals: state.pendingApprovals.filter((approval) => approval.request_id !== event.request_id),
      };
    case "queue_updated":
      return { ...state, queuedPrompts: event.queued_prompts };
    case "models_updated":
      return { ...state, currentModel: event.current_model, availableModels: event.available_models };
    case "runner_switched":
      return {
        ...state,
        ...NOTHING_LIVE,
        runner: event.runner,
        thinkingLevel: event.current_thinking_level ?? null,
        messages: [...state.messages, event.message],
        pendingApprovals: [],
        activeTurn: false,
      };
    case "turn_state":
      return event.active_turn
        ? { ...state, activeTurn: true }
        : { ...state, ...NOTHING_LIVE, activeTurn: false };
    case "error": {
      const errors = state.messages.filter(({ id }) => id.startsWith("err-")).length;
      const shown: ChatMessage = {
        id: `err-${errors}`,
        role: "system",
        blocks: [{ type: "text", text: event.message || "Chat session error." }],
        created_at: "",
      };
      return { ...state, messages: [...state.messages, shown] };
    }
    default:
      return state;
  }
}

/** The new title of a session, if this event carries one. */
export function titleUpdate(event: ChatServerEvent): { sessionId: string; title: string } | null {
  if (event.type !== "title_updated") return null;
  const title = event.title.trim();
  return title ? { sessionId: event.session_id, title } : null;
}

/** Nothing can be running, waiting or queued while the connection is down. */
export function disconnectChat(state: ChatState): ChatState {
  return { ...state, ...NOTHING_LIVE, activeTurn: false, pendingApprovals: [], queuedPrompts: [] };
}
