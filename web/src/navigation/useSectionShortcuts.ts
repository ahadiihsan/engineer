import { useEffect, type RefObject } from "react";
import { MAIN_SECTIONS, type MainSection } from "./sections";

const OPEN_DIALOG = '[role="dialog"], [role="alertdialog"], dialog[open]';

/** Alt and a number opens that page and moves focus to it, unless a dialog is open. */
export function useSectionShortcuts(navRef: RefObject<HTMLElement | null>, onSelect: (section: MainSection) => void) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.defaultPrevented || event.isComposing) return;

      // On a Mac, Option changes the character in event.key, so the physical key is used.
      const digit = /^(?:Digit|Numpad)([1-9])$/.exec(event.code);
      const index = Number(digit?.[1]) - 1;
      const section = MAIN_SECTIONS[index];
      if (!section || document.querySelector(OPEN_DIALOG)) return;

      event.preventDefault();
      if (event.repeat) return;
      onSelect(section.id);
      navRef.current?.querySelectorAll("button")[index]?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [navRef, onSelect]);
}
