// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { stubBrowser } from "../../testing/chatSocket";
import type { ContextResourcesResponse, ResourceEntry } from "../../types";
import { ContextTab } from "./ContextTab";

const resource = (id: string, rest: Partial<ResourceEntry> = {}): ResourceEntry => ({
  id, source_kind: "uploaded", path: `.workspace/resources/${id}`, display_name: id, mime_type: "text/plain",
  size_bytes: 10, chunk_count: 1, status: "synced", added_by: "user_ui", added_at: "", ...rest,
});
const model = (name: string) => ({ backend: "fastembed", model: name, dimensions: 768 }) as unknown as ContextResourcesResponse["active_model"];
const context = (rest: Partial<ContextResourcesResponse> = {}): ContextResourcesResponse => ({
  workspace: "alpha", resources_dir: "", active_model: model("small"), configured_model: model("small"),
  embeddings_enabled: true, embedding_ready: true, embedding_setup_message: null, model_mismatch: false, sync_in_progress: false,
  last_sync_at: null, last_sync_duration_ms: null, recent_runs: [],
  counts: { total: 2, synced: 1, unindexed: 1, stale: 0, missing: 0, indexing: 0, error: 0 },
  entries: [resource("guide.md"), resource("main.ts", { source_kind: "directory_file", status: "unindexed" })],
  ...rest,
});

const refresh = vi.fn(async () => {});
const onOpenEmbeddingSettings = vi.fn();
let calls: string[];
let isRefused: boolean;

beforeEach(() => {
  stubBrowser();
  vi.clearAllMocks();
  calls = [];
  isRefused = false;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method} ${url.replace("/api/workspaces/alpha/context-resources", "")} ${init?.body ?? ""}`.trim());
    return isRefused ? Response.json({ error: "Disk is full." }, { status: 507 }) : new Response(null, { status: 204 });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const show = (data: ContextResourcesResponse) =>
  render(<ContextTab workspace="alpha" context={{ data, error: "", isLoading: false, refresh }} onOpenEmbeddingSettings={onOpenEmbeddingSettings} />);
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

test("deletes an uploaded file, but only unlinks a file that lives elsewhere", async () => {
  show(context());
  press("Delete guide.md");
  expect(screen.getByRole("alertdialog", { name: "Delete guide.md?" })).toBeTruthy();
  press("Delete");
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  press("Take main.ts out of the context");
  press("Take out");
  await waitFor(() => expect(calls).toEqual(["DELETE /guide.md?delete_file=true", "DELETE /main.ts"]));
});

test("indexes what is new, or one file", async () => {
  show(context());
  press("Index 1 new");
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  press("Index main.ts");
  await waitFor(() => expect(calls).toEqual(["POST /sync {}", 'POST /sync {"resource_ids":["main.ts"]}']));
});

test("reads the list again when only some files were uploaded, and says what went wrong", async () => {
  isRefused = true;
  const { container } = show(context());
  const input = container.querySelector("input[type=file]")!;
  fireEvent.change(input, { target: { files: [new File(["x"], "a.txt")] } });
  expect((await screen.findByRole("alert")).textContent).toBe("Disk is full.");
  expect(refresh).toHaveBeenCalledOnce();
});

test("points to the settings while there is no embedding model", () => {
  show(context({ embedding_ready: false, embedding_setup_message: "No model yet." }));
  expect(screen.getByRole("status").textContent).toContain("No model yet.");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Index 1 new" }).disabled).toBe(true);
  press("Set up");
  expect(onOpenEmbeddingSettings).toHaveBeenCalled();
});

test("offers to index again after the model changed", async () => {
  show(context({ model_mismatch: true, configured_model: model("large") }));
  press("Index again");
  await waitFor(() => expect(calls).toEqual(['POST /sync {"force_rebuild":true}']));
});
