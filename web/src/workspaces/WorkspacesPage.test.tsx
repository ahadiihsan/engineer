// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { stubBrowser } from "../testing/chatSocket";
import type { WorkspaceFileItem, WorkspaceSummary } from "../types";
import { WorkspacesPage } from "./WorkspacesPage";

const alpha: WorkspaceSummary = {
  id: "alpha",
  artifacts_dir: "/tmp/alpha",
  active: true,
  targets: [{ name: "shop", path: "/code/shop", base_branch: "main", verify_cmd: null, exists: true }],
  github_projects: [],
  dev_execution: { default_agent: { agent: "claude", model: null, thinking_level: null }, max_parallel_tasks: 2, merge_strategy: "squash", check_automatically: true, require_passing_check: false },
};
const beta: WorkspaceSummary = { ...alpha, id: "beta", targets: [{ ...alpha.targets[0], exists: false }] };
const file = (filename: string, rest: Partial<WorkspaceFileItem> = {}): WorkspaceFileItem => ({
  id: filename, filename, work_item_id: "__workspace__", work_item_title: "Workspace", archived: false, relative_path: filename,
  mime_type: "text/markdown", size: 10, is_image: false, modified_at: null, url: `/api/workspaces/alpha/files/${filename}`, ...rest,
});

let files: WorkspaceFileItem[];
let failing: string | null;
let models: { id: string; name: string }[];
let pickFolder: () => Promise<string>;
const calls: { url: string; method: string; body: unknown }[] = [];
const refresh = vi.fn(async () => true);
const onDirtyChange = vi.fn();
const onLeave = vi.fn((action: () => void) => action());
const onOpenWorkItem = vi.fn();

beforeEach(() => {
  stubBrowser();
  vi.clearAllMocks();
  calls.length = 0;
  failing = null;
  models = [];
  pickFolder = async () => "/code/api";
  files = [file("notes.md"), file("shot.png", { work_item_id: "BUG-1", work_item_title: "Broken", is_image: true, mime_type: "image/png" })];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method !== "GET") calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (failing && url.endsWith(failing)) return Response.json({ error: "The server said no." }, { status: 500 });
    if (url.endsWith("/alpha/files")) return Response.json({ workspace: "alpha", artifacts_dir: "/tmp/alpha", files, total_size: 10 });
    if (url.endsWith("/sessions")) return Response.json([]);
    if (url.endsWith("/context-resources")) return Response.json({ entries: [], counts: { total: 0, synced: 0, unindexed: 0, stale: 0 } });
    if (url.endsWith("/directory")) return Response.json({ roots: [], entries: [] });
    if (url.endsWith("/pick-folder")) return Response.json(await pickFolder());
    if (url.endsWith("/claude/models")) return Response.json({ models });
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

function show(workspaces = [alpha, beta]) {
  render(
    <WorkspacesPage
      isVisible
      workspaces={workspaces}
      workspace="alpha"
      defaultRunner="claude"
      onRequestHandled={() => {}}
      onChanged={refresh}
      onLeave={onLeave}
      onDirtyChange={onDirtyChange}
      onAdd={() => {}}
      onWorkItemsCreated={() => {}}
      onOpenWorkItem={onOpenWorkItem}
      onOpenEmbeddingSettings={() => {}}
      theme="light"
    />,
  );
}
/** Opens the menu of a workspace and picks from it. */
function pick(option: string, workspaces?: WorkspaceSummary[]) {
  show(workspaces);
  press("Actions for alpha");
  fireEvent.click(screen.getByRole("menuitem", { name: option }));
}
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

test("shows the chat, files or settings beside the list", async () => {
  show();
  expect(screen.getByRole("heading", { name: "Workspace chat · alpha" })).toBeTruthy();
  press("beta");
  expect(screen.getByRole("heading", { name: "Workspace chat · beta" })).toBeTruthy();

  press("Actions for alpha");
  fireEvent.click(screen.getByRole("menuitem", { name: "Settings" }));
  expect(screen.getAllByRole("heading", { level: 3 }).map(({ textContent }) => textContent)).toEqual([
    "Internal storage", "Source folders", "GitHub organization Projects", "Dev Execution", "Checks",
  ]);
  press("Manage files");
  expect(await screen.findByRole("heading", { name: /alpha files/ })).toBeTruthy();
  expect(screen.getAllByRole("tab").map(({ textContent }) => textContent?.replace(/\d+$/, ""))).toEqual([
    "Directory", "Attachments", "Workspace Files", "Context Resources",
  ]);
  press("Registered Workspaces");
  expect(screen.getByRole("heading", { name: "Workspace chat · alpha" })).toBeTruthy();
});

test("opens and hides the panel beside the chat", () => {
  show();
  press("Open side panel");
  expect(screen.getByText("Files and changes you open from the chat show here.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /terminal/i })).toBeNull();
  fireEvent.click(screen.getAllByRole("button", { name: "Hide side panel" })[0]!);
  expect(screen.queryByText("Files and changes you open from the chat show here.")).toBeNull();
});

test("opens the workspace folder and says why that failed", async () => {
  failing = "/open-folder";
  pick("Open in file manager");
  expect((await screen.findByRole("alert")).textContent).toBe("The server said no.");
});

test("removing a workspace asks first and shows why it failed", async () => {
  failing = "/api/workspaces/alpha";
  pick("Delete from ecplane");
  const dialog = screen.getByRole("alertdialog", { name: /Remove "alpha"/ });
  expect(calls).toEqual([]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove from ecplane" }));
  expect((await within(dialog).findByRole("alert")).textContent).toBe("The server said no.");
  expect(refresh).not.toHaveBeenCalled();

  failing = null;
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove from ecplane" }));
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

test("separates files from attachments, previews, and deletes after asking", async () => {
  pick("Manage files");
  expect(await screen.findByText("notes.md", { selector: ".text-label" })).toBeTruthy();
  expect(screen.queryByText("shot.png")).toBeNull();
  press("Preview notes.md");
  expect(await screen.findByText("Hello there")).toBeTruthy();
  press("Close");

  press("Delete notes.md");
  press("Cancel");
  press("Delete notes.md");
  expect(calls).toEqual([]);
  files = files.slice(1);
  press("Confirm deleting notes.md");
  expect(await screen.findByText("No workspace files yet.")).toBeTruthy();
  expect(calls).toEqual([{ url: "/api/workspaces/alpha/files/notes.md", method: "DELETE", body: undefined }]);

  fireEvent.click(screen.getByRole("tab", { name: /Attachments/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Open BUG-1: Broken" }));
  expect(onOpenWorkItem).toHaveBeenCalledWith("BUG-1", "alpha");
});

test("filters the files and reads them again on refresh", async () => {
  pick("Manage files");
  await screen.findByText("notes.md", { selector: ".text-label" });
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "plan" } });
  expect(screen.getByText("No matching files found.")).toBeTruthy();
  files = [...files, file("plan.md")];
  press("Refresh files");
  expect(await screen.findByText("plan.md", { selector: ".text-label" })).toBeTruthy();
});

test("puts a file in the context", async () => {
  pick("Manage files");
  fireEvent.click(await screen.findByRole("button", { name: "Include notes.md in Context Resources" }));
  await waitFor(() => expect(calls).toEqual([
    { url: "/api/workspaces/alpha/context-resources/link", method: "POST", body: { source_kind: "workspace_file", path: "notes.md" } },
  ]));
});

test("saves all changed settings together and goes back to the chat", async () => {
  pick("Settings");
  const save = () => screen.getByRole<HTMLButtonElement>("button", { name: "Save changes" });
  expect(save().disabled).toBe(true);
  press("Add folder");
  expect(await screen.findByText("/code/api")).toBeTruthy();
  expect(onDirtyChange).toHaveBeenLastCalledWith(true);

  const tasks = () => screen.getByRole("textbox", { name: "Max parallel tasks" });
  fireEvent.change(tasks(), { target: { value: "40" } });
  expect(screen.getByText("Enter a whole number from 1 to 16.")).toBeTruthy();
  expect(save().disabled).toBe(true);
  fireEvent.change(tasks(), { target: { value: "4" } });
  expect(screen.getByRole<HTMLInputElement>("switch", { name: "Run the check automatically" }).checked).toBe(true);
  fireEvent.click(screen.getByRole("switch", { name: "Run the check automatically" }));
  const command = field("Check command for shop");
  expect(screen.getAllByText(/ecplane does not check this repository/)).toHaveLength(2);
  fireEvent.click(screen.getByRole("switch", { name: "Require a passing check before integrating" }));
  expect(screen.getAllByText(/cannot be integrated/)).toHaveLength(2);
  fireEvent.change(command, { target: { value: " npm test " } });
  expect(screen.getAllByText(/cannot be integrated/)).toHaveLength(1);

  await waitFor(() => expect(save().disabled).toBe(false));
  fireEvent.click(save());
  expect(await screen.findByRole("heading", { name: "Workspace chat · alpha" })).toBeTruthy();
  expect(refresh).toHaveBeenCalled();
  expect(calls.find(({ method }) => method === "PUT")).toEqual({
    url: "/api/workspaces/alpha/settings",
    method: "PUT",
    body: {
      folders: ["/code/shop", "/code/api"],
      projects: [],
      check_commands: { "/code/shop": "npm test" },
      dev_execution: { default_agent: { agent: "claude", model: null, thinking_level: null }, max_parallel_tasks: 4, merge_strategy: "squash", check_automatically: false, require_passing_check: true },
    },
  });
});

test("keeps the typed settings when saving fails", async () => {
  failing = "/alpha/settings";
  pick("Settings");
  fireEvent.change(screen.getByRole("textbox", { name: "Max parallel tasks" }), { target: { value: "5" } });
  press("Save changes");
  expect((await screen.findByRole("alert")).textContent).toBe("The server said no.");
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Max parallel tasks" }).value).toBe("5");
});

const field = (name: string) => screen.getByRole<HTMLInputElement>("textbox", { name });
const saved = () => calls.find(({ method }) => method === "PUT")?.body as { folders: string[]; projects: string[]; dev_execution: Record<string, unknown> } | undefined;

test("changes the model when a thinking level is a model of its own", async () => {
  models = [{ id: "nova-low", name: "Nova (low)" }, { id: "nova-high", name: "Nova (high)" }];
  const start = { ...alpha, dev_execution: { ...alpha.dev_execution!, default_agent: { agent: "claude", model: "nova-low", thinking_level: "low" } } };
  pick("Settings", [start]);
  fireEvent.click(await screen.findByRole("button", { name: /^Default model Nova/ }));
  fireEvent.click(await screen.findByRole("radio", { name: "High" }));
  // The picker is a popover over the page: it is closed before anything behind it can be pressed.
  fireEvent.click(screen.getAllByRole("button", { name: "Dismiss" })[0]);
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Models and effort" })).toBeNull());
  press("Save changes");
  await waitFor(() => expect(saved()?.dev_execution.default_agent).toEqual({ agent: "claude", model: "nova-high", thinking_level: "high" }));
});

test("keeps what was changed while the folder picker was open", async () => {
  let choose = (_path: string) => {};
  pickFolder = () => new Promise((resolve) => { choose = resolve; });
  pick("Settings");
  press("Add folder");
  fireEvent.change(field("Max parallel tasks"), { target: { value: "7" } });
  press("Remove shop");
  await waitFor(() => expect(screen.queryByText("/code/shop")).toBeNull());
  choose("/code/api");
  expect(await screen.findByText("/code/api")).toBeTruthy();
  expect(screen.queryByText("/code/shop")).toBeNull();
  expect(field("Max parallel tasks").value).toBe("7");
});

test("saves a typed Project address, or says what is wrong with it", async () => {
  pick("Settings");
  press("Add Project");
  fireEvent.change(field("Organization Project URL"), { target: { value: "https://example.com" } });
  expect(onDirtyChange).toHaveBeenLastCalledWith(true);
  press("Save changes");
  expect(await screen.findByText(/^Enter an organization Project/)).toBeTruthy();
  expect(saved()).toBeUndefined();

  fireEvent.change(field("Organization Project URL"), { target: { value: "https://github.com/orgs/Shop/projects/3" } });
  press("Save changes");
  await waitFor(() => expect(saved()?.projects).toEqual(["https://github.com/orgs/shop/projects/3"]));
});

test("keeps the new settings on screen when they can't be loaded again", async () => {
  refresh.mockResolvedValueOnce(false);
  pick("Settings");
  fireEvent.change(field("Max parallel tasks"), { target: { value: "5" } });
  press("Save changes");
  expect((await screen.findByRole("alert")).textContent).toContain("saved");
  expect(field("Max parallel tasks").value).toBe("5");
});

test("asks before unsaved settings are left", () => {
  pick("Settings");
  onLeave.mockImplementationOnce(() => {});
  fireEvent.change(field("Max parallel tasks"), { target: { value: "5" } });
  press("beta");
  expect(onLeave).toHaveBeenCalled();
  expect(field("Max parallel tasks").value).toBe("5");
});

test("only says what went wrong when the files can't be loaded", async () => {
  failing = "/alpha/files";
  pick("Manage files");
  expect((await screen.findByRole("alert")).textContent).toContain("The server said no.");
  expect(screen.queryByText(/No file matches/)).toBeNull();
});

/** Picks from the menu of a workspace that is already on screen. */
function pickFrom(workspace: string, option: string) {
  press(`Actions for ${workspace}`);
  fireEvent.click(screen.getByRole("menuitem", { name: option }));
}

test("does not ask about unsaved settings when the same settings are opened again", () => {
  pick("Settings");
  fireEvent.change(field("Max parallel tasks"), { target: { value: "5" } });
  onLeave.mockClear();
  pickFrom("alpha", "Settings");
  expect(onLeave).not.toHaveBeenCalled();
  expect(field("Max parallel tasks").value).toBe("5");
});

test("a save that ends late leaves the settings of another workspace open", async () => {
  let finish = (_worked: boolean) => {};
  refresh.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  pick("Settings");
  fireEvent.change(field("Max parallel tasks"), { target: { value: "5" } });
  press("Save changes");
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  pickFrom("beta", "Settings");
  fireEvent.change(field("Max parallel tasks"), { target: { value: "7" } });
  finish(true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.getByRole("heading", { name: "beta" })).toBeTruthy();
  expect(field("Max parallel tasks").value).toBe("7");
});

test("waits for the picked folder before it can save", async () => {
  let choose = (_path: string) => {};
  pickFolder = () => new Promise((resolve) => { choose = resolve; });
  pick("Settings");
  fireEvent.change(field("Max parallel tasks"), { target: { value: "5" } });
  press("Add folder");
  const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save changes" });
  await waitFor(() => expect(save.disabled).toBe(true));
  choose("/code/api");
  await screen.findByText("/code/api");
  await waitFor(() => expect(save.disabled).toBe(false));
});

test("keeps the keyboard in the page when the open view changes", async () => {
  pick("Settings");
  const [back] = screen.getAllByRole("button", { name: "Back to chat" });
  back.focus();
  fireEvent.click(back);
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("region", { name: "Open workspace" })));
});

test("gives the focus back when deleting a file is cancelled", async () => {
  pick("Manage files");
  fireEvent.click(await screen.findByRole("button", { name: "Delete notes.md" }));
  press("Cancel");
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Delete notes.md" })));
});

test("says when the context can't be read, and offers no bookmarks then", async () => {
  failing = "/context-resources";
  pick("Manage files");
  expect((await screen.findByRole("alert")).textContent).toBe("The server said no.");
  const bookmark = await screen.findByRole<HTMLButtonElement>("button", { name: "Include notes.md in Context Resources" });
  expect(bookmark.disabled).toBe(true);
});
