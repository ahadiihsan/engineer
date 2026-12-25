import { useRef, useState, useSyncExternalStore } from "react";
import type { NavigationLayout } from "../types";
import { readPreference, savePreference } from "../utils/preference";
import { animateLayoutChange } from "./layoutTransition";

const LAYOUT_KEY = "engineer.navigationLayout";
const COLLAPSED_KEY = "engineer.sidebarCollapsed";
/** Below this width an open sidebar would leave too little room for the page. */
const ROOM_FOR_SIDEBAR = "(min-width: 64rem)";

function subscribeToRoom(onChange: () => void): () => void {
  const query = window.matchMedia(ROOM_FOR_SIDEBAR);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** Where the main menu is, and whether the sidebar is open. Both are remembered in this browser. */
export function useNavigation() {
  const pageRef = useRef<HTMLElement>(null);
  const [layout, setLayout] = useState<NavigationLayout>(() =>
    readPreference(LAYOUT_KEY) === "sidebar" ? "sidebar" : "topbar",
  );
  const [isCollapsed, setCollapsed] = useState(() => readPreference(COLLAPSED_KEY) === "true");
  const hasRoom = useSyncExternalStore(subscribeToRoom, () => window.matchMedia(ROOM_FOR_SIDEBAR).matches);

  const changeLayout = (next: NavigationLayout) => {
    if (next === layout) return;
    animateLayoutChange(pageRef.current, next, () => setLayout(next));
    savePreference(LAYOUT_KEY, next);
  };

  const toggleSidebar = () => {
    setCollapsed(!isCollapsed);
    savePreference(COLLAPSED_KEY, String(!isCollapsed));
  };

  return {
    pageRef,
    layout,
    changeLayout,
    isRail: isCollapsed || !hasRoom,
    toggleSidebar: hasRoom ? toggleSidebar : undefined,
  };
}
