import type { ReactNode } from "react";
import { Button as AriaButton, type ButtonProps as AriaButtonProps } from "react-aria-components";
import type { IconComponent } from "./Button";
import { cx } from "./cx";
import { focusRing, press, stateMotion } from "./styles";
import { Tooltip } from "./Tooltip";

interface ButtonGroupProps {
  /** Read aloud: what the buttons have in common. */
  label?: string;
  className?: string;
  children: ReactNode;
}

/** A few small actions on the same thing, in one box: a toolbar over a panel, or the ways to view it. */
export function ButtonGroup({ label, className, children }: ButtonGroupProps) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cx("inline-flex shrink-0 items-center gap-0.5 rounded-control border border-line-strong bg-surface p-0.5 shadow-rest", className)}
    >
      {children}
    </div>
  );
}

interface GroupButtonProps extends Omit<AriaButtonProps, "children" | "className" | "style"> {
  icon?: IconComponent;
  /** Read aloud and shown when pointing at it. Needed when there are no words inside. */
  label?: string;
  /** Set for a button that stays on, such as the current view. */
  isSelected?: boolean;
  className?: string;
  children?: ReactNode;
}

export function GroupButton({ icon: Glyph, label, isSelected, className, children, ...props }: GroupButtonProps) {
  const button = (
    <AriaButton
      {...props}
      aria-label={label}
      aria-pressed={isSelected}
      className={cx(
        "inline-flex h-7 min-w-7 cursor-pointer items-center justify-center gap-1.5 rounded-[calc(var(--radius-control)-2px)] px-1.5 text-compact text-ink-soft select-none",
        stateMotion,
        press,
        "data-hovered:bg-ink/6 data-hovered:text-ink data-pressed:bg-ink/10 data-disabled:cursor-not-allowed data-disabled:opacity-45",
        isSelected && "bg-ink/8 text-ink inset-ring inset-ring-ink/10",
        focusRing,
        "data-focus-visible:ring-offset-0",
        className,
      )}
    >
      {Glyph && <Glyph aria-hidden className="size-4 shrink-0" />}
      {children}
    </AriaButton>
  );
  return label && !children ? <Tooltip text={label}>{button}</Tooltip> : button;
}
