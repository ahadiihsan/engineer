import { useCallback, useState, useSyncExternalStore } from "react";

const STORAGE_KEY = "engineer.icm.stageRailCollapsed";
/** Below this width the step names would leave too little room for the work itself. */
const ROOM_FOR_NAMES = "(min-width: 48rem)";

function subscribeToRoom(onChange: () => void): () => void {
  const query = window.matchMedia(ROOM_FOR_NAMES);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function readStored(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    // Storage can be switched off; the rail then starts open.
    return false;
  }
}

/** Whether the step rail shows names. The choice is remembered; a narrow screen always shows marks only. */
export function useStageRail() {
  const [isStoredCollapsed, setStoredCollapsed] = useState(readStored);
  const hasRoom = useSyncExternalStore(subscribeToRoom, () => window.matchMedia(ROOM_FOR_NAMES).matches);

  const toggle = useCallback(() => {
    setStoredCollapsed((was) => {
      try {
        window.localStorage.setItem(STORAGE_KEY, was ? "0" : "1");
      } catch {
        // Not remembered when storage is off; the rail still toggles for this visit.
      }
      return !was;
    });
  }, []);

  return { isCollapsed: isStoredCollapsed || !hasRoom, toggle: hasRoom ? toggle : undefined };
}
