// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "./App";
import { ChatSocket, stubBrowser } from "./testing/chatSocket";
import type { SessionRecord, WorkItemSummary } from "./types";

const session = (overrides: Partial<SessionRecord>): SessionRecord => ({
  id: "sess-001", runner: "deepseek", mode: "terminal", stage: null, status: "closed",
  archived: false, empty: false, log_file: "sess-001.log", created_at: "2026-08-01 10:00:00", ...overrides,
});
const item: WorkItemSummary = {
  workspace: "alpha", id: "FEAT-1", title: "Old work", type: "FEATURE", stage: "brief", gate: "pending", rewind_target: null,
  artifacts: [], tickets: [], active_ticket: null, draft: false, github_linked: false, archived: false,
};

let sessions: SessionRecord[] = [];
const sockets = () => ChatSocket.all.map(({ url }) => url);

function answer(url: string): unknown {
  if (url === "/api/workspaces") return [{ id: "alpha", artifacts_dir: "/tmp/alpha", active: true, targets: [], github_projects: [] }];
  if (url === "/api/work-items?workspace=alpha") return [item];
  if (url.includes("/sessions/sess-001/log")) return { id: "sess-001", log: "\u001b[1mfixed\u001b[0m the bug\r\n" };
  if (url.includes("/sessions?")) return sessions;
  if (url.includes("/manifest?")) return { mounted_files: [], excluded_contexts: [] };
  if (url.startsWith("/api/tickets?") || url.endsWith("/unreadable-items")) return [];
  if (url.startsWith("/api/agents/limits")) return { agents: [] };
  return {};
}

beforeEach(() => {
  stubBrowser();
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => Response.json(answer(String(input)))));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openWork() {
  render(<App />);
  fireEvent.click(await screen.findByText("Old work"));
  await screen.findByRole("dialog");
}

test("an old terminal session can be read, but not resumed", async () => {
  sessions = [session({}), session({ id: "sess-002", runner: "claude", mode: "chat", log_file: "sess-002.chat.jsonl" })];
  await openWork();
  fireEvent.click(await screen.findByRole("button", { name: "Work session history" }));
  await screen.findByRole("button", { name: "View logs for DeepSeek session sess-001" });
  expect(screen.getAllByRole("button", { name: /^Resume/ })).toHaveLength(1);

  fireEvent.click(screen.getByRole("button", { name: "View logs for DeepSeek session sess-001" }));
  await waitFor(() => expect(screen.getByLabelText("Transcript of sess-001").textContent).toBe("fixed the bug"));
  expect(screen.queryByRole("button", { name: "Resume Session" })).toBeNull();
  expect(sockets()).toEqual([]);
});

test("a new session asks for an agent instead of continuing an empty terminal one", async () => {
  sessions = [session({ empty: true })];
  await openWork();
  fireEvent.click(screen.getByRole("button", { name: "Start a work-wide agent session" }));

  const picker = await screen.findByRole("dialog", { name: "Choose an agent" });
  const names = within(picker).getAllByRole("button").map(({ textContent }) => textContent).filter(Boolean);
  expect(names).toEqual(["Codex", "Claude", "Antigravity", "OpenCode", "Command Code"]);
  expect(sockets()).toEqual([]);

  fireEvent.click(within(picker).getByRole("button", { name: "Claude" }));
  await waitFor(() => expect(sockets()).toHaveLength(1));
  expect(sockets()[0]).toContain("/api/chat?");
  expect(sockets()[0]).not.toContain("resume_session");
});
