use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::time::Instant;

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::config::{EmbeddingBackend, EmbeddingConfig, WorkspaceConfig};
use crate::error::{EngineerError, Result};
use crate::rag::{
    chunk_text, compute_file_sha256, is_supported_text_file, resolve_model_preset,
    resolve_resource_abs_path, truncate_and_normalize, ActiveModelInfo, ContextResourcesRegistry,
    EmbeddedChunk, Embedder, ResourceVectorStatus, SearchHit, VectorLogAction, VectorLogRun,
    VectorStore,
};

const SCHEMA_VERSION: &str = "1";

/// SQLite-backed `VectorStore` using WAL mode, FTS5 BM25 search, and L2-normalized vector BLOBs.
pub struct SqliteVectorStore {
    conn: std::sync::Mutex<Connection>,
}

impl SqliteVectorStore {
    /// Opens (or creates) `context_index.sqlite` with WAL mode and initializes schema.
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|source| EngineerError::Io {
                path: parent.to_path_buf(),
                source,
            })?;
        }
        let conn = Connection::open(path).map_err(sqlite_err("open"))?;
        conn.pragma_update(None, "journal_mode", "WAL")
            .map_err(sqlite_err("pragma_wal"))?;
        conn.pragma_update(None, "busy_timeout", 5000)
            .map_err(sqlite_err("pragma_busy_timeout"))?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(sqlite_err("pragma_fk"))?;

        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS index_meta (
                key   TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS chunks (
                id             INTEGER PRIMARY KEY AUTOINCREMENT,
                resource_id    TEXT NOT NULL,
                chunk_index    INTEGER NOT NULL,
                content        TEXT NOT NULL,
                start_line     INTEGER NOT NULL,
                end_line       INTEGER NOT NULL,
                token_estimate INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_chunks_resource_id ON chunks(resource_id);

            CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
                content,
                content='chunks',
                content_rowid='id'
            );

            CREATE TABLE IF NOT EXISTS chunks_vec (
                chunk_id  INTEGER PRIMARY KEY,
                embedding BLOB NOT NULL,
                FOREIGN KEY(chunk_id) REFERENCES chunks(id) ON DELETE CASCADE
            );
            "#,
        )
        .map_err(sqlite_err("init_schema"))?;

        let store = Self {
            conn: std::sync::Mutex::new(conn),
        };
        store.set_meta("schema_version", SCHEMA_VERSION)?;
        Ok(store)
    }

    /// Reads the stored model fingerprint (`backend`, `model`, `dimensions`) if all keys exist.
    pub fn stored_model(&self) -> Result<Option<ActiveModelInfo>> {
        let backend_s = self.get_meta("backend")?;
        let model = self.get_meta("model")?;
        let dims_s = self.get_meta("dimensions")?;
        match (backend_s, model, dims_s) {
            (Some(b), Some(m), Some(d)) => {
                let backend = match b.as_str() {
                    "qwen3" => EmbeddingBackend::Qwen3,
                    "openai_compat" => EmbeddingBackend::OpenAiCompat,
                    _ => EmbeddingBackend::Fastembed,
                };
                let dimensions = d.parse::<usize>().unwrap_or(0);
                Ok(Some(ActiveModelInfo {
                    backend,
                    model: m,
                    dimensions,
                }))
            }
            _ => Ok(None),
        }
    }

    /// Persists the active model fingerprint into `index_meta`.
    pub fn set_stored_model(&self, info: &ActiveModelInfo) -> Result<()> {
        let backend_s = match info.backend {
            EmbeddingBackend::Fastembed => "fastembed",
            EmbeddingBackend::Qwen3 => "qwen3",
            EmbeddingBackend::OpenAiCompat => "openai_compat",
        };
        self.set_meta("backend", backend_s)?;
        self.set_meta("model", &info.model)?;
        self.set_meta("dimensions", &info.dimensions.to_string())?;
        Ok(())
    }
}

impl VectorStore for SqliteVectorStore {
    fn get_meta(&self, key: &str) -> Result<Option<String>> {
        let conn = self.conn.lock().map_err(lock_err)?;
        conn.query_row(
            "SELECT value FROM index_meta WHERE key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()
        .map_err(sqlite_err("get_meta"))
    }

    fn set_meta(&self, key: &str, value: &str) -> Result<()> {
        let conn = self.conn.lock().map_err(lock_err)?;
        conn.execute(
            "INSERT INTO index_meta(key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )
        .map_err(sqlite_err("set_meta"))?;
        Ok(())
    }

    fn upsert_chunks(&self, resource_id: &str, chunks: &[EmbeddedChunk]) -> Result<()> {
        let mut conn = self.conn.lock().map_err(lock_err)?;
        let tx = conn.transaction().map_err(sqlite_err("tx_begin"))?;

        delete_resource_in_tx(&tx, resource_id)?;

        for item in chunks {
            let c = &item.chunk;
            tx.execute(
                "INSERT INTO chunks(resource_id, chunk_index, content, start_line, end_line, token_estimate)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    resource_id,
                    c.chunk_index as i64,
                    c.content,
                    c.start_line as i64,
                    c.end_line as i64,
                    c.token_estimate as i64
                ],
            )
            .map_err(sqlite_err("insert_chunk"))?;
            let chunk_id = tx.last_insert_rowid();

            tx.execute(
                "INSERT INTO chunks_fts(rowid, content) VALUES (?1, ?2)",
                params![chunk_id, c.content],
            )
            .map_err(sqlite_err("insert_fts"))?;

            if !item.embedding.is_empty() {
                let blob = f32_slice_to_le_bytes(&item.embedding);
                tx.execute(
                    "INSERT INTO chunks_vec(chunk_id, embedding) VALUES (?1, ?2)",
                    params![chunk_id, blob],
                )
                .map_err(sqlite_err("insert_vec"))?;
            }
        }

        tx.commit().map_err(sqlite_err("tx_commit"))?;
        Ok(())
    }

    fn delete_resource(&self, resource_id: &str) -> Result<usize> {
        let mut conn = self.conn.lock().map_err(lock_err)?;
        let tx = conn.transaction().map_err(sqlite_err("tx_begin"))?;
        let deleted = delete_resource_in_tx(&tx, resource_id)?;
        tx.commit().map_err(sqlite_err("tx_commit"))?;
        Ok(deleted)
    }

    fn clear_vectors(&self) -> Result<()> {
        let conn = self.conn.lock().map_err(lock_err)?;
        conn.execute("DELETE FROM chunks_vec", [])
            .map_err(sqlite_err("clear_vectors"))?;
        Ok(())
    }

    fn search_hybrid(
        &self,
        query_text: &str,
        query_embedding: Option<&[f32]>,
        limit: usize,
    ) -> Result<Vec<SearchHit>> {
        let limit = limit.clamp(1, 50);
        let candidate_k = (limit * 4).max(20);
        let conn = self.conn.lock().map_err(lock_err)?;

        // 1. FTS5 BM25 lexical candidates
        let mut fts_ranks: Vec<i64> = Vec::new();
        let fts_query = sanitize_fts_query(query_text);
        if !fts_query.is_empty() {
            let mut stmt = conn
                .prepare(
                    "SELECT rowid FROM chunks_fts WHERE chunks_fts MATCH ?1 ORDER BY bm25(chunks_fts) LIMIT ?2",
                )
                .map_err(sqlite_err("prepare_fts"))?;
            let rows = stmt
                .query_map(params![fts_query, candidate_k as i64], |r| {
                    r.get::<_, i64>(0)
                })
                .map_err(sqlite_err("query_fts"))?;
            for row in rows.flatten() {
                fts_ranks.push(row);
            }
        }

        // 2. Vector cosine similarity candidates (dot product over L2-normalized vectors)
        let mut vec_ranks: Vec<i64> = Vec::new();
        if let Some(q_emb) = query_embedding {
            if !q_emb.is_empty() {
                let mut stmt = conn
                    .prepare("SELECT chunk_id, embedding FROM chunks_vec")
                    .map_err(sqlite_err("prepare_vec"))?;
                let rows = stmt
                    .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Vec<u8>>(1)?)))
                    .map_err(sqlite_err("query_vec"))?;

                let mut scored: Vec<(i64, f32)> = Vec::new();
                for row in rows.flatten() {
                    let (chunk_id, blob) = row;
                    let sim = dot_product_le_blob(q_emb, &blob);
                    if sim > 0.0 {
                        scored.push((chunk_id, sim));
                    }
                }
                scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
                scored.truncate(candidate_k);
                vec_ranks = scored.into_iter().map(|(id, _)| id).collect();
            }
        }

        // 3. Reciprocal Rank Fusion (RRF, k = 60)
        const RRF_K: f32 = 60.0;
        let mut scores: HashMap<i64, f32> = HashMap::new();
        for (rank, chunk_id) in fts_ranks.iter().enumerate() {
            *scores.entry(*chunk_id).or_insert(0.0) += 1.0 / (RRF_K + rank as f32 + 1.0);
        }
        for (rank, chunk_id) in vec_ranks.iter().enumerate() {
            *scores.entry(*chunk_id).or_insert(0.0) += 1.0 / (RRF_K + rank as f32 + 1.0);
        }

        let mut ranked: Vec<(i64, f32)> = scores.into_iter().collect();
        ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        ranked.truncate(limit);

        let mut hits = Vec::with_capacity(ranked.len());
        let mut stmt = conn
            .prepare(
                "SELECT resource_id, chunk_index, content, start_line, end_line FROM chunks WHERE id = ?1",
            )
            .map_err(sqlite_err("prepare_chunk_fetch"))?;

        for (chunk_id, score) in ranked {
            let hit = stmt
                .query_row(params![chunk_id], |r| {
                    Ok(SearchHit {
                        resource_id: r.get(0)?,
                        chunk_index: r.get::<_, i64>(1)? as usize,
                        content: r.get(2)?,
                        start_line: r.get::<_, i64>(3)? as usize,
                        end_line: r.get::<_, i64>(4)? as usize,
                        score,
                    })
                })
                .optional()
                .map_err(sqlite_err("fetch_chunk"))?;
            if let Some(h) = hit {
                hits.push(h);
            }
        }

        Ok(hits)
    }
}

fn delete_resource_in_tx(tx: &rusqlite::Transaction<'_>, resource_id: &str) -> Result<usize> {
    let ids: Vec<i64> = {
        let mut stmt = tx
            .prepare("SELECT id, content FROM chunks WHERE resource_id = ?1")
            .map_err(sqlite_err("prepare_old_chunks"))?;
        let rows = stmt
            .query_map(params![resource_id], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
            })
            .map_err(sqlite_err("query_old_chunks"))?;
        let mut out = Vec::new();
        for row in rows.flatten() {
            let (id, content) = row;
            tx.execute(
                "INSERT INTO chunks_fts(chunks_fts, rowid, content) VALUES('delete', ?1, ?2)",
                params![id, content],
            )
            .map_err(sqlite_err("delete_fts"))?;
            out.push(id);
        }
        out
    };

    tx.execute(
        "DELETE FROM chunks WHERE resource_id = ?1",
        params![resource_id],
    )
    .map_err(sqlite_err("delete_chunks"))?;
    Ok(ids.len())
}

fn f32_slice_to_le_bytes(values: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(values.len() * 4);
    for &v in values {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

fn dot_product_le_blob(query: &[f32], blob: &[u8]) -> f32 {
    if blob.len() != query.len() * 4 {
        return 0.0;
    }
    let mut acc = 0.0f32;
    let (chunks, _) = blob.as_chunks::<4>();
    for (q, arr) in query.iter().zip(chunks) {
        acc += q * f32::from_le_bytes(*arr);
    }
    acc
}

fn sanitize_fts_query(raw: &str) -> String {
    raw.split(|c: char| !c.is_alphanumeric() && c != '_')
        .filter(|tok| !tok.is_empty())
        .map(|tok| format!("\"{tok}\""))
        .collect::<Vec<_>>()
        .join(" OR ")
}

fn sqlite_err(op: &'static str) -> impl FnOnce(rusqlite::Error) -> EngineerError {
    move |err| EngineerError::CommandFailed {
        cmd: format!("sqlite.{op}"),
        reason: err.to_string(),
    }
}

fn lock_err<T>(_: std::sync::PoisonError<T>) -> EngineerError {
    EngineerError::CommandFailed {
        cmd: "sqlite.lock".to_string(),
        reason: "SQLite connection mutex poisoned".to_string(),
    }
}

/// Summary returned after a sync operation.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SyncSummary {
    pub files_processed: usize,
    pub files_removed: usize,
    pub files_failed: usize,
    pub chunks_written: usize,
    pub chunks_removed: usize,
    pub model_rebuilt: bool,
    pub duration_ms: u64,
    pub vector_enabled: bool,
}

/// Checks whether the index model fingerprint differs from the active `EmbeddingConfig`.
pub fn is_model_mismatch(store: &SqliteVectorStore, cfg: &EmbeddingConfig) -> Result<bool> {
    let Some(stored) = store.stored_model()? else {
        return Ok(false);
    };
    let preset = resolve_model_preset(cfg);
    Ok(stored.backend != preset.backend
        || stored.model != preset.model
        || stored.dimensions != preset.dimensions)
}

/// Synchronizes unindexed/stale resources into `context_index.sqlite` and updates the Vector Log.
///
/// When `embedder` is `None`, chunks are still indexed into FTS5 for lexical search so the feature
/// remains immediately usable even before an optional ML backend feature is enabled.
pub fn sync_workspace_resources(
    ws: &WorkspaceConfig,
    cfg: &EmbeddingConfig,
    embedder: Option<&dyn Embedder>,
    resource_ids: Option<&[String]>,
    force_rebuild: bool,
) -> Result<SyncSummary> {
    let started_at = Utc::now();
    let timer = Instant::now();

    let mut reg = ContextResourcesRegistry::load(ws)?;
    let _ = reg.recover_stuck_indexing();
    let store = SqliteVectorStore::open(&ContextResourcesRegistry::index_db_path(ws))?;

    let newly_missing = reg.reconcile(ws)?;
    let mut chunks_removed = 0usize;
    for id in &newly_missing {
        chunks_removed += store.delete_resource(id)?;
    }

    let preset = resolve_model_preset(cfg);
    let active_info = embedder
        .map(|e| e.spec().as_active_model_info())
        .unwrap_or_else(|| ActiveModelInfo {
            backend: preset.backend,
            model: preset.model.clone(),
            dimensions: preset.dimensions,
        });

    let mismatch = is_model_mismatch(&store, cfg)?;
    let model_rebuilt = force_rebuild || mismatch;
    if model_rebuilt {
        store.clear_vectors()?;
        store.set_stored_model(&active_info)?;
        for entry in &mut reg.entries {
            if entry.status == ResourceVectorStatus::Synced {
                entry.status = ResourceVectorStatus::Stale;
                entry.indexed_sha256 = None;
            }
        }
    } else if store.stored_model()?.is_none() {
        store.set_stored_model(&active_info)?;
    }

    let candidates: Vec<String> = reg
        .entries
        .iter()
        .filter(|e| {
            let selected = match resource_ids {
                Some(ids) => ids.iter().any(|id| id == &e.id),
                None => true,
            };
            selected
                && matches!(
                    e.status,
                    ResourceVectorStatus::Unindexed
                        | ResourceVectorStatus::Stale
                        | ResourceVectorStatus::Error
                )
        })
        .map(|e| e.id.clone())
        .collect();

    let mut files_processed = 0usize;
    let mut files_failed = 0usize;
    let mut chunks_written = 0usize;

    for id in candidates {
        let Some(entry_idx) = reg.entries.iter().position(|e| e.id == id) else {
            continue;
        };
        let source_kind = reg.entries[entry_idx].source_kind;
        let target_id = reg.entries[entry_idx].target_id.clone();
        let rel_path = reg.entries[entry_idx].path.clone();

        reg.entries[entry_idx].status = ResourceVectorStatus::Indexing;
        reg.save(ws)?;

        let result = (|| -> Result<(String, Vec<EmbeddedChunk>)> {
            let abs = resolve_resource_abs_path(ws, source_kind, target_id.as_deref(), &rel_path)?;
            if !is_supported_text_file(&abs) {
                return Err(EngineerError::CommandFailed {
                    cmd: "rag.chunk".to_string(),
                    reason: format!(
                        "unsupported file type for v1 indexing: {}",
                        rel_path.display()
                    ),
                });
            }
            let sha = compute_file_sha256(&abs)?;
            let text = fs::read_to_string(&abs).map_err(|source| EngineerError::Io {
                path: abs.clone(),
                source,
            })?;
            let chunks = chunk_text(&text, 500, 80);

            let embeddings: Vec<Vec<f32>> = if let Some(emb) = embedder {
                if chunks.is_empty() {
                    Vec::new()
                } else {
                    let texts: Vec<&str> = chunks.iter().map(|c| c.content.as_str()).collect();
                    let raw = emb.embed_documents(&texts)?;
                    raw.into_iter()
                        .map(|v| truncate_and_normalize(&v, Some(active_info.dimensions)))
                        .collect()
                }
            } else {
                vec![Vec::new(); chunks.len()]
            };

            let embedded = chunks
                .into_iter()
                .zip(embeddings)
                .map(|(chunk, embedding)| EmbeddedChunk { chunk, embedding })
                .collect();
            Ok((sha, embedded))
        })();

        // Mid-sync deletion/modification guard: re-load registry before committing.
        let mut latest_reg = ContextResourcesRegistry::load(ws)?;
        let Some(latest_idx) = latest_reg.entries.iter().position(|e| e.id == id) else {
            // Resource was deleted/unlinked while embedding was in flight — discard write.
            reg = latest_reg;
            continue;
        };

        match result {
            Ok((sha, embedded)) => {
                if latest_reg.entries[latest_idx].sha256.as_deref() != Some(sha.as_str()) {
                    // File changed again while embedding — leave stale for next sync.
                    latest_reg.entries[latest_idx].status = ResourceVectorStatus::Stale;
                } else {
                    let count = embedded.len();
                    store.upsert_chunks(&id, &embedded)?;
                    latest_reg.entries[latest_idx].indexed_sha256 = Some(sha);
                    latest_reg.entries[latest_idx].chunk_count = count;
                    latest_reg.entries[latest_idx].status = ResourceVectorStatus::Synced;
                    latest_reg.entries[latest_idx].last_indexed_at = Some(Utc::now());
                    latest_reg.entries[latest_idx].last_error = None;
                    files_processed += 1;
                    chunks_written += count;
                }
            }
            Err(err) => {
                latest_reg.entries[latest_idx].status = ResourceVectorStatus::Error;
                latest_reg.entries[latest_idx].last_error = Some(err.to_string());
                files_failed += 1;
            }
        }
        latest_reg.save(ws)?;
        reg = latest_reg;
    }

    let finished_at = Utc::now();
    let duration_ms = timer.elapsed().as_millis() as u64;
    let action = if model_rebuilt {
        VectorLogAction::ModelRebuild
    } else {
        VectorLogAction::Sync
    };

    reg.last_sync_at = Some(finished_at);
    reg.last_sync_duration_ms = Some(duration_ms);
    reg.active_model = Some(active_info);
    reg.record_run(VectorLogRun {
        started_at,
        finished_at,
        action,
        status: if files_failed > 0 {
            "completed_with_errors".to_string()
        } else {
            "completed".to_string()
        },
        files_processed,
        files_removed: newly_missing.len(),
        files_failed,
        chunks_written,
        chunks_removed,
        error: None,
    });
    reg.save(ws)?;

    Ok(SyncSummary {
        files_processed,
        files_removed: newly_missing.len(),
        files_failed,
        chunks_written,
        chunks_removed,
        model_rebuilt,
        duration_ms,
        vector_enabled: embedder.is_some(),
    })
}

/// Enriched search result returned by API and MCP tools.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct EnrichedSearchHit {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub citation_marker: Option<String>,
    pub resource_id: String,
    pub display_name: String,
    pub source_kind: crate::rag::ResourceSourceKind,
    pub target_id: Option<String>,
    pub path: String,
    pub chunk_index: usize,
    pub start_line: usize,
    pub end_line: usize,
    pub content: String,
    pub score: f32,
}

/// Performs hybrid RRF search across synced Context Resources (falls back to FTS5 if no embedder).
pub fn search_workspace_resources(
    ws: &WorkspaceConfig,
    cfg: &EmbeddingConfig,
    embedder: Option<&dyn Embedder>,
    query: &str,
    limit: usize,
) -> Result<Vec<EnrichedSearchHit>> {
    let db_path = ContextResourcesRegistry::index_db_path(ws);
    if !db_path.exists() {
        return Ok(Vec::new());
    }
    let reg = ContextResourcesRegistry::load(ws)?;
    let store = SqliteVectorStore::open(&db_path)?;

    let query_vec = if let Some(emb) = embedder {
        let preset = resolve_model_preset(cfg);
        emb.embed_query(query)
            .ok()
            .map(|v| truncate_and_normalize(&v, Some(preset.dimensions)))
    } else {
        None
    };

    let hits = store.search_hybrid(query, query_vec.as_deref(), limit)?;
    let by_id: HashMap<&str, &crate::rag::ResourceEntry> =
        reg.entries.iter().map(|e| (e.id.as_str(), e)).collect();

    let mut out = Vec::with_capacity(hits.len());
    for h in hits {
        if let Some(entry) = by_id.get(h.resource_id.as_str()) {
            out.push(EnrichedSearchHit {
                citation_marker: None,
                resource_id: h.resource_id,
                display_name: entry.display_name.clone(),
                source_kind: entry.source_kind,
                target_id: entry.target_id.clone(),
                path: entry.path.to_string_lossy().into_owned(),
                chunk_index: h.chunk_index,
                start_line: h.start_line,
                end_line: h.end_line,
                content: h.content,
                score: h.score,
            });
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rag::{EmbedderSpec, ResourceAddedBy, ResourceSourceKind};
    use tempfile::TempDir;

    struct FakeEmbedder {
        spec: EmbedderSpec,
    }

    impl Embedder for FakeEmbedder {
        fn spec(&self) -> &EmbedderSpec {
            &self.spec
        }
        fn embed_documents(&self, texts: &[&str]) -> Result<Vec<Vec<f32>>> {
            Ok(texts.iter().map(|t| fake_vec(t)).collect())
        }
        fn embed_query(&self, query: &str) -> Result<Vec<f32>> {
            Ok(fake_vec(query))
        }
    }

    fn fake_vec(text: &str) -> Vec<f32> {
        let lower = text.to_ascii_lowercase();
        vec![
            if lower.contains("auth") { 1.0 } else { 0.1 },
            if lower.contains("billing") { 1.0 } else { 0.1 },
            if lower.contains("vector") { 1.0 } else { 0.1 },
            0.2,
        ]
    }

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
    fn sync_hybrid_search_and_delete_work_end_to_end() {
        let tmp = TempDir::new().unwrap();
        let ws = test_ws(&tmp);
        let auth_doc = ContextResourcesRegistry::resources_dir(&ws).join("auth.md");
        fs::write(&auth_doc, "# Auth\nJWT auth token verification flow.").unwrap();
        let bill_doc = ContextResourcesRegistry::resources_dir(&ws).join("billing.md");
        fs::write(&bill_doc, "# Billing\nInvoice billing webhook retry rules.").unwrap();

        let mut reg = ContextResourcesRegistry::default();
        reg.link_or_get(
            &ws,
            ResourceSourceKind::Uploaded,
            None,
            "auth.md".into(),
            ResourceAddedBy::UserUi,
        )
        .unwrap();
        reg.link_or_get(
            &ws,
            ResourceSourceKind::Uploaded,
            None,
            "billing.md".into(),
            ResourceAddedBy::UserUi,
        )
        .unwrap();
        reg.save(&ws).unwrap();

        let cfg = EmbeddingConfig {
            enabled: true,
            model: Some("embeddinggemma-300m-q8".to_string()),
            dimensions: Some(4),
            ..Default::default()
        };
        let embedder = FakeEmbedder {
            spec: EmbedderSpec {
                backend: EmbeddingBackend::Fastembed,
                model: cfg.model_name().to_string(),
                dimensions: 4,
                max_tokens: 8192,
            },
        };

        let summary = sync_workspace_resources(&ws, &cfg, Some(&embedder), None, false).unwrap();
        assert_eq!(summary.files_processed, 2);
        assert_eq!(summary.files_failed, 0);
        assert!(summary.chunks_written >= 2);
        assert!(summary.vector_enabled);

        let hits = search_workspace_resources(&ws, &cfg, Some(&embedder), "auth token", 5).unwrap();
        assert!(!hits.is_empty());
        assert_eq!(hits[0].display_name, "auth.md");

        // Deleting auth.md externally marks it Missing and purges its chunks on next sync.
        fs::remove_file(&auth_doc).unwrap();
        let summary2 = sync_workspace_resources(&ws, &cfg, Some(&embedder), None, false).unwrap();
        assert_eq!(summary2.files_removed, 1);

        let hits_after =
            search_workspace_resources(&ws, &cfg, Some(&embedder), "auth token", 5).unwrap();
        assert!(hits_after.iter().all(|h| h.display_name != "auth.md"));
    }
}
