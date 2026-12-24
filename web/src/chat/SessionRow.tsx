import { RiArchiveLine, RiChat3Line, RiDeleteBinLine, RiInboxUnarchiveLine } from "@remixicon/react";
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
  const isRunning = session.status === "running";
  return (
    <li
      className={cx(
        "group flex h-8 items-center rounded-control transition-[background-color,box-shadow] duration-150",
        isOpen ? "bg-ink/7 inset-ring inset-ring-ink/8" : "hover:bg-ink/5",
      )}
    >
      <AriaButton
        onPress={onOpen}
        aria-current={isOpen || undefined}
        className={cx("flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-control px-2 text-start", focusRing, "data-focus-visible:ring-inset data-focus-visible:ring-offset-0")}
      >
        {isRunning ? (
          <span className="relative flex size-3.5 shrink-0 items-center justify-center">
            <span className="absolute size-1.5 rounded-full bg-ink motion-safe:animate-halo" />
            <span className="relative size-1.5 rounded-full bg-ink" />
          </span>
        ) : (
          <RiChat3Line aria-hidden className="size-3.5 shrink-0 text-ink-soft" />
        )}
        <span className={cx("min-w-0 flex-1 truncate text-compact transition-colors duration-150", isOpen ? "text-ink" : "font-normal text-ink-soft group-hover:text-ink")}>{title}</span>
        {isRunning && !isWorking && <span className="sr-only">is running</span>}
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
        label={isArchived ? `Unarchive ${title}` : `Archive ${title}`}
        onPress={() => onArchive(!isArchived)}
      />
      {isArchived && session.status === "closed" && (
        <IconButton size="small" className={ON_DEMAND} icon={RiDeleteBinLine} label={`Delete ${title}`} onPress={onDelete} />
      )}
    </li>
  );
}
