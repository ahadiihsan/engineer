import { useState } from "react";
import { RiArchiveLine } from "@remixicon/react";
import { Button } from "@/ds/Button";
import { Skeleton } from "@/ds/Skeleton";
import type { SessionRecord } from "../types";
import { SessionRow } from "./SessionRow";

interface SessionListProps {
  /** Undefined until the list was read once. */
  sessions?: SessionRecord[];
  hasFailed?: boolean;
  /** The id of the chat on screen. */
  openId: string | null;
  /** Known sooner than the list tells: whether the agent of the open chat is answering. */
  isOpenAnswering?: boolean;
  onStart: () => void;
  onOpen: (session: SessionRecord) => void;
  onArchive: (session: SessionRecord, archived: boolean) => void;
  onDelete: (session: SessionRecord) => void;
}

/** The chats of one workspace. The archived ones stay folded away until asked for. */
export function SessionList({ sessions, hasFailed, openId, isOpenAnswering, onStart, onOpen, onArchive, onDelete }: SessionListProps) {
  const [showsArchived, setShowsArchived] = useState(false);
  if (!sessions) {
    if (!hasFailed) return <Skeleton label="Loading chats" rows={3} className="px-2 py-1.5" />;
    return <p className="px-2 py-1 text-caption font-normal text-ink-soft">Could not load the chats. Trying again…</p>;
  }
  if (sessions.length === 0) {
    return <Button size="small" variant="quiet" className="self-start font-normal" onPress={onStart}>Start a chat…</Button>;
  }

  const rows = (list: SessionRecord[]) => list.length > 0 && (
    <ul className="flex flex-col gap-0.5">
      {list.map((session) => {
        const isOpen = session.id === openId;
        return (
          <SessionRow
            key={session.id}
            session={session}
            isOpen={isOpen}
            isWorking={!session.archived && Boolean((isOpen ? isOpenAnswering : undefined) ?? session.active_turn)}
            onOpen={() => onOpen(session)}
            onArchive={(archived) => onArchive(session, archived)}
            onDelete={() => onDelete(session)}
          />
        );
      })}
    </ul>
  );
  const archived = sessions.filter((session) => session.archived);
  return (
    <>
      {rows(sessions.filter((session) => !session.archived))}
      {archived.length > 0 && (
        <Button size="small" variant="quiet" icon={RiArchiveLine} className="self-start" aria-expanded={showsArchived} onPress={() => setShowsArchived(!showsArchived)}>
          {showsArchived ? "Hide archived" : `Archived (${archived.length})`}
        </Button>
      )}
      {showsArchived && rows(archived)}
    </>
  );
}
