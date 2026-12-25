/** The one keyboard focus ring. High-contrast mode drops shadows, so there `outline-hidden` draws an outline instead. */
export const focusRing =
  "outline-none data-focus-visible:outline-hidden data-focus-visible:ring-2 data-focus-visible:ring-ink data-focus-visible:ring-offset-2 data-focus-visible:ring-offset-surface";

/** What a control animates when its state changes. Never `all`: a size change must not slide. */
export const stateMotion = "transition-[color,background-color,border-color,box-shadow,opacity,scale] duration-150 ease-out";

/** A control gives a little under the finger. */
export const press = "motion-safe:data-pressed:scale-[0.97]";

/** Filled with ink: the main action, the current page, what is picked. A lit edge keeps it from looking flat. */
export const inkFill = "bg-ink bg-(image:--sheen-ink) text-surface shadow-ink";

/** A menu, list or panel that opens beside its button: it grows out of the button and leaves faster than it came. */
export const popMotion =
  "origin-(--trigger-anchor-point) motion-safe:data-entering:animate-pop-in motion-safe:data-exiting:animate-pop-out";

/** The box of a menu or a list of choices. */
export const floatBox = "rounded-card border border-line bg-surface shadow-float";

/** A row inside a floatBox. */
export const floatRow =
  "cursor-pointer rounded-control outline-none transition-[background-color] duration-100 data-focused:bg-ink/6 data-focused:outline-hidden data-disabled:cursor-not-allowed data-disabled:opacity-50";

/** A card that can be pressed: it rises under the pointer. */
export const liftCard =
  "border border-line-strong bg-surface shadow-rest transition-[border-color,box-shadow,translate,scale] duration-200 ease-swift data-hovered:border-ink/25 data-hovered:shadow-lift motion-safe:data-hovered:-translate-y-0.5 motion-safe:data-pressed:translate-y-0 motion-safe:data-pressed:scale-[0.985] data-pressed:shadow-rest";

/** Content that has just appeared rises into place. */
export const riseIn = "motion-safe:animate-rise-in";
