import { expect, it } from "vitest";
import type { ChatServerEvent } from "../generated/chat";
import { chatApproval, chatMessage as message, chatSnapshot } from "../testing/chatSocket";
import { disconnectChat, EMPTY_CHAT, reduceChat, titleUpdate } from "./chatState";

const play = (events: ChatServerEvent[], from = EMPTY_CHAT) => events.reduce(reduceChat, from);

const RUNNING_TURN: ChatServerEvent[] = [
  chatSnapshot("s1", { runner: "codex" }),
  { type: "user_message", message: message("u1", "user", "Hi") },
  { type: "turn_state", active_turn: true, status: "running" },
  { type: "assistant_delta", kind: "reasoning", delta: "Think" },
  { type: "assistant_delta", kind: "text", delta: "Hel" },
  { type: "assistant_delta", kind: "text", delta: "lo" },
];

it("shows a reply while it is written, then keeps the final message", () => {
  const during = play(RUNNING_TURN);
  expect(during).toMatchObject({ runner: "codex", activeTurn: true, liveThinking: "Think", liveText: "Hello" });
  expect(during.messages.map(({ id }) => id)).toEqual(["u1"]);

  const after = play([
    { type: "assistant_message", message: message("a1", "assistant", "Hello") },
    { type: "turn_state", active_turn: false, status: "idle" },
  ], during);
  expect(after).toMatchObject({ activeTurn: false, liveThinking: "", liveText: "" });
  expect(after.messages.map(({ id }) => id)).toEqual(["u1", "a1"]);
});

it("tracks tools, approvals, the queue, models and errors", () => {
  const state = play([
    ...RUNNING_TURN,
    { type: "tool_call", call_id: "c1", name: "Read", input: {} },
    { type: "tool_result", call_id: "c1", name: "Read", output: "ok", is_error: false, images: [] },
    { type: "approval_request", approval: chatApproval("r1") },
    { type: "approval_request", approval: chatApproval("r2") },
    { type: "approval_resolved", request_id: "r1", decision: "allow" },
    { type: "queue_updated", session_id: "s1", queued_prompts: [{ id: "q1", text: "Next", attachments: [], order: 0 }] },
    { type: "models_updated", current_model: "m1", available_models: [{ id: "m1", name: "M1" }] },
    { type: "error", message: "Agent stopped" },
  ]);
  expect(state.messages.map(({ id }) => id)).toEqual(["u1", "tool-c1", "toolres-c1", "err-0"]);
  expect(state.pendingApprovals.map(({ request_id }) => request_id)).toEqual(["r2"]);
  expect(state.queuedPrompts).toHaveLength(1);
  expect(state.currentModel).toBe("m1");
});

it("starts clean after switching agent and when the connection drops", () => {
  const switched = reduceChat(play(RUNNING_TURN), {
    type: "runner_switched", from_runner: "codex", runner: "claude", current_thinking_level: "low",
    message: message("switch-1", "system", "Switched"),
  });
  expect(switched).toMatchObject({ runner: "claude", thinkingLevel: "low", activeTurn: false, liveText: "" });
  expect(switched.messages.at(-1)?.id).toBe("switch-1");

  const dropped = disconnectChat(play([...RUNNING_TURN, { type: "approval_request", approval: chatApproval("r1") }]));
  expect(dropped).toMatchObject({ activeTurn: false, liveText: "", pendingApprovals: [] });
  expect(dropped.messages).toHaveLength(1);
});

it("ignores events it does not know", () => {
  expect(reduceChat(EMPTY_CHAT, { type: "heartbeat" })).toBe(EMPTY_CHAT);
});

it("reads a new session title and skips empty ones", () => {
  expect(titleUpdate({ type: "title_updated", session_id: "s1", title: " Fix login " })).toEqual({
    sessionId: "s1", title: "Fix login",
  });
  expect(titleUpdate({ type: "title_updated", session_id: "s1", title: " " })).toBeNull();
  expect(titleUpdate({ type: "heartbeat" })).toBeNull();
});
