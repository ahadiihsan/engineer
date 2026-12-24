import { useState } from "react";
import { RiAddLine, RiArrowLeftLine, RiFileList3Line } from "@remixicon/react";
import { Button as AriaButton } from "react-aria-components";
import { Button, IconButton } from "@/ds/Button";
import { cx } from "@/ds/cx";
import { Notice } from "@/ds/Notice";
import { focusRing } from "@/ds/styles";
import type { SessionRecord, WorkspaceSummary } from "../types";
import type { ChatPurpose } from "./chatRequest";
import { SessionRow } from "./SessionRow";
import type { WorkspaceChat } from "./useWorkspaceChat";

interface SessionListProps {
  workspaces: WorkspaceSummary[];
  sessions: Record<string, SessionRecord[]>;
  /** Workspaces whose chats could not be read. */
  failed: readonly string[];
  open: WorkspaceChat;
  error: string;
  /** Back to the open chat, where there is no room for both. */
  onHide: () => void;
  onNewChat: (purpose: ChatPurpose, workspace?: string) => void;
  onOpenWorkspace: (workspace: string) => void;
  onOpenSession: (workspace: string, session: SessionRecord) => void;
  onArchive: (workspace: string, session: SessionRecord, archived: boolean) => void;
  onDelete: (workspace: string, session: SessionRecord) => void;
}

type GroupProps = Omit<SessionListProps, "workspaces" | "sessions" | "failed" | "error" | "onHide"> & {
  workspace: string;
  /** Undefined until the list was read once. */
  sessions?: SessionRecord[];
  hasFailed: boolean;
};

function WorkspaceChats({ workspace, sessions, hasFailed, open, onNewChat, onOpenWorkspace, onOpenSession, onArchive, onDelete }: GroupProps) {
  const [showsArchived, setShowsArchived] = useState(false);
  const current = sessions?.filter(({ archived }) => !archived) ?? [];
  const archived = sessions?.filter((session) => session.archived) ?? [];

  const rows = (list: SessionRecord[]) => (
    <ul className="flex flex-col gap-0.5">
      {list.map((session) => {
        const isOpen = open.workspace === workspace && open.sessionId === session.id;
        const isAnswering = isOpen && open.connected ? open.chat.activeTurn : session.active_turn;
        return (
          <SessionRow
            key={session.id}
            session={session}
            isOpen={isOpen}
            isWorking={!session.archived && Boolean(isAnswering)}
            onOpen={() => onOpenSession(workspace, session)}
            onArchive={(next) => onArchive(workspace, session, next)}
            onDelete={() => onDelete(workspace, session)}
          />
        );
      })}
    </ul>
  );

  return (
    <section aria-label={`Chats in ${workspace}`} className="flex flex-col gap-0.5">
      <div className="flex items-center gap-1">
        <AriaButton
          onPress={() => onOpenWorkspace(workspace)}
          className={cx("h-8 min-w-0 flex-1 cursor-pointer truncate rounded-control px-2.5 text-start text-label text-ink data-hovered:bg-ink/5", focusRing, "data-focus-visible:ring-inset data-focus-visible:ring-offset-0")}
        >
          {workspace}
        </AriaButton>
        <IconButton size="small" icon={RiAddLine} label={`New chat in ${workspace}`} onPress={() => onNewChat("general", workspace)} />
      </div>
      {!sessions && <p className="px-2.5 py-1 text-caption font-normal text-ink-soft">{hasFailed ? "Could not load the chats. Trying again…" : "Loading…"}</p>}
      {sessions?.length === 0 && <p className="px-2.5 py-1 text-caption font-normal text-ink-soft">No chats yet</p>}
      {rows(current)}
      {archived.length > 0 && (
        <Button size="small" variant="quiet" className="justify-start" aria-expanded={showsArchived} onPress={() => setShowsArchived(!showsArchived)}>
          Archived ({archived.length})
        </Button>
      )}
      {showsArchived && rows(archived)}
    </section>
  );
}

/** The chats of all workspaces, and the ways to start a new one. */
export function SessionList({ workspaces, sessions, failed, error, onHide, onNewChat, ...group }: SessionListProps) {
  return (
    <>
      <div className="flex shrink-0 flex-col gap-1.5 border-b border-line p-3">
        <Button variant="quiet" icon={RiArrowLeftLine} className="justify-start @min-[42rem]/shell:hidden" onPress={onHide}>Back to the chat</Button>
        <Button icon={RiAddLine} className="justify-start" onPress={() => onNewChat("general")}>New chat</Button>
        <Button variant="quiet" icon={RiFileList3Line} className="justify-start" onPress={() => onNewChat("intake")}>New PRD intake</Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3">
        {error && <Notice tone="error">{error}</Notice>}
        {workspaces.map(({ id }) => (
          <WorkspaceChats key={id} workspace={id} sessions={sessions[id]} hasFailed={failed.includes(id)} onNewChat={onNewChat} {...group} />
        ))}
      </div>
    </>
  );
}
