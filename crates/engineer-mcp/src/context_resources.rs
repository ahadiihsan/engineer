use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use chrono::Utc;
use engineer_core::config::{GlobalConfig, WorkspaceConfig};
use engineer_core::embeddings::{embedding_setup_state, EmbedderCache};
use engineer_core::rag::{
    ContextResourcesRegistry, ResourceAddedBy, ResourceSourceKind, VectorLogAction, VectorLogRun,
    VectorStore,
};
use engineer_core::rag_store::{search_workspace_resources, SqliteVectorStore};
use serde_json::{json, Value};

static EMBEDDER_CACHE: OnceLock<EmbedderCache> = OnceLock::new();

pub(crate) fn tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "list_context_resources",
            "description": "List all Context Resources tracked for a workspace, including source kind, vector status, and last sync timestamp.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "workspace": { "type": "string", "description": "Workspace id (optional if running inside a workspace)." }
                }
            }
        }),
        json!({
            "name": "add_context_resource",
            "description": "Include an existing workspace file, attachment, or target repository file in Context Resources by reference (no move or copy). Marks it as unindexed.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "workspace": { "type": "string", "description": "Workspace id." },
                    "source_kind": {
                        "type": "string",
                        "enum": ["workspace_file", "directory_file", "attachment"],
                        "description": "Origin type of the file to link."
                    },
                    "target_id": {
                        "type": "string",
                        "description": "Target repository name (required when source_kind is directory_file)."
                    },
                    "path": {
                        "type": "string",
                        "description": "Relative path within the target repo root (directory_file) or workspace artifacts directory (workspace_file/attachment)."
                    }
                },
                "required": ["source_kind", "path"]
            }
        }),
        json!({
            "name": "remove_context_resource",
            "description": "Remove a Context Resource reference and purge its indexed vectors. Never deletes linked source files. For standalone uploaded files, delete_file: true is required.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "workspace": { "type": "string", "description": "Workspace id." },
                    "id_or_path": { "type": "string", "description": "Resource id (res-...) or relative path." },
                    "delete_file": {
                        "type": "boolean",
                        "description": "Required to permanently delete standalone uploaded files inside .workspace/resources/."
                    }
                },
                "required": ["id_or_path"]
            }
        }),
        json!({
            "name": "search_context_resources",
            "description": "Search synced workspace Context Resources using hybrid vector + BM25 RRF retrieval. Requires an embedding model configured in Engineer Settings > Embeddings. When you use information from a returned hit in your answer, copy its citation_marker verbatim next to the claim in normal prose.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "workspace": { "type": "string", "description": "Workspace id." },
                    "query": { "type": "string", "description": "Search query." },
                    "limit": { "type": "integer", "description": "Maximum number of snippets to return (default 8)." }
                },
                "required": ["query"]
            }
        }),
    ]
}

pub(crate) fn handle_tool(
    name: &str,
    args: &Value,
    ws: &WorkspaceConfig,
    global_config_path: &Path,
) -> Result<Value, String> {
    match name {
        "list_context_resources" => handle_list(ws),
        "add_context_resource" => handle_add(args, ws),
        "remove_context_resource" => handle_remove(args, ws),
        "search_context_resources" => handle_search(args, ws, global_config_path),
        other => Err(format!("Unknown context resource tool: {other}")),
    }
}

fn handle_list(ws: &WorkspaceConfig) -> Result<Value, String> {
    let mut reg = ContextResourcesRegistry::load(ws).map_err(|e| e.to_string())?;
    let newly_missing = reg.reconcile(ws).map_err(|e| e.to_string())?;
    if !newly_missing.is_empty() {
        let db_path = ContextResourcesRegistry::index_db_path(ws);
        if db_path.exists() {
            if let Ok(store) = SqliteVectorStore::open(&db_path) {
                for id in &newly_missing {
                    let _ = store.delete_resource(id);
                }
            }
        }
    }
    reg.save(ws).map_err(|e| e.to_string())?;
    let counts = reg.counts();
    Ok(json!({
        "workspace": ws.id,
        "last_sync_at": reg.last_sync_at,
        "counts": counts,
        "entries": reg.entries,
    }))
}

fn handle_add(args: &Value, ws: &WorkspaceConfig) -> Result<Value, String> {
    let source_kind_raw = args
        .get("source_kind")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "source_kind is required".to_string())?;
    let source_kind = match source_kind_raw {
        "workspace_file" => ResourceSourceKind::WorkspaceFile,
        "directory_file" => ResourceSourceKind::DirectoryFile,
        "attachment" => ResourceSourceKind::Attachment,
        other => return Err(format!("Unsupported source_kind: {other}")),
    };
    let target_id = args
        .get("target_id")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    let path_str = args
        .get("path")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "path is required".to_string())?;

    let mut reg = ContextResourcesRegistry::load(ws).map_err(|e| e.to_string())?;
    let (entry, created) = reg
        .link_or_get(
            ws,
            source_kind,
            target_id,
            PathBuf::from(path_str),
            ResourceAddedBy::Mcp,
        )
        .map_err(|e| e.to_string())?;
    reg.save(ws).map_err(|e| e.to_string())?;
    Ok(json!({
        "created": created,
        "entry": entry,
        "note": "File linked by reference without moving or copying. Run vector sync in Context Resources to index it."
    }))
}

fn handle_remove(args: &Value, ws: &WorkspaceConfig) -> Result<Value, String> {
    let id_or_path = args
        .get("id_or_path")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "id_or_path is required".to_string())?;
    let delete_file = args
        .get("delete_file")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let mut reg = ContextResourcesRegistry::load(ws).map_err(|e| e.to_string())?;
    let Some(pos) = reg
        .entries
        .iter()
        .position(|e| e.id == id_or_path || e.path.to_string_lossy() == id_or_path)
    else {
        return Err(format!("Context resource not found: {id_or_path}"));
    };

    let entry = reg.entries[pos].clone();
    let action = if entry.source_kind == ResourceSourceKind::Uploaded {
        if !delete_file {
            return Err(
                "This is a standalone uploaded resource. Pass delete_file: true to delete it from disk (otherwise it would immediately re-appear as unindexed on the next scan)."
                    .to_string(),
            );
        }
        let abs = ContextResourcesRegistry::resources_dir(ws).join(&entry.path);
        if abs.exists() {
            fs::remove_file(&abs).map_err(|e| format!("Failed to delete file: {e}"))?;
        }
        VectorLogAction::Remove
    } else {
        VectorLogAction::Unlink
    };

    reg.entries.remove(pos);
    let db_path = ContextResourcesRegistry::index_db_path(ws);
    let chunks_removed = if db_path.exists() {
        let store = SqliteVectorStore::open(&db_path).map_err(|e| e.to_string())?;
        store
            .delete_resource(&entry.id)
            .map_err(|e| e.to_string())?
    } else {
        0
    };

    let now = Utc::now();
    reg.record_run(VectorLogRun {
        started_at: now,
        finished_at: now,
        action,
        status: "completed".to_string(),
        files_processed: 0,
        files_removed: 1,
        files_failed: 0,
        chunks_written: 0,
        chunks_removed,
        error: None,
    });
    reg.save(ws).map_err(|e| e.to_string())?;

    Ok(json!({
        "removed": entry.id,
        "action": action,
        "chunks_removed": chunks_removed,
        "source_file_deleted": entry.source_kind == ResourceSourceKind::Uploaded && delete_file,
    }))
}

fn handle_search(
    args: &Value,
    ws: &WorkspaceConfig,
    global_config_path: &Path,
) -> Result<Value, String> {
    let query = args
        .get("query")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "query is required".to_string())?;
    let limit = args
        .get("limit")
        .and_then(|v| v.as_u64())
        .map(|n| n as usize)
        .unwrap_or(8);
    let global_cfg = GlobalConfig::load(global_config_path).map_err(|e| e.to_string())?;
    let setup = embedding_setup_state(&global_cfg.embeddings);
    if !setup.ready {
        return Err(setup
            .message
            .unwrap_or_else(|| "Embedding model is not configured.".to_string()));
    }
    let cache = EMBEDDER_CACHE.get_or_init(EmbedderCache::default);
    let embedder = cache
        .get_or_build(&global_cfg.embeddings, global_config_path)
        .map_err(|err| {
            format!(
                "Context Resources search needs an embedding model: {err}. Open Settings > Embeddings in Engineer to configure it.",
            )
        })?;
    let mut hits = search_workspace_resources(
        ws,
        &global_cfg.embeddings,
        Some(embedder.as_ref()),
        query,
        limit,
    )
    .map_err(|e| e.to_string())?;
    let batch = rand::random::<u64>();
    for (index, hit) in hits.iter_mut().enumerate() {
        hit.citation_marker = Some(format!("[cite:{batch:016x}-{index}]"));
    }
    Ok(json!({
        "workspace": ws.id,
        "query": query,
        "hits": hits,
    }))
}
