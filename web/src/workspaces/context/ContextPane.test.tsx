// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { stubBrowser } from "../../testing/chatSocket";
import type { ContextResourcesResponse, ResourceEntry } from "../../types";
import { ContextPane } from "./ContextPane";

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
  render(<ContextPane workspace="alpha" context={{ data, error: "", isLoading: false, refresh }} onOpenEmbeddingSettings={onOpenEmbeddingSettings} />);
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

test("deletes an uploaded file, but only unlinks a file that lives elsewhere", async () => {
  show(context());
  press("Delete guide.md");
  expect(screen.getByText(/Permanently deletes this uploaded file/)).toBeTruthy();
  press("Cancel");
  press("Delete guide.md");
  press("Delete file");
  await waitFor(() => expect(screen.queryByText(/Permanently deletes/)).toBeNull());
  press("Unlink main.ts");
  expect(screen.getByText(/The original file stays intact/)).toBeTruthy();
  press("Unlink file");
  await waitFor(() => expect(calls).toEqual(["DELETE /guide.md?delete_file=true", "DELETE /main.ts"]));
});

test("syncs what is waiting, or one file", async () => {
  show(context());
  press("Sync vectors (1)");
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  press("Sync main.ts");
  await waitFor(() => expect(calls).toEqual(["POST /sync {}", 'POST /sync {"resource_ids":["main.ts"]}']));
});

test("offers to sync after an upload", async () => {
  const { container } = show(context());
  fireEvent.change(container.querySelector("input[type=file]")!, { target: { files: [new File(["x"], "a.txt")] } });
  expect(await screen.findByText(/^Uploaded 1 file to Context Resources/)).toBeTruthy();
  press("Start sync");
  await waitFor(() => expect(screen.queryByText(/^Uploaded 1 file/)).toBeNull());
  expect(calls.at(-1)).toBe("POST /sync {}");
});

test("logs what was vectorized and how the last runs went", () => {
  show(context({
    recent_runs: [{
      started_at: "a", finished_at: "b", action: "sync", status: "failed", files_processed: 1, files_removed: 0,
      files_failed: 1, chunks_written: 3, chunks_removed: 0, error: "Out of memory.",
    }],
  }));
  const log = screen.getByRole("complementary", { name: "Vector log" });
  expect(log.textContent).toContain("guide.md1c");
  expect(log.textContent).toContain("+1 synced · −0 removed · 3 chunks · 1 failed");
  expect(log.textContent).toContain("Out of memory.");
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
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Sync vectors (1)" }).disabled).toBe(true);
  press("Open embedding settings");
  expect(onOpenEmbeddingSettings).toHaveBeenCalled();
});

test("offers to index again after the model changed", async () => {
  show(context({ model_mismatch: true, configured_model: model("large") }));
  press("Rebuild vectors");
  await waitFor(() => expect(calls).toEqual(['POST /sync {"force_rebuild":true}']));
});

test("forgets an older error when something else is done, and gives the focus back on cancel", async () => {
  show(context());
  isRefused = true;
  press("Sync vectors (1)");
  expect((await screen.findByRole("alert")).textContent).toBe("Disk is full.");
  isRefused = false;
  press("Resources folder");
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());

  const unlink = screen.getByRole("button", { name: "Unlink main.ts" });
  unlink.focus();
  fireEvent.click(unlink);
  press("Cancel");
  expect(document.activeElement).toBe(unlink);
});
