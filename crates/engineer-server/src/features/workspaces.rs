//! HTTP routes for workspace summaries, git status/branch switching, files,
//! workspace-level attachments, and interactive terminal lifecycle.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::extract::{Path as AxumPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use base64::Engine as _;
use engineer_core::config::{GlobalConfig, WorkspaceConfig};
use engineer_core::sessions::{
    delete_attachment, delete_workspace_file, list_attachments, list_workspace_files,
    resolve_attachment_path, resolve_workspace_file_path, save_attachment,
};
use engineer_core::state::{list_archived_work_items, list_work_items};
use serde::{Deserialize, Serialize};

use crate::features::sessions::{workspace_sessions_root, WORKSPACE_SESSION_KEY};
use crate::http::workspace::{
    attachment_response, detect_git_branch, load_ws, UploadAttachmentBody,
};
use crate::http::{lock_unpoisoned, ApiError};
use crate::{context_resources, git_worktree, pty, AppState};

pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route(
            "/api/workspaces",
            get(get_workspaces).post(crate::settings::create_workspace),
        )
        .route(
            "/api/workspaces/{workspace}/files",
            get(get_workspace_files),
        )
        .route(
            "/api/workspaces/{workspace}/files/{filename}",
            get(get_workspace_file).delete(delete_workspace_file_handler),
        )
        .route("/api/workspaces/{workspace}/git/init", post(init_git))
        .route("/api/workspaces/{workspace}/worktrees", post(chat_tree))
        .route(
            "/api/workspaces/jobs/{id}",
            get(crate::settings::workspace_job),
        )
        .route("/api/workspaces/{workspace}/git", get(get_workspace_git))
        .route(
            "/api/workspaces/{workspace}/git/diff",
            get(crate::context_resources::get_workspace_diff),
        )
        .route(
            "/api/workspaces/{workspace}/git/switch",
            post(post_switch_workspace_git),
        )
        .route(
            "/api/workspaces/{workspace}/attachments",
            post(post_workspace_attachment),
        )
        .route(
            "/api/workspaces/{workspace}/attachments/{filename}",
            get(get_workspace_attachment).delete(delete_workspace_attachment),
        )
        .route("/api/workspaces/{workspace}/terminals", get(list_terminals))
        .route(
            "/api/workspaces/{workspace}/terminals/{id}",
            delete(delete_terminal),
        )
}

#[derive(Debug, Serialize)]
pub(crate) struct TargetStatusDto {
    name: String,
    path: PathBuf,
    base_branch: String,
    current_branch: Option<String>,
    verify_cmd: Option<String>,
    exists: bool,
}

#[derive(Debug, Serialize)]
pub(crate) struct WorkspaceSummaryDto {
    pub(crate) id: String,
    pub(crate) artifacts_dir: PathBuf,
    pub(crate) active: bool,
    pub(crate) is_repo: bool,
    pub(crate) targets: Vec<TargetStatusDto>,
    pub(crate) github_projects: Vec<GitHubProjectDto>,
    pub(crate) dev_execution: engineer_core::config::DevExecutionConfig,
}

#[derive(Debug, Serialize)]
pub(crate) struct GitHubProjectDto {
    title: String,
    url: String,
}

#[derive(Debug, Serialize)]
pub(crate) struct WorkspaceFileDto {
    pub(crate) work_item_id: String,
    pub(crate) work_item_title: String,
    pub(crate) archived: bool,
    pub(crate) id: String,
    pub(crate) filename: String,
    pub(crate) relative_path: String,
    pub(crate) mime_type: String,
    pub(crate) size: u64,
    pub(crate) is_image: bool,
    pub(crate) modified_at: Option<String>,
    pub(crate) url: String,
}

#[derive(Debug, Serialize)]
pub(crate) struct WorkspaceFilesResponse {
    pub(crate) workspace: String,
    pub(crate) artifacts_dir: PathBuf,
    pub(crate) total_size: u64,
    pub(crate) files: Vec<WorkspaceFileDto>,
}

pub(crate) async fn get_workspaces(
    State(state): State<Arc<AppState>>,
) -> Result<Json<Vec<WorkspaceSummaryDto>>, ApiError> {
    let global = GlobalConfig::load(&state.global_config_path)?;
    let mut out = Vec::new();
    for (id, dir) in &global.workspaces {
        if let Ok(ws) = WorkspaceConfig::load_from_dir(dir) {
            let targets = ws
                .targets
                .iter()
                .map(|t| TargetStatusDto {
                    name: t.name.clone(),
                    path: t.path.clone(),
                    base_branch: t.base_branch.clone(),
                    current_branch: detect_git_branch(&t.path),
                    verify_cmd: t.verify_cmd.clone(),
                    exists: t.path.exists(),
                })
                .collect();
            out.push(WorkspaceSummaryDto {
                id: ws.id,
                artifacts_dir: ws.artifacts_dir,
                active: global.active_workspace.as_deref() == Some(id.as_str()),
                is_repo: ws
                    .targets
                    .first()
                    .is_some_and(|t| git_worktree::is_repo(&t.path)),
                targets,
                github_projects: ws
                    .github_projects
                    .into_iter()
                    .map(|project| GitHubProjectDto {
                        url: project.url(),
                        title: project.title,
                    })
                    .collect(),
                dev_execution: ws.dev_execution,
            });
        }
    }
    Ok(Json(out))
}

pub(crate) async fn post_workspace_attachment(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
    Json(body): Json<UploadAttachmentBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let root = workspace_sessions_root(&ws);
    let raw_b64 = body
        .data_base64
        .split_once(",")
        .map(|(_, b)| b)
        .unwrap_or(&body.data_base64);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(raw_b64.trim())
        .map_err(|e| ApiError::bad_request(format!("Invalid base64 payload: {e}")))?;
    let meta = save_attachment(&root, &body.filename, &bytes)?;
    let url = format!(
        "/api/workspaces/{}/attachments/{}",
        workspace, meta.filename
    );
    Ok(Json(serde_json::json!({
        "id": meta.id,
        "filename": meta.filename,
        "mime_type": meta.mime_type,
        "size": meta.size,
        "is_image": meta.is_image,
        "url": url,
    })))
}

#[derive(Debug, Deserialize)]
pub(crate) struct SwitchWorkspaceGitBody {
    #[serde(default)]
    branch: Option<String>,
    #[serde(default)]
    worktree_path: Option<String>,
    #[serde(default)]
    create: bool,
    confirmed_path: Option<String>,
    #[serde(default)]
    session_only: bool,
}

async fn init_git(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
) -> Result<Json<git_worktree::WorkspaceGitStatus>, ApiError> {
    {
        let _guard = lock_unpoisoned(&state.mutations);
        let ws = load_ws(&state, &workspace)?;
        let t = ws
            .targets
            .first()
            .ok_or_else(|| ApiError::bad_request("Choose a folder first"))?;
        git_worktree::initialize(&t.path, &t.base_branch).map_err(ApiError::conflict)?;
    }
    get_workspace_git(State(state), AxumPath(workspace)).await
}

#[derive(Deserialize)]
struct TreeRequest {
    branch: Option<String>,
    base: Option<String>,
    path: Option<String>,
}
async fn chat_tree(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
    Json(body): Json<TreeRequest>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    ws.targets
        .first()
        .ok_or_else(|| ApiError::bad_request("Choose a folder first"))?;
    let tree = tokio::task::spawn_blocking(move || {
        let t = &ws.targets[0];
        let path = match body.path {
            Some(path) => path,
            None => {
                let branch = body
                    .branch
                    .unwrap_or_else(|| format!("chat-{}", chrono::Utc::now().timestamp_micros()));
                git_worktree::chat_tree(
                    &t.path,
                    &ws.artifacts_dir.join(".worktrees/chats"),
                    &branch,
                    body.base.as_deref().unwrap_or(&t.base_branch),
                )?
                .to_string_lossy()
                .into_owned()
            }
        };
        git_worktree::switch_workspace_git(&t.path, None, Some(&path), false, None)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?
    .map_err(ApiError::conflict)?;
    Ok(Json(
        serde_json::json!({"path":tree.path,"branch":tree.branch}),
    ))
}

pub(crate) async fn get_workspace_git(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
) -> Result<Json<git_worktree::WorkspaceGitStatus>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let Some(target) = ws.targets.first() else {
        return Ok(Json(git_worktree::WorkspaceGitStatus {
            is_repo: false,
            target_name: String::new(),
            path: String::new(),
            base_branch: String::new(),
            current_branch: None,
            dirty: false,
            branches: Vec::new(),
            worktrees: Vec::new(),
        }));
    };
    Ok(Json(git_worktree::inspect_workspace_git(
        &target.path,
        &target.name,
        &target.base_branch,
    )))
}

pub(crate) async fn post_switch_workspace_git(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
    Json(body): Json<SwitchWorkspaceGitBody>,
) -> Result<Response, ApiError> {
    let _guard = lock_unpoisoned(&state.mutations);
    let mut ws = load_ws(&state, &workspace)?;
    let Some(target) = ws.targets.first_mut() else {
        return Err(ApiError::bad_request(
            "This workspace has no source folder configured".to_string(),
        ));
    };

    let outcome = match git_worktree::switch_workspace_git(
        &target.path,
        body.branch.as_deref(),
        body.worktree_path.as_deref(),
        body.create,
        body.confirmed_path.as_deref(),
    ) {
        Ok(outcome) => outcome,
        Err(git_worktree::SwitchError::Git(message)) => return Err(ApiError::conflict(message)),
        Err(git_worktree::SwitchError::Review {
            checkout,
            current,
            files,
        }) => {
            return Ok((
                StatusCode::CONFLICT,
                Json(serde_json::json!({
                    "error":"Review uncommitted changes before switching branches.",
                    "checkout":checkout,"current":current,"files":files
                })),
            )
                .into_response());
        }
    };

    target.base_branch = outcome.branch.clone();
    target.path = outcome.path.clone();
    let target_name = target.name.clone();
    let target_path = target.path.clone();
    let base_branch = target.base_branch.clone();
    if !body.session_only {
        ws.save()?;
    }

    Ok(Json(git_worktree::inspect_workspace_git(
        &target_path,
        &target_name,
        &base_branch,
    ))
    .into_response())
}

pub(crate) async fn get_workspace_attachment(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, filename)): AxumPath<(String, String)>,
) -> Result<Response, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let root = workspace_sessions_root(&ws);
    let path = resolve_attachment_path(&root, &filename)?;
    let bytes = std::fs::read(&path).map_err(|e| ApiError::internal(e.to_string()))?;
    Ok(attachment_response(&filename, bytes))
}

pub(crate) async fn delete_workspace_attachment(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, filename)): AxumPath<(String, String)>,
) -> Result<StatusCode, ApiError> {
    let _guard = lock_unpoisoned(&state.mutations);
    let ws = load_ws(&state, &workspace)?;
    let root = workspace_sessions_root(&ws);
    delete_attachment(&root, &filename)?;
    let _ = context_resources::unlink_if_linked(
        &ws,
        engineer_core::rag::ResourceSourceKind::Attachment,
        Path::new(&format!(".workspace/attachments/{filename}")),
    );
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn get_workspace_file(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, filename)): AxumPath<(String, String)>,
) -> Result<Response, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let root = workspace_sessions_root(&ws);
    let path = resolve_workspace_file_path(&root, &filename)?;
    let bytes = std::fs::read(&path).map_err(|e| ApiError::internal(e.to_string()))?;
    Ok(attachment_response(&filename, bytes))
}

pub(crate) async fn delete_workspace_file_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, filename)): AxumPath<(String, String)>,
) -> Result<StatusCode, ApiError> {
    let _guard = lock_unpoisoned(&state.mutations);
    let ws = load_ws(&state, &workspace)?;
    let root = workspace_sessions_root(&ws);
    delete_workspace_file(&root, &filename)?;
    let _ = context_resources::unlink_if_linked(
        &ws,
        engineer_core::rag::ResourceSourceKind::WorkspaceFile,
        Path::new(&format!(".workspace/{filename}")),
    );
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn get_workspace_files(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
) -> Result<Json<WorkspaceFilesResponse>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let active = list_work_items(&ws)?.into_iter().map(|item| (item, false));
    let archived = list_archived_work_items(&ws)?
        .into_iter()
        .map(|item| (item, true));

    let mut total_size = 0u64;
    let mut files = Vec::new();
    let ws_root = workspace_sessions_root(&ws);
    for file in list_workspace_files(&ws_root) {
        total_size = total_size.saturating_add(file.size);
        let modified_at = std::fs::metadata(&file.path)
            .and_then(|m| m.modified())
            .ok()
            .map(|t| chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339());
        let url = format!("/api/workspaces/{}/files/{}", ws.id, file.filename);
        files.push(WorkspaceFileDto {
            work_item_id: WORKSPACE_SESSION_KEY.to_string(),
            work_item_title: "Workspace chat".to_string(),
            archived: false,
            id: file.id,
            relative_path: format!(".workspace/{}", file.filename),
            filename: file.filename,
            mime_type: file.mime_type,
            size: file.size,
            is_image: file.is_image,
            modified_at,
            url,
        });
    }
    for att in list_attachments(&ws_root) {
        total_size = total_size.saturating_add(att.size);
        let modified_at = std::fs::metadata(&att.path)
            .and_then(|m| m.modified())
            .ok()
            .map(|t| chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339());
        let url = format!("/api/workspaces/{}/attachments/{}", ws.id, att.filename);
        files.push(WorkspaceFileDto {
            work_item_id: WORKSPACE_SESSION_KEY.to_string(),
            work_item_title: "Workspace chat".to_string(),
            archived: false,
            id: att.id,
            relative_path: format!(".workspace/attachments/{}", att.filename),
            filename: att.filename,
            mime_type: att.mime_type,
            size: att.size,
            is_image: att.is_image,
            modified_at,
            url,
        });
    }
    for (item, is_archived) in active.chain(archived) {
        let work_item_id = item.readme.meta.id.clone();
        let work_item_title = item.readme.meta.title.clone();
        let bucket = if is_archived {
            "archive"
        } else {
            "active-work"
        };
        for att in list_attachments(&item.dir) {
            total_size = total_size.saturating_add(att.size);
            let modified_at = std::fs::metadata(&att.path)
                .and_then(|m| m.modified())
                .ok()
                .map(|t| chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339());
            let url = format!(
                "/api/work-items/{}/attachments/{}?workspace={}",
                work_item_id, att.filename, ws.id
            );
            files.push(WorkspaceFileDto {
                work_item_id: work_item_id.clone(),
                work_item_title: work_item_title.clone(),
                archived: is_archived,
                id: att.id,
                relative_path: format!("{bucket}/{work_item_id}/attachments/{}", att.filename),
                filename: att.filename,
                mime_type: att.mime_type,
                size: att.size,
                is_image: att.is_image,
                modified_at,
                url,
            });
        }
    }
    files.sort_by(|a, b| {
        b.modified_at
            .cmp(&a.modified_at)
            .then_with(|| a.filename.cmp(&b.filename))
    });

    Ok(Json(WorkspaceFilesResponse {
        workspace: ws.id,
        artifacts_dir: ws.artifacts_dir,
        total_size,
        files,
    }))
}

async fn list_terminals(
    State(state): State<Arc<AppState>>,
    axum::extract::Path(workspace): axum::extract::Path<String>,
) -> Result<Json<Vec<pty::TerminalInfo>>, ApiError> {
    let _ws = load_ws(&state, &workspace)?;
    Ok(Json(state.terminal_hub.list_for_workspace(&workspace)))
}

async fn delete_terminal(
    State(state): State<Arc<AppState>>,
    axum::extract::Path((workspace, id)): axum::extract::Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    let _ws = load_ws(&state, &workspace)?;
    let _ = state.terminal_hub.kill(&workspace, &id);
    Ok(StatusCode::NO_CONTENT)
}
