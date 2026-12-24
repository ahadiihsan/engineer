import type { ReactElement } from "react";
import { Tooltip as AriaTooltip, TooltipTrigger } from "react-aria-components";

const OPEN_DELAY_MS = 500;

interface TooltipProps {
  text: string;
  /** Keys that do the same thing. */
  shortcut?: string;
  placement?: "top" | "bottom" | "end";
  isDisabled?: boolean;
  /** A design system button. */
  children: ReactElement;
}

export function Tooltip({ text, shortcut, placement = "top", isDisabled, children }: TooltipProps) {
  return (
    <TooltipTrigger delay={OPEN_DELAY_MS} isDisabled={isDisabled}>
      {children}
      <AriaTooltip
        placement={placement}
        offset={8}
        className="rounded-control bg-ink px-2 py-1 text-caption text-surface shadow-float"
      >
        {text}
        {shortcut && <span className="ms-2 opacity-70">{shortcut}</span>}
      </AriaTooltip>
    </TooltipTrigger>
  );
}
