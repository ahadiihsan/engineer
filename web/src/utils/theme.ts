import { useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { readPreference, savePreference } from "./preference";

export type ThemeMode = "light" | "dark";

/** The name is from before our own design system. Changing it would reset everyone's choice. */
const THEME_KEY = "boardui:theme";
const THEME_EVENT = "ecplane:theme-change";
const REVEAL_MS = 820;
const REVEAL_EASING = "cubic-bezier(0.16, 1, 0.3, 1)";
/** The reveal is a soft circle, so it must grow past the farthest corner. */
const REVEAL_OVERSIZE = 2.5;
const REVEAL_MASK = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><filter id="blur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2" /></filter></defs><circle cx="50" cy="50" r="42" fill="white" filter="url(#blur)" /></svg>',
)}")`;

let isRevealing = false;

const asTheme = (value: string | null): ThemeMode => (value === "dark" ? "dark" : "light");
const currentTheme = (): ThemeMode => (document.documentElement.classList.contains("dark") ? "dark" : "light");

function showTheme(theme: ThemeMode): void {
  document.documentElement.classList.toggle("dark", theme === "dark");
  window.dispatchEvent(new Event(THEME_EVENT));
}

function setTheme(theme: ThemeMode): void {
  showTheme(theme);
  savePreference(THEME_KEY, theme);
}

/** Call once before the first render, so the page never flashes the other theme. */
export function applySavedTheme(): void {
  showTheme(asTheme(readPreference(THEME_KEY)));
}

function revealStyle(control: Element | null): HTMLStyleElement {
  const box = control?.getBoundingClientRect();
  const x = box ? box.left + box.width / 2 : window.innerWidth / 2;
  const y = box ? box.top + box.height / 2 : window.innerHeight / 2;
  const size = REVEAL_OVERSIZE * Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
  const style = document.createElement("style");
  style.textContent = `
    ::view-transition-new(root) {
      mask: ${REVEAL_MASK} no-repeat;
      animation: theme-reveal ${REVEAL_MS}ms ${REVEAL_EASING} both;
    }
    @keyframes theme-reveal {
      from { mask-position: ${x}px ${y}px; mask-size: 0 0; }
      to { mask-position: ${x - size / 2}px ${y - size / 2}px; mask-size: ${size}px ${size}px; }
    }
  `;
  return style;
}

/** Changes the theme, growing out of the control that was pressed. Plain when motion is reduced or unsupported. */
export async function changeTheme(theme: ThemeMode, control: Element | null = null): Promise<void> {
  if (currentTheme() === theme || isRevealing) return;
  if (!document.startViewTransition || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    setTheme(theme);
    return;
  }

  const style = revealStyle(control);
  isRevealing = true;
  document.head.append(style);
  document.documentElement.classList.add("theme-transitioning");
  try {
    const transition = document.startViewTransition(() => flushSync(() => setTheme(theme)));
    await Promise.all([transition.ready, transition.finished]);
  } catch {
    // The browser can drop the animation; the theme must change anyway.
    if (currentTheme() !== theme) setTheme(theme);
  } finally {
    style.remove();
    document.documentElement.classList.remove("theme-transitioning");
    isRevealing = false;
  }
}

function subscribe(onChange: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === THEME_KEY) showTheme(asTheme(event.newValue));
  };
  window.addEventListener(THEME_EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(THEME_EVENT, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

export function useThemeMode(): ThemeMode {
  return useSyncExternalStore(subscribe, currentTheme);
}
