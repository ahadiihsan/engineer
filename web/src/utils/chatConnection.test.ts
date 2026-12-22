// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectChat } from "./chatConnection";

class TestSocket {
  static sockets: TestSocket[] = [];

  onclose?: () => void;
  onmessage?: (event: { data: string }) => void;

  constructor(readonly url: string) {
    TestSocket.sockets.push(this);
  }

  close = vi.fn();

  receive(message: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

function startConnection(isSessionClosed = vi.fn(async () => false)) {
  const socketRef = { current: null };
  const onStateChange = vi.fn();
  const onMessage = vi.fn();
  const onSessionClosed = vi.fn(async () => {});
  const connection = connectChat({
    params: new URLSearchParams({ scope: "workspace", workspace: "fixture", resume_session: "sess-001" }),
    socketRef,
    onStateChange,
    onMessage,
    isSessionClosed,
    onSessionClosed,
  });
  return { connection, onStateChange, onMessage, onSessionClosed };
}

describe("chat connection recovery", () => {
  beforeEach(() => {
    TestSocket.sockets = [];
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", TestSocket);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("uses heartbeat activity and reattaches to the exact session after a silent disconnect", async () => {
    const { connection, onMessage, onStateChange } = startConnection();
    const [initial] = TestSocket.sockets;
    initial.receive({ type: "snapshot", session_id: "sess-001" });
    await vi.advanceTimersByTimeAsync(40_000);
    initial.receive({ type: "heartbeat" });
    await vi.advanceTimersByTimeAsync(40_000);
    expect(onMessage).toHaveBeenCalledTimes(1);
    expect(onStateChange).toHaveBeenLastCalledWith("connected");

    await vi.advanceTimersByTimeAsync(20_500);
    const query = new URL(TestSocket.sockets[1].url).searchParams;
    expect(query.get("scope")).toBe("workspace");
    expect(query.get("attach")).toBe("sess-001");
    expect(query.has("resume_session")).toBe(false);
    expect(onStateChange).toHaveBeenLastCalledWith("reconnecting");

    TestSocket.sockets[1].receive({ type: "snapshot", session_id: "sess-001" });
    expect(onStateChange).toHaveBeenLastCalledWith("connected");
    TestSocket.sockets[1].onclose?.();
    connection.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(TestSocket.sockets).toHaveLength(2);
  });

  it("stops retrying an ended session and loads its persisted history", async () => {
    const isSessionClosed = vi.fn(async () => true);
    const { connection, onStateChange, onSessionClosed } = startConnection(isSessionClosed);
    TestSocket.sockets[0].onclose?.();
    await vi.advanceTimersByTimeAsync(20_000);

    expect(isSessionClosed).toHaveBeenCalledWith("sess-001", expect.any(AbortSignal));
    expect(onStateChange).toHaveBeenLastCalledWith("closed");
    expect(onSessionClosed).toHaveBeenCalledWith("sess-001", expect.any(AbortSignal));
    expect(TestSocket.sockets).toHaveLength(1);
    connection.close();
  });
});
