// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatSocket, chatApproval, chatMessage, chatSnapshot, stubBrowser } from "../testing/chatSocket";
import type { ChatMessage, SessionRecord, WorkspaceSummary } from "../types";
import type { ChatRequest } from "../chat/chatRequest";
import { WorkspacesPage } from "./WorkspacesPage";

const workspaces: WorkspaceSummary[] = [
  { id: "alpha", artifacts_dir: "/tmp/alpha", active: true, targets: [], github_projects: [] },
];
const session = (id: string, title: string): SessionRecord => ({
  id, title, stage: null, runner: "claude", mode: "chat", status: "running",
  log_file: `${id}.chat.jsonl`, created_at: "2026-12-22 10:00:00",
});

let sessions: SessionRecord[];
let history: Record<string, ChatMessage[]>;

beforeEach(() => {
  stubBrowser();
  sessions = [session("s1", "First chat"), session("s2", "Second chat")];
  history = { s1: [chatMessage("old", "user", "An earlier question")] };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const chat = /\/sessions\/(\w+)\/chat$/.exec(url);
    if (chat) return Response.json({ messages: history[chat[1]] ?? [] });
    if (url.endsWith("/alpha/sessions")) return Response.json(sessions);
    if (url.endsWith("/archive")) return Response.json({});
    return new Response(null, { status: 404 });
  }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const onRequestHandled = vi.fn();
const page = (request?: ChatRequest, list = workspaces) => (
  <WorkspacesPage
    isVisible
    workspaces={list}
    workspace="alpha"
    defaultRunner="claude"
    request={request}
    onRequestHandled={onRequestHandled}
    onChanged={async () => true}
    onLeave={(action) => action()}
    onDirtyChange={() => {}}
    onAdd={() => {}}
    onWorkItemsCreated={() => {}}
    onOpenWorkItem={() => {}}
    onOpenEmbeddingSettings={() => {}}
    theme="light"
  />
);
const show = (request?: ChatRequest) => render(page(request));
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

async function open(title: string) {
  const before = ChatSocket.all.length;
  fireEvent.click(await screen.findByText(title));
  await waitFor(() => expect(ChatSocket.all).toHaveLength(before + 1));
  return ChatSocket.last;
}

it("shows a session's history, then its reply while it is written", async () => {
  show();
  const socket = await open("First chat");
  expect(screen.getByText("An earlier question")).toBeTruthy();
  expect(Object.fromEntries(socket.query)).toEqual({
    scope: "workspace", workspace: "alpha", runner: "claude", purpose: "general", resume_session: "s1",
  });

  socket.receive(
    chatSnapshot("s1", { messages: history.s1 }),
    { type: "turn_state", active_turn: true, status: "running" },
    { type: "assistant_delta", kind: "text", delta: "Half an ans" },
  );
  expect(screen.getByText("Half an ans")).toBeTruthy();

  socket.receive(
    { type: "assistant_message", message: chatMessage("a1", "assistant", "Half an answer, finished") },
    { type: "turn_state", active_turn: false, status: "idle" },
  );
  expect(screen.getByText("Half an answer, finished")).toBeTruthy();
  expect(screen.queryByText("Half an ans")).toBeNull();
  expect(screen.queryByRole("button", { name: "Stop response" })).toBeNull();
});

it("keeps showing the running reply when the agent prints a warning", async () => {
  show();
  const socket = await open("First chat");
  socket.receive(
    chatSnapshot("s1", { active_turn: true, live_text: "Still working" }),
    { type: "error", message: "[claude stderr] a warning" },
  );
  expect(screen.getByRole("alert").textContent).toBe("[claude stderr] a warning");
  expect(screen.getByText("Still working")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Stop response" })).toBeTruthy();
});

it("sends the first message of a new chat once, also after reconnecting", async () => {
  show({
    workspace: "alpha",
    start: {
      runner: "codex", purpose: "general", model: "m1", title: "Look around",
      firstMessage: { text: "Look around", attachments: ["a.txt"] },
    },
  });
  await waitFor(() => expect(ChatSocket.all).toHaveLength(1));
  const socket = ChatSocket.last;
  expect(socket.query.get("title")).toBe("Look around");
  expect(socket.query.get("model")).toBe("m1");
  expect(socket.sent).toEqual([]);

  socket.receive(chatSnapshot("s9", { runner: "codex" }));
  expect(socket.sent).toEqual([{ type: "send_message", text: "Look around", attachments: ["a.txt"] }]);

  vi.useFakeTimers();
  socket.drop();
  expect(screen.getByText("Reconnecting to agent…", { selector: "[role=status]" })).toBeTruthy();
  await vi.advanceTimersByTimeAsync(6_000);
  expect(ChatSocket.last).not.toBe(socket);
  expect(ChatSocket.last.query.get("attach")).toBe("s9");
  ChatSocket.last.receive(chatSnapshot("s9", { runner: "codex" }));
  expect(ChatSocket.last.sent).toEqual([]);
});

it("sends answers, removed prompts and stop to the agent", async () => {
  show();
  const socket = await open("First chat");
  socket.receive(chatSnapshot("s1", {
    active_turn: true,
    pending_approvals: [chatApproval("r1")],
    queued_prompts: [{ id: "q1", text: "And then this", attachments: [], order: 0 }],
  }));
  fireEvent.click(screen.getByRole("button", { name: /^Allow/ }));
  fireEvent.click(screen.getByRole("button", { name: "Remove queued prompt" }));
  fireEvent.click(screen.getByRole("button", { name: "Stop response" }));
  expect(socket.sent).toEqual([
    { type: "answer_approval", request_id: "r1", decision: "allow_once" },
    { type: "remove_queued_prompt", id: "q1" },
    { type: "interrupt" },
  ]);
});

it("offers to resume a session that ended", async () => {
  show();
  const socket = await open("First chat");
  sessions = sessions.map((entry) => ({ ...entry, status: "closed" as const }));
  history = { s1: [chatMessage("final", "assistant", "The saved ending")] };
  socket.drop();
  expect(await screen.findByText("Agent session ended.")).toBeTruthy();
  expect(await screen.findByText("The saved ending")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Resume Session" }));
  await waitFor(() => expect(ChatSocket.all).toHaveLength(2));
  expect(ChatSocket.last.query.get("resume_session")).toBe("s1");
  expect(screen.getByText("The saved ending")).toBeTruthy();
});

it("forgets the previous session when another one is opened", async () => {
  show();
  const first = await open("First chat");
  first.receive(chatSnapshot("s1", { active_turn: true, messages: history.s1, live_text: "From the first" }));
  const second = await open("Second chat");
  expect(first.readyState).toBe(3);
  first.receive({ type: "assistant_message", message: chatMessage("late", "assistant", "Too late") });
  second.receive({ type: "turn_state", active_turn: true, status: "running" });
  expect(screen.queryByText(/From the first/)).toBeNull();
  expect(screen.queryByText("An earlier question")).toBeNull();
  expect(screen.queryByText("Too late")).toBeNull();
});

it("ignores history that arrives after another session was opened", async () => {
  const respond = vi.mocked(fetch).getMockImplementation()!;
  let finish = () => {};
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (String(input).endsWith("/s1/chat")) await new Promise<void>((resolve) => { finish = resolve; });
    return respond(input, init);
  });
  show();
  fireEvent.click(await screen.findByText("First chat"));
  await open("Second chat");
  finish();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.queryByText("An earlier question")).toBeNull();
  expect(ChatSocket.all).toHaveLength(1);
  expect(ChatSocket.last.query.get("resume_session")).toBe("s2");
});

it("disconnects when the open session is archived or the page closes", async () => {
  show();
  const first = await open("First chat");
  fireEvent.click(screen.getByRole("button", { name: "Archive First chat" }));
  await waitFor(() => expect(first.readyState).toBe(3));
  expect(await screen.findByText("Choose how you want to start.")).toBeTruthy();

  const second = await open("Second chat");
  cleanup();
  expect(second.readyState).toBe(3);
});

it("keeps the header to one line when a long message was not sent", async () => {
  show();
  const socket = await open("First chat");
  socket.receive(chatSnapshot("s1"), { type: "error", message: "This message was not sent.\n\nA very long text" });
  expect(screen.getByRole("alert").textContent).toBe("This message was not sent.");
  expect(screen.getByText(/A very long text/)).toBeTruthy();
});

it("starts a new chat with the picked agent", async () => {
  show();
  fireEvent.click(await screen.findByRole("button", { name: "New PRD intake" }));
  fireEvent.click(screen.getByRole("button", { name: "Codex" }));
  await waitFor(() => expect(ChatSocket.all).toHaveLength(1));
  expect(Object.fromEntries(ChatSocket.last.query)).toEqual({
    scope: "workspace", workspace: "alpha", runner: "codex", purpose: "intake", title: "PRD intake",
  });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("deletes an archived chat only after asking", async () => {
  sessions = [{ ...session("s1", "First chat"), archived: true, status: "closed" }];
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Archived (1)" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete First chat" }));
  expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
  sessions = [];
  press("Delete chat");
  // The server no longer knows the chat, which is as good as deleted.
  await waitFor(() => expect(screen.queryByText("First chat")).toBeNull());
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

it("keeps the open chat while its workspace, settings or files are looked at", async () => {
  show();
  const socket = await open("First chat");
  press("alpha");
  expect(screen.getByText("An earlier question")).toBeTruthy();

  press("Actions for alpha");
  fireEvent.click(screen.getByRole("menuitem", { name: "Settings" }));
  expect(screen.queryByText("An earlier question")).toBeNull();
  fireEvent.click(screen.getAllByRole("button", { name: "Back to chat" })[0]);
  expect(screen.getByText("An earlier question")).toBeTruthy();
  expect(ChatSocket.all).toEqual([socket]);
  expect(socket.readyState).toBe(1);
});

it("opens the list on a narrow page and goes back without connecting again", async () => {
  show();
  const socket = await open("First chat");
  const isListShown = () => !screen.getByRole("complementary", { name: "Workspace chats" }).classList.contains("hidden");
  press("Show workspace list");
  expect(isListShown()).toBe(true);
  press("Hide workspace list");
  expect(isListShown()).toBe(false);

  press("Show workspace list");
  fireEvent.click(screen.getByText("First chat", { selector: "aside *" }));
  expect(isListShown()).toBe(false);
  expect(ChatSocket.all).toEqual([socket]);
  expect(socket.readyState).toBe(1);
});

it("asks for the workspace first when there are several", async () => {
  render(page(undefined, [...workspaces, { ...workspaces[0], id: "beta" }, { ...workspaces[0], id: "gamma" }]));
  press("New chat");
  fireEvent.change(screen.getByRole("searchbox", { name: "Filter workspaces" }), { target: { value: "bet" } });
  const picker = within(screen.getByRole("dialog", { name: "New chat workspace" }));
  expect(picker.queryByRole("button", { name: "gamma" })).toBeNull();
  fireEvent.click(picker.getByRole("button", { name: "beta" }));
  expect(await screen.findByText(/^Starting in beta/)).toBeTruthy();
  press("Codex");
  await waitFor(() => expect(ChatSocket.last?.query.get("workspace")).toBe("beta"));
});

it("offers to start a chat where there is none", async () => {
  sessions = [];
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Start a chat…" }));
  expect(screen.getByRole("dialog", { name: "Choose an agent for new chat" })).toBeTruthy();
});

it("says when the chats can't be loaded", async () => {
  vi.mocked(fetch).mockImplementation(async () => Response.json({ error: "Broken" }, { status: 500 }));
  show();
  expect(await screen.findByText("Could not load the chats. Trying again…")).toBeTruthy();
});

it("archives two chats at the same time", async () => {
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Archive First chat" }));
  fireEvent.click(screen.getByRole("button", { name: "Archive Second chat" }));
  const archived = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith("/archive"));
  await waitFor(() => expect(archived()).toHaveLength(2));
});
