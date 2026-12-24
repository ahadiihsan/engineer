import type { ReactNode } from "react";
import { cx } from "@/ds/cx";

/** Only the one-pixel rim of the box is painted; the middle is cut out. */
const RIM = "p-px [mask:linear-gradient(#000_0_0)_content-box_exclude,linear-gradient(#000_0_0)]";

/** A glint of ink that travels along the rim. With reduced motion the rim is simply darker. */
const GLINT =
  "bg-ink/45 motion-safe:bg-transparent motion-safe:bg-[linear-gradient(90deg,transparent_30%,var(--color-ink)_50%,transparent_70%)] motion-safe:bg-[length:200%_100%] motion-safe:animate-shimmer motion-safe:[animation-duration:2.8s]";

interface ComposerLoaderProps {
  /** The agent is answering. */
  isActive?: boolean;
  /** The corners and shadow of the composer; the rim follows the corners. */
  className?: string;
  children: ReactNode;
}

/** The surface under a chat composer. Its rim lights up while the agent answers. The composer inside must have no background of its own. */
export function ComposerLoader({ isActive = false, className, children }: ComposerLoaderProps) {
  return (
    <div className={cx("relative bg-surface", className)}>
      {children}
      <span
        aria-hidden
        className={cx(
          "pointer-events-none absolute inset-0 rounded-[inherit] transition-opacity duration-500 ease-out",
          RIM,
          GLINT,
          isActive ? "opacity-100" : "opacity-0 motion-safe:[animation-play-state:paused]",
        )}
      />
    </div>
  );
}
