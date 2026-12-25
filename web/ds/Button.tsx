import type { RemixiconComponentType } from "@remixicon/react";
import type { ReactNode, Ref } from "react";
import {
  Button as AriaButton,
  Link,
  type ButtonProps as AriaButtonProps,
  type LinkProps,
} from "react-aria-components";
import { cx } from "./cx";
import { focusRing, inkFill, press, stateMotion } from "./styles";
import { Spinner } from "./Spinner";
import { Tooltip } from "./Tooltip";

export type IconComponent = RemixiconComponentType;

const VARIANTS = {
  /** The main action. One per view. */
  primary: cx(inkFill, "data-hovered:bg-ink/88 data-pressed:bg-ink/80 data-pressed:shadow-none"),
  /** Every other action that needs an outline to be found. */
  secondary:
    "border border-line-strong bg-surface text-ink shadow-rest data-hovered:border-ink/35 data-hovered:bg-ground data-pressed:bg-ink/6 data-pressed:shadow-none",
  /** Actions beside content, such as in a toolbar or a row. */
  quiet: "text-ink-soft data-hovered:bg-ink/5 data-hovered:text-ink data-pressed:bg-ink/10",
  /** Deletes or stops something. */
  danger:
    "border border-line-strong bg-surface text-fail shadow-rest data-hovered:border-fail/60 data-hovered:bg-fail/5 data-pressed:bg-fail/10 data-pressed:shadow-none",
} as const;

const BASE = cx(
  "relative inline-flex shrink-0 cursor-pointer items-center justify-center rounded-control select-none data-disabled:cursor-not-allowed data-disabled:opacity-50 data-disabled:shadow-none data-pending:cursor-progress",
  stateMotion,
  press,
);

const SIZES = {
  /** Inside a dense row, such as a card on the board. */
  tiny: "h-6 rounded-md px-2 text-caption",
  small: "h-8 px-2.5 text-compact",
  medium: "h-10 px-3 text-label",
} as const;
const SQUARES = { tiny: "size-6 rounded-md", small: "size-8", medium: "size-10" } as const;

export type ButtonSize = keyof typeof SIZES;

export type ButtonVariant = keyof typeof VARIANTS;

interface SharedProps extends Omit<AriaButtonProps, "children" | "className" | "style"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
  ref?: Ref<HTMLButtonElement>;
}

export interface ButtonProps extends SharedProps {
  children: ReactNode;
  icon?: IconComponent;
  trailingIcon?: IconComponent;
  /** Shown when pointing at it: why it is off, or what it will do. */
  tip?: string;
}

function Working() {
  return <Spinner label="Working" className="absolute inset-0 motion-safe:animate-fade-in" />;
}

export function Button({
  variant = "secondary",
  size = "medium",
  icon: Leading,
  trailingIcon: Trailing,
  tip,
  className,
  children,
  ...props
}: ButtonProps) {
  const iconSize = size === "tiny" ? "size-3.5 shrink-0" : "size-4 shrink-0";
  const button = (
    <AriaButton
      {...props}
      className={cx(
        BASE,
        focusRing,
        SIZES[size],
        VARIANTS[variant],
        className,
      )}
    >
      {({ isPending }) => (
        <>
          {/* The label keeps its place while working, so the button does not change width. */}
          <span className={cx("inline-flex items-center gap-1.5 transition-opacity duration-150", isPending && "opacity-0")}>
            {Leading && <Leading aria-hidden className={iconSize} />}
            {children}
            {Trailing && <Trailing aria-hidden className={iconSize} />}
          </span>
          {isPending && <Working />}
        </>
      )}
    </AriaButton>
  );
  return tip ? <Tooltip text={tip}>{button}</Tooltip> : button;
}

export interface IconButtonProps extends SharedProps {
  icon: IconComponent;
  /** Read aloud, and shown when pointing at the button. */
  label: string;
}

export function IconButton({ variant = "quiet", size = "medium", icon: Glyph, label, className, ...props }: IconButtonProps) {
  return (
    <Tooltip text={label}>
      <AriaButton
        {...props}
        aria-label={label}
        className={cx(BASE, focusRing, SQUARES[size], VARIANTS[variant], className)}
      >
        {({ isPending }) => (
          <>
            <Glyph aria-hidden className={cx("transition-opacity duration-150", size === "tiny" ? "size-3.5" : "size-4.5", isPending && "opacity-0")} />
            {isPending && <Working />}
          </>
        )}
      </AriaButton>
    </Tooltip>
  );
}

interface ButtonLinkProps extends Omit<LinkProps, "children" | "className" | "style"> {
  icon?: IconComponent;
  size?: ButtonSize;
  children: ReactNode;
}

/** Looks like a secondary Button, but goes to an address or downloads a file. */
export function ButtonLink({ icon: Leading, size = "medium", children, ...props }: ButtonLinkProps) {
  return (
    <Link {...props} className={cx(BASE, focusRing, SIZES[size], "gap-1.5", VARIANTS.secondary)}>
      {Leading && <Leading aria-hidden className="size-4 shrink-0" />}
      {children}
    </Link>
  );
}
