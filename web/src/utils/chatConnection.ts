const RETRY_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000];
const SOCKET_TIMEOUT_MS = 60_000;

export type ChatConnectionState = "idle" | "connecting" | "connected" | "reconnecting" | "disconnected" | "closed";

interface ChatConnectionOptions {
  params: URLSearchParams;
  socketRef: { current: WebSocket | null };
  onStateChange: (state: ChatConnectionState) => void;
  onMessage: (message: Record<string, unknown>, socket: WebSocket) => void;
  isSessionClosed: (sessionId: string, signal: AbortSignal) => Promise<boolean>;
  onSessionClosed: (sessionId: string, signal: AbortSignal) => Promise<void>;
}

export function connectChat({ params, socketRef, onStateChange, onMessage, isSessionClosed, onSessionClosed }: ChatConnectionOptions) {
  const controller = new AbortController();
  const { signal } = controller;
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  let sessionId = params.get("attach") ?? params.get("resume_session");
  let attempt = 0;
  let retryTimer: number | undefined;
  let socketTimer: number | undefined;

  const retry = () => {
    if (signal.aborted) return;
    const query = new URLSearchParams(params);
    if (sessionId) {
      query.delete("resume_session");
      query.set("attach", sessionId);
    }
    open(query);
  };

  const open = (query: URLSearchParams) => {
    const socket = new WebSocket(`${protocol}//${window.location.host}/api/chat?${query}`);
    socketRef.current = socket;
    let receivedSnapshot = false;
    const isCurrent = () => !signal.aborted && socketRef.current === socket;

    const disconnect = async () => {
      if (!isCurrent()) return;
      window.clearTimeout(socketTimer);
      socketRef.current = null;
      socket.close();

      if (sessionId) {
        onStateChange("reconnecting");
        if (!receivedSnapshot) {
          const probeSignal = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
          const closed = await isSessionClosed(sessionId, probeSignal).catch(() => false);
          if (signal.aborted) return;
          if (closed) {
            onStateChange("closed");
            await onSessionClosed(sessionId, signal).catch(() => {
              // Keep the visible transcript when persisted history is unavailable.
            });
            return;
          }
        }
        const delay = RETRY_DELAYS_MS[attempt++];
        if (delay !== undefined) {
          retryTimer = window.setTimeout(retry, delay);
          return;
        }
      }
      onStateChange("disconnected");
    };

    const expectFrame = () => {
      window.clearTimeout(socketTimer);
      socketTimer = window.setTimeout(disconnect, SOCKET_TIMEOUT_MS);
    };

    expectFrame();
    socket.onclose = disconnect;
    socket.onmessage = (event) => {
      if (!isCurrent()) return;
      if (receivedSnapshot) expectFrame();
      let message: Record<string, unknown>;
      try {
        const decoded: unknown = JSON.parse(String(event.data));
        if (!decoded || typeof decoded !== "object") return;
        message = decoded as Record<string, unknown>;
      } catch {
        return;
      }
      if (message.type === "snapshot" && typeof message.session_id === "string") {
        sessionId = message.session_id;
        receivedSnapshot = true;
        attempt = 0;
        onStateChange("connected");
        expectFrame();
      }
      if (message.type !== "heartbeat") onMessage(message, socket);
    };
  };

  onStateChange("connecting");
  open(params);

  return {
    close: () => {
      if (signal.aborted) return;
      controller.abort();
      window.clearTimeout(retryTimer);
      window.clearTimeout(socketTimer);
      const socket = socketRef.current;
      socketRef.current = null;
      socket?.close();
    },
    retry: () => {
      attempt = 0;
      onStateChange(sessionId ? "reconnecting" : "connecting");
      retry();
    },
  };
}
