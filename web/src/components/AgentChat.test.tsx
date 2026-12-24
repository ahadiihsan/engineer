// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { EMPTY_CHAT, type ChatState } from "../utils/chatState";
import { AgentChat } from "./AgentChat";
import type { AgentChatViewProps } from "./AgentChatView";

let view: AgentChatViewProps;
vi.mock("./AgentChatView", () => ({
  AgentChatView: (props: AgentChatViewProps) => {
    view = props;
    return null;
  },
}));

afterEach(cleanup);

function show(connected = true) {
  let chat: ChatState = { ...EMPTY_CHAT, runner: "codex" };
  const send = vi.fn(() => connected);
  const onSent = vi.fn();
  const onModelChosen = vi.fn();
  render(
    <AgentChat
      chat={chat}
      update={(change) => { chat = typeof change === "function" ? change(chat) : change; }}
      send={send}
      onSent={onSent}
      onModelChosen={onModelChosen}
      workspace="alpha" itemId="FEAT-1" sessionId="s1" theme="dark" connected={connected}
    />,
  );
  return { send, onSent, onModelChosen, current: () => chat };
}

it("tells the server about every choice and shows it at once", () => {
  const { send, onModelChosen, current } = show();
  expect(view.currentRunner).toBe("codex");
  view.onChangeModel("m1");
  view.onChangeApprovalLevel("auto");
  view.onChangeThinkingLevel?.("high");
  view.onChangeRunner?.("claude");
  expect(send.mock.calls).toEqual([
    [{ type: "set_model", model: "m1" }],
    [{ type: "set_approval_level", level: "auto" }],
    [{ type: "set_thinking_level", level: "high" }],
    [{ type: "switch_runner", runner: "claude" }],
  ]);
  expect(current()).toMatchObject({ currentModel: "m1", approvalLevel: "auto", thinkingLevel: "high", runner: "codex" });
  expect(onModelChosen).toHaveBeenCalledWith("m1");
});

it("reports a message as sent only when there is a connection", () => {
  const online = show();
  expect(view.onSendMessage("Hi", ["a.txt"], "queue")).toBe(true);
  expect(online.send).toHaveBeenCalledWith({ type: "send_message", text: "Hi", attachments: ["a.txt"], mode: "queue" });
  expect(online.onSent).toHaveBeenCalledWith("Hi");

  const offline = show(false);
  expect(view.onSendMessage("Hi", [])).toBe(false);
  expect(offline.onSent).not.toHaveBeenCalled();
});
