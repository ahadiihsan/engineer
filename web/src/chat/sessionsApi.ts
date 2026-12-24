import type { ChatMessage, SessionRecord } from "../types";
import { request, RequestError, requestList } from "../utils/request";

export const sessionUrl = (workspace: string, session?: string, action?: string) =>
  [`/api/workspaces/${encodeURIComponent(workspace)}/sessions`, session && encodeURIComponent(session), action]
    .filter(Boolean)
    .join("/");

export const listSessions = (workspace: string, signal?: AbortSignal) =>
  requestList<SessionRecord>(sessionUrl(workspace), { signal });

export async function loadMessages(workspace: string, session: string, signal?: AbortSignal): Promise<ChatMessage[]> {
  const { messages } = await request<{ messages?: ChatMessage[] }>(sessionUrl(workspace, session, "chat"), {
    signal,
    failure: "Could not load the earlier messages.",
  });
  return messages ?? [];
}

export const renameSession = (workspace: string, session: string, title: string) =>
  request<void>(sessionUrl(workspace, session, "title"), { method: "PUT", body: { title } });

export const archiveSession = (workspace: string, session: string, archived: boolean) =>
  request<void>(sessionUrl(workspace, session, "archive"), {
    method: "PUT",
    body: { archived },
    failure: `Could not ${archived ? "archive" : "unarchive"} this chat.`,
  });

export async function deleteSession(workspace: string, session: string): Promise<void> {
  try {
    await request<void>(sessionUrl(workspace, session), { method: "DELETE", failure: "Could not delete this chat." });
  } catch (error) {
    // Already gone, which is what was asked for.
    if (!(error instanceof RequestError && error.status === 404)) throw error;
  }
}
