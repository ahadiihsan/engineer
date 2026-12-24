import type { ActiveModelInfo, ContextResourcesResponse, ResourceEntry, WorkspaceFileItem } from "../../types";
import type { WorkspaceActions } from "../WorkspaceGroup";

const nothing = () => {};
export const NO_ACTIONS: WorkspaceActions = {
  onSelect: nothing, onNewChat: nothing, onOpenSettings: nothing, onManageFiles: nothing, onOpenFolder: nothing, onRemove: nothing,
};

const file = (filename: string, change: Partial<WorkspaceFileItem> = {}): WorkspaceFileItem => ({
  work_item_id: "__workspace__", work_item_title: "", archived: false, id: filename, filename, relative_path: filename,
  mime_type: "text/markdown", size: 4_812, is_image: false, modified_at: "2026-12-22T10:04:00Z", url: "/favicon.svg", ...change,
});
export const FILES = [
  file("delivery-notes.md"),
  file("receipt.pdf", { relative_path: ".workspace/attachments/receipt.pdf", mime_type: "application/pdf", size: 88_310 }),
  file("checkout.svg", { work_item_id: "SHOP-11", work_item_title: "New receipts", relative_path: "SHOP-11/checkout.svg", mime_type: "image/svg+xml", is_image: true }),
  file("old-plan.md", { work_item_id: "SHOP-02", work_item_title: "First plan", relative_path: "SHOP-02/old-plan.md", archived: true }),
];

const resource = (display_name: string, change: Partial<ResourceEntry>): ResourceEntry => ({
  id: display_name, display_name, path: display_name, source_kind: "uploaded", mime_type: "text/markdown", size_bytes: 12_480,
  chunk_count: 0, status: "synced", added_by: "user_ui", added_at: "2026-12-22T10:04:00Z", ...change,
});
export const RESOURCES = [
  resource("delivery-notes.md", { source_kind: "workspace_file", chunk_count: 14 }),
  resource("brand-guide.md", { chunk_count: 32 }),
  resource("cart.ts", { source_kind: "directory_file", target_id: "shop", path: "src/cart.ts", status: "stale", chunk_count: 6 }),
  resource("prices.csv", { source_kind: "attachment", path: ".workspace/attachments/prices.csv", status: "unindexed" }),
  resource("legacy.ts", { source_kind: "directory_file", target_id: "shop", path: "src/legacy.ts", status: "missing" }),
  resource("export.txt", { status: "error", last_error: "The file is not valid UTF-8." }),
];

const MODEL: ActiveModelInfo = { backend: "fastembed", model: "EmbeddingGemma 300M (Q8)", dimensions: 768 };
export const CONTEXT: ContextResourcesResponse = {
  workspace: "shop", resources_dir: "", active_model: MODEL, configured_model: MODEL, embeddings_enabled: true, embedding_ready: true,
  embedding_setup_message: null, model_mismatch: false, sync_in_progress: false, last_sync_at: "2026-12-22T10:04:00Z", last_sync_duration_ms: 1_240,
  counts: { total: 6, synced: 2, unindexed: 1, stale: 1, missing: 1, indexing: 0, error: 1 },
  entries: RESOURCES,
  recent_runs: [
    {
      started_at: "2026-12-22T10:03:58Z", finished_at: "2026-12-22T10:04:00Z", action: "sync", status: "partial",
      files_processed: 2, files_removed: 0, files_failed: 1, chunks_written: 46, chunks_removed: 0, error: "export.txt: The file is not valid UTF-8.",
    },
  ],
};
