import { flushSync } from "react-dom";
import type { NavigationLayout } from "../types";

const ANIMATION_ID = "navigation-page";

/** Moves the page panel from its old place to its new one, one direction at a time. */
function slidePage(page: HTMLElement, layout: NavigationLayout, update: () => void): void {
  const before = page.getBoundingClientRect();
  page.getAnimations().find(({ id }) => id === ANIMATION_ID)?.cancel();
  flushSync(update);
  const after = page.getBoundingClientRect();
  const style = getComputedStyle(page);
  const inlineOffset = style.direction === "rtl" ? after.right - before.right : before.left - after.left;
  const easing = style.getPropertyValue("--navigation-layout-easing").trim();
  const phase = Number(style.getPropertyValue("--navigation-layout-phase-ms"));

  const end = { marginInlineStart: style.marginInlineStart, marginBlockStart: style.marginBlockStart };
  const start = {
    marginInlineStart: `calc(${end.marginInlineStart} + ${inlineOffset}px)`,
    marginBlockStart: `calc(${end.marginBlockStart} + ${before.top - after.top}px)`,
  };
  // First take the space the old navigation leaves, then make room for the new one.
  const middle = {
    marginInlineStart: (layout === "topbar" ? end : start).marginInlineStart,
    marginBlockStart: (layout === "sidebar" ? end : start).marginBlockStart,
    offset: 0.5,
  };
  page.animate([{ ...start, easing }, { ...middle, easing }, end], { id: ANIMATION_ID, duration: phase * 2 });
}

/** Runs `update`, which switches the layout, with a transition where the browser and the reader allow it. */
export function animateLayoutChange(page: HTMLElement | null, layout: NavigationLayout, update: () => void): void {
  if (!page || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    update();
    return;
  }
  const slide = () => slidePage(page, layout, update);
  if (document.startViewTransition && CSS.supports("selector(:active-view-transition-type(navigation-layout))")) {
    const transition = document.startViewTransition({ types: ["navigation-layout"], update: slide });
    // The browser drops the animation in a hidden tab, for example. The layout has changed all the same.
    transition.ready.catch(() => undefined);
  } else {
    slide();
  }
}
