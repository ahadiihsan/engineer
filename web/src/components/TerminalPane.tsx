import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { RiRefreshLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { cx } from "@/utils/cx";

const DARK_TERMINAL_THEME = {
  background: "#0F1012",
  foreground: "#F4F5F7",
  cursor: "#F26A2E",
  selectionBackground: "rgba(242, 106, 46, 0.28)",
  black: "#1D1F23",
  red: "#F87171",
  green: "#4ADE80",
  yellow: "#FACC15",
  blue: "#60A5FA",
  magenta: "#C084FC",
  cyan: "#22D3EE",
  white: "#E5E7EB",
  brightBlack: "#6B7280",
  brightRed: "#FCA5A5",
  brightGreen: "#86EFAC",
  brightYellow: "#FDE047",
  brightBlue: "#93C5FD",
  brightMagenta: "#D8B4FE",
  brightCyan: "#67E8F9",
  brightWhite: "#FFFFFF",
};

const LIGHT_TERMINAL_THEME = {
  background: "#FAFAFB",
  foreground: "#18181B",
  cursor: "#EA580C",
  selectionBackground: "rgba(234, 88, 12, 0.18)",
  black: "#27272A",
  red: "#DC2626",
  green: "#16A34A",
  yellow: "#CA8A04",
  blue: "#2563EB",
  magenta: "#9333EA",
  cyan: "#0891B2",
  white: "#E4E4E7",
  brightBlack: "#71717A",
  brightRed: "#EF4444",
  brightGreen: "#22C55E",
  brightYellow: "#EAB308",
  brightBlue: "#3B82F6",
  brightMagenta: "#A855F7",
  brightCyan: "#06B6D4",
  brightWhite: "#FFFFFF",
};

export interface TerminalPaneProps {
  workspace: string;
  terminalId: string;
  title?: string;
  cwd?: string;
  active: boolean;
  theme?: "light" | "dark";
  onStatusChange?: (status: "connecting" | "connected" | "closed") => void;
}

export function TerminalPane({
  workspace,
  terminalId,
  title,
  cwd,
  active,
  theme = "dark",
  onStatusChange,
}: TerminalPaneProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const [status, setStatus] = useState<"connecting" | "connected" | "closed">("connecting");
  const [reconnectNonce, setReconnectNonce] = useState(0);

  const updateStatus = (next: "connecting" | "connected" | "closed") => {
    setStatus(next);
    onStatusChange?.(next);
  };

  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.theme = theme === "dark" ? DARK_TERMINAL_THEME : LIGHT_TERMINAL_THEME;
    }
  }, [theme]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;

    const term = new Terminal({
      cursorBlink: true,
      screenReaderMode: true,
      fontSize: 12.5,
      lineHeight: 1.35,
      letterSpacing: 0,
      scrollback: 5000,
      fontFamily: '"JetBrains Mono", "SF Mono", ui-monospace, Menlo, Monaco, Consolas, monospace',
      theme: theme === "dark" ? DARK_TERMINAL_THEME : LIGHT_TERMINAL_THEME,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon());
    term.open(el);
    try {
      fit.fit();
    } catch {
      // Host may temporarily have 0 dimensions while hidden.
    }

    termRef.current = term;
    fitRef.current = fit;

    const params = new URLSearchParams({ workspace, id: terminalId });
    if (title) params.set("title", title);
    if (cwd) params.set("cwd", cwd);

    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const sock = new WebSocket(`${proto}//${window.location.host}/api/terminal?${params.toString()}`);
    sock.binaryType = "arraybuffer";
    wsRef.current = sock;
    updateStatus("connecting");

    const sendResize = () => {
      if (!el.clientWidth || !el.clientHeight) return;
      try {
        fit.fit();
      } catch {
        return;
      }
      if (sock.readyState === WebSocket.OPEN) {
        sock.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
      }
    };

    sock.onopen = () => {
      updateStatus("connected");
      sendResize();
    };

    sock.onmessage = (event) => {
      if (typeof event.data === "string") {
        // Control messages (e.g. ready handshake) are ignored for terminal output.
        return;
      }
      if (event.data instanceof ArrayBuffer) {
        term.write(new Uint8Array(event.data));
      }
    };

    sock.onclose = () => {
      updateStatus("closed");
    };

    sock.onerror = () => {
      updateStatus("closed");
    };

    const dataSub = term.onData((data) => {
      if (sock.readyState === WebSocket.OPEN) {
        sock.send(JSON.stringify({ type: "input", data }));
      }
    });

    let resizeTimer: number | undefined;
    const observer = new ResizeObserver(() => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(sendResize, 40);
    });
    observer.observe(el);

    return () => {
      window.clearTimeout(resizeTimer);
      observer.disconnect();
      dataSub.dispose();
      sock.onopen = null;
      sock.onmessage = null;
      sock.onclose = null;
      sock.onerror = null;
      if (sock.readyState === WebSocket.OPEN || sock.readyState === WebSocket.CONNECTING) {
        sock.close();
      }
      wsRef.current = null;
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspace, terminalId, reconnectNonce]);

  useEffect(() => {
    if (!active) return;
    const el = hostRef.current;
    const fit = fitRef.current;
    const term = termRef.current;
    const sock = wsRef.current;
    if (!el || !fit || !term) return;
    const frame = window.requestAnimationFrame(() => {
      if (!el.clientWidth || !el.clientHeight) return;
      try {
        fit.fit();
      } catch {
        return;
      }
      if (sock?.readyState === WebSocket.OPEN) {
        sock.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
      }
      term.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [active]);

  return (
    <div
      className={cx(
        "relative flex h-full min-h-0 w-full flex-col overflow-hidden",
        theme === "dark" ? "bg-[#0F1012]" : "bg-[#FAFAFB]",
      )}
    >
      <div
        ref={hostRef}
        className="min-h-0 w-full flex-1 overflow-hidden px-2 py-1.5"
        onMouseDown={() => termRef.current?.focus()}
      />
      {status === "closed" && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-separator-border bg-background-secondary-default px-3 py-2">
          <span className="text-caption-1-regular text-text-secondary">
            Terminal session closed.
          </span>
          <Button
            variant="secondary"
            size="small"
            leadingIcon={RiRefreshLine}
            onClick={() => setReconnectNonce((n) => n + 1)}
          >
            Restart shell
          </Button>
        </div>
      )}
    </div>
  );
}
