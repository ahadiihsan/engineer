// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { LocalFileCitation } from "../../components/RichMarkdown";
import { stubBrowser } from "../../testing/chatSocket";
import { FoldersTab } from "./FoldersTab";

const entry = (path: string, is_dir = false) => ({
  name: path.split("/").at(-1), path, target_id: "shop", is_dir, size: 1, modified_at: null,
  in_context: false, resource_id: null, context_status: null,
});
const FOLDERS: Record<string, unknown[]> = {
  "": [entry("src", true), entry("README.md"), entry("package.json")],
  src: [entry("src/main.ts")],
};
let roots: unknown[];
let inContext: boolean;
let posted: unknown;
const onContextChanged = vi.fn();

beforeEach(() => {
  stubBrowser();
  vi.clearAllMocks();
  roots = [{ target_id: "shop", name: "shop", path: "/code/shop", exists: true }];
  inContext = false;
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, "http://localhost");
    if (init?.method === "POST") {
      posted = JSON.parse(String(init.body));
      inContext = true;
      return new Response(null, { status: 204 });
    }
    if (url.pathname.endsWith("/directory/file")) {
      const path = url.searchParams.get("path") ?? "src/main.ts";
      if (path === "package.json") return Response.json({ error: "This file is too large." }, { status: 413 });
      return Response.json({
        target_id: "shop", path, filename: path.split("/").at(-1), mime_type: "", size: 20, modified_at: null,
        content: "const a = 1;\nconst b = '<img src=x>';\n", truncated: false, in_context: inContext, resource_id: inContext ? "r1" : null, context_status: null,
      });
    }
    const path = url.searchParams.get("path");
    return Response.json({ roots, entries: path === null ? [] : FOLDERS[path] });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (file?: LocalFileCitation) =>
  render(<FoldersTab workspace="alpha" file={file} onContextChanged={onContextChanged} theme="light" />);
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

test("adds the open file to the context", async () => {
  show({ ref: "shop/src/main.ts" });
  fireEvent.click(await screen.findByRole("button", { name: "Add to context" }));
  expect(await screen.findByRole("button", { name: "Take out of context" })).toBeTruthy();
  expect(posted).toEqual({ source_kind: "directory_file", target_id: "shop", path: "src/main.ts" });
  expect(onContextChanged).toHaveBeenCalled();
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
  expect(await screen.findByText("No project folders yet")).toBeTruthy();
});
