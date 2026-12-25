import { cx } from "./cx";

interface LogoProps {
  /** The symbol without the name. */
  isMarkOnly?: boolean;
  /** Set the text size to the height the symbol should have. */
  className?: string;
}

/** The ecplane logo in the current ink, so one drawing works in both themes. */
export function Logo({ isMarkOnly = false, className }: LogoProps) {
  return (
    <span role="img" aria-label="ecplane" className={cx("pointer-events-none flex w-fit items-center gap-[0.16em] text-ink", className)}>
      <svg viewBox="229 253 633 518" className="h-[1em] w-auto shrink-0" fill="currentColor">
        <path d="M247 607A259 259 0 0 1 728.1 415l-105.9 9.8A160.1 160.1 0 0 0 329 493.9C482 472 653 452 837.9 443c15-1 24 2 24 7s-6 10-14 17L736 572q-7 6-18 8l-44 10q-14 3-9-10l21-64q7-20-7-18c-133 23-269 63-432 109Z" />
        <path d="M261.5 637.6a259 259 0 0 0 463.1-20.3H608.5a160.1 160.1 0 0 1-253.2-15.8Z" />
      </svg>
      <span
        className={cx(
          "h-[0.489em] w-[1.917em] shrink-0 bg-current forced-color-adjust-none transition-opacity duration-150 [mask:url(/ecplane-wordmark.webp)_center/100%_100%_no-repeat]",
          isMarkOnly && "opacity-0",
        )}
      />
    </span>
  );
}
