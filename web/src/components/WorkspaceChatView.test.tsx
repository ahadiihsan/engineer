// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WorkspaceChatView } from "./WorkspaceChatView";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("waits for the first message before creating a worktree and starting the default runner", async () => {
  const request = vi.fn(async (url: string) => {
    if (url === "/api/settings/agents/codex/models") {
      return Response.json({ models: [{ id: "example-model", name: "Example Model" }] });
    }
    if (url.endsWith("/context-resources")) return Response.json({ counts: {} });
    if (url.endsWith("/worktrees")) return Response.json({ path: "/trees/example", branch: "example" });
    return Response.json([]);
  });
  vi.stubGlobal("CSS", { escape: String });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal("fetch", request);
  const sent: string[] = [];
  const sockets: Socket[] = [];
  class Socket {
    static OPEN = 1;
    readyState = 1;
    onmessage?: (event: { data: string }) => void;
    url: string;
    constructor(url: string) { this.url = url; sockets.push(this); }
    send(value: string) { sent.push(value); }
    close() {}
  }
  vi.stubGlobal("WebSocket", Socket);
  render(<WorkspaceChatView isVisible activeWorkspace="demo" defaultRunner="codex"
    onWorkspacesChanged={async () => {}}
    workspaces={[{ id: "demo", artifacts_dir: "/artifacts", active: true, github_projects: [],
      targets: [{ name: "demo", path: "/project", base_branch: "main", exists: true, verify_cmd: null, current_branch: "main" }] }]} />);
  fireEvent.click(screen.getByText("New chat"));
  fireEvent.click(screen.getByLabelText("New worktree"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(sockets).toHaveLength(0);
  expect(request.mock.calls.some(([url]) => url.endsWith("/worktrees"))).toBe(false);
  fireEvent.click(screen.getByLabelText("Model and thinking level"));
  fireEvent.click(await screen.findByText("Example Model"));
  expect(sockets).toHaveLength(0);
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  const editor = screen.getByLabelText("Message");
  editor.textContent = "Inspect the code";
  fireEvent.input(editor);
  fireEvent.click(screen.getByLabelText("Send message"));
  await waitFor(() => expect(sockets).toHaveLength(1));
  const params = new URL(sockets[0].url).searchParams;
  expect(params.get("model")).toBe("example-model");
  expect(params.get("runner")).toBe("codex");
  expect(params.get("worktree_path")).toBe("/trees/example");
  await act(async () => sockets[0].onmessage?.({ data: JSON.stringify({ type: "snapshot", session_id: "sess-001" }) }));
  expect(sent.map((value) => JSON.parse(value))).toContainEqual(expect.objectContaining({ type: "send_message", text: "Inspect the code" }));
  expect(screen.queryByLabelText("New worktree")).toBeNull();
});
