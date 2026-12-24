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

/** What the server sends (`ChatServerEvent` in `chat/protocol.rs`). */
export type ChatEvent = Record<string, unknown>;

const NOTHING_LIVE = { liveThinking: "", liveText: "", liveCitations: [] };

const text = (value: unknown) => (typeof value === "string" ? value : "");
const textOrNull = (value: unknown) => (typeof value === "string" ? value : null);
const list = <T>(value: unknown) => (Array.isArray(value) ? (value as T[]) : []);

function withMessage(state: ChatState, message: unknown): ChatMessage[] {
  return message ? [...state.messages, message as ChatMessage] : state.messages;
}

/** Applies one server event to the chat. Events it does not know leave the chat unchanged. */
export function reduceChat(state: ChatState, event: ChatEvent): ChatState {
  switch (event.type) {
    case "snapshot":
      return {
        branch: textOrNull(event.branch) ?? undefined,
        runner: textOrNull(event.runner) ?? state.runner,
        messages: list(event.messages),
        pendingApprovals: list(event.pending_approvals),
        queuedPrompts: list(event.queued_prompts),
        approvalLevel: (textOrNull(event.approval_level) as ChatApprovalLevel | null) ?? "ask",
        currentModel: textOrNull(event.current_model),
        availableModels: list(event.available_models),
        thinkingLevel: textOrNull(event.current_thinking_level),
        activeTurn: Boolean(event.active_turn),
        liveThinking: text(event.live_thinking),
        liveText: text(event.live_text),
        liveCitations: list(event.live_citations),
      };
    case "user_message":
      return { ...state, ...NOTHING_LIVE, messages: withMessage(state, event.message) };
    case "assistant_delta":
      return event.kind === "reasoning"
        ? { ...state, liveThinking: state.liveThinking + text(event.delta) }
        : { ...state, liveText: state.liveText + text(event.delta) };
    case "citations_updated":
      return { ...state, liveCitations: list(event.citations) };
    case "assistant_message":
      return {
        ...state,
        messages: withMessage(state, event.message),
        liveThinking: "",
        liveText: "",
        liveCitations: state.liveCitations.filter((citation) => citation.citation_marker),
      };
    case "tool_call":
    case "tool_result":
    case "activity_updated":
      return { ...state, messages: reduceActivity(state.messages, event) };
    case "approval_request":
      return event.approval
        ? { ...state, pendingApprovals: [...state.pendingApprovals, event.approval as PendingApproval] }
        : state;
    case "approval_resolved":
      return {
        ...state,
        pendingApprovals: state.pendingApprovals.filter((approval) => approval.request_id !== event.request_id),
      };
    case "queue_updated":
      return { ...state, queuedPrompts: list(event.queued_prompts) };
    case "models_updated":
      return {
        ...state,
        currentModel: textOrNull(event.current_model),
        availableModels: list(event.available_models),
      };
    case "runner_switched":
      return {
        ...state,
        ...NOTHING_LIVE,
        runner: textOrNull(event.runner) ?? state.runner,
        messages: withMessage(state, event.message),
        pendingApprovals: [],
        activeTurn: false,
      };
    case "turn_state":
      return event.active_turn
        ? { ...state, activeTurn: true }
        : { ...state, ...NOTHING_LIVE, activeTurn: false };
    case "error":
      return {
        ...state,
        messages: withMessage(state, {
          id: `err-${state.messages.filter(({ id }) => id.startsWith("err-")).length}`,
          role: "system",
          blocks: [{ type: "text", text: text(event.message) || "Chat session error." }],
          created_at: "",
        }),
      };
    default:
      return state;
  }
}

/** The new title of a session, if this event carries one. */
export function titleUpdate(event: ChatEvent): { sessionId: string; title: string } | null {
  const title = text(event.title).trim();
  const sessionId = text(event.session_id);
  return event.type === "title_updated" && title && sessionId ? { sessionId, title } : null;
}

/** Nothing can be running, waiting or queued while the connection is down. */
export function disconnectChat(state: ChatState): ChatState {
  return { ...state, ...NOTHING_LIVE, activeTurn: false, pendingApprovals: [], queuedPrompts: [] };
}
