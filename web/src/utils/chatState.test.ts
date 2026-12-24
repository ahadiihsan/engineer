import { expect, it } from "vitest";
import { disconnectChat, EMPTY_CHAT, reduceChat, type ChatEvent } from "./chatState";

const message = (id: string, role: string, text: string) => ({
  id, role, blocks: [{ type: "text", text }], created_at: "",
});
const play = (events: ChatEvent[]) => events.reduce(reduceChat, EMPTY_CHAT);

const RUNNING_TURN: ChatEvent[] = [
  { type: "snapshot", session_id: "s1", runner: "codex", messages: [], active_turn: false, approval_level: "ask" },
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

  const after = [
    { type: "assistant_message", message: message("a1", "assistant", "Hello") },
    { type: "turn_state", active_turn: false, status: "idle" },
  ].reduce(reduceChat, during);
  expect(after).toMatchObject({ activeTurn: false, liveThinking: "", liveText: "" });
  expect(after.messages.map(({ id }) => id)).toEqual(["u1", "a1"]);
});

it("tracks tools, approvals, the queue, models and errors", () => {
  const state = play([
    ...RUNNING_TURN,
    { type: "tool_call", call_id: "c1", name: "Read", input: {} },
    { type: "tool_result", call_id: "c1", name: "Read", output: "ok", is_error: false, images: [] },
    { type: "approval_request", approval: { request_id: "r1" } },
    { type: "approval_request", approval: { request_id: "r2" } },
    { type: "approval_resolved", request_id: "r1", decision: "allow" },
    { type: "queue_updated", queued_prompts: [{ id: "q1", text: "Next" }] },
    { type: "models_updated", current_model: "m1", available_models: [{ id: "m1", label: "M1" }] },
    { type: "error", message: "Agent stopped" },
  ]);
  expect(state.messages.map(({ id }) => id)).toEqual(["u1", "tool-c1", "toolres-c1", "err-3"]);
  expect(state.pendingApprovals.map(({ request_id }) => request_id)).toEqual(["r2"]);
  expect(state.queuedPrompts).toHaveLength(1);
  expect(state.currentModel).toBe("m1");
});

it("starts clean after switching agent and when the connection drops", () => {
  const switched = reduceChat(play(RUNNING_TURN), {
    type: "runner_switched", from_runner: "codex", runner: "claude", message: message("switch-1", "system", "Switched"),
  });
  expect(switched).toMatchObject({ runner: "claude", activeTurn: false, liveText: "" });
  expect(switched.messages.at(-1)?.id).toBe("switch-1");

  const dropped = disconnectChat(play([...RUNNING_TURN, { type: "approval_request", approval: { request_id: "r1" } }]));
  expect(dropped).toMatchObject({ activeTurn: false, liveText: "", pendingApprovals: [] });
  expect(dropped.messages).toHaveLength(1);
});

it("ignores events it does not know", () => {
  expect(reduceChat(EMPTY_CHAT, { type: "heartbeat" })).toBe(EMPTY_CHAT);
});
