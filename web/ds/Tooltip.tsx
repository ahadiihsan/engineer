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
        className="rounded-control bg-ink px-2 py-1 font-sans text-caption text-surface shadow-lift motion-safe:data-entering:animate-fade-in motion-safe:data-exiting:animate-fade-out"
      >
        {text}
        {shortcut && <span className="ms-2 rounded-sm bg-surface/15 px-1 py-px">{shortcut}</span>}
      </AriaTooltip>
    </TooltipTrigger>
  );
}
