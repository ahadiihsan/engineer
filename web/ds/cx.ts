import { extendTailwindMerge } from "tailwind-merge";

/** Joins classes; the last one wins when two set the same thing. Names match theme.css. */
export const cx = extendTailwindMerge({
  extend: {
    theme: {
      text: ["display", "title", "heading", "body", "label", "compact", "caption", "micro"],
      radius: ["control", "card", "panel", "shell"],
      shadow: ["rest", "lift", "float", "modal", "shell", "ink", "halo"],
      animate: ["pop-in", "pop-out", "fade-in", "fade-out", "modal-in", "modal-out", "drawer-in", "drawer-out", "rise-in", "halo", "shimmer"],
    },
  },
});
