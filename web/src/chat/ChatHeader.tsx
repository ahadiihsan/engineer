import { RiFolder3Line, RiMenuLine, RiTerminalBoxLine } from "@remixicon/react";
import { Button, IconButton } from "@/ds/Button";
import { Tag } from "@/ds/Tag";
import { sessionTitle } from "./sessionText";
import type { WorkspaceChat } from "./useWorkspaceChat";

interface ChatHeaderProps {
  open: WorkspaceChat;
  onShowList: () => void;
  onManageWorkspace: () => void;
  isPanelOpen: boolean;
  onTogglePanel: () => void;
}

/** Which chat is open, and what can be opened beside it. */
export function ChatHeader({ open, onShowList, onManageWorkspace, isPanelOpen, onTogglePanel }: ChatHeaderProps) {
  return (
    <div className="flex min-h-12 shrink-0 items-center gap-2 border-b border-line px-3">
      <IconButton size="small" icon={RiMenuLine} label="Show chats" className="@min-[42rem]/shell:hidden" onPress={onShowList} />
      <Button size="small" variant="quiet" icon={RiFolder3Line} className="min-w-0 shrink" aria-label={`Open workspace ${open.workspace}`} onPress={onManageWorkspace}>
        <span className="truncate">{open.workspace}</span>
      </Button>
      {open.session && <span className="min-w-0 truncate text-label text-ink">{sessionTitle(open.session)}</span>}
      {open.purpose === "intake" && <Tag>PRD intake</Tag>}
      {open.error && <span role="alert" title={open.error} className="ms-auto min-w-0 truncate text-caption text-fail">{open.error}</span>}
      <IconButton
        size="small"
        icon={RiTerminalBoxLine}
        label={isPanelOpen ? "Hide side panel" : "Open terminal"}
        aria-expanded={isPanelOpen}
        className={open.error ? undefined : "ms-auto"}
        onPress={onTogglePanel}
      />
    </div>
  );
}

const PROBLEMS = {
  reconnecting: "Reconnecting to agent…",
  disconnected: "Agent disconnected.",
  closed: "Agent session ended.",
} as const;

/** Says when the agent can't be reached, and offers the way back. */
export function ConnectionBar({ open }: { open: WorkspaceChat }) {
  const { connection, session } = open;
  if (connection !== "reconnecting" && connection !== "disconnected" && connection !== "closed") return null;
  return (
    <div className="flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-ground px-4 py-2 text-body text-ink-soft">
      <span role="status">{PROBLEMS[connection]}</span>
      {connection === "disconnected" && <Button size="small" onPress={open.retry}>Reconnect</Button>}
      {connection === "closed" && session && !session.archived && (
        <Button size="small" onPress={() => open.resume(open.workspace, session)}>Resume Session</Button>
      )}
    </div>
  );
}
