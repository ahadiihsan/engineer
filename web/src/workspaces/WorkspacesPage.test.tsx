// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { WorkspaceSelection } from "../app/useWorkspaces";
import { stubBrowser } from "../testing/chatSocket";
import type { WorkspaceFileItem, WorkspaceSummary } from "../types";
import type { WorkspacePlace } from "./places";
import { WorkspacesPage } from "./WorkspacesPage";

const alpha: WorkspaceSummary = {
  id: "alpha",
  artifacts_dir: "/tmp/alpha",
  active: true,
  targets: [{ name: "shop", path: "/code/shop", base_branch: "main", verify_cmd: null, exists: true }],
  github_projects: [],
  dev_execution: { default_agent: { agent: "claude", model: null, thinking_level: null }, max_parallel_tasks: 2, merge_strategy: "squash" },
};
const beta: WorkspaceSummary = { ...alpha, id: "beta", targets: [{ ...alpha.targets[0], exists: false }] };
const file = (filename: string, rest: Partial<WorkspaceFileItem> = {}): WorkspaceFileItem => ({
  id: filename, filename, work_item_id: "__workspace__", work_item_title: "Workspace", archived: false, relative_path: filename,
  mime_type: "text/markdown", size: 10, is_image: false, modified_at: null, url: `/api/workspaces/alpha/files/${filename}`, ...rest,
});

let files: WorkspaceFileItem[];
let failing: string | null;
const calls: { url: string; method: string; body: unknown }[] = [];
const refresh = vi.fn(async () => {});
const onDirtyChange = vi.fn();
const onOpenChat = vi.fn();
const onOpenWorkItem = vi.fn();

beforeEach(() => {
  stubBrowser();
  vi.clearAllMocks();
  calls.length = 0;
  failing = null;
  files = [file("notes.md"), file("shot.png", { work_item_id: "BUG-1", work_item_title: "Broken", is_image: true, mime_type: "image/png" })];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method !== "GET") calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (failing && url.endsWith(failing)) return Response.json({ error: "The server said no." }, { status: 500 });
    if (url.endsWith("/alpha/files")) return Response.json({ workspace: "alpha", artifacts_dir: "/tmp/alpha", files, total_size: 10 });
    if (url.endsWith("/context-resources")) return Response.json({ entries: [], counts: { total: 0 } });
    if (url.endsWith("/directory")) return Response.json({ roots: [], entries: [] });
    if (url.endsWith("/pick-folder")) return Response.json("/code/api");
    if (url.endsWith("/folder-repository")) return Response.json(null);
    if (method === "GET" && url.includes("/alpha/files/")) return new Response("Hello there");
    if (method !== "GET") return new Response(null, { status: 204 });
    return Response.json({});
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function show(start: WorkspacePlace | null = null, workspaces = [alpha, beta]) {
  const selection = { workspaces, isLoaded: true, error: "", refresh } as unknown as WorkspaceSelection;
  function Page() {
    const [place, setPlace] = useState(start);
    return (
      <WorkspacesPage
        selection={selection}
        place={place}
        onMove={setPlace}
        onLeave={(action) => action()}
        onDirtyChange={onDirtyChange}
        onAdd={() => {}}
        onOpenChat={onOpenChat}
        onOpenWorkItem={onOpenWorkItem}
        onOpenEmbeddingSettings={() => {}}
        theme="light"
      />
    );
  }
  render(<Page />);
}
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

test("lists the workspaces, says what is missing, and opens one", async () => {
  show();
  expect(screen.getByText("/code/shop · main", { selector: "li:first-child *" })).toBeTruthy();
  expect(screen.getByText("Folder missing")).toBeTruthy();
  press("Chat in beta");
  expect(onOpenChat).toHaveBeenCalledWith("beta");

  press(/^alpha/);
  expect(await screen.findByRole("heading", { name: "alpha", level: 1 })).toBeTruthy();
  expect(screen.getByRole("tab", { name: "Folders" }).getAttribute("aria-selected")).toBe("true");
  press("All workspaces");
  expect(screen.getByRole("heading", { name: "Workspaces", level: 1 })).toBeTruthy();
});

test("removing a workspace asks first and shows why it failed", async () => {
  show();
  failing = "/api/workspaces/alpha";
  press("Actions for alpha");
  fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
  const dialog = screen.getByRole("alertdialog", { name: /Remove alpha/ });
  expect(calls).toEqual([]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
  expect((await within(dialog).findByRole("alert")).textContent).toBe("The server said no.");
  expect(refresh).not.toHaveBeenCalled();

  failing = null;
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

test("separates files from attachments, previews, and deletes after asking", async () => {
  show({ id: "alpha", tab: "files" });
  expect(await screen.findByText("notes.md", { selector: ".text-label" })).toBeTruthy();
  expect(screen.queryByText("shot.png")).toBeNull();
  press("Preview notes.md");
  expect(await screen.findByText("Hello there")).toBeTruthy();
  press("Close");

  press("Delete notes.md");
  expect(calls).toEqual([]);
  files = files.slice(1);
  fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));
  expect(await screen.findByText("No files yet")).toBeTruthy();
  expect(calls).toEqual([{ url: "/api/workspaces/alpha/files/notes.md", method: "DELETE", body: undefined }]);

  fireEvent.click(screen.getByRole("tab", { name: /Attachments/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Open BUG-1: Broken" }));
  expect(onOpenWorkItem).toHaveBeenCalledWith("BUG-1", "alpha");
});

test("puts a file in the context", async () => {
  show({ id: "alpha", tab: "files" });
  fireEvent.click(await screen.findByRole("button", { name: "Add notes.md to the context" }));
  await waitFor(() => expect(calls).toEqual([
    { url: "/api/workspaces/alpha/context-resources/link", method: "POST", body: { source_kind: "workspace_file", path: "notes.md" } },
  ]));
});

test("keeps changed settings while another tab is open, and saves them all together", async () => {
  show({ id: "alpha", tab: "settings" });
  const save = () => screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
  expect(save().disabled).toBe(true);
  press("Add folder");
  expect(await screen.findByText("/code/api")).toBeTruthy();
  expect(onDirtyChange).toHaveBeenLastCalledWith(true);

  const tasks = () => screen.getByRole("textbox", { name: "Tasks at the same time" });
  fireEvent.change(tasks(), { target: { value: "40" } });
  expect(screen.getByText("Enter a whole number from 1 to 16.")).toBeTruthy();
  expect(save().disabled).toBe(true);
  fireEvent.change(tasks(), { target: { value: "4" } });

  fireEvent.click(screen.getByRole("tab", { name: /Files/ }));
  fireEvent.click(screen.getByRole("tab", { name: "Settings" }));
  fireEvent.click(save());
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(calls.find(({ method }) => method === "PUT")).toEqual({
    url: "/api/workspaces/alpha/settings",
    method: "PUT",
    body: {
      folders: ["/code/shop", "/code/api"],
      projects: [],
      dev_execution: { default_agent: { agent: "claude", model: null, thinking_level: null }, max_parallel_tasks: 4, merge_strategy: "squash" },
    },
  });
});

test("keeps the typed settings when saving fails", async () => {
  failing = "/alpha/settings";
  show({ id: "alpha", tab: "settings" });
  fireEvent.change(screen.getByRole("textbox", { name: "Tasks at the same time" }), { target: { value: "5" } });
  press("Save");
  expect((await screen.findByRole("alert")).textContent).toBe("The server said no.");
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Tasks at the same time" }).value).toBe("5");
  press("Undo changes");
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Tasks at the same time" }).value).toBe("2");
});
