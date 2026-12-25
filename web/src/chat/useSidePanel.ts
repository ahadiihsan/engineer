import { useCallback, useEffect, useRef, useState } from "react";
import type { RightPanelTab } from "../components/WorkspaceRightPanel";
import { request, requestList } from "../utils/request";

interface Panel {
  tabs: RightPanelTab[];
  active: string | null;
}

interface RunningTerminal {
  id: string;
  title: string;
  cwd: string;
  alive: boolean;
}

const EMPTY: Panel = { tabs: [], active: null };
const terminalsUrl = (workspace: string) => `/api/workspaces/${encodeURIComponent(workspace)}/terminals`;

/** Terminals, files and changes beside the chat. Every workspace keeps its own tabs. */
export function useSidePanel(workspace: string) {
  const [panels, setPanels] = useState<Record<string, Panel>>({});
  const [isOpen, setOpen] = useState(false);
  const terminalCount = useRef(0);
  const { tabs, active } = panels[workspace] ?? EMPTY;

  const change = useCallback((update: (panel: Panel) => Panel) => {
    setPanels((prev) => ({ ...prev, [workspace]: update(prev[workspace] ?? EMPTY) }));
  }, [workspace]);

  // Terminals keep running on the server after a reload.
  useEffect(() => {
    if (!workspace) return;
    const controller = new AbortController();
    requestList<RunningTerminal>(terminalsUrl(workspace), { signal: controller.signal })
      .then((terminals) => {
        if (controller.signal.aborted) return;
        change((panel) => {
          const found = terminals
            .filter(({ id, alive }) => alive && !panel.tabs.some((tab) => tab.id === id))
            .map(({ id, title, cwd }): RightPanelTab => ({ id, kind: "terminal", title: title || "Terminal", workspace, cwd }));
          return { tabs: [...panel.tabs, ...found], active: panel.active ?? found[0]?.id ?? null };
        });
      })
      .catch(() => {}); // Then the panel starts empty, and a new terminal can still be opened.
    return () => controller.abort();
  }, [workspace, change]);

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

  const openTerminal = () => {
    terminalCount.current += 1;
    const title = tabs.length === 0 ? workspace : `${workspace} (${tabs.length + 1})`;
    show({ id: `term-${Date.now()}-${terminalCount.current}`, kind: "terminal", title, workspace });
  };

  const closeTab = (id: string) => {
    const remaining = tabs.filter((tab) => tab.id !== id);
    change(() => ({ tabs: remaining, active: active === id ? (remaining.at(-1)?.id ?? null) : active }));
    if (remaining.length === 0) setOpen(false);
    if (tabs.some((tab) => tab.id === id && tab.kind === "terminal")) {
      request(`${terminalsUrl(workspace)}/${encodeURIComponent(id)}`, { method: "DELETE" })
        .catch(() => {}); // It may have ended by itself.
    }
  };

  const toggle = () => {
    if (!isOpen && tabs.length === 0) openTerminal();
    else setOpen(!isOpen);
  };

  return {
    tabs, active, isOpen, show, openTerminal, closeTab, toggle,
    selectTab: (id: string) => change((panel) => ({ ...panel, active: id })),
    close: () => setOpen(false),
  };
}

export type SidePanel = ReturnType<typeof useSidePanel>;
