// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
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

const receive = (event: Record<string, unknown>) =>
  act(() => TestSocket.last.onmessage?.({ data: JSON.stringify(event) }));

beforeEach(() => {
  vi.stubGlobal("WebSocket", TestSocket);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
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
  receive({ type: "snapshot", session_id: "s1", runner: "claude", messages: [], active_turn: false });
  receive({ type: "turn_state", active_turn: true, status: "running" });
  receive({ type: "assistant_delta", kind: "text", delta: "Working on the brief" });
  expect(await screen.findByText(/Working on the brief/)).not.toBeNull();
  expect(onTurnFinished).not.toHaveBeenCalled();

  receive({
    type: "assistant_message",
    message: { id: "a1", role: "assistant", blocks: [{ type: "text", text: "The brief is ready" }], created_at: "" },
  });
  receive({ type: "turn_state", active_turn: false, status: "idle" });
  expect(await screen.findByText(/The brief is ready/)).not.toBeNull();
  expect(onTurnFinished).toHaveBeenCalledTimes(1);

  act(() => TestSocket.last.onclose?.());
  expect(screen.queryByRole("button", { name: "Reconnect" })).not.toBeNull();
  expect(screen.queryByText(/The brief is ready/)).not.toBeNull();
});
