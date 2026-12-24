import type { RemixiconComponentType } from "@remixicon/react";
import type { ReactNode } from "react";
import {
  Button as AriaButton,
  Link,
  ProgressBar,
  type ButtonProps as AriaButtonProps,
  type LinkProps,
} from "react-aria-components";
import { cx } from "./cx";
import { focusRing } from "./styles";
import { Tooltip } from "./Tooltip";

export type IconComponent = RemixiconComponentType;

const VARIANTS = {
  /** The main action. One per view. */
  primary: "bg-ink text-surface data-hovered:bg-ink/85 data-pressed:bg-ink/75",
  /** Every other action that needs an outline to be found. */
  secondary: "border border-line-strong bg-surface text-ink data-hovered:border-ink-soft data-pressed:bg-ink/5",
  /** Actions beside content, such as in a toolbar or a row. */
  quiet: "text-ink-soft data-hovered:bg-ink/5 data-hovered:text-ink data-pressed:bg-ink/10",
  /** Deletes or stops something. */
  danger: "border border-line-strong bg-surface text-fail data-hovered:border-fail data-pressed:bg-fail/10",
} as const;

const BASE =
  "relative inline-flex shrink-0 cursor-pointer items-center justify-center rounded-control transition-colors duration-150 data-disabled:cursor-not-allowed data-disabled:opacity-50 data-pending:cursor-progress";

export type ButtonVariant = keyof typeof VARIANTS;

interface SharedProps extends Omit<AriaButtonProps, "children" | "className" | "style"> {
  variant?: ButtonVariant;
  size?: "small" | "medium";
  className?: string;
}

export interface ButtonProps extends SharedProps {
  children: ReactNode;
  icon?: IconComponent;
  trailingIcon?: IconComponent;
}

function Spinner() {
  return (
    <ProgressBar aria-label="Working" isIndeterminate className="absolute inset-0 flex items-center justify-center">
      <span className="size-4 rounded-full border-2 border-current border-e-transparent motion-safe:animate-spin" />
    </ProgressBar>
  );
}

export function Button({
  variant = "secondary",
  size = "medium",
  icon: Leading,
  trailingIcon: Trailing,
  className,
  children,
  ...props
}: ButtonProps) {
  return (
    <AriaButton
      {...props}
      className={cx(
        BASE,
        focusRing,
        size === "small" ? "h-8 px-2.5 text-compact" : "h-10 px-3 text-label",
        VARIANTS[variant],
        className,
      )}
    >
      {({ isPending }) => (
        <>
          {/* The label keeps its place while working, so the button does not change width. */}
          <span className={cx("inline-flex items-center gap-1.5", isPending && "opacity-0")}>
            {Leading && <Leading aria-hidden className="size-4 shrink-0" />}
            {children}
            {Trailing && <Trailing aria-hidden className="size-4 shrink-0" />}
          </span>
          {isPending && <Spinner />}
        </>
      )}
    </AriaButton>
  );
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
        className={cx(BASE, focusRing, size === "small" ? "size-8" : "size-10", VARIANTS[variant], className)}
      >
        {({ isPending }) => (
          <>
            <Glyph aria-hidden className={cx("size-4.5", isPending && "opacity-0")} />
            {isPending && <Spinner />}
          </>
        )}
      </AriaButton>
    </Tooltip>
  );
}

interface IconLinkProps extends Omit<LinkProps, "children" | "className" | "style"> {
  icon: IconComponent;
  /** Read aloud, and shown when pointing at the link. */
  label: string;
  size?: "small" | "medium";
}

/** Looks like an IconButton, but goes to an address or downloads a file. */
export function IconLink({ icon: Glyph, label, size = "medium", ...props }: IconLinkProps) {
  return (
    <Tooltip text={label}>
      <Link {...props} aria-label={label} className={cx(BASE, focusRing, size === "small" ? "size-8" : "size-10", VARIANTS.quiet)}>
        <Glyph aria-hidden className="size-4.5" />
      </Link>
    </Tooltip>
  );
}
