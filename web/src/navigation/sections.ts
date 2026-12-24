import type { NavigationItem } from "@/ds/navigation/types";

const usesMacKeys = /Mac|iPhone|iPad/.test(navigator.platform);

const PAGES = [
  { id: "dashboard", label: "Dashboard", icon: "dashboard" },
  { id: "workspaces", label: "Workspaces", icon: "workspaces" },
  { id: "chat", label: "Chat", icon: "chat" },
  { id: "board", label: "Board", icon: "board" },
  { id: "settings", label: "Settings", icon: "settings" },
  { id: "icm", label: "ICM", icon: "icm" },
] as const;

export type MainSection = (typeof PAGES)[number]["id"];

/** The main pages, in menu order. Alt (Option on a Mac) and a page's position opens it. */
export const MAIN_SECTIONS: readonly NavigationItem<MainSection>[] = PAGES.map((page, index) => ({
  ...page,
  shortcut: { label: `${usesMacKeys ? "Option" : "Alt"} + ${index + 1}`, keys: `Alt+${index + 1}` },
}));

export const isMainSection = (value: string | null): value is MainSection => PAGES.some(({ id }) => id === value);
