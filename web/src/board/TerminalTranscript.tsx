import { useLayoutEffect, useMemo, useRef } from "react";
import { AgentIcon } from "../components/AgentIcon";
import type { SessionRecord } from "../types";
import { terminalText } from "../utils/terminalText";

/** Older sessions could run in a terminal. They can still be read, but not continued. */
export const ranInTerminal = ({ mode, log_file }: Pick<SessionRecord, "mode" | "log_file">): boolean =>
  mode !== "chat" && !log_file.endsWith(".chat.jsonl");

/** Logs have no size limit, and the end of one is what tells how the session went. */
const MAX_PRINTED = 4_000_000;
const MAX_LINES = 5000;

function endOf(printed: string) {
  const recent = printed.slice(-MAX_PRINTED);
  const lines = terminalText(recent).split("\n");
  const isCut = recent.length < printed.length || lines.length > MAX_LINES;
  return { text: lines.slice(-MAX_LINES).join("\n"), isCut };
}

interface TerminalTranscriptProps {
  sessionId: string;
  runner: string;
  /** Everything the session printed, with its colour and cursor commands. */
  printed: string;
}

/** What an old terminal session printed. Opens at the end, as the terminal did. */
export function TerminalTranscript({ sessionId, runner, printed }: TerminalTranscriptProps) {
  const { text, isCut } = useMemo(() => endOf(printed), [printed]);
  const outputRef = useRef<HTMLPreElement>(null);
  useLayoutEffect(() => {
    const output = outputRef.current;
    if (output) output.scrollTop = output.scrollHeight;
  }, [text]);
  return (
    <div className="flex flex-1 min-h-0 flex-col p-2">
      <div className="flex flex-1 min-h-0 flex-col overflow-hidden rounded-panel border border-(--color-terminal-border) bg-(--color-terminal-bg) shadow-rest">
        <div className="flex items-center justify-between border-b border-(--color-terminal-border) bg-(--color-terminal-bar) px-3.5 py-2 font-mono text-caption text-(--color-terminal-text)">
          <div className="flex items-center gap-2 min-w-0 truncate">
            <AgentIcon runner={runner} size={14} />
            <span className="truncate">transcript · {sessionId}</span>
          </div>
          <span className="ms-2 shrink-0">read only</span>
        </div>
        <pre
          ref={outputRef}
          tabIndex={0}
          aria-label={`Transcript of ${sessionId}`}
          className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap wrap-anywhere px-3.5 py-3 font-mono text-compact font-normal text-(--color-terminal-text) outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ink"
        >
          {isCut && "(earlier output is not shown)\n\n"}
          {text || "(empty session log)"}
        </pre>
      </div>
    </div>
  );
}
