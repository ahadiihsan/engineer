import type { ComponentProps } from "react";

/** React Aria leaves `aria-keyshortcuts` out, so it is added to the button itself. Pass the result as `render`. */
export function withShortcut(keys?: string) {
  return (props: ComponentProps<"button">) => <button {...props} aria-keyshortcuts={keys} />;
}
