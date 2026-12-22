// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "./App";
import type { SessionRecord, TicketCard, WorkItemSummary, WorkspaceSummary } from "./types";

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  url: string;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onopen: ((event: Event) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  close() {}
}

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  url: string;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send() {}
  close() {
    this.readyState = 3;
  }
}

const workspaces: WorkspaceSummary[] = [
  { id: "alpha", artifacts_dir: "/tmp/alpha", active: true, targets: [], github_projects: [] },
];

function makeItem(overrides: Partial<WorkItemSummary> & Pick<WorkItemSummary, "id" | "title">): WorkItemSummary {
  return {
    workspace: "alpha",
    type: "FEATURE",
    stage: "brief",
    gate: "pending",
    rewind_target: null,
    artifacts: [],
    tickets: [],
    active_ticket: null,
    draft: false,
    github_linked: false,
    archived: false,
    ...overrides,
  };
}

function makeTicket(overrides: Partial<TicketCard> & Pick<TicketCard, "id" | "file" | "parent_id" | "title">): TicketCard {
  return {
    workspace: "alpha",
    parent_title: "Parent",
    status: "in_progress",
    board_stage: "dev",
    target_repo: "repo",
    target_paths: [],
    ...overrides,
  };
}

function makeSession(overrides: Partial<SessionRecord> & Pick<SessionRecord, "id" | "stage">): SessionRecord {
  return {
    runner: "claude",
    mode: "chat",
    status: "running",
    log_file: `${overrides.id}.chat.jsonl`,
    created_at: "2026-12-22 10:00:00",
    archived: false,
    empty: false,
    ...overrides,
  };
}

beforeEach(() => {
  FakeEventSource.instances = [];
  FakeWebSocket.instances = [];
  window.localStorage.clear();
  window.localStorage.setItem("engineer.selectedWorkspaces", JSON.stringify(["alpha"]));
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  if (typeof globalThis.CSS === "undefined" || typeof globalThis.CSS.escape !== "function") {
    vi.stubGlobal("CSS", {
      escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, "\\$&"),
    });
  }
  if (!window.matchMedia) {
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));
  }
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("auto-opens the agent panel for a running stage session even when stage content exists", async () => {
  const item = makeItem({
    id: "FEAT-001",
    title: "Brief with running agent",
    stage: "brief",
    artifacts: ["brief.md"],
  });
  const stageSession = makeSession({
    id: "sess-brief-1",
    stage: "brief",
  });

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/workspaces") return Response.json(workspaces);
      if (url === "/api/settings") return Response.json({});
      if (url.startsWith("/api/agents/limits")) return Response.json({ agents: [] });
      if (url === "/api/work-items?workspace=alpha") return Response.json([item]);
      if (url.startsWith("/api/tickets?")) return Response.json([]);
      if (url === "/api/work-items/FEAT-001/artifact?workspace=alpha&file=brief.md") {
        return Response.json({ file: "brief.md", content: "# Existing Brief\n\nAlready written." });
      }
      if (url === "/api/work-items/FEAT-001/sessions?workspace=alpha") {
        return Response.json([stageSession]);
      }
      if (url.includes("/sessions?") || url.endsWith("/sessions")) return Response.json([]);
      if (url.includes("/diff?")) return Response.json({ commits: [], files: [], stats: { files: 0, insertions: 0, deletions: 0 } });
      if (url.includes("/manifest?")) return Response.json({ mounted_files: [], excluded_contexts: [] });
      return Response.json({});
    }),
  );

  render(<App />);
  fireEvent.click(await screen.findByText("Brief with running agent"));

  await screen.findByText("Already written.");
  await waitFor(() => {
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(FakeWebSocket.instances[0].url).toContain("attach=sess-brief-1");
  });
  expect(screen.getByRole("button", { name: "Close agent panel" })).toBeTruthy();

  // Closing the agent panel should keep it closed for the same stage visit.
  fireEvent.click(screen.getByRole("button", { name: "Close agent panel" }));
  await waitFor(() => {
    expect(screen.queryByRole("button", { name: "Close agent panel" })).toBeNull();
  });
  expect(FakeWebSocket.instances).toHaveLength(1);
});

it("auto-opens the agent panel when opening a ticket with a running agent", async () => {
  const item = makeItem({
    id: "FEAT-002",
    title: "Parent feature",
    stage: "dev",
    tickets: ["001-first.md", "002-second.md"],
  });
  const ticketRunning = makeTicket({
    id: "T-001",
    file: "001-first.md",
    parent_id: "FEAT-002",
    parent_title: "Parent feature",
    title: "Running ticket",
    session_id: "sess-ticket-1",
  });
  const ticketIdle = makeTicket({
    id: "T-002",
    file: "002-second.md",
    parent_id: "FEAT-002",
    parent_title: "Parent feature",
    title: "Idle ticket",
    status: "ready",
  });
  const runningSession = makeSession({
    id: "sess-ticket-1",
    stage: "dev",
    ticket: "001-first.md",
  });

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/workspaces") return Response.json(workspaces);
      if (url === "/api/settings") return Response.json({});
      if (url.startsWith("/api/agents/limits")) return Response.json({ agents: [] });
      if (url === "/api/work-items?workspace=alpha") return Response.json([item]);
      if (url.startsWith("/api/tickets?")) return Response.json([ticketRunning, ticketIdle]);
      if (url === "/api/work-items/FEAT-002/artifact?workspace=alpha&file=tickets%2F001-first.md") {
        return Response.json({ file: "tickets/001-first.md", content: "# Ticket 1\n\nIn progress." });
      }
      if (url === "/api/work-items/FEAT-002/artifact?workspace=alpha&file=tickets%2F002-second.md") {
        return Response.json({ file: "tickets/002-second.md", content: "# Ticket 2\n\nIdle." });
      }
      if (url === "/api/work-items/FEAT-002/sessions?workspace=alpha") {
        return Response.json([runningSession]);
      }
      if (url.includes("/sessions?") || url.endsWith("/sessions")) return Response.json([]);
      if (url.includes("/diff?")) return Response.json({ commits: [], files: [], stats: { files: 0, insertions: 0, deletions: 0 } });
      if (url.includes("/manifest?")) return Response.json({ mounted_files: [], excluded_contexts: [] });
      return Response.json({});
    }),
  );

  render(<App />);
  fireEvent.click(await screen.findByText("Parent feature"));
  // Wait for task list to load inside the dialog; no stage session should open.
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(await within(dialog).findByText("Running ticket"));

  await within(dialog).findByText("In progress.");
  await waitFor(() => {
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(FakeWebSocket.instances[0].url).toContain("attach=sess-ticket-1");
  });
  expect(within(dialog).getByRole("button", { name: "Close agent panel" })).toBeTruthy();

  // Closing keeps it closed.
  fireEvent.click(within(dialog).getByRole("button", { name: "Close agent panel" }));
  await waitFor(() => {
    expect(within(dialog).queryByRole("button", { name: "Close agent panel" })).toBeNull();
  });

  // Returning to task list and reopening the ticket re-opens the agent panel.
  fireEvent.click(within(dialog).getByRole("button", { name: "Back to task list" }));
  fireEvent.click(await within(dialog).findByText("Running ticket"));
  await waitFor(() => {
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(FakeWebSocket.instances[1].url).toContain("attach=sess-ticket-1");
  });
  expect(within(dialog).getByRole("button", { name: "Close agent panel" })).toBeTruthy();
});
