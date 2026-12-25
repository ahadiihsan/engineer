import type { ReactNode } from "react";
import { Switch as AriaSwitch, type SwitchProps as AriaSwitchProps } from "react-aria-components";
import { cx } from "./cx";

interface SwitchProps extends Omit<AriaSwitchProps, "children" | "className" | "style"> {
  /** The words beside it. Without them, give `aria-label`. */
  children?: ReactNode;
  className?: string;
}

/** Turns one thing on or off, at once. For a choice that is saved later with a button, use a checkbox. */
export function Switch({ children, className, ...props }: SwitchProps) {
  return (
    <AriaSwitch
      {...props}
      className={cx(
        "group relative inline-flex shrink-0 cursor-pointer items-center gap-2.5 text-body text-ink data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className,
      )}
    >
      <span
        className={cx(
          "relative h-5 w-9 shrink-0 rounded-full bg-ink/20 inset-shadow-[0_1px_2px_rgb(0_0_0/0.12)] transition-[background-color,box-shadow] duration-200 ease-out",
          "group-data-hovered:bg-ink/30 group-data-selected:bg-ink group-data-selected:bg-(image:--sheen-ink) group-data-selected:shadow-ink",
          "group-data-focus-visible:ring-2 group-data-focus-visible:ring-ink group-data-focus-visible:ring-offset-2 group-data-focus-visible:ring-offset-surface",
        )}
      >
        <span className="absolute start-0.5 top-0.5 size-4 rounded-full bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.3)] transition-[translate,scale] duration-200 ease-swift group-data-pressed:scale-90 group-data-selected:translate-x-4 rtl:group-data-selected:-translate-x-4" />
      </span>
      {children}
    </AriaSwitch>
  );
}
