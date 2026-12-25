// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "./App";
import { ChatSocket, chatMessage, chatSnapshot, stubBrowser } from "./testing/chatSocket";
import type { SessionRecord, WorkItemSummary } from "./types";

const item: WorkItemSummary = {
  workspace: "alpha", id: "FEAT-1", title: "Say hello", type: "FEATURE", stage: "brief", gate: "pending",
  rewind_target: null, artifacts: ["brief.md"], tickets: [], active_ticket: null, draft: false,
  github_linked: false, archived: false,
};
const session = (id: string, status: SessionRecord["status"]): SessionRecord => ({
  id, status, stage: "brief", runner: "claude", mode: "chat", log_file: `${id}.chat.jsonl`,
  created_at: "2026-12-22 10:00:00", agent_session_id: `agent-${id}`,
});

let sessions: SessionRecord[];
let fetched: string[];

beforeEach(() => {
  stubBrowser();
  window.localStorage.setItem("engineer.selectedWorkspaces", JSON.stringify(["alpha"]));
  sessions = [session("live1", "running"), session("past1", "closed")];
  fetched = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    fetched.push(url);
    if (url === "/api/workspaces") {
      return Response.json([{ id: "alpha", artifacts_dir: "/tmp/alpha", active: true, targets: [], github_projects: [] }]);
    }
    if (url === "/api/work-items?workspace=alpha") return Response.json([item]);
    if (url.startsWith("/api/tickets?")) return Response.json([]);
    if (url.includes("/artifact?")) return Response.json({ file: "brief.md", content: "The written brief." });
    const chat = /\/sessions\/(\w+)\/chat\?/.exec(url);
    if (chat) return Response.json({ messages: [chatMessage("saved", "assistant", `Saved in ${chat[1]}`)] });
    if (url === "/api/work-items/FEAT-1/sessions?workspace=alpha") return Response.json(sessions);
    if (url.includes("/sessions")) return Response.json([]);
    if (url.startsWith("/api/agents/limits")) return Response.json({ agents: [] });
    if (url.includes("/diff?")) return Response.json({ commits: [], files: [], stats: { files: 0, insertions: 0, deletions: 0 } });
    if (url.includes("/manifest?")) return Response.json({ mounted_files: [], excluded_contexts: [] });
    return Response.json({});
  }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function openLiveChat() {
  render(<App />);
  fireEvent.click(await screen.findByText("Say hello"));
  await screen.findByText("The written brief.");
  await waitFor(() => expect(ChatSocket.all).toHaveLength(1));
  expect(ChatSocket.last.query.get("attach")).toBe("live1");
  return ChatSocket.last;
}

const boardLoads = () => fetched.filter((url) => url === "/api/work-items?workspace=alpha").length;

it("sends a prompt, shows the reply, and refreshes the board when the turn ends", async () => {
  const socket = await openLiveChat();
  socket.receive(chatSnapshot("live1", { available_models: [{ id: "m1", name: "Model one" }] }));
  expect(window.localStorage.getItem("engineer.models.claude")).toContain("Model one");
  fireEvent.click(screen.getByRole("button", { name: "Generate brief" }));
  expect(socket.sent).toMatchObject([{ type: "send_message", text: "Generate the brief for this work item.", attachments: [] }]);

  const loads = boardLoads();
  socket.receive(
    { type: "user_message", message: chatMessage("u1", "user", "Generate the brief") },
    { type: "turn_state", active_turn: true, status: "running" },
    { type: "assistant_delta", kind: "text", delta: "Reading the inq" },
  );
  expect(screen.getByText("Reading the inq")).toBeTruthy();
  expect(boardLoads()).toBe(loads);

  socket.receive(
    { type: "assistant_message", message: chatMessage("a1", "assistant", "The brief is written") },
    { type: "turn_state", active_turn: false, status: "idle" },
  );
  expect(screen.getByText("The brief is written")).toBeTruthy();
  expect(screen.queryByText("Reading the inq")).toBeNull();
  await waitFor(() => expect(boardLoads()).toBeGreaterThan(loads));
});

it("remembers the models of the agent the chat was switched to", async () => {
  const socket = await openLiveChat();
  socket.receive(
    chatSnapshot("live1", { available_models: [{ id: "m1", name: "Model one" }] }),
    { type: "runner_switched", from_runner: "claude", runner: "codex", message: chatMessage("s", "system", "Switched") },
    { type: "models_updated", current_model: null, available_models: [{ id: "c1", name: "Codex one" }] },
  );
  expect(window.localStorage.getItem("engineer.models.claude")).toContain("Model one");
  expect(window.localStorage.getItem("engineer.models.codex")).toContain("Codex one");
});

it("shows only a past session's own messages, even if another agent was replying", async () => {
  const socket = await openLiveChat();
  socket.receive(chatSnapshot("live1", { active_turn: true, live_text: "Not finished yet" }));
  fireEvent.click(screen.getByRole("button", { name: "Back to sessions" }));
  fireEvent.click(await screen.findByRole("button", { name: /View logs for .* session past1/ }));
  expect(await screen.findByText("Saved in past1")).toBeTruthy();
  expect(socket.readyState).toBe(3);
  expect(screen.queryByText("Not finished yet")).toBeNull();
  expect(ChatSocket.all).toHaveLength(1);
});

it("reconnects to the same session and offers a button when that keeps failing", async () => {
  const socket = await openLiveChat();
  socket.receive(chatSnapshot("live1", { messages: [chatMessage("a1", "assistant", "Before the drop")] }));
  vi.useFakeTimers();
  socket.drop();
  expect(screen.getByText("reconnecting")).toBeTruthy();
  expect(screen.getByText("Before the drop")).toBeTruthy();
  for (let attempt = 0; attempt < 6; attempt += 1) {
    await vi.advanceTimersByTimeAsync(9_000);
    if (ChatSocket.last.readyState === 1) ChatSocket.last.drop();
  }
  await vi.advanceTimersByTimeAsync(100);
  vi.useRealTimers();
  const attempts = ChatSocket.all.length;
  fireEvent.click(await screen.findByRole("button", { name: "Reconnect" }));
  expect(ChatSocket.all).toHaveLength(attempts + 1);
  expect(ChatSocket.last.query.get("attach")).toBe("live1");
  ChatSocket.last.receive(chatSnapshot("live1"));
  expect(screen.getByText("connected")).toBeTruthy();
});

it("shows the saved chat when the session ended", async () => {
  const socket = await openLiveChat();
  sessions = [session("live1", "closed")];
  socket.drop();
  expect(await screen.findByText("Saved in live1")).toBeTruthy();
  expect(screen.getByText("closed")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Reconnect" })).toBeNull();
});

it("disconnects when the agent panel is closed", async () => {
  const socket = await openLiveChat();
  socket.receive(chatSnapshot("live1"));
  fireEvent.click(screen.getByRole("button", { name: "Close agent panel" }));
  expect(socket.readyState).toBe(3);
});
