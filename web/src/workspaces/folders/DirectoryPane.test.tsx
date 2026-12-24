// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { LocalFileCitation } from "../../components/RichMarkdown";
import { stubBrowser } from "../../testing/chatSocket";
import type { ResourceEntry } from "../../types";
import { DirectoryPane } from "./DirectoryPane";

const entry = (path: string, is_dir = false) => ({
  name: path.split("/").at(-1), path, target_id: "shop", is_dir, size: 1, modified_at: null,
  in_context: false, resource_id: null, context_status: null,
});
const FOLDERS: Record<string, unknown[]> = {
  "": [entry("src", true), entry("README.md"), entry("package.json")],
  src: [entry("src/main.ts")],
};
let roots: unknown[];
let isFailing: boolean;
let posted: unknown;
const onContextChanged = vi.fn(async () => {});
const linked = { id: "r1", source_kind: "directory_file", target_id: "shop", path: "src/main.ts", status: "synced" } as ResourceEntry;

beforeEach(() => {
  stubBrowser();
  vi.clearAllMocks();
  roots = [{ target_id: "shop", name: "shop", path: "/code/shop", exists: true }];
  isFailing = false;
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, "http://localhost");
    if (init?.method === "POST") {
      posted = JSON.parse(String(init.body));
      return new Response(null, { status: 204 });
    }
    if (url.pathname.endsWith("/directory/file")) {
      const path = url.searchParams.get("path") ?? "src/main.ts";
      if (path === "package.json") return Response.json({ error: "This file is too large." }, { status: 413 });
      return Response.json({
        target_id: "shop", path, filename: path.split("/").at(-1), mime_type: "", size: 20, modified_at: null,
        content: "const a = 1;\nconst b = '<img src=x>';\n", truncated: false, in_context: false, resource_id: null, context_status: null,
      });
    }
    const path = url.searchParams.get("path");
    if (isFailing && path === "src") return Response.json({ error: "Not allowed." }, { status: 403 });
    return Response.json({ roots, entries: path === null ? [] : FOLDERS[path] });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const tab = (file?: LocalFileCitation, context: ResourceEntry[] = []) =>
  <DirectoryPane workspace="alpha" file={file} context={context} onContextChanged={onContextChanged} theme="light" />;
const show = (file?: LocalFileCitation) => render(tab(file));
const row = (name: RegExp) => screen.findByRole("row", { name });

test("opens folders, filters them, and shows a file as text only", async () => {
  show();
  fireEvent.click(await row(/^shop/));
  fireEvent.click(await row(/^src/));
  await row(/^main.ts/);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "main" } });
  expect(screen.queryByRole("row", { name: /^README/ })).toBeNull();

  fireEvent.click(await row(/^main.ts/));
  expect(await screen.findByRole("heading", { name: "main.ts" })).toBeTruthy();
  await waitFor(() => expect(document.querySelector(".code-hljs")?.textContent).toContain("'<img src=x>'"));
  expect(document.querySelector(".code-hljs img")).toBeNull();
});

test("opens a file an agent mentioned at its line, and shows where it is", async () => {
  show({ ref: "shop/src/main.ts", line: 2 });
  await waitFor(() => expect(document.querySelector("[aria-current=true]")?.textContent).toContain("const b"));
  expect(await row(/^main.ts/)).toBeTruthy();
});

test("adds the open file to the context, and follows changes made elsewhere", async () => {
  const file = { ref: "shop/src/main.ts" };
  const { rerender } = show(file);
  fireEvent.click(await screen.findByRole("button", { name: "Include in Context" }));
  await waitFor(() => expect(onContextChanged).toHaveBeenCalled());
  expect(posted).toEqual({ source_kind: "directory_file", target_id: "shop", path: "src/main.ts" });

  rerender(tab(file, [linked]));
  expect(screen.getByRole("button", { name: "Unlink from Context" })).toBeTruthy();
  expect(within(await row(/^main.ts/)).getByRole("button", { name: "Unlink main.ts from Context Resources" })).toBeTruthy();
  rerender(tab(file, []));
  expect(screen.getByRole("button", { name: "Include in Context" })).toBeTruthy();
  fireEvent.click(within(await row(/^main.ts/)).getByRole("button", { name: "Include main.ts in Context Resources" }));
  await waitFor(() => expect(onContextChanged).toHaveBeenCalledTimes(2));
  expect(screen.getByRole("heading", { name: "main.ts" })).toBeTruthy();
});

test("closes a folder that can't be read, so it can be opened again", async () => {
  isFailing = true;
  show();
  fireEvent.click(await row(/^shop/));
  fireEvent.click(await row(/^src/));
  expect((await screen.findByRole("alert")).textContent).toBe("Not allowed.");
  expect((await row(/^src/)).getAttribute("aria-expanded")).toBe("false");
  isFailing = false;
  fireEvent.click(await row(/^src/));
  expect(await row(/^main.ts/)).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("says why a file can't be shown", async () => {
  show();
  fireEvent.click(await row(/^shop/));
  fireEvent.click(await row(/^package.json/));
  expect((await screen.findByRole("alert")).textContent).toBe("This file is too large.");
});

test("explains what to do without project folders", async () => {
  roots = [];
  show();
  expect(await screen.findByText("No target repositories configured for this workspace.")).toBeTruthy();
});
