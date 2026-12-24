// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "./App";
import type { TicketCard, WorkItemSummary, WorkspaceSummary } from "./types";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  url: string;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onopen: ((event: Event) => void) | null = null;
  closed = false;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  emitMessage(data = "change") {
    this.onmessage?.(new MessageEvent("message", { data }));
  }

  emitError() {
    this.onerror?.(new Event("error"));
  }

  emitOpen() {
    this.onopen?.(new Event("open"));
  }

  close() {
    this.closed = true;
  }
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
  { id: "beta", artifacts_dir: "/tmp/beta", active: false, targets: [], github_projects: [] },
];

function makeItem(overrides: Partial<WorkItemSummary> & Pick<WorkItemSummary, "workspace" | "id" | "title">): WorkItemSummary {
  return {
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

beforeEach(() => {
  FakeEventSource.instances = [];
  FakeWebSocket.instances = [];
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.localStorage.setItem("engineer.selectedWorkspaces", JSON.stringify(["alpha", "beta"]));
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

it("scopes Review Board fallback item, preview fetch, and Approve & Advance to workspace B", async () => {
  const betaReviewItem = makeItem({
    workspace: "beta",
    id: "BUG-072",
    title: "Beta review item",
    type: "ISSUE",
    gate: "awaiting_approval",
    artifacts: ["brief.md"],
  });
  const alphaOtherItem = makeItem({
    workspace: "alpha",
    id: "BUG-072",
    title: "Alpha non-review item",
    type: "ISSUE",
    artifacts: ["brief.md"],
  });

  let betaBrief = "Beta brief content";
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/workspaces") return Response.json(workspaces);
    if (url === "/api/settings") return Response.json({});
    if (url.startsWith("/api/agents/limits")) return Response.json({ agents: [] });
    if (url === "/api/work-items?workspace=alpha") return Response.json([alphaOtherItem]);
    if (url === "/api/work-items?workspace=beta") return Response.json([betaReviewItem]);
    if (url.startsWith("/api/tickets?")) return Response.json([]);
    if (url === "/api/work-items/BUG-072/artifact?workspace=beta&file=brief.md") {
      return Response.json({ file: "brief.md", content: betaBrief });
    }
    if (url === "/api/work-items/BUG-072/artifact?workspace=alpha&file=brief.md") {
      return Response.json({ file: "brief.md", content: "WRONG ALPHA CONTENT" });
    }
    if (url.includes("/approve-advance") && init?.method === "POST") {
      return Response.json({ message: "Approved" });
    }
    if (url.includes("/sessions?") || url.endsWith("/sessions")) return Response.json([]);
    if (url.includes("/manifest?")) return Response.json({ mounted_files: [], excluded_contexts: [] });
    return Response.json({});
  });
  vi.stubGlobal("fetch", fetchMock);

  render(<App />);
  const reviewBtn = await screen.findByRole("button", { name: /Review Board \(1\)/ });
  fireEvent.click(reviewBtn);

  await screen.findByText("Beta brief content");
  expect(screen.queryByText("WRONG ALPHA CONTENT")).toBeNull();
  expect(screen.getByRole("heading", { name: /BUG-072 — Beta review item/ })).toBeTruthy();

  betaBrief = "Beta brief updated";
  const betaStream = FakeEventSource.instances.find((s) => s.url.includes("workspace=beta"))!;
  await act(async () => {
    betaStream.emitMessage("change");
    await new Promise((r) => setTimeout(r, 180));
  });
  await screen.findByText("Beta brief updated");

  fireEvent.click(screen.getByRole("button", { name: /Approve & Advance/ }));
  await waitFor(() => {
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          String(url) === "/api/work-items/BUG-072/approve-advance?workspace=beta" &&
          init?.method === "POST",
      ),
    ).toBe(true);
  });
});

it("opens workspace B task and parent when both workspaces share BUG-072 and TICKET-01", async () => {
  const alphaItem = makeItem({
    workspace: "alpha",
    id: "BUG-072",
    title: "Alpha parent",
    type: "ISSUE",
    stage: "tickets",
    artifacts: ["README.md"],
    tickets: ["TICKET-01.md"],
  });
  const betaItem = makeItem({
    workspace: "beta",
    id: "BUG-072",
    title: "Beta parent",
    type: "ISSUE",
    stage: "tickets",
    artifacts: ["README.md"],
    tickets: ["TICKET-01.md"],
  });
  const alphaTicket: TicketCard = {
    workspace: "alpha",
    parent_id: "BUG-072",
    parent_title: "Alpha parent",
    id: "TICKET-01",
    file: "TICKET-01.md",
    title: "Alpha task title",
    status: "ready",
    board_stage: "tickets",
    target_repo: "alpha-repo",
    target_paths: [],
    depends_on: [],
  };
  const betaTicket: TicketCard = {
    workspace: "beta",
    parent_id: "BUG-072",
    parent_title: "Beta parent",
    id: "TICKET-01",
    file: "TICKET-01.md",
    title: "Beta task title",
    status: "ready",
    board_stage: "tickets",
    target_repo: "beta-repo",
    target_paths: [],
    depends_on: [],
  };

  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/workspaces") return Response.json(workspaces);
    if (url === "/api/settings") return Response.json({});
    if (url.startsWith("/api/agents/limits")) return Response.json({ agents: [] });
    if (url === "/api/work-items?workspace=alpha") return Response.json([alphaItem]);
    if (url === "/api/work-items?workspace=beta") return Response.json([betaItem]);
    if (url === "/api/tickets?workspace=alpha") return Response.json([alphaTicket]);
    if (url === "/api/tickets?workspace=beta") return Response.json([betaTicket]);
    if (url === "/api/work-items/BUG-072/artifact?workspace=beta&file=tickets%2FTICKET-01.md") {
      return Response.json({ file: "tickets/TICKET-01.md", content: "BETA TICKET BODY" });
    }
    if (url === "/api/work-items/BUG-072/artifact?workspace=alpha&file=tickets%2FTICKET-01.md") {
      return Response.json({ file: "tickets/TICKET-01.md", content: "ALPHA TICKET BODY" });
    }
    if (url.includes("/readme?")) {
      return Response.json({ description: "", explanation: "", artifact_index: [], revision_log: [] });
    }
    if (url.includes("/sessions?") || url.endsWith("/sessions")) return Response.json([]);
    if (url.includes("/manifest?")) return Response.json({ mounted_files: [], excluded_contexts: [] });
    return Response.json({});
  });
  vi.stubGlobal("fetch", fetchMock);

  render(<App />);
  const betaTaskButton = await screen.findByRole("button", { name: /Beta task title/ });
  fireEvent.click(betaTaskButton);

  await screen.findByText("BETA TICKET BODY");
  expect(screen.getByRole("heading", { name: "Beta parent" })).toBeTruthy();
  expect(screen.queryByText("ALPHA TICKET BODY")).toBeNull();
});

it("keeps deselected workspace hidden when a late board response resolves", async () => {
  let alphaCalls = 0;
  const staleBeta = deferred<Response>();
  const alphaItem = makeItem({
    workspace: "alpha",
    id: "ALPHA-1",
    title: "Alpha card",
  });
  const betaItem = makeItem({
    workspace: "beta",
    id: "BETA-1",
    title: "Beta card",
  });

  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/workspaces") return Promise.resolve(Response.json(workspaces));
      if (url === "/api/settings") return Promise.resolve(Response.json({}));
      if (url.startsWith("/api/agents/limits")) return Promise.resolve(Response.json({ agents: [] }));
      if (url === "/api/work-items?workspace=alpha") {
        alphaCalls += 1;
        return Promise.resolve(Response.json([alphaItem]));
      }
      if (url === "/api/work-items?workspace=beta") {
        return staleBeta.promise;
      }
      if (url.startsWith("/api/tickets?")) return Promise.resolve(Response.json([]));
      if (url.includes("/sessions?") || url.endsWith("/sessions")) return Promise.resolve(Response.json([]));
      return Promise.resolve(Response.json({}));
    }),
  );

  render(<App />);
  await waitFor(() => expect(alphaCalls).toBe(1));

  fireEvent.click(screen.getByRole("button", { name: "Select workspaces" }));
  const betaButtons = await screen.findAllByRole("button", { name: "beta" });
  fireEvent.click(betaButtons[betaButtons.length - 1]);

  await screen.findByText("Alpha card");
  expect(screen.queryByText("Beta card")).toBeNull();

  await act(async () => {
    staleBeta.resolve(Response.json([betaItem]));
    await Promise.resolve();
  });

  expect(screen.getByText("Alpha card")).toBeTruthy();
  expect(screen.queryByText("Beta card")).toBeNull();
});

it("refreshes missing B stage artifact on SSE event and reconnect catch-up while preserving raw draft", async () => {
  let betaBriefContent: string | null = null;
  const betaItem = makeItem({
    workspace: "beta",
    id: "ITEM-B",
    title: "Beta stage item",
  });

  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/workspaces") return Response.json(workspaces);
    if (url === "/api/settings") return Response.json({});
    if (url.startsWith("/api/agents/limits")) return Response.json({ agents: [] });
    if (url === "/api/work-items?workspace=alpha") return Response.json([]);
    if (url === "/api/work-items?workspace=beta") return Response.json([betaItem]);
    if (url.startsWith("/api/tickets?")) return Response.json([]);
    if (url === "/api/work-items/ITEM-B/artifact?workspace=beta&file=brief.md") {
      if (betaBriefContent === null) return Response.json({ error: "not found" }, { status: 404 });
      return Response.json({ file: "brief.md", content: betaBriefContent });
    }
    if (url.includes("/readme?")) {
      return Response.json({ description: "", explanation: "", artifact_index: [], revision_log: [] });
    }
    if (url.includes("/sessions?") || url.endsWith("/sessions")) return Response.json([]);
    if (url.includes("/manifest?")) return Response.json({ mounted_files: [], excluded_contexts: [] });
    return Response.json({});
  });
  vi.stubGlobal("fetch", fetchMock);

  render(<App />);
  const betaCard = await screen.findByText("Beta stage item");
  fireEvent.click(betaCard);

  await screen.findByText("No brief has been created yet.");
  expect(
    fetchMock.mock.calls.some(([url]) =>
      String(url) === "/api/work-items/ITEM-B/artifact?workspace=beta&file=brief.md",
    ),
  ).toBe(true);
  expect(
    fetchMock.mock.calls.some(([url]) =>
      String(url) === "/api/work-items/ITEM-B/artifact?workspace=alpha&file=brief.md",
    ),
  ).toBe(false);

  const betaStream = FakeEventSource.instances.find((s) => s.url.includes("workspace=beta"))!;
  betaBriefContent = "First beta brief";
  await act(async () => {
    betaStream.emitMessage("change");
    await new Promise((r) => setTimeout(r, 180));
  });
  await screen.findByText("First beta brief");

  betaBriefContent = "Updated during disconnect";
  await act(async () => {
    betaStream.emitError();
    betaStream.emitOpen();
    await new Promise((r) => setTimeout(r, 180));
  });
  await screen.findByText("Updated during disconnect");

  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const editor = screen.getByRole("dialog").querySelector("textarea") as HTMLTextAreaElement;
  fireEvent.change(editor, { target: { value: "Unsaved raw draft" } });

  betaBriefContent = "Server overwrite";
  await act(async () => {
    betaStream.emitError();
    betaStream.emitOpen();
    await new Promise((r) => setTimeout(r, 180));
  });
  expect(editor.value).toBe("Unsaved raw draft");
});

it("discards a late artifact save from A and a late session lookup from A after opening B", async () => {
  const saveA = deferred<Response>();
  const sessionsA = deferred<Response>();
  const itemA = makeItem({
    workspace: "alpha",
    id: "ITEM-A",
    title: "Alpha doc",
    artifacts: ["brief.md"],
  });
  const itemB = makeItem({
    workspace: "beta",
    id: "ITEM-B",
    title: "Beta doc",
    artifacts: ["brief.md"],
  });

  let sessionACalls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/workspaces") return Promise.resolve(Response.json(workspaces));
      if (url === "/api/settings") return Promise.resolve(Response.json({}));
      if (url.startsWith("/api/agents/limits")) return Promise.resolve(Response.json({ agents: [] }));
      if (url === "/api/work-items?workspace=alpha") return Promise.resolve(Response.json([itemA]));
      if (url === "/api/work-items?workspace=beta") return Promise.resolve(Response.json([itemB]));
      if (url.startsWith("/api/tickets?")) return Promise.resolve(Response.json([]));
      if (url === "/api/work-items/ITEM-A/artifact?workspace=alpha&file=brief.md" && init?.method === "PUT") {
        return saveA.promise;
      }
      if (url === "/api/work-items/ITEM-A/artifact?workspace=alpha&file=brief.md") {
        return Promise.resolve(Response.json({ file: "brief.md", content: "Alpha saved content" }));
      }
      if (url === "/api/work-items/ITEM-B/artifact?workspace=beta&file=brief.md") {
        return Promise.resolve(Response.json({ file: "brief.md", content: "Beta document content" }));
      }
      if (url === "/api/work-items/ITEM-A/sessions?workspace=alpha") {
        sessionACalls += 1;
        return sessionACalls >= 2 ? sessionsA.promise : Promise.resolve(Response.json([]));
      }
      if (url === "/api/work-items/ITEM-B/sessions?workspace=beta") {
        return Promise.resolve(Response.json([]));
      }
      if (url.includes("/readme?")) {
        return Promise.resolve(Response.json({ description: "", explanation: "", artifact_index: [], revision_log: [] }));
      }
      if (url.includes("/manifest?")) return Promise.resolve(Response.json({ mounted_files: [], excluded_contexts: [] }));
      if (url.includes("/sessions?") || url.endsWith("/sessions")) return Promise.resolve(Response.json([]));
      return Promise.resolve(Response.json({}));
    }),
  );

  render(<App />);
  fireEvent.click(await screen.findByText("Alpha doc"));
  await screen.findByText("Alpha saved content");

  fireEvent.click(screen.getByRole("button", { name: "Start a work-wide agent session" }));
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const alphaEditor = screen.getByRole("dialog").querySelector("textarea") as HTMLTextAreaElement;
  fireEvent.change(alphaEditor, { target: { value: "Alpha edited content" } });
  fireEvent.click(screen.getByRole("button", { name: "Save brief.md" }));

  fireEvent.click(screen.getByRole("button", { name: "Close modal" }));
  fireEvent.click(await screen.findByText("Beta doc"));
  await screen.findByText("Beta document content");

  await act(async () => {
    saveA.resolve(Response.json({ saved: "brief.md", parity_warnings: [] }));
    sessionsA.resolve(
      Response.json([
        {
          id: "sess-alpha",
          runner: "claude",
          mode: "chat",
          stage: null,
          ticket: null,
          status: "running",
          archived: false,
          empty: true,
          log_file: "sess-alpha.chat.jsonl",
          created_at: "2026-12-22 10:00:00",
        },
      ]),
    );
    await new Promise((r) => setTimeout(r, 50));
  });

  expect(screen.getByText("Beta document content")).toBeTruthy();
  expect(screen.queryByText("Alpha saved content")).toBeNull();
  expect(FakeWebSocket.instances).toHaveLength(0);
});

it("keeps a workspace's items and says so when they cannot be reloaded", async () => {
  const alphaItem = makeItem({ workspace: "alpha", id: "FEAT-1", title: "Alpha stays visible" });
  const betaItem = makeItem({ workspace: "beta", id: "FEAT-2", title: "Beta stays current" });
  let alphaFails: false | "server" | "network" = false;
  let unreadable: { id: string; path: string; error: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/workspaces") return Response.json(workspaces);
      if (url === "/api/settings") return Response.json({});
      if (url.startsWith("/api/agents/limits")) return Response.json({ agents: [] });
      if (url === "/api/work-items?workspace=alpha") {
        if (alphaFails === "network") throw new TypeError("Failed to fetch");
        return alphaFails
          ? Response.json({ error: "disk is not readable" }, { status: 500 })
          : Response.json([alphaItem]);
      }
      if (url === "/api/work-items?workspace=beta") return Response.json([betaItem]);
      if (url.startsWith("/api/tickets?")) return Response.json([]);
      if (url === "/api/workspaces/beta/unreadable-items") return Response.json(unreadable);
      if (url.endsWith("/unreadable-items")) return Response.json([]);
      if (url.includes("/sessions")) return Response.json([]);
      return Response.json({});
    }),
  );
  const reload = async () => {
    const stream = FakeEventSource.instances.find((s) => s.url.includes("workspace=beta"))!;
    await act(async () => {
      stream.emitMessage("change");
      await new Promise((r) => setTimeout(r, 180));
    });
  };

  render(<App />);
  await screen.findByText("Alpha stays visible");
  expect(screen.queryByRole("alert")).toBeNull();

  alphaFails = "network";
  await reload();
  expect((await screen.findByRole("alert")).textContent).toContain("Failed to fetch");
  expect(screen.getByText("Alpha stays visible")).toBeTruthy();

  alphaFails = "server";
  await reload();
  expect((await screen.findByRole("alert")).textContent).toContain("disk is not readable");
  expect(screen.getByText("Alpha stays visible")).toBeTruthy();
  expect(screen.getByText("Beta stays current")).toBeTruthy();

  alphaFails = false;
  unreadable = [{ id: "FEAT-9", path: "/tmp/beta/active-work/FEAT-9/README.md", error: "missing field `stage`" }];
  await reload();
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("FEAT-9"));
  expect(screen.getByRole("alert").textContent).toContain(
    "missing field `stage` (/tmp/beta/active-work/FEAT-9/README.md)",
  );
  expect(screen.getByRole("alert").textContent).not.toContain("disk is not readable");

  unreadable = [];
  await reload();
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});
