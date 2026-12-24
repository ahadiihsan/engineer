use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::config::{EmbeddingBackend, EmbeddingConfig, WorkspaceConfig};
use crate::error::{EngineerError, Result};

/// Maximum number of Vector Log entries retained in `context_resources.json`.
pub const MAX_RECENT_RUNS: usize = 20;

/// Directory names excluded when browsing or reconciling target repositories.
pub const EXCLUDED_DIR_NAMES: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".turbo",
    "__pycache__",
];

/// Origin of a tracked Context Resource entry.
#[cfg_attr(feature = "ts-types", derive(ts_rs::TS))]
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum ResourceSourceKind {
    Uploaded,
    WorkspaceFile,
    DirectoryFile,
    Attachment,
}

/// Vector synchronization status for a single resource.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ResourceVectorStatus {
    #[default]
    Unindexed,
    Indexing,
    Synced,
    Stale,
    Missing,
    Error,
}

/// How a resource entry was added to the registry.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ResourceAddedBy {
    #[default]
    UserUi,
    FileManager,
    Mcp,
}

/// Action recorded in the user-facing Vector Log.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum VectorLogAction {
    Sync,
    Remove,
    Unlink,
    PruneMissing,
    ModelRebuild,
}

/// Identity fingerprint of the embedding model used to populate an index.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ActiveModelInfo {
    pub backend: EmbeddingBackend,
    pub model: String,
    pub dimensions: usize,
}

/// A downloadable local embedding model preset.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EmbeddingPreset {
    pub id: &'static str,
    pub label: &'static str,
    pub backend: EmbeddingBackend,
    pub dimensions: usize,
    pub max_tokens: usize,
    pub query_prefix: &'static str,
    pub document_prefix: &'static str,
    pub download_size_bytes: u64,
    pub description: &'static str,
    pub language_note: &'static str,
    pub dimension_options: &'static [usize],
    pub repo: &'static str,
    pub model_file: &'static str,
    pub extra_files: &'static [&'static str],
    pub fastembed_model: &'static str,
}

const GEMMA_QUERY_PREFIX: &str = "task: search result | query: ";
const GEMMA_DOC_PREFIX: &str = "title: none | text: ";
const GEMMA_DIM_OPTIONS: &[usize] = &[768, 512, 256, 128];
const E5_DIM_OPTIONS: &[usize] = &[384];

static EMBEDDING_PRESETS: &[EmbeddingPreset] = &[
    EmbeddingPreset {
        id: "embeddinggemma-300m-q8",
        label: "EmbeddingGemma 300M (Q8)",
        backend: EmbeddingBackend::Fastembed,
        dimensions: 768,
        max_tokens: 2048,
        query_prefix: GEMMA_QUERY_PREFIX,
        document_prefix: GEMMA_DOC_PREFIX,
        download_size_bytes: 330_941_067,
        description: "Balanced for most devices.",
        language_note: "100+ languages",
        dimension_options: GEMMA_DIM_OPTIONS,
        repo: "onnx-community/embeddinggemma-300m-ONNX",
        model_file: "onnx/model_quantized.onnx",
        extra_files: &["onnx/model_quantized.onnx_data"],
        fastembed_model: "EmbeddingGemma300MQ",
    },
    EmbeddingPreset {
        id: "embeddinggemma-300m-q4",
        label: "EmbeddingGemma 300M (Q4)",
        backend: EmbeddingBackend::Fastembed,
        dimensions: 768,
        max_tokens: 2048,
        query_prefix: GEMMA_QUERY_PREFIX,
        document_prefix: GEMMA_DOC_PREFIX,
        download_size_bytes: 218_727_651,
        description: "For low-end devices.",
        language_note: "100+ languages",
        dimension_options: GEMMA_DIM_OPTIONS,
        repo: "onnx-community/embeddinggemma-300m-ONNX",
        model_file: "onnx/model_q4.onnx",
        extra_files: &["onnx/model_q4.onnx_data"],
        fastembed_model: "EmbeddingGemma300MQ4",
    },
    EmbeddingPreset {
        id: "embeddinggemma-300m-fp32",
        label: "EmbeddingGemma 300M (FP32)",
        backend: EmbeddingBackend::Fastembed,
        dimensions: 768,
        max_tokens: 2048,
        query_prefix: GEMMA_QUERY_PREFIX,
        document_prefix: GEMMA_DOC_PREFIX,
        download_size_bytes: 1_256_483_589,
        description: "For high-end devices.",
        language_note: "100+ languages",
        dimension_options: GEMMA_DIM_OPTIONS,
        repo: "onnx-community/embeddinggemma-300m-ONNX",
        model_file: "onnx/model.onnx",
        extra_files: &["onnx/model.onnx_data"],
        fastembed_model: "EmbeddingGemma300M",
    },
    EmbeddingPreset {
        id: "multilingual-e5-small",
        label: "Multilingual E5 Small",
        backend: EmbeddingBackend::Fastembed,
        dimensions: 384,
        max_tokens: 512,
        query_prefix: "query: ",
        document_prefix: "passage: ",
        download_size_bytes: 487_352_505,
        description: "Lightweight; for low-end devices.",
        language_note: "Multilingual",
        dimension_options: E5_DIM_OPTIONS,
        repo: "intfloat/multilingual-e5-small",
        model_file: "onnx/model.onnx",
        extra_files: &[],
        fastembed_model: "MultilingualE5Small",
    },
];

/// Returns the built-in local embedding model presets.
pub fn embedding_presets() -> &'static [EmbeddingPreset] {
    EMBEDDING_PRESETS
}

/// Resolves a preset id or legacy alias to a built-in preset.
pub fn find_embedding_preset(id: &str) -> Option<&'static EmbeddingPreset> {
    let trimmed = id.trim();
    let lower = trimmed.to_ascii_lowercase();
    if lower == "google/embeddinggemma-300m" {
        return EMBEDDING_PRESETS
            .iter()
            .find(|preset| preset.id == "embeddinggemma-300m-q8");
    }
    EMBEDDING_PRESETS
        .iter()
        .find(|preset| preset.id.eq_ignore_ascii_case(trimmed))
}

/// Resolved model preset defaults (dimensions, token cap, task prefixes).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedModelPreset {
    pub backend: EmbeddingBackend,
    pub model: String,
    pub dimensions: usize,
    pub max_tokens: usize,
    pub query_prefix: String,
    pub document_prefix: String,
}

/// Resolves preset defaults for known embedding models while honoring explicit user overrides.
pub fn resolve_model_preset(cfg: &EmbeddingConfig) -> ResolvedModelPreset {
    let model_trimmed = cfg.model_name();
    let preset = if cfg.backend == EmbeddingBackend::Fastembed {
        find_embedding_preset(model_trimmed)
    } else {
        None
    };
    let (default_dims, default_max_tokens, default_query_prefix, default_doc_prefix) = match preset
    {
        Some(preset) => (
            preset.dimensions,
            preset.max_tokens,
            preset.query_prefix,
            preset.document_prefix,
        ),
        None => (768, 2048, "", ""),
    };
    ResolvedModelPreset {
        backend: cfg.backend,
        model: preset
            .map(|preset| preset.id.to_string())
            .unwrap_or_else(|| model_trimmed.to_string()),
        dimensions: cfg.dimensions.unwrap_or(default_dims),
        max_tokens: cfg.max_tokens.unwrap_or(default_max_tokens),
        query_prefix: cfg
            .query_prefix
            .clone()
            .unwrap_or_else(|| default_query_prefix.to_string()),
        document_prefix: cfg
            .document_prefix
            .clone()
            .unwrap_or_else(|| default_doc_prefix.to_string()),
    }
}

/// Checks whether a flat local model directory exists under `cache_dir/<folder_name>`.
pub fn find_local_model_dir(cfg: &EmbeddingConfig) -> Option<PathBuf> {
    let model = cfg.model_name();
    if model.is_empty() {
        return None;
    }
    let cache_dir = cfg.resolved_cache_dir().ok()?;
    let direct = cache_dir.join(model);
    if direct.is_dir() {
        return Some(direct);
    }
    if let Some(last_segment) = model.rsplit('/').next() {
        let stripped = cache_dir.join(last_segment);
        if stripped.is_dir() {
            return Some(stripped);
        }
    }
    None
}

/// Metadata describing an active `Embedder` instance.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct EmbedderSpec {
    pub backend: EmbeddingBackend,
    pub model: String,
    pub dimensions: usize,
    pub max_tokens: usize,
}

impl EmbedderSpec {
    pub fn as_active_model_info(&self) -> ActiveModelInfo {
        ActiveModelInfo {
            backend: self.backend,
            model: self.model.clone(),
            dimensions: self.dimensions,
        }
    }
}

/// Model-agnostic embedding interface.
pub trait Embedder: Send + Sync {
    fn spec(&self) -> &EmbedderSpec;
    fn embed_documents(&self, texts: &[&str]) -> Result<Vec<Vec<f32>>>;
    fn embed_query(&self, query: &str) -> Result<Vec<f32>>;
}

/// A text chunk extracted from a Context Resource file.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TextChunk {
    pub chunk_index: usize,
    pub content: String,
    pub start_line: usize,
    pub end_line: usize,
    pub token_estimate: usize,
}

/// A chunk ready to be persisted along with its embedding vector.
#[derive(Debug, Clone)]
pub struct EmbeddedChunk {
    pub chunk: TextChunk,
    pub embedding: Vec<f32>,
}

/// Hybrid search hit returned by a `VectorStore`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SearchHit {
    pub resource_id: String,
    pub chunk_index: usize,
    pub content: String,
    pub start_line: usize,
    pub end_line: usize,
    pub score: f32,
}

/// Storage backend abstraction (SQLite + sqlite-vec + FTS5 in v1; future pgvector opt-in).
pub trait VectorStore: Send + Sync {
    fn get_meta(&self, key: &str) -> Result<Option<String>>;
    fn set_meta(&self, key: &str, value: &str) -> Result<()>;
    fn upsert_chunks(&self, resource_id: &str, chunks: &[EmbeddedChunk]) -> Result<()>;
    fn delete_resource(&self, resource_id: &str) -> Result<usize>;
    fn clear_vectors(&self) -> Result<()>;
    fn search_hybrid(
        &self,
        query_text: &str,
        query_embedding: Option<&[f32]>,
        limit: usize,
    ) -> Result<Vec<SearchHit>>;
}

/// One tracked Context Resource entry in `context_resources.json`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ResourceEntry {
    pub id: String,
    pub source_kind: ResourceSourceKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_id: Option<String>,
    pub path: PathBuf,
    pub display_name: String,
    pub mime_type: String,
    pub size_bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mtime_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub indexed_sha256: Option<String>,
    #[serde(default)]
    pub chunk_count: usize,
    #[serde(default)]
    pub status: ResourceVectorStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_indexed_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
    #[serde(default)]
    pub added_by: ResourceAddedBy,
    pub added_at: DateTime<Utc>,
}

/// Aggregate counts by resource vector status.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct ResourceStatusCounts {
    pub total: usize,
    pub synced: usize,
    pub unindexed: usize,
    pub stale: usize,
    pub missing: usize,
    pub indexing: usize,
    pub error: usize,
}

/// One run entry in the user-facing Vector Log.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct VectorLogRun {
    pub started_at: DateTime<Utc>,
    pub finished_at: DateTime<Utc>,
    pub action: VectorLogAction,
    pub status: String,
    #[serde(default)]
    pub files_processed: usize,
    #[serde(default)]
    pub files_removed: usize,
    #[serde(default)]
    pub files_failed: usize,
    #[serde(default)]
    pub chunks_written: usize,
    #[serde(default)]
    pub chunks_removed: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Persisted per-workspace Context Resources registry & Vector Log (`context_resources.json`).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct ContextResourcesRegistry {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_sync_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_sync_duration_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_model: Option<ActiveModelInfo>,
    #[serde(default)]
    pub entries: Vec<ResourceEntry>,
    #[serde(default)]
    pub recent_runs: Vec<VectorLogRun>,
}

impl ContextResourcesRegistry {
    /// Returns `<ws.artifacts_dir>/.workspace/context_resources.json`.
    pub fn path_for(ws: &WorkspaceConfig) -> PathBuf {
        ws.artifacts_dir
            .join(".workspace")
            .join("context_resources.json")
    }

    /// Returns `<ws.artifacts_dir>/.workspace/resources`.
    pub fn resources_dir(ws: &WorkspaceConfig) -> PathBuf {
        ws.artifacts_dir.join(".workspace").join("resources")
    }

    /// Returns `<ws.artifacts_dir>/.workspace/context_index.sqlite`.
    pub fn index_db_path(ws: &WorkspaceConfig) -> PathBuf {
        ws.artifacts_dir
            .join(".workspace")
            .join("context_index.sqlite")
    }

    /// Loads `context_resources.json`, returning an empty default if it does not exist yet.
    pub fn load(ws: &WorkspaceConfig) -> Result<Self> {
        let path = Self::path_for(ws);
        if !path.exists() {
            return Ok(Self::default());
        }
        let raw = fs::read_to_string(&path).map_err(|source| EngineerError::Io {
            path: path.clone(),
            source,
        })?;
        if raw.trim().is_empty() {
            return Ok(Self::default());
        }
        serde_json::from_str(&raw).map_err(|err| EngineerError::CommandFailed {
            cmd: "context_resources.load".to_string(),
            reason: format!("invalid JSON in {}: {err}", path.display()),
        })
    }

    /// Atomically saves `context_resources.json`.
    pub fn save(&self, ws: &WorkspaceConfig) -> Result<()> {
        let path = Self::path_for(ws);
        let parent = path.parent().ok_or_else(|| EngineerError::CommandFailed {
            cmd: "context_resources.save".to_string(),
            reason: "missing parent directory".to_string(),
        })?;
        fs::create_dir_all(parent).map_err(|source| EngineerError::Io {
            path: parent.to_path_buf(),
            source,
        })?;
        let json =
            serde_json::to_string_pretty(self).map_err(|err| EngineerError::CommandFailed {
                cmd: "context_resources.save".to_string(),
                reason: err.to_string(),
            })?;
        let mut tmp =
            tempfile::NamedTempFile::new_in(parent).map_err(|source| EngineerError::Io {
                path: parent.to_path_buf(),
                source,
            })?;
        tmp.write_all(json.as_bytes())
            .map_err(|source| EngineerError::Io {
                path: path.clone(),
                source,
            })?;
        tmp.persist(&path).map_err(|err| EngineerError::Io {
            path,
            source: err.error,
        })?;
        Ok(())
    }

    /// Computes aggregate status counts across all entries.
    pub fn counts(&self) -> ResourceStatusCounts {
        let mut c = ResourceStatusCounts {
            total: self.entries.len(),
            ..Default::default()
        };
        for entry in &self.entries {
            match entry.status {
                ResourceVectorStatus::Synced => c.synced += 1,
                ResourceVectorStatus::Unindexed => c.unindexed += 1,
                ResourceVectorStatus::Stale => c.stale += 1,
                ResourceVectorStatus::Missing => c.missing += 1,
                ResourceVectorStatus::Indexing => c.indexing += 1,
                ResourceVectorStatus::Error => c.error += 1,
            }
        }
        c
    }

    /// Appends a Vector Log run, keeping the newest `MAX_RECENT_RUNS` entries.
    pub fn record_run(&mut self, run: VectorLogRun) {
        self.recent_runs.insert(0, run);
        if self.recent_runs.len() > MAX_RECENT_RUNS {
            self.recent_runs.truncate(MAX_RECENT_RUNS);
        }
    }

    /// Resets any entries left stuck in `Indexing` (e.g. after a server crash).
    pub fn recover_stuck_indexing(&mut self) -> usize {
        let mut recovered = 0;
        for entry in &mut self.entries {
            if entry.status == ResourceVectorStatus::Indexing {
                entry.status = if entry.indexed_sha256.is_some() {
                    ResourceVectorStatus::Stale
                } else {
                    ResourceVectorStatus::Unindexed
                };
                recovered += 1;
            }
        }
        recovered
    }

    /// Finds an existing entry matching `(source_kind, target_id, path)`.
    pub fn find_by_ref(
        &self,
        source_kind: ResourceSourceKind,
        target_id: Option<&str>,
        path: &Path,
    ) -> Option<&ResourceEntry> {
        self.entries.iter().find(|e| {
            e.source_kind == source_kind && e.target_id.as_deref() == target_id && e.path == path
        })
    }

    /// Links or returns an existing entry idempotently on `(source_kind, target_id, path)`.
    pub fn link_or_get(
        &mut self,
        ws: &WorkspaceConfig,
        source_kind: ResourceSourceKind,
        target_id: Option<String>,
        relative_path: PathBuf,
        added_by: ResourceAddedBy,
    ) -> Result<(ResourceEntry, bool)> {
        if let Some(existing) = self.find_by_ref(source_kind, target_id.as_deref(), &relative_path)
        {
            return Ok((existing.clone(), false));
        }

        let abs = resolve_resource_abs_path(ws, source_kind, target_id.as_deref(), &relative_path)?;
        let meta = fs::metadata(&abs).map_err(|source| EngineerError::Io {
            path: abs.clone(),
            source,
        })?;
        let sha256 = compute_file_sha256(&abs)?;
        let mtime_ms = metadata_mtime_ms(&meta);
        let display_name = relative_path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| relative_path.to_string_lossy().into_owned());
        let mime_type = guess_mime_type(&display_name);
        let id = make_resource_id(source_kind, target_id.as_deref(), &relative_path);

        let entry = ResourceEntry {
            id,
            source_kind,
            target_id,
            path: relative_path,
            display_name,
            mime_type,
            size_bytes: meta.len(),
            mtime_ms,
            sha256: Some(sha256),
            indexed_sha256: None,
            chunk_count: 0,
            status: ResourceVectorStatus::Unindexed,
            last_indexed_at: None,
            last_error: None,
            added_by,
            added_at: Utc::now(),
        };
        self.entries.push(entry.clone());
        Ok((entry, true))
    }

    /// Reconciles the registry against `.workspace/resources/` and all linked source files.
    ///
    /// Returns the IDs of entries that became `Missing` (so callers can immediately purge their vectors).
    pub fn reconcile(&mut self, ws: &WorkspaceConfig) -> Result<Vec<String>> {
        let mut newly_missing = Vec::new();
        let mut tracked_uploaded = std::collections::BTreeSet::new();

        for entry in &mut self.entries {
            if entry.source_kind == ResourceSourceKind::Uploaded {
                tracked_uploaded.insert(entry.path.clone());
            }

            let abs_res = resolve_resource_abs_path(
                ws,
                entry.source_kind,
                entry.target_id.as_deref(),
                &entry.path,
            );
            let abs = match abs_res {
                Ok(p) if p.is_file() => p,
                _ => {
                    if entry.status != ResourceVectorStatus::Missing {
                        newly_missing.push(entry.id.clone());
                    }
                    entry.status = ResourceVectorStatus::Missing;
                    entry.chunk_count = 0;
                    entry.indexed_sha256 = None;
                    continue;
                }
            };

            let meta = match fs::metadata(&abs) {
                Ok(m) => m,
                Err(_) => {
                    if entry.status != ResourceVectorStatus::Missing {
                        newly_missing.push(entry.id.clone());
                    }
                    entry.status = ResourceVectorStatus::Missing;
                    entry.chunk_count = 0;
                    entry.indexed_sha256 = None;
                    continue;
                }
            };

            let mtime_ms = metadata_mtime_ms(&meta);
            let size_bytes = meta.len();

            if entry.status == ResourceVectorStatus::Missing {
                entry.status = ResourceVectorStatus::Unindexed;
                entry.last_error = None;
            }

            // Fast-path: skip SHA-256 re-hash when (mtime_ms, size_bytes) match and hash already known.
            if entry.sha256.is_some()
                && entry.mtime_ms == mtime_ms
                && entry.size_bytes == size_bytes
            {
                continue;
            }

            entry.mtime_ms = mtime_ms;
            entry.size_bytes = size_bytes;
            if let Ok(hash) = compute_file_sha256(&abs) {
                entry.sha256 = Some(hash.clone());
                match &entry.indexed_sha256 {
                    Some(indexed) if indexed == &hash => {
                        if entry.status == ResourceVectorStatus::Stale {
                            entry.status = ResourceVectorStatus::Synced;
                        }
                    }
                    Some(_) => {
                        entry.status = ResourceVectorStatus::Stale;
                    }
                    None => {
                        if entry.status != ResourceVectorStatus::Indexing {
                            entry.status = ResourceVectorStatus::Unindexed;
                        }
                    }
                }
            }
        }

        // Discover manually added files inside `.workspace/resources/`.
        let res_dir = Self::resources_dir(ws);
        if res_dir.is_dir() {
            let mut discovered = Vec::new();
            collect_files_recursive(&res_dir, &res_dir, &mut discovered);
            for rel in discovered {
                if tracked_uploaded.contains(&rel) {
                    continue;
                }
                let abs = res_dir.join(&rel);
                if let Ok(meta) = fs::metadata(&abs) {
                    let display_name = rel
                        .file_name()
                        .map(|n| n.to_string_lossy().into_owned())
                        .unwrap_or_else(|| rel.to_string_lossy().into_owned());
                    let sha256 = compute_file_sha256(&abs).ok();
                    self.entries.push(ResourceEntry {
                        id: make_resource_id(ResourceSourceKind::Uploaded, None, &rel),
                        source_kind: ResourceSourceKind::Uploaded,
                        target_id: None,
                        path: rel,
                        display_name: display_name.clone(),
                        mime_type: guess_mime_type(&display_name),
                        size_bytes: meta.len(),
                        mtime_ms: metadata_mtime_ms(&meta),
                        sha256,
                        indexed_sha256: None,
                        chunk_count: 0,
                        status: ResourceVectorStatus::Unindexed,
                        last_indexed_at: None,
                        last_error: None,
                        added_by: ResourceAddedBy::FileManager,
                        added_at: Utc::now(),
                    });
                }
            }
        }

        Ok(newly_missing)
    }

    /// Removes all entries in `Missing` status and returns the count removed.
    pub fn prune_missing(&mut self) -> usize {
        let before = self.entries.len();
        self.entries
            .retain(|e| e.status != ResourceVectorStatus::Missing);
        before - self.entries.len()
    }
}

/// Resolves and canonicalizes a resource path while enforcing workspace containment.
pub fn resolve_resource_abs_path(
    ws: &WorkspaceConfig,
    source_kind: ResourceSourceKind,
    target_id: Option<&str>,
    rel_path: &Path,
) -> Result<PathBuf> {
    if rel_path.is_absolute()
        || rel_path
            .components()
            .any(|c| matches!(c, Component::ParentDir))
    {
        return Err(EngineerError::CommandFailed {
            cmd: "context_resources.path".to_string(),
            reason: format!("invalid relative path: {}", rel_path.display()),
        });
    }

    let root = match source_kind {
        ResourceSourceKind::Uploaded => ContextResourcesRegistry::resources_dir(ws),
        ResourceSourceKind::WorkspaceFile | ResourceSourceKind::Attachment => {
            ws.artifacts_dir.clone()
        }
        ResourceSourceKind::DirectoryFile => {
            let tid = target_id.ok_or_else(|| EngineerError::CommandFailed {
                cmd: "context_resources.path".to_string(),
                reason: "target_id is required for directory_file resources".to_string(),
            })?;
            let target = ws
                .targets
                .iter()
                .find(|t| t.name == tid)
                .ok_or_else(|| EngineerError::TargetNotFound(tid.to_string()))?;
            target.path.clone()
        }
    };

    let joined = root.join(rel_path);
    if !joined.exists() {
        return Err(EngineerError::Io {
            path: joined,
            source: std::io::Error::from(std::io::ErrorKind::NotFound),
        });
    }

    let canon_root =
        fs::canonicalize(&root).map_err(|source| EngineerError::Io { path: root, source })?;
    let canon_path = fs::canonicalize(&joined).map_err(|source| EngineerError::Io {
        path: joined,
        source,
    })?;
    if !canon_path.starts_with(&canon_root) {
        return Err(EngineerError::CommandFailed {
            cmd: "context_resources.path".to_string(),
            reason: format!("path escapes allowed root: {}", rel_path.display()),
        });
    }
    Ok(canon_path)
}

/// Validates and canonicalizes a relative path inside a target repository root.
pub fn resolve_target_repo_path(
    ws: &WorkspaceConfig,
    target_id: &str,
    rel_path: &Path,
) -> Result<(PathBuf, PathBuf)> {
    if rel_path.is_absolute()
        || rel_path
            .components()
            .any(|c| matches!(c, Component::ParentDir))
    {
        return Err(EngineerError::CommandFailed {
            cmd: "directory.path".to_string(),
            reason: format!("invalid relative path: {}", rel_path.display()),
        });
    }
    let target = ws
        .targets
        .iter()
        .find(|t| t.name == target_id)
        .ok_or_else(|| EngineerError::TargetNotFound(target_id.to_string()))?;
    let canon_root = fs::canonicalize(&target.path).map_err(|source| EngineerError::Io {
        path: target.path.clone(),
        source,
    })?;
    let joined = canon_root.join(rel_path);
    let canon_path = fs::canonicalize(&joined).map_err(|source| EngineerError::Io {
        path: joined,
        source,
    })?;
    if !canon_path.starts_with(&canon_root) {
        return Err(EngineerError::CommandFailed {
            cmd: "directory.path".to_string(),
            reason: format!("path escapes target root: {}", rel_path.display()),
        });
    }
    Ok((canon_root, canon_path))
}

/// Computes a stable short ID from `(source_kind, target_id, path)`.
pub fn make_resource_id(
    source_kind: ResourceSourceKind,
    target_id: Option<&str>,
    path: &Path,
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(format!("{source_kind:?}").as_bytes());
    hasher.update(b":");
    hasher.update(target_id.unwrap_or("").as_bytes());
    hasher.update(b":");
    hasher.update(path.to_string_lossy().as_bytes());
    let digest = hasher.finalize();
    format!("res-{}", hex_prefix(&digest, 8))
}

/// Computes hex-encoded SHA-256 of a file.
pub fn compute_file_sha256(path: &Path) -> Result<String> {
    let bytes = fs::read(path).map_err(|source| EngineerError::Io {
        path: path.to_path_buf(),
        source,
    })?;
    let digest = Sha256::digest(&bytes);
    Ok(hex_prefix(&digest, digest.len()))
}

fn hex_prefix(bytes: &[u8], count: usize) -> String {
    bytes
        .iter()
        .take(count)
        .map(|b| format!("{b:02x}"))
        .collect::<String>()
}

fn metadata_mtime_ms(meta: &fs::Metadata) -> Option<i64> {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
}

fn collect_files_recursive(base: &Path, current: &Path, out: &mut Vec<PathBuf>) {
    let Ok(read_dir) = fs::read_dir(current) else {
        return;
    };
    for entry in read_dir.flatten() {
        let path = entry.path();
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if EXCLUDED_DIR_NAMES.contains(&name_str.as_ref()) || name_str.starts_with('.') {
            continue;
        }
        if path.is_dir() {
            collect_files_recursive(base, &path, out);
        } else if path.is_file() {
            if let Ok(rel) = path.strip_prefix(base) {
                out.push(rel.to_path_buf());
            }
        }
    }
}

/// Lightweight MIME type guess for common text/doc/code files.
pub fn guess_mime_type(filename: &str) -> String {
    let lower = filename.to_ascii_lowercase();
    if lower.ends_with(".md") || lower.ends_with(".markdown") {
        "text/markdown".to_string()
    } else if lower.ends_with(".json") {
        "application/json".to_string()
    } else if lower.ends_with(".yaml") || lower.ends_with(".yml") {
        "application/yaml".to_string()
    } else if lower.ends_with(".toml") {
        "application/toml".to_string()
    } else if lower.ends_with(".txt")
        || lower.ends_with(".log")
        || lower.ends_with(".rs")
        || lower.ends_with(".ts")
        || lower.ends_with(".tsx")
        || lower.ends_with(".js")
        || lower.ends_with(".jsx")
        || lower.ends_with(".py")
        || lower.ends_with(".go")
        || lower.ends_with(".sql")
        || lower.ends_with(".sh")
        || lower.ends_with(".css")
        || lower.ends_with(".html")
    {
        "text/plain".to_string()
    } else {
        "application/octet-stream".to_string()
    }
}

/// Returns true if a file is supported for UTF-8 text chunking in v1.
pub fn is_supported_text_file(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    let lower = name.to_ascii_lowercase();
    const EXTS: &[&str] = &[
        ".md",
        ".markdown",
        ".txt",
        ".json",
        ".yaml",
        ".yml",
        ".toml",
        ".rs",
        ".ts",
        ".tsx",
        ".js",
        ".jsx",
        ".mjs",
        ".cjs",
        ".py",
        ".go",
        ".java",
        ".kt",
        ".swift",
        ".c",
        ".cpp",
        ".h",
        ".hpp",
        ".sql",
        ".sh",
        ".zsh",
        ".css",
        ".scss",
        ".html",
        ".xml",
        ".csv",
        ".env",
        ".ini",
        ".cfg",
        ".conf",
    ];
    EXTS.iter().any(|ext| lower.ends_with(ext))
        || matches!(
            lower.as_str(),
            "readme" | "license" | "dockerfile" | "makefile" | "changelog"
        )
}

/// Rough token count estimate (~4 chars per token).
pub fn estimate_tokens(text: &str) -> usize {
    text.chars().count().div_ceil(4)
}

/// Splits UTF-8 text into line-aware chunks (~`max_tokens` with ~`overlap_tokens` overlap).
pub fn chunk_text(text: &str, max_tokens: usize, overlap_tokens: usize) -> Vec<TextChunk> {
    let lines: Vec<&str> = text.lines().collect();
    if lines.is_empty() {
        return Vec::new();
    }

    let max_tokens = max_tokens.max(64);
    let overlap_tokens = overlap_tokens.min(max_tokens / 2);

    let mut chunks = Vec::new();
    let mut start = 0usize;

    while start < lines.len() {
        let mut end = start;
        let mut tokens = 0usize;

        while end < lines.len() {
            let line_tokens = estimate_tokens(lines[end]).max(1);
            if end > start && tokens + line_tokens > max_tokens {
                break;
            }
            tokens += line_tokens;
            end += 1;
        }

        let content = lines[start..end].join("\n");
        if !content.trim().is_empty() {
            chunks.push(TextChunk {
                chunk_index: chunks.len(),
                token_estimate: estimate_tokens(&content),
                content,
                start_line: start + 1,
                end_line: end,
            });
        }

        if end >= lines.len() {
            break;
        }

        // Step backward to create line overlap.
        let mut back = end;
        let mut overlap = 0usize;
        while back > start + 1 && overlap < overlap_tokens {
            back -= 1;
            overlap += estimate_tokens(lines[back]).max(1);
        }
        start = if back == start { end } else { back };
    }

    chunks
}

/// Truncates a vector to `target_dim` (if requested) and L2-normalizes it.
pub fn truncate_and_normalize(vec: &[f32], target_dim: Option<usize>) -> Vec<f32> {
    let len = target_dim.map(|d| d.min(vec.len())).unwrap_or(vec.len());
    let mut out = vec[..len].to_vec();
    let norm = out.iter().map(|v| v * v).sum::<f32>().sqrt();
    if norm > 0.0 {
        for v in &mut out {
            *v /= norm;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn test_ws(tmp: &TempDir) -> WorkspaceConfig {
        let artifacts = tmp.path().join("artifacts");
        fs::create_dir_all(artifacts.join(".workspace").join("resources")).unwrap();
        let repo = tmp.path().join("repo-a");
        fs::create_dir_all(&repo).unwrap();
        let yaml = format!(
            "id: demo\nartifacts_dir: {}\ntargets:\n  - name: repo-a\n    path: {}\n    base_branch: main\n",
            artifacts.display(),
            repo.display(),
        );
        fs::write(artifacts.join("workspace.yaml"), yaml).unwrap();
        WorkspaceConfig::load_from_dir(&artifacts).unwrap()
    }

    #[test]
    fn preset_resolution_applies_embeddinggemma_and_e5_defaults() {
        let unset = resolve_model_preset(&EmbeddingConfig::default());
        assert_eq!(unset.backend, EmbeddingBackend::Fastembed);
        assert_eq!(unset.model, "");
        assert_eq!(unset.dimensions, 768);
        assert_eq!(unset.max_tokens, 2048);
        assert_eq!(unset.query_prefix, "");
        assert_eq!(unset.document_prefix, "");

        let gemma = resolve_model_preset(&EmbeddingConfig {
            model: Some("embeddinggemma-300m-q8".to_string()),
            ..Default::default()
        });
        assert_eq!(gemma.backend, EmbeddingBackend::Fastembed);
        assert_eq!(gemma.dimensions, 768);
        assert_eq!(gemma.max_tokens, 2048);
        assert_eq!(gemma.query_prefix, "task: search result | query: ");
        assert_eq!(gemma.document_prefix, "title: none | text: ");

        let alias = resolve_model_preset(&EmbeddingConfig {
            model: Some("google/embeddinggemma-300m".to_string()),
            dimensions: Some(512),
            ..Default::default()
        });
        assert_eq!(alias.dimensions, 512);
        assert_eq!(alias.max_tokens, 2048);

        let e5 = resolve_model_preset(&EmbeddingConfig {
            model: Some("multilingual-e5-small".to_string()),
            ..Default::default()
        });
        assert_eq!(e5.dimensions, 384);
        assert_eq!(e5.max_tokens, 512);
        assert_eq!(e5.query_prefix, "query: ");
        assert_eq!(e5.document_prefix, "passage: ");

        let openai = resolve_model_preset(&EmbeddingConfig {
            backend: EmbeddingBackend::OpenAiCompat,
            model: Some("text-embedding-3-small".to_string()),
            base_url: Some("http://localhost:11434/v1".to_string()),
            dimensions: Some(1024),
            ..Default::default()
        });
        assert_eq!(openai.backend, EmbeddingBackend::OpenAiCompat);
        assert_eq!(openai.dimensions, 1024);
        assert_eq!(openai.max_tokens, 2048);
        assert_eq!(openai.query_prefix, "");
    }

    #[test]
    fn link_is_idempotent_and_reconcile_detects_manual_drop_stale_and_missing() {
        let tmp = TempDir::new().unwrap();
        let ws = test_ws(&tmp);
        let doc = ws.targets[0].path.join("README.md");
        fs::write(&doc, "# Hello\nInitial content").unwrap();

        let mut reg = ContextResourcesRegistry::default();
        let (entry1, created1) = reg
            .link_or_get(
                &ws,
                ResourceSourceKind::DirectoryFile,
                Some("repo-a".to_string()),
                PathBuf::from("README.md"),
                ResourceAddedBy::UserUi,
            )
            .unwrap();
        let (entry2, created2) = reg
            .link_or_get(
                &ws,
                ResourceSourceKind::DirectoryFile,
                Some("repo-a".to_string()),
                PathBuf::from("README.md"),
                ResourceAddedBy::Mcp,
            )
            .unwrap();
        assert!(created1);
        assert!(!created2);
        assert_eq!(entry1.id, entry2.id);

        // Simulate synced state, then modify the file.
        reg.entries[0].indexed_sha256 = reg.entries[0].sha256.clone();
        reg.entries[0].status = ResourceVectorStatus::Synced;
        reg.entries[0].chunk_count = 3;
        reg.entries[0].mtime_ms = Some(0); // force hash check
        fs::write(&doc, "# Hello\nUpdated content!").unwrap();

        let newly_missing = reg.reconcile(&ws).unwrap();
        assert!(newly_missing.is_empty());
        assert_eq!(reg.entries[0].status, ResourceVectorStatus::Stale);

        // Drop a standalone file manually into `.workspace/resources/`.
        let dropped = ContextResourcesRegistry::resources_dir(&ws).join("notes.md");
        fs::write(&dropped, "Dropped note").unwrap();
        reg.reconcile(&ws).unwrap();
        assert_eq!(reg.entries.len(), 2);
        assert!(reg.entries.iter().any(|e| e.display_name == "notes.md"
            && e.status == ResourceVectorStatus::Unindexed
            && e.added_by == ResourceAddedBy::FileManager));

        // Delete the linked file externally -> Missing + chunk_count zeroed.
        fs::remove_file(&doc).unwrap();
        let missing = reg.reconcile(&ws).unwrap();
        assert_eq!(missing, vec![entry1.id.clone()]);
        assert_eq!(reg.entries[0].status, ResourceVectorStatus::Missing);
        assert_eq!(reg.entries[0].chunk_count, 0);
        assert_eq!(reg.entries[0].indexed_sha256, None);

        assert_eq!(reg.prune_missing(), 1);
        assert_eq!(reg.entries.len(), 1);
    }

    #[test]
    fn path_traversal_is_rejected() {
        let tmp = TempDir::new().unwrap();
        let ws = test_ws(&tmp);
        let res = resolve_target_repo_path(&ws, "repo-a", Path::new("../outside.txt"));
        assert!(res.is_err());
    }

    #[test]
    fn chunking_and_normalize_work() {
        let text = (1..=60)
            .map(|i| format!("Line {i}: some documentation content for testing chunking."))
            .collect::<Vec<_>>()
            .join("\n");
        let chunks = chunk_text(&text, 120, 20);
        assert!(chunks.len() >= 2);
        assert_eq!(chunks[0].start_line, 1);

        let v = truncate_and_normalize(&[3.0, 4.0, 100.0], Some(2));
        assert_eq!(v.len(), 2);
        assert!((v[0] - 0.6).abs() < 1e-5);
        assert!((v[1] - 0.8).abs() < 1e-5);
    }
}
