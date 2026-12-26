import { useCallback, useState } from "react";
import type { RightPanelTab } from "../components/WorkspaceRightPanel";

interface Panel {
  tabs: RightPanelTab[];
  active: string | null;
}

const EMPTY: Panel = { tabs: [], active: null };

/** Files and changes beside the chat. Every workspace keeps its own tabs. */
export function useSidePanel(workspace: string) {
  const [panels, setPanels] = useState<Record<string, Panel>>({});
  const [isOpen, setOpen] = useState(false);
  const { tabs, active } = panels[workspace] ?? EMPTY;

  const change = useCallback((update: (panel: Panel) => Panel) => {
    setPanels((prev) => ({ ...prev, [workspace]: update(prev[workspace] ?? EMPTY) }));
  }, [workspace]);

  /** Opens a tab, or shows the one that is there already with its new details. */
  const show = useCallback((tab: RightPanelTab) => {
    change((panel) => ({
      tabs: panel.tabs.some(({ id }) => id === tab.id)
        ? panel.tabs.map((entry) => (entry.id === tab.id ? { ...entry, ...tab } : entry))
        : [...panel.tabs, tab],
      active: tab.id,
    }));
    setOpen(true);
  }, [change]);

  const closeTab = (id: string) => {
    const remaining = tabs.filter((tab) => tab.id !== id);
    change(() => ({ tabs: remaining, active: active === id ? (remaining.at(-1)?.id ?? null) : active }));
    if (remaining.length === 0) setOpen(false);
  };

  return {
    tabs, active, isOpen, show, closeTab,
    selectTab: (id: string) => change((panel) => ({ ...panel, active: id })),
    toggle: () => setOpen(!isOpen),
    close: () => setOpen(false),
  };
}

export type SidePanel = ReturnType<typeof useSidePanel>;
