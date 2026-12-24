import { act } from "@testing-library/react";
import { vi } from "vitest";
import type { ChatClientMsg, ChatMessage, ChatServerEvent, PendingApproval } from "../generated/chat";

/** A stand-in for the chat connection. Tests play the server through it. */
export class ChatSocket {
  static readonly OPEN = 1;
  static all: ChatSocket[] = [];

  readyState = 1;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: ChatClientMsg[] = [];

  constructor(readonly url: string) {
    ChatSocket.all.push(this);
  }

  static get last(): ChatSocket {
    return ChatSocket.all[ChatSocket.all.length - 1];
  }

  get query() {
    return new URL(this.url, "http://localhost").searchParams;
  }

  send(data: string) {
    this.sent.push(JSON.parse(data) as ChatClientMsg);
  }

  close() {
    this.readyState = 3;
  }

  receive(...events: object[]) {
    act(() => events.forEach((event) => this.onmessage?.({ data: JSON.stringify(event) })));
  }

  drop() {
    this.readyState = 3;
    act(() => {
      this.onclose?.();
    });
  }
}

export const chatMessage = (id: string, role: ChatMessage["role"], text: string): ChatMessage => ({
  id, role, blocks: [{ type: "text", text }], created_at: "",
});

export const chatApproval = (request_id: string): PendingApproval => ({
  request_id, kind: "permission", tool_name: "Bash", summary: "", input: {}, questions: [],
});

type Snapshot = Extract<ChatServerEvent, { type: "snapshot" }>;

export const chatSnapshot = (session_id: string, rest: object = {}): Snapshot => ({
  type: "snapshot",
  session_id,
  runner: "claude",
  branch: null,
  status: "idle",
  approval_level: "ask",
  current_model: null,
  available_models: [],
  messages: [],
  pending_approvals: [],
  queued_prompts: [],
  active_turn: false,
  live_thinking: "",
  live_text: "",
  ...rest,
});

/** Browser features that jsdom does not have. */
export function stubBrowser() {
  ChatSocket.all = [];
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.stubGlobal("WebSocket", ChatSocket);
  vi.stubGlobal("EventSource", class { close() {} });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("CSS", { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, "\\$&") });
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn() as never;
}
