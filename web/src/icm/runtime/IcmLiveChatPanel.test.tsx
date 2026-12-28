// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChatServerEvent } from "../../generated/chat";
import { chatMessage, chatSnapshot } from "../../testing/chatSocket";
import { RunnersContext } from "../../utils/runners";
import { IcmLiveChatPanel } from "./IcmLiveChatPanel";

class TestSocket {
  static readonly OPEN = 1;
  static last: TestSocket;
  readyState = 1;
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (event: { data: string }) => void;
  send = vi.fn();
  close = vi.fn();

  constructor(readonly url: string) {
    TestSocket.last = this;
  }
}

const receive = (event: ChatServerEvent) =>
  act(() => TestSocket.last.onmessage?.({ data: JSON.stringify(event) }));

beforeEach(() => {
  vi.stubGlobal("WebSocket", TestSocket);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn() as never;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("shows replies as they arrive and says when the connection drops", async () => {
  const onTurnFinished = vi.fn();
  render(<IcmLiveChatPanel workspace="demo" itemId="PLAY-1" sessionId="s1" wsUrl="ws://test/chat" onTurnFinished={onTurnFinished} />);
  act(() => TestSocket.last.onopen?.());
  receive(chatSnapshot("s1"));
  receive({ type: "turn_state", active_turn: true, status: "running" });
  receive({ type: "assistant_delta", kind: "text", delta: "Working on the brief" });
  expect(await screen.findByText(/Working on the brief/)).not.toBeNull();
  expect(onTurnFinished).not.toHaveBeenCalled();

  receive({ type: "assistant_message", message: chatMessage("a1", "assistant", "The brief is ready") });
  receive({ type: "turn_state", active_turn: false, status: "idle" });
  expect(await screen.findByText(/The brief is ready/)).not.toBeNull();
  expect(onTurnFinished).toHaveBeenCalledTimes(1);

  act(() => TestSocket.last.onclose?.());
  expect(screen.queryByRole("button", { name: "Reconnect" })).not.toBeNull();
  expect(screen.queryByText(/The brief is ready/)).not.toBeNull();
});

const SWITCH: ChatServerEvent = {
  type: "runner_switched", from_runner: "claude", runner: "codex", current_thinking_level: null,
  message: chatMessage("switch-1", "system", "Switched from Claude to Codex"),
};

it("offers the first message until somebody writes, also after switching agents", () => {
  render(
    <IcmLiveChatPanel
      workspace="demo" itemId="PLAY-1" sessionId="s1" wsUrl="ws://test/chat"
      suggestions={[{ label: "Start Brief", prompt: "Write the brief" }]}
    />,
  );
  act(() => TestSocket.last.onopen?.());
  receive(chatSnapshot("s1"));
  receive(SWITCH);
  expect(screen.queryByText("Switched from Claude to Codex")).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Start Brief" }));
  expect(JSON.parse(TestSocket.last.send.mock.calls[0][0])).toMatchObject({ type: "send_message", text: "Write the brief" });

  receive({ type: "user_message", message: chatMessage("u1", "user", "Write the brief") });
  expect(screen.queryByRole("button", { name: "Start Brief" })).toBeNull();
});

it("does not offer a first message under an error", () => {
  render(
    <IcmLiveChatPanel
      workspace="demo" itemId="PLAY-1" sessionId="s1" wsUrl="ws://test/chat"
      suggestions={[{ label: "Start Brief", prompt: "Write the brief" }]}
    />,
  );
  act(() => TestSocket.last.onopen?.());
  receive(chatSnapshot("s1", { messages: [chatMessage("err-0", "system", "The agent stopped")] }));
  expect(screen.queryByText("The agent stopped")).not.toBeNull();
  expect(screen.queryByRole("button", { name: "Start Brief" })).toBeNull();
});

it("lists the agents that are turned on", () => {
  render(
    <RunnersContext value={["codex", "agy"]}>
      <IcmLiveChatPanel workspace="demo" itemId="PLAY-1" sessionId="s1" wsUrl="ws://test/chat" />
    </RunnersContext>,
  );
  act(() => TestSocket.last.onopen?.());
  receive(chatSnapshot("s1", { runner: "codex" }));
  fireEvent.click(screen.getByRole("button", { name: "Agent: Codex" }));
  const menu = within(screen.getByRole("dialog", { name: "Switch agent" }));
  expect(menu.getAllByRole("button").map(({ textContent }) => textContent)).toEqual(["Codex", "Antigravity"]);
});

it("keeps the agent in use in the list when it is turned off", () => {
  render(
    <RunnersContext value={["codex"]}>
      <IcmLiveChatPanel workspace="demo" itemId="PLAY-1" sessionId="s1" wsUrl="ws://test/chat" />
    </RunnersContext>,
  );
  act(() => TestSocket.last.onopen?.());
  receive(chatSnapshot("s1", { runner: "claude" }));
  fireEvent.click(screen.getByRole("button", { name: "Agent: Claude" }));
  const menu = within(screen.getByRole("dialog", { name: "Switch agent" }));
  expect(menu.getAllByRole("button").map(({ textContent }) => textContent)).toEqual(["Claude", "Codex"]);
});
