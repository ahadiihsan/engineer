import { RiAddLine, RiArrowLeftLine, RiArrowRightSLine, RiChat3Line, RiEditLine, RiFolder3Line } from "@remixicon/react";
import { useState, type ReactNode } from "react";
import { Button, IconButton } from "@/ds/Button";
import { Popover } from "@/ds/Popover";
import type { IconComponent } from "@/ds/Button";

interface NewWorkItemMenuProps {
  /** With more than one, the agent asks which workspace the work is for. */
  workspaceIds: readonly string[];
  isDisabled?: boolean;
  onWriteOne: () => void;
  onAskAgent: (workspaceId: string) => void;
}

interface RowProps {
  icon: IconComponent;
  title: string;
  note?: string;
  trailing?: ReactNode;
  /** Takes keyboard focus when it appears, so focus is never left on a row that is gone. */
  hasFocus?: boolean;
  onClick: () => void;
}

function Row({ icon: Glyph, title, note, trailing, hasFocus, onClick }: RowProps) {
  return (
    <button
      type="button"
      autoFocus={hasFocus}
      onClick={onClick}
      className="flex w-full cursor-pointer items-center gap-3 rounded-control px-2.5 py-2 text-start outline-hidden transition-[background-color] duration-100 hover:bg-ink/6 focus-visible:bg-ink/6 focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-inset"
    >
      <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-control border border-line bg-ground text-ink-soft">
        <Glyph aria-hidden className="size-4" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-compact text-ink">{title}</span>
        {note && <span className="text-caption font-normal text-pretty text-ink-soft">{note}</span>}
      </span>
      {trailing}
    </button>
  );
}

/** The two ways to add work: write one item, or let an agent break a larger piece down. */
export function NewWorkItemMenu({ workspaceIds, isDisabled, onWriteOne, onAskAgent }: NewWorkItemMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [isChoosingWorkspace, setIsChoosingWorkspace] = useState(false);
  const [hasComeBack, setHasComeBack] = useState(false);
  const close = () => {
    setIsOpen(false);
    setIsChoosingWorkspace(false);
    setHasComeBack(false);
  };

  return (
    <Popover
      label="New work item"
      placement="bottom end"
      className="w-72 p-1.5"
      isOpen={isOpen}
      onOpenChange={(open) => (open ? setIsOpen(true) : close())}
      trigger={
        <Button variant="primary" icon={RiAddLine} isDisabled={isDisabled}>
          New work item
        </Button>
      }
    >
      {isChoosingWorkspace ? (
        <div className="flex flex-col gap-1 motion-safe:animate-rise-in">
          <div className="flex items-center gap-1">
            <IconButton
              icon={RiArrowLeftLine}
              label="Back"
              size="small"
              autoFocus
              onPress={() => {
                setIsChoosingWorkspace(false);
                setHasComeBack(true);
              }}
            />
            <span className="text-caption text-ink-soft">For which workspace?</span>
          </div>
          <div className="flex max-h-60 flex-col gap-0.5 overflow-y-auto">
            {workspaceIds.map((id) => (
              <Row
                key={id}
                icon={RiFolder3Line}
                title={id}
                onClick={() => {
                  close();
                  onAskAgent(id);
                }}
              />
            ))}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-0.5">
          <Row
            icon={RiEditLine}
            title="Write it yourself"
            note="One work item, from a title and an objective"
            onClick={() => {
              close();
              onWriteOne();
            }}
          />
          <Row
            icon={RiChat3Line}
            title="Plan with an agent"
            note="Break a larger piece of work into items"
            hasFocus={hasComeBack}
            trailing={workspaceIds.length > 1 ? <RiArrowRightSLine aria-hidden className="size-4 shrink-0 text-ink-soft rtl:-scale-x-100" /> : undefined}
            onClick={() => {
              if (workspaceIds.length > 1) {
                setIsChoosingWorkspace(true);
              } else if (workspaceIds[0]) {
                close();
                onAskAgent(workspaceIds[0]);
              }
            }}
          />
        </div>
      )}
    </Popover>
  );
}
