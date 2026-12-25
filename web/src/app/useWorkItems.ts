import { useCallback, useMemo, useRef, useState } from "react";
import type { TicketCard, WorkItemSummary } from "../types";
import { loadWorkspaceBoard } from "../utils/boardItems";
import type { WorkspaceSelection } from "./useWorkspaces";

/** The work items and tickets of the picked workspaces. A workspace that fails to load keeps what was shown. */
export function useWorkItems({ workspaces, isLoaded, selected }: WorkspaceSelection) {
  const [items, setItems] = useState<WorkItemSummary[]>([]);
  const [tickets, setTickets] = useState<TicketCard[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const running = useRef<AbortController | null>(null);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  /** Returns the loaded items, or null when a newer refresh took over. */
  const refresh = useCallback(async (ids: string[] = selectedRef.current): Promise<WorkItemSummary[] | null> => {
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    try {
      const boards = await Promise.all(ids.map((id) => loadWorkspaceBoard(id, controller.signal)));
      if (controller.signal.aborted) return null;
      setItems((prev) => boards.flatMap((board) => board.items ?? prev.filter((item) => item.workspace === board.workspace)));
      setTickets((prev) => boards.flatMap((board) => board.tickets ?? prev.filter((card) => card.workspace === board.workspace)));
      setProblems(boards.flatMap((board) => board.problems));
      return boards.flatMap((board) => board.items ?? []);
    } catch {
      return null;
    }
  }, []);

  /** Nothing of a removed workspace is shown, even before the next refresh. */
  const isKnown = useCallback(
    ({ workspace }: { workspace?: string }) => !isLoaded || !workspace || workspaces.some(({ id }) => id === workspace),
    [isLoaded, workspaces],
  );
  const knownItems = useMemo(() => items.filter(isKnown), [items, isKnown]);
  const knownTickets = useMemo(() => tickets.filter(isKnown), [tickets, isKnown]);
  const tags = useMemo(() => [...new Set(knownItems.flatMap((item) => item.tags ?? []))].sort(), [knownItems]);

  return { items: knownItems, setItems, tickets: knownTickets, problems, tags, refresh };
}

export type WorkItems = ReturnType<typeof useWorkItems>;
