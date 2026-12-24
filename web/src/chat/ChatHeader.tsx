import type { ReactNode } from "react";
import { RiArrowRightSLine, RiFolder3Line, RiTerminalBoxLine } from "@remixicon/react";
import { Button, IconButton } from "@/ds/Button";
import { Tag } from "@/ds/Tag";
import type { useChat } from "../hooks/useChat";

export type Connection = ReturnType<typeof useChat>["connection"];

interface ChatHeaderProps {
  workspace: string;
  /** The name of the open chat, if one is open. */
  title?: string;
  isIntake?: boolean;
  error?: string;
  /** Sits before the name, such as a button that opens the list. */
  leading?: ReactNode;
  isPanelOpen: boolean;
  onTogglePanel: () => void;
}

/** Which chat is open, and the button for the panel beside it. */
export function ChatHeader({ workspace, title, isIntake, error, leading, isPanelOpen, onTogglePanel }: ChatHeaderProps) {
  return (
    <div className="flex h-11.5 shrink-0 items-center justify-between gap-2 border-b border-line px-4">
      <div className="flex min-w-0 items-center gap-1.5 text-label">
        {leading}
        <RiFolder3Line aria-hidden className="size-4 shrink-0 text-ink-soft" />
        <span className="truncate text-ink-soft">{workspace}</span>
        {title && (
          <>
            <RiArrowRightSLine aria-hidden className="size-4 shrink-0 text-ink-soft rtl:rotate-180" />
            <span className="truncate text-ink">{title}</span>
          </>
        )}
        {isIntake && <Tag>PRD intake</Tag>}
      </div>
      <div className="flex min-w-0 items-center gap-2">
        {error && <span role="alert" title={error} className="truncate text-caption text-fail">{error}</span>}
        <IconButton
          size="small"
          icon={RiTerminalBoxLine}
          label={isPanelOpen ? "Hide terminal panel" : "Open terminal panel"}
          aria-pressed={isPanelOpen}
          className={isPanelOpen ? "bg-ink/8 text-ink" : undefined}
          onPress={onTogglePanel}
        />
      </div>
    </div>
  );
}

const PROBLEMS = {
  reconnecting: "Reconnecting to agent…",
  disconnected: "Agent disconnected.",
  closed: "Agent session ended.",
} as const;

interface ConnectionBarProps {
  connection: Connection;
  onReconnect: () => void;
  /** Left out when the ended session can't go on, such as an archived one. */
  onResume?: () => void;
}

/** Says when the agent can't be reached, and offers the way back. */
export function ConnectionBar({ connection, onReconnect, onResume }: ConnectionBarProps) {
  if (connection !== "reconnecting" && connection !== "disconnected" && connection !== "closed") return null;
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-ground px-4 py-2 text-compact font-normal text-ink-soft motion-safe:animate-rise-in">
      <span role="status">{PROBLEMS[connection]}</span>
      {connection === "disconnected" && <Button size="small" onPress={onReconnect}>Reconnect</Button>}
      {connection === "closed" && onResume && <Button size="small" onPress={onResume}>Resume Session</Button>}
    </div>
  );
}
