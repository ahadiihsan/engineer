import type { TicketCard, WorkItemSummary } from "../types";

interface UnreadableItem {
  id: string;
  path: string;
  error: string;
}

export interface WorkspaceBoard {
  workspace: string;
  /** `null` when the workspace could not be loaded, so an error never looks like an empty board. */
  items: WorkItemSummary[] | null;
  tickets: TicketCard[] | null;
  problems: string[];
}

async function errorMessage(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => null);
  const message = body && typeof body === "object" && "error" in body ? body.error : null;
  return typeof message === "string" ? message : `Request failed (${response.status})`;
}

/** Which files the server had to leave out. Failing to find out must not block the board. */
async function loadUnreadableItems(workspace: string, signal: AbortSignal): Promise<string[]> {
  try {
    const response = await fetch(`/api/workspaces/${encodeURIComponent(workspace)}/unreadable-items`, { signal });
    if (!response.ok) return [];
    const unreadable: unknown = await response.json();
    if (!Array.isArray(unreadable)) return [];
    return (unreadable as UnreadableItem[]).map(({ id, path, error }) => {
      const detail = error.includes(path) ? error : `${error} (${path})`;
      return `${workspace}: ${id} is not shown because its file cannot be read. ${detail}`;
    });
  } catch {
    return [];
  }
}

interface Loaded<T> {
  data: T | null;
  error: string | null;
}

async function load<T>(url: string, signal: AbortSignal): Promise<Loaded<T>> {
  try {
    const response = await fetch(url, { signal });
    if (!response.ok) return { data: null, error: await errorMessage(response) };
    return { data: (await response.json()) as T, error: null };
  } catch (error) {
    if (signal.aborted) throw error;
    return { data: null, error: error instanceof Error ? error.message : "The request failed." };
  }
}

export async function loadWorkspaceBoard(workspace: string, signal: AbortSignal): Promise<WorkspaceBoard> {
  const query = `workspace=${encodeURIComponent(workspace)}`;
  const [items, tickets, unreadable] = await Promise.all([
    load<WorkItemSummary[]>(`/api/work-items?${query}`, signal),
    load<TicketCard[]>(`/api/tickets?${query}`, signal),
    loadUnreadableItems(workspace, signal),
  ]);
  const errors = new Set([items.error, tickets.error].filter((error) => error !== null));
  return {
    workspace,
    items: items.data?.map((item) => ({ ...item, workspace })) ?? null,
    tickets: tickets.data?.map((ticket) => ({ ...ticket, workspace })) ?? null,
    problems: [
      ...[...errors].map((error) => `${workspace}: could not refresh the board. Showing what was loaded before. ${error}`),
      ...unreadable,
    ],
  };
}

/**
 * Whether the board shows an item through its tickets. An item without tickets, or whose
 * tickets are all done while it still waits for delivery, needs a card of its own.
 */
export function hasOpenTickets(
  item: Pick<WorkItemSummary, "id" | "workspace">,
  tickets: Pick<TicketCard, "parent_id" | "workspace" | "status">[],
): boolean {
  return tickets.some(
    (ticket) =>
      ticket.parent_id === item.id &&
      (ticket.workspace ?? "") === (item.workspace ?? "") &&
      ticket.status !== "done",
  );
}
