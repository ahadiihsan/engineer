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
  const [waiting, setWaiting] = useState<(() => void) | null>(null);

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

  /** Runs what leaves unsaved changes behind, after asking about them. */
  const leave = useCallback((action: () => void) => {
    if (isDirty) setWaiting(() => action);
    else action();
  }, [isDirty]);

  const select = useCallback((next: MainSection) => {
    if (next !== section) leave(() => open(next));
  }, [section, leave, open]);

  const discard = () => {
    setWaiting(null);
    setDirty(false);
    waiting?.();
  };

  return { section, open, select, leave, boardView, changeBoardView, setDirty, isLeaving: waiting !== null, discard, stay: () => setWaiting(null) };
}
