# Context Resources & Local RAG Design Spec

**Date:** 2026-12-14  
**Status:** Draft for review  
**Scope:** `engineer-core`, `engineer-server`, `engineer-mcp`, `engineer-cli`, `web`

---

## 1. Overview & Goals

Give every `engineer` workspace a **Context Resources** feature similar to ChatGPT Projects' knowledge files, powered by lightweight, local, model-agnostic RAG:

1. **Model-agnostic embedding config** in `~/.engineer/config.yaml`:
   - Default sweet spot: **`nomic-embed-text-v1.5-q`** (~140 MB quantized, 8,192-token context, fast CPU ONNX inference via `fastembed`).
   - Ready for **`Qwen/Qwen3-Embedding-0.6B`** (opt-in Cargo feature using Candle backend) and any **`openai_compat`** endpoint (Ollama, LM Studio, vLLM, remote API).
   - Safe model switching via index fingerprinting (`index_meta`) so vectors from different models are never mixed.
2. **Unified Files page with 4 sub-menus** inside `WorkspaceFilesView.tsx`:
   - **Directory** — browse files in the workspace repository.
   - **Attachments** — uploaded chat and work-item attachments.
   - **Workspace Files** — existing workspace files (`/api/workspaces/{workspace}/files`).
   - **Context Resources** — RAG-managed files (both linked references and standalone uploads) plus the user-facing **Vector Log**.
3. **Include-by-reference (no move, no copy):**
   - From **Workspace Files**, users can click an action icon to include/remove a file in Context Resources.
   - From **`engineer-mcp`**, agents can do the same when asked by the user.
   - Source files stay in place; only a reference entry is recorded in the workspace context registry and vector log.
4. **Standalone upload to Context Resources:**
   - Users can upload files directly inside the **Context Resources** sub-menu.
   - Uploading via the Engineer UI saves the file and **prompts the user to start vector sync** (does not silently run heavy indexing without user confirmation).
   - Files placed manually into the resources folder via the OS file manager are detected automatically and **flagged as `unindexed`**.
5. **User-facing Vector Log:**
   - Distinct from agent retrieval results, shows when the **last vector sync** completed, active embedding model/backend, and **which files are vectorized** with per-file status.
6. **Composer entry point:**
   - Place a compact **Context Resources** entry point on the chat composer right next to the existing workspace name and `WorkspaceBranchPicker` (`branchControl` in `WorkspaceChatView.tsx` / `AgentChatView.tsx`).

### Non-Goals

- Requiring an external vector database server (no Postgres/Qdrant/Milvus dependency).
- Bundling model weights inside the `engineer` binary (weights are downloaded lazily into `~/.engineer/models` on first sync).
- Moving or duplicating existing Workspace Files when linking them as Context Resources.

---

## 2. Storage & File Layout

Per-workspace state lives under the workspace's existing Engineer session/files root (`ws.artifacts_dir/.workspace/`, returned by `workspace_sessions_root(&ws)` in `crates/engineer-server/src/lib.rs`), keeping resources, registry, and index alongside existing workspace files and attachments:

```text
~/.engineer/
├── config.yaml                          # Global EmbeddingConfig lives here
└── models/                              # Local embedding weights (default cache_dir)
    ├── nomic-embed-text-v1.5-q/         # Flat local folder (onnx/model_quantized.onnx + tokenizer)
    └── Qwen3-Embedding-0.6B/            # Optional local weights (Candle)

<ws.artifacts_dir>/.workspace/
├── resources/                           # Standalone uploaded files (also openable in OS file manager)
├── context_resources.json               # Registry of linked + uploaded entries and vector log summary
└── context_index.sqlite                 # sqlite-vec + FTS5 hybrid index + index_meta + chunk records
```

### Resource Entry Source Types

Each entry in `context_resources.json` represents one tracked resource:

| Field | Type | Description |
|---|---|---|
| `id` | `String` (UUID/slug) | Stable resource identifier |
| `source_kind` | `"uploaded" \| "workspace_file" \| "directory_file" \| "attachment"` | Where the file originates |
| `target_id` | `Option<String>` | Required for `directory_file` to disambiguate files across multi-root target repos (`None` for workspace/uploaded files) |
| `path` | `PathBuf` | Relative path inside `resources/` (for `uploaded`), `ws.artifacts_dir` (for `workspace_file`/`attachment`, covering `.workspace/`, `active-work/`, and `archive/`), or target repo root (for `directory_file`); **never copied/moved** |
| `display_name` | `String` | Filename shown in UI |
| `mime_type` | `String` | Detected MIME type |
| `size_bytes` | `u64` | Last observed file size |
| `mtime_ms` | `Option<i64>` | Last observed modified timestamp (fast-path check before re-hashing SHA-256) |
| `sha256` | `Option<String>` | Last observed SHA-256 content hash |
| `indexed_sha256` | `Option<String>` | SHA-256 that was actually vectorized |
| `chunk_count` | `usize` | Number of indexed chunks |
| `status` | `ResourceVectorStatus` | `unindexed \| indexing \| synced \| stale \| missing \| error` |
| `last_indexed_at` | `Option<DateTime<Utc>>` | When this file was last vectorized |
| `last_error` | `Option<String>` | Error detail when `status == error` |
| `added_by` | `"user_ui" \| "file_manager" \| "mcp"` | Audit hint for how the entry was added |
| `added_at` | `DateTime<Utc>` | Creation timestamp |

### Status Semantics

- **`unindexed`** — Entry exists (uploaded via UI, dropped via OS file manager, or linked via Workspace Files/MCP) but has never been vectorized (`indexed_sha256` is `None`).
- **`stale`** — File was previously vectorized, but its current `sha256` differs from `indexed_sha256`.
- **`indexing`** — Vector sync is currently running for this file.
- **`synced`** — `indexed_sha256 == sha256` and chunks exist in `context_index.sqlite`.
- **`missing`** — Linked or uploaded file can no longer be found on disk.
- **`error`** — Last indexing attempt failed (parse error, embedder unavailable, etc.).

---

## 3. Model-Agnostic Embedding Configuration

### 3.1 `~/.engineer/config.yaml`

Add an `embeddings` section alongside `GcloudConfig` and `AgentsConfig` in `crates/engineer-core/src/config.rs`:

```yaml
embeddings:
  enabled: true
  backend: fastembed                 # fastembed | qwen3 | openai_compat
  model: nomic-embed-text-v1.5-q     # default sweet spot
  dimensions: 512                    # optional MRL truncation (null = model native)
  max_tokens: 8192                   # optional override
  query_prefix: null                 # auto-filled for known presets
  document_prefix: null              # auto-filled for known presets
  cache_dir: null                    # defaults to ~/.engineer/models
  base_url: null                     # used only for backend: openai_compat (e.g. Ollama)
  api_key_env: null                  # optional env var name for remote openai_compat APIs
```

### 3.2 Rust Types (`engineer-core`)

```rust
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EmbeddingBackend {
    #[default]
    Fastembed,      // ONNX/ORT (nomic-embed-text-v1.5-q, bge-small-en-v1.5, etc.)
    Qwen3,          // Candle (Qwen/Qwen3-Embedding-0.6B)
    OpenAiCompat,   // Ollama / LM Studio / vLLM / remote OpenAI-compatible endpoint
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct EmbeddingConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub backend: EmbeddingBackend,
    #[serde(default = "default_embedding_model")]
    pub model: String,
    #[serde(default = "default_embedding_dimensions")]
    pub dimensions: Option<usize>,
    #[serde(default)]
    pub max_tokens: Option<usize>,
    #[serde(default)]
    pub query_prefix: Option<String>,
    #[serde(default)]
    pub document_prefix: Option<String>,
    #[serde(default)]
    pub cache_dir: Option<PathBuf>,
    #[serde(default)]
    pub base_url: Option<String>,
    #[serde(default)]
    pub api_key_env: Option<String>,
}
```

### 3.3 `Embedder` Trait & Model Presets

```rust
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EmbedderSpec {
    pub backend: EmbeddingBackend,
    pub model: String,
    pub dimensions: usize,
    pub max_tokens: usize,
}

pub trait Embedder: Send + Sync {
    fn spec(&self) -> &EmbedderSpec;
    fn embed_documents(&self, texts: &[&str]) -> Result<Vec<Vec<f32>>>;
    fn embed_query(&self, query: &str) -> Result<Vec<f32>>;
}
```

Built-in presets supply task prefixes and defaults automatically so callers never hardcode model rules:

| Model Preset | Backend | Default Dims (MRL) | Max Tokens | Query / Doc Prefix |
|---|---|---|---|---|
| `nomic-embed-text-v1.5-q` *(default)* | `fastembed` | `512` (from 768) | `8192` | `"search_query: "` / `"search_document: "` |
| `nomic-embed-text-v1.5` | `fastembed` | `512` (from 768) | `8192` | `"search_query: "` / `"search_document: "` |
| `bge-small-en-v1.5` | `fastembed` | `384` (native) | `512` | none / none |
| `Qwen/Qwen3-Embedding-0.6B` | `qwen3` | `512` (from 1024) | `4096` (cap; native 32k) | instruction prefix / none |
| Custom model id | any | config or native | config or default | `config.query_prefix` / `config.document_prefix` |

All output vectors are truncated to `dimensions` (when MRL is supported) and L2-normalized before storage.

### 3.4 Local-First Offline Weight Loading

`fastembed` defaults to its own HuggingFace cache layout, which does **not** match a flat directory like `~/.engineer/models/nomic-embed-text-v1.5-q/`. The loader must check `cache_dir/<model>/` first:

1. If local files exist (e.g. `onnx/model_quantized.onnx`, `tokenizer.json`, `config.json`, `special_tokens_map.json`, `tokenizer_config.json`, `vocab.txt`), load them directly via `fastembed`'s user-defined/local-file API (`InitOptionsUserDefined` / `UserDefinedEmbeddingModel`) — **no network request or surprise re-download**.
2. Otherwise, fall back to lazy download into `cache_dir` on first explicit sync.

### 3.5 Cargo Feature Gates & `deny.toml`

Keep default compilation light and respect `deny.toml` (`all-features = true`):

```toml
[features]
default = []
rag-fastembed = ["dep:fastembed"]
rag-qwen3 = ["dep:fastembed", "fastembed/qwen3", "dep:candle-core"]
```

- `engineer-core` always compiles the lightweight config, registry, `Embedder` trait, and `VectorStore` trait with zero ML deps by default.
- Before merging Phase 2, run `cargo deny check` to verify `fastembed`, `candle-core`, and `sqlite-vec` satisfy license, advisory, and version-ban rules across `all-features = true`.
- If a user selects `backend: qwen3` on a binary built without `rag-qwen3`, return an actionable error suggesting either rebuilding with `--features rag-qwen3` or switching to `backend: openai_compat` with Ollama (`ollama pull qwen3-embedding:0.6b`).

---

## 4. Index, Hybrid Search & Vector Log

### 4.1 SQLite Schema (`context_index.sqlite`) & `VectorStore` Trait

Wrap index operations behind a small `VectorStore` trait (`get_meta`, `set_meta`, `upsert_chunks`, `delete_resource`, `search_hybrid`) so `engineer-core` stays decoupled from SQLite and leaves the door open for an opt-in `pgvector` backend later if ever needed.

The v1 implementation uses SQLite with **WAL mode** (`PRAGMA journal_mode = WAL`) and a busy timeout (`PRAGMA busy_timeout = 5000`) so `engineer-server` and `engineer-mcp` can access the index concurrently without lock errors:

- `index_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)`
  - Stores `backend`, `model`, `dimensions`, `schema_version`, `last_sync_at`.
- `chunks(id INTEGER PRIMARY KEY, resource_id TEXT NOT NULL, chunk_index INTEGER NOT NULL, content TEXT NOT NULL, start_line INTEGER, end_line INTEGER, token_estimate INTEGER)`
- `chunks_fts` (FTS5 virtual table synced with `chunks` for BM25 keyword/identifier matching)
- `chunks_vec` (`sqlite-vec` virtual table holding float vectors of size `dimensions`)

### 4.2 Safe Model Switching

When opening the index for sync:
- Compare active `EmbeddingConfig` (`backend`, `model`, `dimensions`) against `index_meta`.
- If they differ:
  - Flag the index as `model_mismatch` (surfaced in the UI & Vector Log).
  - Prompt or trigger a full re-index: clear `chunks_vec`, update `index_meta`, mark all existing entries `stale`, and re-embed.
  - FTS5 keyword search remains usable throughout.

### 4.3 Hybrid Retrieval (Agent Search)

1. Run top-K vector similarity search via `chunks_vec`.
2. Run top-K BM25 lexical search via `chunks_fts`.
3. Combine with **Reciprocal Rank Fusion (RRF)** (`score = Σ 1 / (60 + rank)`).
4. Return ranked snippets with `resource_id`, `display_name`, `source_kind`, `path`, line range, snippet text, and score.

### 4.4 User-Facing Vector Log

Stored in `context_resources.json` (and derived summaries returned by API):

```json
{
  "last_sync_at": "2026-12-14T16:10:00Z",
  "last_sync_duration_ms": 1420,
  "active_model": {
    "backend": "fastembed",
    "model": "nomic-embed-text-v1.5-q",
    "dimensions": 512
  },
  "model_mismatch": false,
  "counts": {
    "total": 12,
    "synced": 9,
    "unindexed": 2,
    "stale": 1,
    "missing": 0,
    "error": 0
  },
  "entries": [ ... ],
  "recent_runs": [
    {
      "started_at": "2026-12-14T16:09:58Z",
      "finished_at": "2026-12-14T16:10:00Z",
      "action": "sync",
      "status": "completed",
      "files_processed": 3,
      "files_removed": 0,
      "files_failed": 0,
      "chunks_written": 41,
      "chunks_removed": 0
    }
  ]
}
```

`action` records `"sync" | "remove" | "unlink" | "prune_missing" | "model_rebuild"` so the user can see when and why vectorized files dropped. Keep `recent_runs` capped (e.g. last 20 runs) so the file stays small.

---

## 5. Sync Behavior & File Detection

1. **Upload via Engineer UI (`Context Resources` sub-menu):**
   - Writes file into `<ws.artifacts_dir>/.workspace/resources/`.
   - Adds registry entry with `status: "unindexed"`, `added_by: "user_ui"`.
   - UI immediately displays a **prompt/banner** (e.g., *"2 new files added. Start vector sync now?"* with **Sync Now** and **Later** actions).
   - Sync only starts when the user confirms (or clicks the Sync button later).
2. **Manual copy/upload directly to folder via OS file manager:**
   - Existing `notify` watcher in `engineer-server` watches `ws.artifacts_dir` (including `.workspace/resources/`) — plus a lightweight reconcile scan when opening the Context Resources tab.
   - Newly discovered files are registered automatically with `status: "unindexed"`, `added_by: "file_manager"`.
   - Modified files whose `sha256 != indexed_sha256` are flipped to `stale`.
   - Deleted files are flipped to `missing`.
   - No silent background embedding; the UI surfaces the `unindexed` / `stale` count clearly.
3. **Include-by-reference from Workspace Files or Directory (UI icon or MCP):**
   - Records a linked entry pointing to the original file path — **no file copy or move**.
   - Deduplicated on `(source_kind, target_id, path)` so linking an already-tracked file is idempotent.
   - Marks `status: "unindexed"` (`added_by: "user_ui"` or `"mcp"`).
   - UI prompts to sync (for UI action) or returns status `unindexed` so the user/agent knows sync is needed.
4. **Staleness detection for linked `directory_file` entries:**
   - `engineer-server`'s `notify` watcher only watches `ws.artifacts_dir` (not entire target git repos).
   - Linked files outside `ws.artifacts_dir` are reconciled on **Context Resources tab open** and **before sync** using a fast-path check: skip SHA-256 re-hashing when `(mtime_ms, size_bytes)` are unchanged; if changed, re-hash and flip to `stale` (or `missing` if deleted).
5. **Single-flight sync lock & crash recovery:**
   - Allow at most **one active sync per workspace** via a per-workspace in-flight mutex (a concurrent `POST /sync` returns `409 Conflict` with the active sync state).
   - On server startup, reset any entries left stuck in `status: "indexing"` back to `unindexed` (if `indexed_sha256` is `None`) or `stale`.

### 5.1 Delete & Removal Behavior

Every removal path must keep `context_resources.json`, `context_index.sqlite`, and the Vector Log consistent so agents never retrieve stale/deleted content:

1. **Unlink a linked resource (`workspace_file` / `directory_file` / `attachment`):**
   - Removes the entry from `context_resources.json`.
   - Deletes its rows from `chunks`, `chunks_fts`, and `chunks_vec` in `context_index.sqlite` immediately.
   - Leaves the original source file untouched on disk.
   - Appends an `"unlink"` event to `recent_runs` in the Vector Log (`files_removed`, `chunks_removed`).
2. **Delete a standalone uploaded resource (`uploaded`):**
   - Deletes the file inside `<ws.artifacts_dir>/.workspace/resources/`.
   - Removes the entry from `context_resources.json` and deletes all its chunks/vectors from `context_index.sqlite`.
   - Appends a `"remove"` event to `recent_runs` in the Vector Log.
3. **Delete a source file inside Engineer (Workspace Files or Attachments):**
   - Before deleting, check if the file is linked in `context_resources.json`.
   - The confirmation dialog warns: *"This file is linked in Context Resources (N chunks indexed). Deleting it will also unlink it and remove its vectors."*
   - On confirm, delete the source file, auto-unlink the Context Resource entry, purge its chunks/vectors, and record `"unlink"` in `recent_runs`.
4. **External deletion via OS file manager (linked file or file in `resources/`):**
   - On `notify` delete event or reconcile scan, flip the entry to `status: "missing"` and **immediately purge its chunks/vectors** from `context_index.sqlite` (`chunk_count: 0`, `indexed_sha256: null`) so agents cannot retrieve content from deleted files.
   - Keep the `missing` row visible in Context Resources so the user notices what disappeared, with row actions to **Remove** (or bulk **Prune Missing**).
   - If a file with the same path reappears later, clear `missing` and flip it back to `unindexed`.
5. **Mid-sync deletion / unlink:**
   - Before committing chunks for any resource at the end of embedding, the sync worker re-checks that the `resource_id` still exists in `context_resources.json` (and matches the active `sha256`).
   - If the resource was removed/unlinked or modified while embedding was in flight, **discard the write** instead of resurrecting stale vectors.
6. **UI confirmation copy (Unlink vs Delete):**
   - Linked entries show **Unlink** (*"Removes this file from Context Resources and deletes its vectors. The original file stays intact."*).
   - Standalone uploaded entries show **Delete** (*"Permanently deletes this uploaded file and its vectors from disk."*).
7. **MCP `remove_context_resource`:**
   - For linked entries, behaves identically to **Unlink** (never deletes the original file).
   - For standalone `uploaded` entries, requires `delete_file: true` to delete the file from `.workspace/resources/` and remove its vectors; if omitted or `false`, returns an explicit error explaining that `delete_file: true` is required (avoiding an unlink that would immediately re-appear as `unindexed` on the next reconcile scan).

---

## 6. HTTP API Routes (`engineer-server`)

Added alongside existing `/api/workspaces/{workspace}/files` routes in `crates/engineer-server/src/lib.rs`:

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/workspaces/{workspace}/directory` | List children for a workspace root or a target folder (`?target_id=...&path=...`) — lazy tree loading, excludes `.git`, `node_modules`, `target`, `dist` |
| `GET` | `/api/workspaces/{workspace}/directory/file` | Read-only file preview (`?target_id=...&path=...`) with metadata (size, mtime, context resource status) |
| `GET` | `/api/workspaces/{workspace}/context-resources` | List all context resources, vector counts, active model, `last_sync_at`, and `model_mismatch` |
| `POST` | `/api/workspaces/{workspace}/context-resources/upload` | Upload into `.workspace/resources/` (requires adding `axum` `"multipart"` feature, or following existing JSON/base64 attachment upload convention); registers as `unindexed` and returns `{ entry, prompt_sync: true }` |
| `POST` | `/api/workspaces/{workspace}/context-resources/link` | Link an existing `workspace_file`, `directory_file` (with `target_id`), or `attachment` by reference (no copy/move; idempotent on `(source_kind, target_id, path)`) |
| `DELETE` | `/api/workspaces/{workspace}/context-resources/{id}` | Unlink reference (file untouched) or delete uploaded file + drop index chunks (supports `?delete_file=false` for safe unlink) |
| `POST` | `/api/workspaces/{workspace}/context-resources/prune-missing` | Remove all entries currently in `missing` status and log the prune event |
| `POST` | `/api/workspaces/{workspace}/context-resources/sync` | Start vector sync (`{ resource_ids?: string[], force_rebuild?: bool }`) |
| `GET` | `/api/workspaces/{workspace}/context-resources/vector-log` | Return user-facing Vector Log (`last_sync_at`, model info, per-file status, `recent_runs`) |
| `POST` | `/api/workspaces/{workspace}/context-resources/open-folder` | Open `resources/` in OS file manager |
| `POST` | `/api/workspaces/{workspace}/context-resources/search` | Hybrid search endpoint (used by UI preview/testing and optionally composer) |

Optional SSE/progress event via existing server event stream: emit `context_resources_updated` when watcher detects file changes or sync progresses/completes.

**Path traversal protection:** `GET /directory`, `GET /directory/file`, and `POST /context-resources/link` must canonicalize the resolved path and verify `resolved.starts_with(&target_root)` (for `directory_file`) or `resolved.starts_with(&ws.artifacts_dir)` (for `workspace_file`/`attachment`), rejecting symlinks or `..` segments that escape the workspace roots with `400`/`403`.

---

## 7. MCP Tools (`engineer-mcp`)

Add tools so users can instruct agents directly:

| Tool Name | Parameters | Behavior |
|---|---|---|
| `list_context_resources` | `{ workspace }` | Returns tracked resources, `source_kind`, `status`, and `last_sync_at` |
| `add_context_resource` | `{ workspace, source_kind, target_id?, path }` | Links an existing file by reference (**no move/copy**; idempotent on `(source_kind, target_id, path)`); marks `unindexed` and logs it |
| `remove_context_resource` | `{ workspace, id_or_path, delete_file? }` | Unlinks the reference and removes its vectors without deleting the original file; for standalone `uploaded` files, only deletes from disk when `delete_file: true` is explicitly passed |
| `search_context_resources` | `{ workspace, query, limit? }` | Runs hybrid RRF search across synced chunks (falls back to FTS5 if embedder unavailable) |

---

## 8. Frontend UI Design (`web/`)

### 8.1 Sub-menus in `WorkspaceFilesView.tsx`

Keep the existing page route and header, and add a clean horizontal sub-menu tab bar switching between 4 views:

1. **Directory** — VS Code–style multi-root collapsible file tree + right-side read-only preview pane:
   - Single root header `<WorkspaceName> (Workspace)` with **all** workspace target repos listed directly underneath as top-level collapsible nodes (**no repo switcher**).
   - Folders lazy-load on expand; noisy directories (`.git`, `node_modules`, `target`, `dist`) are excluded by default.
   - Search/filter input at the top of the tree to jump directly to matching paths across all targets.
   - Each file row shows a subtle indicator if already linked in **Context Resources**, plus the **Include / Unlink in Context Resources** action icon (no copy/move).
   - Right pane reuses the existing `RichMarkdown` / plain text previewer with metadata (target, relative path, size, last modified, context status).
2. **Attachments** — uploaded chat & work-item attachments.
3. **Workspace Files** — existing workspace files view, with a new **Include in Context Resources** icon button on each row (toggles between *Add to context* and *In context — remove*). Deleting a file that is linked warns that it will also unlink and purge its vectors.
4. **Context Resources** — dedicated RAG resource manager with:
   - Toolbar: **Upload Files**, **Open Folder**, **Sync Vectors** (shows badge count for `unindexed` + `stale` files), **Prune Missing** (shown when any `missing` entries exist), and model badge (e.g. `nomic-embed-text-v1.5-q`).
   - Post-upload sync prompt banner when files were just uploaded via the UI (*"Uploaded N file(s). Start vector sync now?"* → **Start Sync** / **Not Now**).
   - Resource table showing filename, source badge (`Uploaded` / `Workspace File` / `Directory` / `Attachment`), size, chunks, status badge (`Synced`, `Unindexed`, `Stale`, `Missing`, `Error`), last synced time, and row actions (Sync single, Preview, **Unlink** for linked references / **Delete** for uploaded files with distinct confirmation copy).
   - **Vector Log** section/drawer: clearly separated from agent search, showing:
     - Last vector sync timestamp & duration
     - Active embedding backend/model (plus warning banner if `model_mismatch` is true)
     - List of currently vectorized files and recent sync runs

### 8.2 Composer Entry Point (`WorkspaceChatView.tsx` / `AgentChatView.tsx`)

Add a compact `ContextResourcesPicker` pill right next to the existing workspace name and `WorkspaceBranchPicker` (`branchControl` slot around `WorkspaceChatView.tsx:1199`):

- Shows count of synced resources (and a subtle dot/indicator if any files are `unindexed`/`stale`).
- Clicking opens a compact popover showing:
  - Currently vectorized resources summary + last sync time
  - Quick toggle to enable/disable using Context Resources in this chat (persisted in per-session metadata alongside the workspace chat session, defaulting to enabled when synced resources exist). When enabled and `synced > 0`, the server appends a short prompt hint (following `apply_gcloud_prompt_rule` in `config.rs`) telling the agent that workspace Context Resources are available via `search_context_resources(workspace, query)` — keeping every runner tool-guided with zero extra latency on unrelated turns.
  - Quick action: **Upload resource**, **Sync N unindexed**, and **Manage in Context Resources →** (navigates directly to the `Context Resources` sub-menu)

---

## 9. Implementation Plan (Phased Slices)

| Phase | Crate / Area | Deliverable |
|---|---|---|
| **1. Config & Core Registry** | `engineer-core` | Add `EmbeddingConfig`, `EmbeddingBackend`, `EmbedderSpec`, `Embedder` trait to `config.rs`/`rag.rs`. Add `context_resources.json` registry, SHA-256 reconciliation (`unindexed`/`stale`/`missing`), and Vector Log types with unit tests. |
| **2. Embedders & SQLite Index** | `engineer-core` | Add `rag-fastembed` (`NomicEmbedTextV15Q` default), optional `rag-qwen3` (Candle), and `openai_compat` HTTP embedder. Implement `context_index.sqlite` (`sqlite-vec` + FTS5 + `index_meta` fingerprint + RRF search + chunking). |
| **3. Server API & Watcher** | `engineer-server` | Add `/directory`, `/directory/file`, and `/context-resources/*` endpoints (with path-traversal guards and per-workspace sync lock), hook `resources/` into `notify` watcher to flag manual OS drops as `unindexed`, and emit SSE updates during sync. |
| **4. MCP Tools** | `engineer-mcp` | Add `list_context_resources`, `add_context_resource`, `remove_context_resource`, and `search_context_resources`. |
| **5. Files Page Sub-menus & Vector Log UI** | `web` | Split `WorkspaceFilesView.tsx` into 4 sub-menus (`Directory`, `Attachments`, `Workspace Files`, `Context Resources`), add link/unlink icon on Workspace Files, standalone upload with sync prompt, and Vector Log panel. |
| **6. Composer Entry Point** | `web` | Add compact `ContextResourcesPicker` alongside `WorkspaceBranchPicker` in `WorkspaceChatView.tsx` / `AgentChatView.tsx`. |

---

## 10. Open Details to Confirm Before Coding

1. **Chunking defaults:** Proposing markdown-aware / line-based chunking (~500 tokens with ~80-token overlap) and skipping binary files outside supported text/markdown/code extractors.
2. **PDF/DOCX parsing:** Start with UTF-8 text, Markdown, JSON/YAML/TOML, and code files in v1; add PDF extraction as a follow-up slice if needed.
3. **Upload transport:** Decide between enabling `axum`'s `"multipart"` feature (best for large files) or reusing the existing JSON/base64 attachment upload helper.
