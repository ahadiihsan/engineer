import { RiArchiveLine, RiDeleteBinLine, RiInboxUnarchiveLine } from "@remixicon/react";
import { Button as AriaButton } from "react-aria-components";
import { IconButton } from "@/ds/Button";
import { cx } from "@/ds/cx";
import { StatusMark } from "@/ds/Status";
import { focusRing } from "@/ds/styles";
import type { SessionRecord } from "../types";
import { sessionTitle, startTime } from "./sessionText";

interface SessionRowProps {
  session: SessionRecord;
  isOpen: boolean;
  /** The agent is answering right now. */
  isWorking: boolean;
  onOpen: () => void;
  onArchive: (archived: boolean) => void;
  onDelete: () => void;
}

/** Buttons that show up when the row is pointed at or reached with the keyboard. */
const ON_DEMAND = "hidden group-focus-within:inline-flex group-hover:inline-flex pointer-coarse:inline-flex";

export function SessionRow({ session, isOpen, isWorking, onOpen, onArchive, onDelete }: SessionRowProps) {
  const title = sessionTitle(session);
  const isArchived = Boolean(session.archived);
  return (
    <li className={cx("group flex h-9 items-center rounded-control transition-colors", isOpen ? "bg-ink/8" : "hover:bg-ink/5")}>
      <AriaButton
        onPress={onOpen}
        aria-current={isOpen || undefined}
        className={cx("flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-control ps-2.5 pe-2 text-start", focusRing, "data-focus-visible:ring-inset data-focus-visible:ring-offset-0")}
      >
        <span className={cx("min-w-0 flex-1 truncate text-compact", isOpen ? "text-ink" : "text-ink-soft")}>{title}</span>
        {isWorking ? (
          <>
            <StatusMark state="live" />
            <span className="sr-only">is working</span>
          </>
        ) : (
          <span className="shrink-0 text-caption font-normal text-ink-soft tabular-nums group-focus-within:hidden group-hover:hidden">{startTime(session)}</span>
        )}
      </AriaButton>
      <IconButton
        size="small"
        className={ON_DEMAND}
        icon={isArchived ? RiInboxUnarchiveLine : RiArchiveLine}
        label={isArchived ? `Restore ${title}` : `Archive ${title}`}
        onPress={() => onArchive(!isArchived)}
      />
      {isArchived && session.status === "closed" && (
        <IconButton size="small" className={ON_DEMAND} icon={RiDeleteBinLine} label={`Delete ${title}`} onPress={onDelete} />
      )}
    </li>
  );
}
