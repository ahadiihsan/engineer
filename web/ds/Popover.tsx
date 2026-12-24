import type { ReactElement, ReactNode } from "react";
import { Dialog, DialogTrigger, Heading, Popover as AriaPopover } from "react-aria-components";
import { cx } from "./cx";
import { floatBox, popMotion } from "./styles";

interface PopoverProps {
  title: string;
  /** Sits beside the title, such as a refresh button. */
  action?: ReactNode;
  placement?: "bottom end" | "bottom start" | "end bottom";
  /** Set both to open and close it from outside. */
  isOpen?: boolean;
  onOpenChange?: (isOpen: boolean) => void;
  /** The design system button that opens it. */
  trigger: ReactElement;
  children: ReactNode;
}

/** A small panel beside the button that opens it. Its content scrolls when it is too long. */
export function Popover({ title, action, placement = "bottom end", isOpen, onOpenChange, trigger, children }: PopoverProps) {
  return (
    <DialogTrigger isOpen={isOpen} onOpenChange={onOpenChange}>
      {trigger}
      <AriaPopover
        placement={placement}
        offset={8}
        className={cx("flex w-80 max-w-[calc(100vw-5.5rem)] flex-col font-sans text-ink", floatBox, popMotion)}
      >
        <Dialog className="flex min-h-0 flex-1 flex-col outline-none">
          <div className="flex min-h-14 shrink-0 items-center justify-between gap-3 border-b border-line py-2 ps-4 pe-2">
            <Heading slot="title" className="text-heading">{title}</Heading>
            {action}
          </div>
          {/* Focusable, so the arrow keys can scroll it. */}
          <div
            tabIndex={0}
            className="min-h-0 overflow-y-auto overscroll-contain rounded-b-card p-4 outline-none focus-visible:inset-ring-2 focus-visible:inset-ring-ink focus-visible:outline-hidden"
          >
            {children}
          </div>
        </Dialog>
      </AriaPopover>
    </DialogTrigger>
  );
}
