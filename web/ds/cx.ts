import { extendTailwindMerge } from "tailwind-merge";

/** Joins classes; the last one wins when two set the same thing. Names match theme.css. */
export const cx = extendTailwindMerge({
  extend: {
    theme: {
      text: ["title", "heading", "body", "label", "compact", "caption"],
      radius: ["control", "card", "panel", "shell"],
      shadow: ["rest", "float"],
    },
  },
});
