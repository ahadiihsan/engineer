import { useCallback, useState } from "react";
import type { BoardView } from "../board/BoardPage";
import { isMainSection, type MainSection } from "../navigation/sections";

const SECTION_KEY = "engineer.activeSection";
const BOARD_VIEW_KEY = "engineer.boardView";

function readTab(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function saveTab(key: string, value: string): void {
  try {
    window.sessionStorage.setItem(key, value);
  } catch {
    // The page still opens; only a reload forgets it.
  }
}

function readSection(): MainSection {
  const saved = readTab(SECTION_KEY);
  return isMainSection(saved) ? saved : "board";
}

/** The open page, remembered per browser tab. Leaving a page with unsaved changes asks first. */
export function useSection() {
  const [section, setSection] = useState(readSection);
  const [boardView, setBoardView] = useState<BoardView>(() => (readTab(BOARD_VIEW_KEY) === "review" ? "review" : "board"));
  const [isDirty, setDirty] = useState(false);
  const [waiting, setWaiting] = useState<MainSection | null>(null);

  const changeBoardView = useCallback((view: BoardView) => {
    setBoardView(view);
    saveTab(BOARD_VIEW_KEY, view);
  }, []);

  /** Opens a page without asking. */
  const open = useCallback((next: MainSection) => {
    setSection(next);
    setDirty(false);
    saveTab(SECTION_KEY, next);
    if (next === "board") changeBoardView("board");
  }, [changeBoardView]);

  const select = useCallback((next: MainSection) => {
    if (isDirty && next !== section) setWaiting(next);
    else open(next);
  }, [isDirty, section, open]);

  const discard = () => {
    if (!waiting) return;
    setWaiting(null);
    open(waiting);
  };

  return { section, open, select, boardView, changeBoardView, setDirty, isLeaving: waiting !== null, discard, stay: () => setWaiting(null) };
}
