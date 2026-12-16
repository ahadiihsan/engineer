use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::extract::{Path as AxumPath, Query, State};
use axum::http::StatusCode;
use axum::Json;
use base64::Engine;
use chrono::{DateTime, Utc};
use engineer_core::config::{GlobalConfig, WorkspaceConfig};
use engineer_core::embeddings::embedding_setup_state;
use engineer_core::error::EngineerError;
use engineer_core::rag::{
    compute_file_sha256, guess_mime_type, resolve_model_preset, resolve_target_repo_path,
    ActiveModelInfo, ContextResourcesRegistry, ResourceAddedBy, ResourceEntry, ResourceSourceKind,
    ResourceStatusCounts, ResourceVectorStatus, VectorLogAction, VectorLogRun, VectorStore,
    EXCLUDED_DIR_NAMES,
};
use engineer_core::rag_store::{
    is_model_mismatch, search_workspace_resources, sync_workspace_resources, EnrichedSearchHit,
    SqliteVectorStore, SyncSummary,
};
use serde::{Deserialize, Serialize};

use crate::{load_ws, ApiErr, AppState};

#[derive(Debug, Deserialize)]
pub(crate) struct DirectoryQuery {
    pub target_id: Option<String>,
    pub path: Option<String>,
    pub abs_path: Option<String>,
}

#[derive(Debug, Serialize)]
pub(crate) struct DirectoryEntryDto {
    pub name: String,
    pub path: String,
    pub target_id: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified_at: Option<String>,
    pub in_context: bool,
    pub resource_id: Option<String>,
    pub context_status: Option<ResourceVectorStatus>,
}

#[derive(Debug, Serialize)]
pub(crate) struct DirectoryRootDto {
    pub target_id: String,
    pub name: String,
    pub path: String,
    pub exists: bool,
}

#[derive(Debug, Serialize)]
pub(crate) struct DirectoryListResponseDto {
    pub workspace: String,
    pub roots: Vec<DirectoryRootDto>,
    pub target_id: Option<String>,
    pub path: String,
    pub entries: Vec<DirectoryEntryDto>,
}

#[derive(Debug, Serialize)]
pub(crate) struct DirectoryFilePreviewDto {
    pub target_id: String,
    pub path: String,
    pub filename: String,
    pub mime_type: String,
    pub size: u64,
    pub modified_at: Option<String>,
    pub content: String,
    pub truncated: bool,
    pub in_context: bool,
    pub resource_id: Option<String>,
    pub context_status: Option<ResourceVectorStatus>,
}

#[derive(Debug, Serialize)]
pub(crate) struct ContextResourcesResponseDto {
    pub workspace: String,
    pub resources_dir: String,
    pub active_model: ActiveModelInfo,
    pub configured_model: ActiveModelInfo,
    pub embeddings_enabled: bool,
    pub embedding_ready: bool,
    pub embedding_setup_message: Option<String>,
    pub model_mismatch: bool,
    pub sync_in_progress: bool,
    pub last_sync_at: Option<DateTime<Utc>>,
    pub last_sync_duration_ms: Option<u64>,
    pub counts: ResourceStatusCounts,
    pub entries: Vec<ResourceEntry>,
    pub recent_runs: Vec<VectorLogRun>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct UploadResourceBody {
    pub filename: String,
    pub data_base64: String,
}

#[derive(Debug, Serialize)]
pub(crate) struct UploadResourceResponseDto {
    pub entry: ResourceEntry,
    pub prompt_sync: bool,
}

#[derive(Debug, Deserialize)]
pub(crate) struct LinkResourceBody {
    pub source_kind: ResourceSourceKind,
    pub target_id: Option<String>,
    pub path: String,
}

#[derive(Debug, Serialize)]
pub(crate) struct LinkResourceResponseDto {
    pub entry: ResourceEntry,
    pub created: bool,
    pub prompt_sync: bool,
}

#[derive(Debug, Deserialize)]
pub(crate) struct DeleteResourceQuery {
    pub delete_file: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct SyncResourcesBody {
    pub resource_ids: Option<Vec<String>>,
    #[serde(default)]
    pub force_rebuild: bool,
}

#[derive(Debug, Deserialize)]
pub(crate) struct SearchResourcesBody {
    pub query: String,
    pub limit: Option<usize>,
}

#[derive(Debug, Serialize)]
pub(crate) struct SearchResourcesResponseDto {
    pub query: String,
    pub hits: Vec<EnrichedSearchHit>,
}

#[derive(Debug, Serialize)]
pub(crate) struct PruneMissingResponseDto {
    pub removed_count: usize,
    pub counts: ResourceStatusCounts,
}

fn configured_model_info(cfg: &GlobalConfig) -> ActiveModelInfo {
    let preset = resolve_model_preset(&cfg.embeddings);
    ActiveModelInfo {
        backend: preset.backend,
        model: preset.model,
        dimensions: preset.dimensions,
    }
}

fn sanitize_upload_filename(raw: &str) -> Result<String, ApiErr> {
    let base = Path::new(raw)
        .file_name()
        .and_then(|n| n.to_str())
        .map(str::trim)
        .unwrap_or("");
    if base.is_empty() || base == "." || base == ".." || base.contains('/') || base.contains('\\') {
        return Err(ApiErr(
            StatusCode::BAD_REQUEST,
            "Invalid filename for context resource upload.".to_string(),
        ));
    }
    Ok(base.to_string())
}

fn reconcile_and_purge(
    ws: &WorkspaceConfig,
    recover_stuck: bool,
) -> Result<ContextResourcesRegistry, ApiErr> {
    let mut reg = ContextResourcesRegistry::load(ws)?;
    if recover_stuck {
        reg.recover_stuck_indexing();
    }
    let newly_missing = reg.reconcile(ws)?;
    if !newly_missing.is_empty() {
        let db_path = ContextResourcesRegistry::index_db_path(ws);
        if db_path.exists() {
            let store = SqliteVectorStore::open(&db_path)?;
            for id in &newly_missing {
                let _ = store.delete_resource(id)?;
            }
        }
    }
    reg.save(ws)?;
    Ok(reg)
}

fn build_response(
    state: &AppState,
    ws: &WorkspaceConfig,
    reg: ContextResourcesRegistry,
) -> Result<ContextResourcesResponseDto, ApiErr> {
    let global_cfg = GlobalConfig::load(&state.global_config_path)?;
    let configured = configured_model_info(&global_cfg);
    let db_path = ContextResourcesRegistry::index_db_path(ws);
    let model_mismatch = if db_path.exists() {
        let store = SqliteVectorStore::open(&db_path)?;
        is_model_mismatch(&store, &global_cfg.embeddings)?
    } else {
        false
    };
    let sync_in_progress = state
        .rag_sync_in_flight
        .lock()
        .map(|set| set.contains(&ws.id))
        .unwrap_or(false);

    let counts = reg.counts();
    let active_model = reg
        .active_model
        .clone()
        .unwrap_or_else(|| configured.clone());
    let setup = embedding_setup_state(&global_cfg.embeddings);

    Ok(ContextResourcesResponseDto {
        workspace: ws.id.clone(),
        resources_dir: ContextResourcesRegistry::resources_dir(ws)
            .to_string_lossy()
            .into_owned(),
        active_model,
        configured_model: configured,
        embeddings_enabled: global_cfg.embeddings.enabled,
        embedding_ready: setup.ready,
        embedding_setup_message: setup.message,
        model_mismatch,
        sync_in_progress,
        last_sync_at: reg.last_sync_at,
        last_sync_duration_ms: reg.last_sync_duration_ms,
        counts,
        entries: reg.entries,
        recent_runs: reg.recent_runs,
    })
}

/// Helper invoked when a source file is deleted from Workspace Files or Attachments.
/// Auto-unlinks any matching Context Resource entry, purges its vectors, and records an unlink event.
pub(crate) fn unlink_if_linked(
    ws: &WorkspaceConfig,
    source_kind: ResourceSourceKind,
    rel_path: &Path,
) -> Result<bool, ApiErr> {
    let mut reg = ContextResourcesRegistry::load(ws)?;
    let Some(pos) = reg
        .entries
        .iter()
        .position(|e| e.source_kind == source_kind && e.target_id.is_none() && e.path == rel_path)
    else {
        return Ok(false);
    };
    let removed = reg.entries.remove(pos);
    let db_path = ContextResourcesRegistry::index_db_path(ws);
    let chunks_removed = if db_path.exists() {
        let store = SqliteVectorStore::open(&db_path)?;
        store.delete_resource(&removed.id)?
    } else {
        0
    };
    let now = Utc::now();
    reg.record_run(VectorLogRun {
        started_at: now,
        finished_at: now,
        action: VectorLogAction::Unlink,
        status: "completed".to_string(),
        files_processed: 0,
        files_removed: 1,
        files_failed: 0,
        chunks_written: 0,
        chunks_removed,
        error: None,
    });
    reg.save(ws)?;
    Ok(true)
}

pub(crate) async fn get_workspace_diff(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
) -> Result<Json<crate::git_worktree::WorkspaceDiffResponse>, ApiErr> {
    let ws = load_ws(&state, &workspace)?;
    let diff =
        tokio::task::spawn_blocking(move || crate::git_worktree::compute_workspace_diff(&ws))
            .await
            .map_err(|e| ApiErr(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(diff))
}

pub(crate) async fn get_directory(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
    Query(q): Query<DirectoryQuery>,
) -> Result<Json<DirectoryListResponseDto>, ApiErr> {
    let ws = load_ws(&state, &workspace)?;
    let roots: Vec<DirectoryRootDto> = ws
        .targets
        .iter()
        .map(|t| DirectoryRootDto {
            target_id: t.name.clone(),
            name: t.name.clone(),
            path: t.path.to_string_lossy().into_owned(),
            exists: t.path.is_dir(),
        })
        .collect();

    let Some(target_id) = q.target_id.as_deref().filter(|s| !s.is_empty()) else {
        return Ok(Json(DirectoryListResponseDto {
            workspace: ws.id,
            roots,
            target_id: None,
            path: String::new(),
            entries: Vec::new(),
        }));
    };

    let rel = q.path.as_deref().unwrap_or("");
    let rel_path = Path::new(rel);
    let (canon_root, canon_dir) = resolve_target_repo_path(&ws, target_id, rel_path)?;
    if !canon_dir.is_dir() {
        return Err(ApiErr(
            StatusCode::BAD_REQUEST,
            "Requested path is not a directory.".to_string(),
        ));
    }

    let reg = ContextResourcesRegistry::load(&ws)?;
    let linked: HashMap<String, (&str, ResourceVectorStatus)> = reg
        .entries
        .iter()
        .filter(|e| {
            e.source_kind == ResourceSourceKind::DirectoryFile
                && e.target_id.as_deref() == Some(target_id)
        })
        .map(|e| {
            (
                e.path.to_string_lossy().into_owned(),
                (e.id.as_str(), e.status),
            )
        })
        .collect();

    let mut entries = Vec::new();
    let read_dir = fs::read_dir(&canon_dir).map_err(|e| {
        ApiErr(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Could not read directory: {e}"),
        )
    })?;
    for item in read_dir.flatten() {
        let name = item.file_name().to_string_lossy().into_owned();
        let path = item.path();
        let is_dir = path.is_dir();
        if is_dir && EXCLUDED_DIR_NAMES.contains(&name.as_str()) {
            continue;
        }
        let meta = item.metadata().ok();
        let size = if is_dir {
            0
        } else {
            meta.as_ref().map(|m| m.len()).unwrap_or(0)
        };
        let modified_at = meta
            .and_then(|m| m.modified().ok())
            .map(|t| DateTime::<Utc>::from(t).to_rfc3339());
        let rel_str = path
            .strip_prefix(&canon_root)
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_else(|_| name.clone());
        let link_info = linked.get(&rel_str);
        entries.push(DirectoryEntryDto {
            name,
            path: rel_str,
            target_id: target_id.to_string(),
            is_dir,
            size,
            modified_at,
            in_context: link_info.is_some(),
            resource_id: link_info.map(|(id, _)| (*id).to_string()),
            context_status: link_info.map(|(_, st)| *st),
        });
    }

    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    Ok(Json(DirectoryListResponseDto {
        workspace: ws.id,
        roots,
        target_id: Some(target_id.to_string()),
        path: rel.to_string(),
        entries,
    }))
}

fn strip_file_uri_and_line(raw: &str) -> String {
    let trimmed = raw.trim();
    let without_scheme = trimmed
        .strip_prefix("file://localhost")
        .or_else(|| trimmed.strip_prefix("file://"))
        .unwrap_or(trimmed);
    let without_hash = without_scheme.split('#').next().unwrap_or(without_scheme);
    // Strip trailing `:line` or `:line:col` suffixes (preserving Windows drive letters if any).
    let mut candidate = without_hash;
    for _ in 0..2 {
        if let Some((head, tail)) = candidate.rsplit_once(':') {
            if !head.is_empty() && !tail.is_empty() && tail.chars().all(|c| c.is_ascii_digit()) {
                candidate = head;
            } else {
                break;
            }
        } else {
            break;
        }
    }
    candidate.replace("%20", " ")
}

fn resolve_any_workspace_file(
    ws: &WorkspaceConfig,
    raw_ref: &str,
) -> Result<(String, String, PathBuf, ResourceSourceKind), ApiErr> {
    let cleaned = strip_file_uri_and_line(raw_ref);
    if cleaned.is_empty() {
        return Err(ApiErr(
            StatusCode::BAD_REQUEST,
            "Empty file reference.".to_string(),
        ));
    }

    let candidate = Path::new(&cleaned);

    // 1. Absolute path: verify containment within one of the target repos or ws.artifacts_dir.
    if candidate.is_absolute() {
        if !candidate.exists() {
            return Err(ApiErr(
                StatusCode::NOT_FOUND,
                format!("Cited file not found: {cleaned}"),
            ));
        }
        let canon = fs::canonicalize(candidate)
            .map_err(|e| ApiErr(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        if !canon.is_file() {
            return Err(ApiErr(
                StatusCode::BAD_REQUEST,
                "Cited path is not a file.".to_string(),
            ));
        }
        for target in &ws.targets {
            if let Ok(canon_root) = fs::canonicalize(&target.path) {
                if let Ok(rel) = canon.strip_prefix(&canon_root) {
                    return Ok((
                        target.name.clone(),
                        rel.to_string_lossy().into_owned(),
                        canon,
                        ResourceSourceKind::DirectoryFile,
                    ));
                }
            }
        }
        if let Ok(canon_artifacts) = fs::canonicalize(&ws.artifacts_dir) {
            if let Ok(rel) = canon.strip_prefix(&canon_artifacts) {
                return Ok((
                    "__workspace__".to_string(),
                    rel.to_string_lossy().into_owned(),
                    canon,
                    ResourceSourceKind::WorkspaceFile,
                ));
            }
        }
        return Err(ApiErr(
            StatusCode::FORBIDDEN,
            "Cited file is outside the active workspace roots.".to_string(),
        ));
    }

    // 2. Relative path: disallow parent traversal and search targets + artifacts_dir.
    if candidate
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(ApiErr(
            StatusCode::BAD_REQUEST,
            "Invalid relative file reference.".to_string(),
        ));
    }

    // Try `<target_name>/<rel_path>` first.
    if let Some((first, rest)) = cleaned.split_once('/') {
        if let Some(target) = ws.targets.iter().find(|t| t.name == first) {
            if let Ok(canon_root) = fs::canonicalize(&target.path) {
                let joined = canon_root.join(rest);
                if joined.is_file() {
                    if let Ok(canon) = fs::canonicalize(&joined) {
                        if canon.starts_with(&canon_root) {
                            return Ok((
                                target.name.clone(),
                                rest.to_string(),
                                canon,
                                ResourceSourceKind::DirectoryFile,
                            ));
                        }
                    }
                }
            }
        }
    }

    // Try matching relative to each target repo root.
    for target in &ws.targets {
        if let Ok(canon_root) = fs::canonicalize(&target.path) {
            let joined = canon_root.join(candidate);
            if joined.is_file() {
                if let Ok(canon) = fs::canonicalize(&joined) {
                    if canon.starts_with(&canon_root) {
                        return Ok((
                            target.name.clone(),
                            cleaned.clone(),
                            canon,
                            ResourceSourceKind::DirectoryFile,
                        ));
                    }
                }
            }
        }
    }

    // Finally check ws.artifacts_dir (covers `.workspace/resources/`, `.workspace/`, `active-work/`, `archive/`).
    if let Ok(canon_artifacts) = fs::canonicalize(&ws.artifacts_dir) {
        let joined = canon_artifacts.join(candidate);
        if joined.is_file() {
            if let Ok(canon) = fs::canonicalize(&joined) {
                if canon.starts_with(&canon_artifacts) {
                    return Ok((
                        "__workspace__".to_string(),
                        cleaned,
                        canon,
                        ResourceSourceKind::WorkspaceFile,
                    ));
                }
            }
        }
    }

    Err(ApiErr(
        StatusCode::NOT_FOUND,
        format!("Could not locate cited file in workspace: {cleaned}"),
    ))
}

pub(crate) async fn get_directory_file(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
    Query(q): Query<DirectoryQuery>,
) -> Result<Json<DirectoryFilePreviewDto>, ApiErr> {
    let ws = load_ws(&state, &workspace)?;

    let (target_id, rel, abs, source_kind) = if let Some(abs_ref) =
        q.abs_path.as_deref().filter(|s| !s.trim().is_empty())
    {
        resolve_any_workspace_file(&ws, abs_ref)?
    } else {
        let target_id = q
            .target_id
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| ApiErr(StatusCode::BAD_REQUEST, "target_id is required".to_string()))?;
        let rel = q
            .path
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| ApiErr(StatusCode::BAD_REQUEST, "path is required".to_string()))?;
        let (_root, abs) = resolve_target_repo_path(&ws, target_id, Path::new(rel))?;
        if !abs.is_file() {
            return Err(ApiErr(StatusCode::NOT_FOUND, "File not found.".to_string()));
        }
        (
            target_id.to_string(),
            rel.to_string(),
            abs,
            ResourceSourceKind::DirectoryFile,
        )
    };

    let meta =
        fs::metadata(&abs).map_err(|e| ApiErr(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let modified_at = meta
        .modified()
        .ok()
        .map(|t| DateTime::<Utc>::from(t).to_rfc3339());
    let filename = abs
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| rel.clone());
    let mime_type = guess_mime_type(&filename);

    const MAX_PREVIEW_BYTES: usize = 256 * 1024;
    let raw =
        fs::read(&abs).map_err(|e| ApiErr(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let truncated = raw.len() > MAX_PREVIEW_BYTES;
    let slice = if truncated {
        &raw[..MAX_PREVIEW_BYTES]
    } else {
        &raw[..]
    };
    let content = String::from_utf8_lossy(slice).into_owned();

    let reg = ContextResourcesRegistry::load(&ws)?;
    let entry = if source_kind == ResourceSourceKind::DirectoryFile {
        reg.find_by_ref(
            ResourceSourceKind::DirectoryFile,
            Some(target_id.as_str()),
            Path::new(&rel),
        )
    } else {
        reg.entries.iter().find(|e| e.path == Path::new(&rel))
    };

    Ok(Json(DirectoryFilePreviewDto {
        target_id,
        path: rel,
        filename,
        mime_type,
        size: meta.len(),
        modified_at,
        content,
        truncated,
        in_context: entry.is_some(),
        resource_id: entry.map(|e| e.id.clone()),
        context_status: entry.map(|e| e.status),
    }))
}

pub(crate) async fn get_context_resources(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
) -> Result<Json<ContextResourcesResponseDto>, ApiErr> {
    let ws = load_ws(&state, &workspace)?;
    let syncing = state
        .rag_sync_in_flight
        .lock()
        .map(|set| set.contains(&ws.id))
        .unwrap_or(false);
    let reg = reconcile_and_purge(&ws, !syncing)?;
    Ok(Json(build_response(&state, &ws, reg)?))
}

pub(crate) async fn get_vector_log(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
) -> Result<Json<ContextResourcesResponseDto>, ApiErr> {
    get_context_resources(State(state), AxumPath(workspace)).await
}

pub(crate) async fn post_upload_context_resource(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
    Json(body): Json<UploadResourceBody>,
) -> Result<Json<UploadResourceResponseDto>, ApiErr> {
    let _guard = state.mutations.lock().unwrap();
    let ws = load_ws(&state, &workspace)?;
    let filename = sanitize_upload_filename(&body.filename)?;
    let raw_b64 = body
        .data_base64
        .split_once(',')
        .map(|(_, b)| b)
        .unwrap_or(&body.data_base64);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(raw_b64.trim())
        .map_err(|e| {
            ApiErr(
                StatusCode::BAD_REQUEST,
                format!("Invalid base64 payload: {e}"),
            )
        })?;

    let res_dir = ContextResourcesRegistry::resources_dir(&ws);
    fs::create_dir_all(&res_dir)
        .map_err(|e| ApiErr(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let dest = res_dir.join(&filename);
    fs::write(&dest, &bytes)
        .map_err(|e| ApiErr(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut reg = ContextResourcesRegistry::load(&ws)?;
    let rel = PathBuf::from(&filename);
    let (entry, _) = if let Some(existing) = reg
        .entries
        .iter_mut()
        .find(|e| e.source_kind == ResourceSourceKind::Uploaded && e.path == rel)
    {
        let sha = compute_file_sha256(&dest).ok();
        existing.size_bytes = bytes.len() as u64;
        existing.sha256 = sha;
        existing.status = if existing.indexed_sha256.is_some() {
            ResourceVectorStatus::Stale
        } else {
            ResourceVectorStatus::Unindexed
        };
        existing.added_by = ResourceAddedBy::UserUi;
        (existing.clone(), false)
    } else {
        reg.link_or_get(
            &ws,
            ResourceSourceKind::Uploaded,
            None,
            rel,
            ResourceAddedBy::UserUi,
        )?
    };
    reg.save(&ws)?;

    Ok(Json(UploadResourceResponseDto {
        entry,
        prompt_sync: true,
    }))
}

pub(crate) async fn post_link_context_resource(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
    Json(body): Json<LinkResourceBody>,
) -> Result<Json<LinkResourceResponseDto>, ApiErr> {
    let _guard = state.mutations.lock().unwrap();
    let ws = load_ws(&state, &workspace)?;
    let mut reg = ContextResourcesRegistry::load(&ws)?;
    let (entry, created) = reg.link_or_get(
        &ws,
        body.source_kind,
        body.target_id,
        PathBuf::from(body.path),
        ResourceAddedBy::UserUi,
    )?;
    reg.save(&ws)?;
    let prompt_sync = created || entry.status != ResourceVectorStatus::Synced;
    Ok(Json(LinkResourceResponseDto {
        entry,
        created,
        prompt_sync,
    }))
}

pub(crate) async fn delete_context_resource(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, id)): AxumPath<(String, String)>,
    Query(q): Query<DeleteResourceQuery>,
) -> Result<StatusCode, ApiErr> {
    let _guard = state.mutations.lock().unwrap();
    let ws = load_ws(&state, &workspace)?;
    let mut reg = ContextResourcesRegistry::load(&ws)?;
    let Some(pos) = reg.entries.iter().position(|e| e.id == id) else {
        return Err(ApiErr(
            StatusCode::NOT_FOUND,
            "Context resource not found.".to_string(),
        ));
    };
    let entry = reg.entries[pos].clone();

    let action = if entry.source_kind == ResourceSourceKind::Uploaded {
        let should_delete = q.delete_file.unwrap_or(true);
        if should_delete {
            let file_path = ContextResourcesRegistry::resources_dir(&ws).join(&entry.path);
            if file_path.exists() {
                fs::remove_file(&file_path)
                    .map_err(|e| ApiErr(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            }
            VectorLogAction::Remove
        } else {
            return Err(ApiErr(
                StatusCode::BAD_REQUEST,
                "Uploaded resources must be deleted with delete_file=true so they are not immediately re-detected as unindexed.".to_string(),
            ));
        }
    } else {
        VectorLogAction::Unlink
    };

    reg.entries.remove(pos);
    let db_path = ContextResourcesRegistry::index_db_path(&ws);
    let chunks_removed = if db_path.exists() {
        let store = SqliteVectorStore::open(&db_path)?;
        store.delete_resource(&id)?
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
    reg.save(&ws)?;
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn post_prune_missing(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
) -> Result<Json<PruneMissingResponseDto>, ApiErr> {
    let _guard = state.mutations.lock().unwrap();
    let ws = load_ws(&state, &workspace)?;
    let mut reg = ContextResourcesRegistry::load(&ws)?;
    let removed_count = reg.prune_missing();
    if removed_count > 0 {
        let now = Utc::now();
        reg.record_run(VectorLogRun {
            started_at: now,
            finished_at: now,
            action: VectorLogAction::PruneMissing,
            status: "completed".to_string(),
            files_processed: 0,
            files_removed: removed_count,
            files_failed: 0,
            chunks_written: 0,
            chunks_removed: 0,
            error: None,
        });
        reg.save(&ws)?;
    }
    let counts = reg.counts();
    Ok(Json(PruneMissingResponseDto {
        removed_count,
        counts,
    }))
}

fn embedder_api_err(err: EngineerError) -> ApiErr {
    match &err {
        EngineerError::CommandFailed { cmd, .. } if cmd.starts_with("embeddings.") => {
            let code = if cmd.ends_with("not_configured") || cmd.ends_with("not_downloaded") {
                StatusCode::PRECONDITION_FAILED
            } else {
                StatusCode::BAD_REQUEST
            };
            ApiErr(code, err.to_string())
        }
        _ => err.into(),
    }
}

fn setup_api_err(cfg: &engineer_core::config::EmbeddingConfig) -> Result<(), ApiErr> {
    let setup = embedding_setup_state(cfg);
    if setup.ready {
        Ok(())
    } else {
        Err(ApiErr(
            StatusCode::PRECONDITION_FAILED,
            setup
                .message
                .unwrap_or_else(|| "Embedding model is not ready.".to_string()),
        ))
    }
}

pub(crate) async fn post_sync_context_resources(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
    Json(body): Json<SyncResourcesBody>,
) -> Result<Json<SyncSummary>, ApiErr> {
    let ws = load_ws(&state, &workspace)?;
    let global_cfg = GlobalConfig::load(&state.global_config_path)?;
    setup_api_err(&global_cfg.embeddings)?;

    {
        let mut active = state.rag_sync_in_flight.lock().unwrap();
        if !active.insert(ws.id.clone()) {
            return Err(ApiErr(
                StatusCode::CONFLICT,
                "A vector sync is already running for this workspace.".to_string(),
            ));
        }
    }

    let ws_id = ws.id.clone();
    let state_clone = Arc::clone(&state);
    let runtime = Arc::clone(&state.embedding_runtime);
    let config_path = state.global_config_path.clone();
    let result =
        tokio::task::spawn_blocking(move || -> engineer_core::error::Result<SyncSummary> {
            let embedder = runtime
                .cache
                .get_or_build(&global_cfg.embeddings, &config_path)?;
            sync_workspace_resources(
                &ws,
                &global_cfg.embeddings,
                Some(embedder.as_ref()),
                body.resource_ids.as_deref(),
                body.force_rebuild,
            )
        })
        .await;

    {
        let mut active = state_clone.rag_sync_in_flight.lock().unwrap();
        active.remove(&ws_id);
    }

    match result {
        Ok(Ok(summary)) => Ok(Json(summary)),
        Ok(Err(err)) => Err(embedder_api_err(err)),
        Err(join_err) => Err(ApiErr(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Sync worker failed: {join_err}"),
        )),
    }
}

pub(crate) async fn post_open_resources_folder(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
) -> Result<StatusCode, ApiErr> {
    let ws = load_ws(&state, &workspace)?;
    let dir = ContextResourcesRegistry::resources_dir(&ws);
    fs::create_dir_all(&dir)
        .map_err(|e| ApiErr(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let status = if cfg!(target_os = "macos") {
        std::process::Command::new("open").arg(&dir).status()
    } else if cfg!(target_os = "windows") {
        std::process::Command::new("explorer").arg(&dir).status()
    } else {
        std::process::Command::new("xdg-open").arg(&dir).status()
    };

    match status {
        Ok(_) => Ok(StatusCode::NO_CONTENT),
        Err(e) => Err(ApiErr(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Could not open resources folder: {e}"),
        )),
    }
}

pub(crate) async fn post_search_context_resources(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
    Json(body): Json<SearchResourcesBody>,
) -> Result<Json<SearchResourcesResponseDto>, ApiErr> {
    let ws = load_ws(&state, &workspace)?;
    let global_cfg = GlobalConfig::load(&state.global_config_path)?;
    setup_api_err(&global_cfg.embeddings)?;
    let limit = body.limit.unwrap_or(8);
    let runtime = Arc::clone(&state.embedding_runtime);
    let config_path = state.global_config_path.clone();
    let query = body.query.clone();
    let result = tokio::task::spawn_blocking(
        move || -> engineer_core::error::Result<Vec<EnrichedSearchHit>> {
            let embedder = runtime
                .cache
                .get_or_build(&global_cfg.embeddings, &config_path)?;
            search_workspace_resources(
                &ws,
                &global_cfg.embeddings,
                Some(embedder.as_ref()),
                &query,
                limit,
            )
        },
    )
    .await;
    let hits = match result {
        Ok(Ok(hits)) => hits,
        Ok(Err(err)) => return Err(embedder_api_err(err)),
        Err(join_err) => {
            return Err(ApiErr(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Search worker failed: {join_err}"),
            ));
        }
    };
    Ok(Json(SearchResourcesResponseDto {
        query: body.query,
        hits,
    }))
}
