use std::collections::HashSet;
use std::convert::Infallible;
use std::net::SocketAddr;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::Body;
use axum::extract::ws::WebSocketUpgrade;
use axum::extract::{DefaultBodyLimit, Path as AxumPath, Query, State};
use axum::http::{header, StatusCode, Uri};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post, put};
use axum::{Json, Router};
use base64::Engine as _;
use engineer_core::config::{GlobalConfig, WorkspaceConfig};
use engineer_core::error::EngineerError;
use engineer_core::execution::{
    load_execution_state, DiffStats, ExecState, WorkItemExecutionState,
};
use engineer_core::frontmatter::Document;
use engineer_core::manifest::build_context_manifest;
use engineer_core::playbook::{intake_prompt, workspace_prompt};
use engineer_core::rewind::{request_rewind, resolve_rewind};
use engineer_core::sessions::{
    create_session, create_session_with_metadata, create_session_with_mode, delete_attachment,
    delete_session, delete_workspace_file, detect_attachment_mime, get_session_record,
    list_attachments, list_sessions, list_workspace_files, read_session_log, reopen_session,
    resolve_attachment_path, resolve_workspace_file_path, save_attachment, set_session_archived,
    update_session_title, validate_session_id, SessionMode, SessionRecord, SessionStatus,
};
use engineer_core::state::{
    advance_work_item, append_revision_log, approve_work_item, bypass_triage_gate,
    check_stage_parity, create_work_item_with_options, list_archived_work_items,
    list_evidence_files, list_work_items, load_work_item, load_work_item_for_review,
    move_draft_to_planning, set_work_item_tags, sync_artifact_index, sync_brief_additional_notes,
    transition_ticket, Gate, ReadmeView, Stage, TaskAgentConfig, TicketMeta, TicketPriority,
    TicketSeverity, TicketStatus, WorkItem, WorkType, EVIDENCE_DIR,
};
use engineer_core::verify::{run_layer1_verify, run_layer1_verify_with_output};
use futures_util::stream::Stream;
use notify::{EventKind, RecursiveMode, Watcher};
use rust_embed::Embed;
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;

mod chat;
mod context_resources;
mod embeddings;
mod git_worktree;
mod github;
mod github_project;
mod instance;
mod mentions;
mod orchestrator;
mod pty;
mod settings;
mod usage;

#[derive(Embed)]
#[folder = "../../web/dist"]
struct WebAssets;

struct AppState {
    pub global_config_path: PathBuf,
    pub hub: Arc<pty::SessionHub>,
    pub terminal_hub: Arc<pty::TerminalHub>,
    pub chat_hub: Arc<chat::ChatHub>,
    pub orchestrator: Arc<orchestrator::Orchestrator>,
    pub model_cache: tokio::sync::Mutex<std::collections::HashMap<String, Vec<chat::ModelOption>>>,
    verification_runs: Arc<Mutex<HashSet<PathBuf>>>,
    mutations: Mutex<()>,
    github_error: Mutex<Option<String>>,
    github_changed: tokio::sync::Notify,
    github_cursors: tokio::sync::Mutex<github::Cursors>,
    mention_issues: Arc<github::IssueCache>,
    limits_cache: tokio::sync::Mutex<Option<(std::time::Instant, usage::AgentLimitsResponseDto)>>,
    rag_sync_in_flight: Mutex<HashSet<String>>,
    embedding_runtime: Arc<embeddings::EmbeddingRuntime>,
}

#[derive(Debug, Serialize)]
struct TargetStatusDto {
    name: String,
    path: PathBuf,
    base_branch: String,
    current_branch: Option<String>,
    verify_cmd: Option<String>,
    exists: bool,
}

/// Reads the currently checked-out git branch for a repo or worktree directory.
fn detect_git_branch(path: &Path) -> Option<String> {
    if !path.exists() {
        return None;
    }
    let dot_git = path.join(".git");
    if dot_git.is_dir() {
        if let Ok(head) = std::fs::read_to_string(dot_git.join("HEAD")) {
            let trimmed = head.trim();
            if let Some(branch) = trimmed.strip_prefix("ref: refs/heads/") {
                if !branch.is_empty() {
                    return Some(branch.to_string());
                }
            }
            if trimmed.len() >= 7 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
                return Some(trimmed[..7].to_string());
            }
        }
    }
    let output = std::process::Command::new("git")
        .args([
            "-C",
            &path.to_string_lossy(),
            "rev-parse",
            "--abbrev-ref",
            "HEAD",
        ])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let branch = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if branch.is_empty() {
        return None;
    }
    if branch == "HEAD" {
        let short = std::process::Command::new("git")
            .args([
                "-C",
                &path.to_string_lossy(),
                "rev-parse",
                "--short",
                "HEAD",
            ])
            .output()
            .ok()?;
        if short.status.success() {
            let sha = String::from_utf8_lossy(&short.stdout).trim().to_string();
            if !sha.is_empty() {
                return Some(sha);
            }
        }
    }
    Some(branch)
}

#[derive(Debug, Serialize)]
struct WorkspaceSummaryDto {
    id: String,
    artifacts_dir: PathBuf,
    active: bool,
    targets: Vec<TargetStatusDto>,
    github_projects: Vec<GitHubProjectDto>,
    dev_execution: engineer_core::config::DevExecutionConfig,
}

#[derive(Debug, Serialize)]
struct GitHubProjectDto {
    title: String,
    url: String,
}

#[derive(Debug, Serialize)]
struct WorkspaceMetricsDto {
    id: String,
    active: bool,
    targets_count: usize,
    missing_targets_count: usize,
    work_items_total: usize,
    drafts_count: usize,
    archived_count: usize,
    awaiting_approval_count: usize,
    rewind_required_count: usize,
    tickets_total: usize,
    tickets_done: usize,
    tickets_in_progress: usize,
    tickets_awaiting_review: usize,
    tickets_blocked: usize,
    sessions_total: usize,
    sessions_running: usize,
    files_changed: usize,
    additions: usize,
    deletions: usize,
}

#[derive(Debug, Serialize)]
struct RunnerMetricsDto {
    runner: String,
    total_sessions: usize,
    running_sessions: usize,
    chat_sessions: usize,
    terminal_sessions: usize,
}

#[derive(Debug, Serialize)]
struct DashboardSessionDto {
    id: String,
    workspace: String,
    work_item_id: String,
    work_item_title: String,
    stage: Option<Stage>,
    ticket: Option<String>,
    runner: String,
    mode: SessionMode,
    status: SessionStatus,
    created_at: String,
}

#[derive(Debug, Serialize)]
struct DashboardAttentionDto {
    key: String,
    kind: String, // "gate" | "rewind" | "blocked" | "review"
    title: String,
    subtitle: String,
    badge: String,
    workspace: String,
    item_id: String,
}

#[derive(Debug, Serialize)]
struct DashboardSummaryDto {
    workspaces: Vec<WorkspaceMetricsDto>,
    runners: Vec<RunnerMetricsDto>,
    recent_sessions: Vec<DashboardSessionDto>,
    ai_usage: usage::AiUsageSummaryDto,
    features_count: usize,
    issues_count: usize,
    delivered_count: usize,
    tickets_running: usize,
    tickets_merged: usize,
    stage_counts: std::collections::BTreeMap<String, usize>,
    attention_queue: Vec<DashboardAttentionDto>,
}

#[derive(Debug, Serialize)]
struct AttachmentDto {
    id: String,
    filename: String,
    mime_type: String,
    size: u64,
    is_image: bool,
}

#[derive(Debug, Serialize)]
struct WorkItemSummaryDto {
    id: String,
    title: String,
    #[serde(rename = "type")]
    work_type: WorkType,
    stage: Stage,
    gate: Gate,
    rewind_target: Option<Stage>,
    active_ticket: Option<String>,
    archived: bool,
    draft: bool,
    tags: Vec<String>,
    github_linked: bool,
    sequence_active: bool,
    artifacts: Vec<String>,
    attachments: Vec<AttachmentDto>,
    tickets: Vec<String>,
    ticket_errors: Vec<String>,
}

#[derive(Debug, Serialize)]
struct WorkspaceFileDto {
    work_item_id: String,
    work_item_title: String,
    archived: bool,
    id: String,
    filename: String,
    relative_path: String,
    mime_type: String,
    size: u64,
    is_image: bool,
    modified_at: Option<String>,
    url: String,
}

#[derive(Debug, Serialize)]
struct WorkspaceFilesResponse {
    workspace: String,
    artifacts_dir: PathBuf,
    total_size: u64,
    files: Vec<WorkspaceFileDto>,
}

#[derive(Debug, Deserialize)]
struct MentionQuery {
    q: Option<String>,
}

#[derive(Debug, Serialize)]
struct MentionFilesResponse {
    files: Vec<mentions::MentionItem>,
}

#[derive(Debug, Serialize)]
struct MentionIssuesResponse {
    issues: Vec<mentions::MentionItem>,
}

#[derive(Debug, Serialize)]
struct TicketCardDto {
    id: String,
    file: String,
    parent_id: String,
    parent_title: String,
    title: String,
    status: TicketStatus,
    board_stage: Stage,
    target_repo: String,
    target_paths: Vec<String>,
    depends_on: Vec<String>,
    priority: TicketPriority,
    severity: TicketSeverity,
    order: Option<u32>,
    auto_work: bool,
    agent_config: TaskAgentConfig,
    exec_state: ExecState,
    has_worktree: bool,
    work_branch: Option<String>,
    session_id: Option<String>,
    last_error: Option<String>,
    diff_stats: Option<DiffStats>,
}

#[derive(Debug, Deserialize)]
struct WorkspaceQuery {
    workspace: String,
}

#[derive(Debug, Deserialize)]
struct ArtifactQuery {
    workspace: String,
    file: String,
}

#[derive(Debug, Deserialize)]
struct PtyQuery {
    workspace: String,
    runner: Option<String>,
    item: Option<String>,
    ticket: Option<String>,
    resume: Option<bool>,
    resume_session: Option<String>,
    work_scope: Option<bool>,
    attach: Option<String>,
    model: Option<String>,
    thinking_level: Option<String>,
    scope: Option<String>,
    purpose: Option<String>,
    title: Option<String>,
}

#[derive(Debug, Deserialize)]
struct CreateWorkspaceSessionBody {
    runner: Option<String>,
    title: Option<String>,
    purpose: Option<String>,
}

#[derive(Debug, Deserialize)]
struct UpdateSessionTitleBody {
    title: String,
}

#[derive(Debug, Deserialize)]
struct ArchiveSessionBody {
    archived: bool,
}

#[derive(Debug, Deserialize)]
struct BatchCreateWorkItemsBody {
    items: Vec<CreateWorkItemBody>,
}

#[derive(Debug, Deserialize)]
struct TicketStatusBody {
    status: TicketStatus,
}

#[derive(Debug, Deserialize)]
struct CreateWorkItemBody {
    id: String,
    title: String,
    #[serde(rename = "type")]
    work_type: WorkType,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    tags: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct UpdateTagsBody {
    tags: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct SaveArtifactBody {
    file: String,
    content: String,
}

#[derive(Debug, Deserialize)]
struct SaveReadmeBody {
    title: String,
    active_ticket: Option<String>,
    description: String,
    explanation: String,
    artifact_index: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct RewindResolveBody {
    apply: bool,
}

/// Builds the axum Router for the local Control Plane UI and API.
pub fn build_router(global_config_path: PathBuf) -> Router {
    router(app_state(global_config_path))
}

fn app_state(global_config_path: PathBuf) -> Arc<AppState> {
    let chat_hub = Arc::new(chat::ChatHub::default());
    let orchestrator = Arc::new(orchestrator::Orchestrator::new(
        global_config_path.clone(),
        Arc::clone(&chat_hub),
    ));
    Arc::new(AppState {
        global_config_path,
        hub: Arc::new(pty::SessionHub::default()),
        terminal_hub: Arc::new(pty::TerminalHub::default()),
        chat_hub,
        orchestrator,
        model_cache: tokio::sync::Mutex::default(),
        verification_runs: Arc::new(Mutex::new(HashSet::new())),
        mutations: Mutex::new(()),
        github_error: Mutex::new(None),
        github_changed: tokio::sync::Notify::new(),
        github_cursors: tokio::sync::Mutex::default(),
        mention_issues: Arc::new(github::IssueCache::default()),
        limits_cache: tokio::sync::Mutex::new(None),
        rag_sync_in_flight: Mutex::new(HashSet::new()),
        embedding_runtime: Arc::new(embeddings::EmbeddingRuntime::default()),
    })
}

fn router(state: Arc<AppState>) -> Router {
    Router::new()
        .route(
            "/api/workspaces",
            get(get_workspaces).post(settings::create_workspace),
        )
        .route("/api/pick-folder", post(settings::pick_folder_global))
        .route("/api/dashboard", get(get_dashboard))
        .route("/api/agents/limits", get(get_agent_limits))
        .route(
            "/api/settings",
            get(settings::get_settings).put(settings::put_settings),
        )
        .route(
            "/api/settings/embeddings",
            get(embeddings::get_embedding_settings).put(embeddings::put_embedding_settings),
        )
        .route(
            "/api/settings/embeddings/download",
            post(embeddings::post_download_embedding_model),
        )
        .route(
            "/api/settings/embeddings/remove",
            post(embeddings::post_remove_embedding_model),
        )
        .route(
            "/api/settings/embeddings/cloud-endpoints",
            post(embeddings::post_cloud_endpoint),
        )
        .route(
            "/api/settings/embeddings/cloud-endpoints/{id}/activate",
            post(embeddings::post_activate_cloud_endpoint),
        )
        .route(
            "/api/settings/embeddings/cloud-endpoints/{id}",
            axum::routing::delete(embeddings::delete_cloud_endpoint),
        )
        .route(
            "/api/settings/embeddings/test",
            post(embeddings::post_test_embedding),
        )
        .route(
            "/api/settings/agents/{id}/models",
            get(settings::get_agent_models),
        )
        .route(
            "/api/settings/gcloud/status",
            get(settings::get_gcloud_status),
        )
        .route(
            "/api/settings/gcloud/login",
            post(settings::post_gcloud_login),
        )
        .route(
            "/api/settings/sql-mcp/credentials",
            post(settings::create_sql_credential),
        )
        .route(
            "/api/settings/sql-mcp/credentials/{id}",
            put(settings::update_sql_credential).delete(settings::delete_sql_credential),
        )
        .route(
            "/api/settings/sql-mcp/credentials/{id}/test",
            post(settings::test_sql_credential),
        )
        .route(
            "/api/workspaces/{workspace}",
            axum::routing::delete(settings::delete_workspace),
        )
        .route(
            "/api/workspaces/{workspace}/settings",
            put(settings::put_workspace_settings),
        )
        .route(
            "/api/workspaces/{workspace}/pick-folder",
            post(settings::pick_folder),
        )
        .route(
            "/api/workspaces/{workspace}/open-folder",
            post(settings::open_workspace_folder),
        )
        .route(
            "/api/workspaces/{workspace}/folder-repository",
            post(github::folder_repository),
        )
        .route(
            "/api/workspaces/{workspace}/files",
            get(get_workspace_files),
        )
        .route(
            "/api/workspaces/{workspace}/files/{filename}",
            get(get_workspace_file).delete(delete_workspace_file_handler),
        )
        .route(
            "/api/workspaces/{workspace}/directory",
            get(context_resources::get_directory),
        )
        .route(
            "/api/workspaces/{workspace}/directory/file",
            get(context_resources::get_directory_file),
        )
        .route(
            "/api/workspaces/{workspace}/context-resources",
            get(context_resources::get_context_resources),
        )
        .route(
            "/api/workspaces/{workspace}/context-resources/upload",
            post(context_resources::post_upload_context_resource),
        )
        .route(
            "/api/workspaces/{workspace}/context-resources/link",
            post(context_resources::post_link_context_resource),
        )
        .route(
            "/api/workspaces/{workspace}/context-resources/prune-missing",
            post(context_resources::post_prune_missing),
        )
        .route(
            "/api/workspaces/{workspace}/context-resources/sync",
            post(context_resources::post_sync_context_resources),
        )
        .route(
            "/api/workspaces/{workspace}/context-resources/vector-log",
            get(context_resources::get_vector_log),
        )
        .route(
            "/api/workspaces/{workspace}/context-resources/open-folder",
            post(context_resources::post_open_resources_folder),
        )
        .route(
            "/api/workspaces/{workspace}/context-resources/search",
            post(context_resources::post_search_context_resources),
        )
        .route(
            "/api/workspaces/{workspace}/context-resources/{id}",
            axum::routing::delete(context_resources::delete_context_resource),
        )
        .route(
            "/api/workspaces/{workspace}/mention-files",
            get(get_workspace_mention_files),
        )
        .route(
            "/api/workspaces/{workspace}/mention-issues",
            get(get_workspace_mention_issues),
        )
        .route(
            "/api/workspaces/{workspace}/sessions",
            get(get_workspace_sessions).post(post_workspace_session),
        )
        .route(
            "/api/workspaces/{workspace}/sessions/{sid}",
            axum::routing::delete(delete_workspace_session),
        )
        .route(
            "/api/workspaces/{workspace}/sessions/{sid}/chat",
            get(get_workspace_session_chat),
        )
        .route(
            "/api/workspaces/{workspace}/sessions/{sid}/usage",
            get(get_workspace_session_usage),
        )
        .route(
            "/api/workspaces/{workspace}/sessions/{sid}/title",
            put(put_workspace_session_title),
        )
        .route(
            "/api/workspaces/{workspace}/sessions/{sid}/archive",
            put(put_workspace_session_archive),
        )
        .route(
            "/api/workspaces/{workspace}/sessions/{sid}/kill",
            post(post_kill_workspace_session),
        )
        .route(
            "/api/workspaces/{workspace}/attachments",
            post(post_workspace_attachment),
        )
        .route("/api/workspaces/{workspace}/git", get(get_workspace_git))
        .route(
            "/api/workspaces/{workspace}/git/diff",
            get(context_resources::get_workspace_diff),
        )
        .route(
            "/api/workspaces/{workspace}/git/switch",
            post(post_switch_workspace_git),
        )
        .route(
            "/api/workspaces/{workspace}/attachments/{filename}",
            get(get_workspace_attachment).delete(delete_workspace_attachment),
        )
        .route(
            "/api/workspaces/{workspace}/work-items/batch",
            post(post_work_items_batch),
        )
        .route(
            "/api/workspaces/{workspace}/drafts/refresh",
            post(github::refresh),
        )
        .route("/api/work-items/{id}/plan", post(post_plan))
        .route("/api/work-items/{id}/tags", put(put_work_item_tags))
        .route(
            "/api/workspaces/{workspace}/work-items/{id}/github/refresh",
            post(github::refresh_issue),
        )
        .route("/api/work-items", get(get_work_items).post(post_work_item))
        .route("/api/tickets", get(get_tickets))
        .route(
            "/api/work-items/{id}/tickets/{file}/status",
            post(post_ticket_status),
        )
        .route("/api/work-items/{id}/execution", get(get_execution))
        .route(
            "/api/work-items/{id}/execution/start",
            post(post_execution_start),
        )
        .route(
            "/api/work-items/{id}/execution/pause",
            post(post_execution_pause),
        )
        .route(
            "/api/work-items/{id}/tickets/{ticket}/meta",
            patch(patch_ticket_meta),
        )
        .route(
            "/api/work-items/{id}/tickets/{ticket}/diff",
            get(get_ticket_diff),
        )
        .route(
            "/api/work-items/{id}/tickets/{ticket}/approve-merge",
            post(post_approve_merge),
        )
        .route(
            "/api/work-items/{id}/tickets/{ticket}/request-changes",
            post(post_request_changes),
        )
        .route(
            "/api/work-items/{id}/tickets/{ticket}/resume",
            post(post_resume_ticket),
        )
        .route(
            "/api/work-items/{id}/tickets/{ticket}/fail-verification",
            post(post_fail_verification),
        )
        .route("/api/work-items/{id}/rewind", post(post_rewind_request))
        .route("/api/work-items/{id}/manifest", get(get_manifest))
        .route(
            "/api/work-items/{id}/readme",
            get(get_readme).put(put_readme),
        )
        .route(
            "/api/work-items/{id}/artifact",
            get(get_artifact).put(put_artifact),
        )
        .route("/api/work-items/{id}/approve", post(post_approve))
        .route("/api/work-items/{id}/advance", post(post_advance))
        .route(
            "/api/work-items/{id}/approve-advance",
            post(post_approve_advance),
        )
        .route("/api/work-items/{id}/bypass", post(post_bypass))
        .route(
            "/api/work-items/{id}/rewind-resolve",
            post(post_rewind_resolve),
        )
        .route("/api/work-items/{id}/verify", post(post_verify))
        .route(
            "/api/work-items/{id}/verify/stream",
            post(post_verify_stream),
        )
        .route("/api/work-items/{id}/sessions", get(get_sessions))
        .route(
            "/api/work-items/{id}/sessions/{sid}/log",
            get(get_session_log),
        )
        .route(
            "/api/work-items/{id}/sessions/{sid}/chat",
            get(get_session_chat),
        )
        .route(
            "/api/work-items/{id}/sessions/{sid}/usage",
            get(get_session_usage),
        )
        .route(
            "/api/work-items/{id}/sessions/{sid}/kill",
            post(post_kill_session),
        )
        .route(
            "/api/work-items/{id}/attachments",
            post(post_attachment).layer(DefaultBodyLimit::max(32 * 1024 * 1024)),
        )
        .route(
            "/api/work-items/{id}/attachments/{filename}",
            get(get_attachment).delete(delete_attachment_handler),
        )
        .route("/api/events", get(sse_events))
        .route("/api/pty", get(ws_pty))
        .route("/api/terminal", get(ws_terminal))
        .route("/api/workspaces/{workspace}/terminals", get(list_terminals))
        .route(
            "/api/workspaces/{workspace}/terminals/{id}",
            axum::routing::delete(delete_terminal),
        )
        .route("/api/chat", get(ws_chat))
        .layer(axum::middleware::from_fn(origin_guard))
        .fallback(serve_static)
        .with_state(state)
}

fn is_local_origin(origin: &str) -> bool {
    let trimmed = origin.trim();
    let Some(rest) = trimmed
        .strip_prefix("http://")
        .or_else(|| trimmed.strip_prefix("https://"))
    else {
        return false;
    };
    let host_port = rest.split('/').next().unwrap_or("");
    let host = if let Some(after_bracket) = host_port.strip_prefix('[') {
        after_bracket.split(']').next().unwrap_or("")
    } else {
        host_port.split(':').next().unwrap_or("")
    };
    matches!(host, "127.0.0.1" | "localhost" | "::1")
}

async fn origin_guard(req: axum::extract::Request, next: axum::middleware::Next) -> Response {
    if let Some(origin) = req
        .headers()
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
    {
        if !is_local_origin(origin) {
            return (
                StatusCode::FORBIDDEN,
                "Cross-origin requests to the local Control Plane are forbidden",
            )
                .into_response();
        }
    }
    next.run(req).await
}

/// Starts the local Control Plane HTTP + WebSocket server.
/// If another `engineer ui` instance is already listening on `addr`, it is stopped gracefully
/// so the latest terminal takes over cleanly.
pub async fn serve(global_config_path: PathBuf, addr: SocketAddr) -> Result<(), std::io::Error> {
    let (listener, _pid_guard) = instance::bind_with_takeover(&global_config_path, addr).await?;
    println!("Control Plane UI running at http://{addr}");
    let state = app_state(global_config_path);
    state.orchestrator.recover_on_startup().await;
    let github_listener = tokio::spawn(github::listen(state.clone()));

    let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();
    let mut server = tokio::spawn(async move {
        axum::serve(listener, router(state))
            .with_graceful_shutdown(async move {
                let _ = shutdown_rx.await;
            })
            .await
    });

    let result = tokio::select! {
        res = &mut server => {
            res.unwrap_or_else(|e| Err(std::io::Error::other(e.to_string())))
        }
        () = instance::shutdown_signal() => {
            let _ = shutdown_tx.send(());
            // Give in-flight requests a short window to finish, then force-close
            // long-lived SSE (/api/events) and WebSocket (/api/pty, /api/chat) connections.
            match tokio::time::timeout(Duration::from_millis(400), &mut server).await {
                Ok(res) => res.unwrap_or_else(|e| Err(std::io::Error::other(e.to_string()))),
                Err(_) => {
                    server.abort();
                    Ok(())
                }
            }
        }
    };

    github_listener.abort();
    result
}

async fn get_workspaces(
    State(state): State<Arc<AppState>>,
) -> Result<Json<Vec<WorkspaceSummaryDto>>, ApiErr> {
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

async fn get_dashboard(
    State(state): State<Arc<AppState>>,
) -> Result<Json<DashboardSummaryDto>, ApiErr> {
    let global = GlobalConfig::load(&state.global_config_path)?;
    let mut workspaces = Vec::new();
    let mut runner_map: std::collections::BTreeMap<String, RunnerMetricsDto> =
        std::collections::BTreeMap::new();
    let mut recent_sessions: Vec<DashboardSessionDto> = Vec::new();
    let mut usage_inputs: Vec<(String, String, String, PathBuf, SessionRecord)> = Vec::new();
    let mut features_count = 0usize;
    let mut issues_count = 0usize;
    let mut delivered_count = 0usize;
    let mut tickets_running = 0usize;
    let mut tickets_merged = 0usize;
    let mut stage_counts: std::collections::BTreeMap<String, usize> =
        std::collections::BTreeMap::new();
    let mut attention_queue: Vec<DashboardAttentionDto> = Vec::new();

    for (id, dir) in &global.workspaces {
        let Ok(ws) = WorkspaceConfig::load_from_dir(dir) else {
            continue;
        };
        let active = global.active_workspace.as_deref() == Some(id.as_str());
        let targets_count = ws.targets.len();
        let missing_targets_count = ws.targets.iter().filter(|t| !t.path.exists()).count();

        let mut work_items_total = 0usize;
        let mut drafts_count = 0usize;
        let mut archived_count = 0usize;
        let mut awaiting_approval_count = 0usize;
        let mut rewind_required_count = 0usize;
        let mut tickets_total = 0usize;
        let mut tickets_done = 0usize;
        let mut tickets_in_progress = 0usize;
        let mut tickets_awaiting_review = 0usize;
        let mut tickets_blocked = 0usize;
        let mut sessions_total = 0usize;
        let mut sessions_running = 0usize;
        let mut files_changed = 0usize;
        let mut additions = 0usize;
        let mut deletions = 0usize;

        if let Ok(board_items) = list_board_items(&ws) {
            for (item, archived) in board_items {
                if archived {
                    archived_count += 1;
                } else if item.readme.meta.draft {
                    drafts_count += 1;
                } else {
                    work_items_total += 1;
                    match item.readme.meta.work_type {
                        WorkType::Feature => features_count += 1,
                        WorkType::Issue => issues_count += 1,
                    }
                    if item.readme.meta.stage == Stage::Delivery {
                        delivered_count += 1;
                    }
                    let stage_key = serde_json::to_value(item.readme.meta.stage)
                        .ok()
                        .and_then(|v| v.as_str().map(str::to_string))
                        .unwrap_or_else(|| format!("{:?}", item.readme.meta.stage).to_lowercase());
                    *stage_counts.entry(stage_key).or_insert(0) += 1;

                    match item.readme.meta.gate {
                        Gate::AwaitingApproval => {
                            awaiting_approval_count += 1;
                            attention_queue.push(DashboardAttentionDto {
                                key: format!("gate-{id}-{}", item.readme.meta.id),
                                kind: "gate".to_string(),
                                title: if item.readme.meta.title.is_empty() {
                                    item.readme.meta.id.clone()
                                } else {
                                    item.readme.meta.title.clone()
                                },
                                subtitle: format!("{id} · {:?}", item.readme.meta.stage),
                                badge: "Approve gate".to_string(),
                                workspace: id.clone(),
                                item_id: item.readme.meta.id.clone(),
                            });
                        }
                        Gate::RewindRequired => {
                            rewind_required_count += 1;
                            attention_queue.push(DashboardAttentionDto {
                                key: format!("rewind-{id}-{}", item.readme.meta.id),
                                kind: "rewind".to_string(),
                                title: if item.readme.meta.title.is_empty() {
                                    item.readme.meta.id.clone()
                                } else {
                                    item.readme.meta.title.clone()
                                },
                                subtitle: format!("{id} · Rewind"),
                                badge: "Rewind".to_string(),
                                workspace: id.clone(),
                                item_id: item.readme.meta.id.clone(),
                            });
                        }
                        _ => {}
                    }
                }

                if !item.readme.meta.draft {
                    let exec_state_doc = load_execution_state(&item.dir).unwrap_or_default();
                    if let Ok(tickets) = item.read_tickets() {
                        for ticket in tickets.into_iter().filter_map(Result::ok) {
                            let (_, doc) = ticket;
                            tickets_total += 1;
                            match doc.meta.status {
                                TicketStatus::Done => tickets_done += 1,
                                TicketStatus::InProgress => tickets_in_progress += 1,
                                TicketStatus::Verification => tickets_awaiting_review += 1,
                                TicketStatus::Ready => {}
                            }
                            if let Some(t_exec) = exec_state_doc.tickets.get(&doc.meta.id) {
                                let title = doc
                                    .body
                                    .lines()
                                    .find_map(|l| l.trim().strip_prefix("# "))
                                    .unwrap_or(&doc.meta.id)
                                    .to_string();
                                match t_exec.exec_state {
                                    ExecState::Running | ExecState::Queued => {
                                        tickets_running += 1;
                                    }
                                    ExecState::Merged => {
                                        tickets_merged += 1;
                                    }
                                    ExecState::AwaitingReview => {
                                        if doc.meta.status != TicketStatus::Verification {
                                            tickets_awaiting_review += 1;
                                        }
                                        attention_queue.push(DashboardAttentionDto {
                                            key: format!(
                                                "review-{id}-{}-{}",
                                                item.readme.meta.id, doc.meta.id
                                            ),
                                            kind: "review".to_string(),
                                            title,
                                            subtitle: format!("{id} · {}", item.readme.meta.title),
                                            badge: "Review diff".to_string(),
                                            workspace: id.clone(),
                                            item_id: item.readme.meta.id.clone(),
                                        });
                                    }
                                    ExecState::Failed
                                    | ExecState::Conflict
                                    | ExecState::Interrupted => {
                                        tickets_blocked += 1;
                                        let badge = match t_exec.exec_state {
                                            ExecState::Conflict => "Conflict",
                                            ExecState::Failed => "Failed",
                                            _ => "Interrupted",
                                        };
                                        attention_queue.push(DashboardAttentionDto {
                                            key: format!(
                                                "blocked-{id}-{}-{}",
                                                item.readme.meta.id, doc.meta.id
                                            ),
                                            kind: "blocked".to_string(),
                                            title,
                                            subtitle: format!("{id} · {}", item.readme.meta.title),
                                            badge: badge.to_string(),
                                            workspace: id.clone(),
                                            item_id: item.readme.meta.id.clone(),
                                        });
                                    }
                                    _ => {}
                                }
                                if let Some(diff) = &t_exec.diff_stats {
                                    files_changed += diff.files_changed as usize;
                                    additions += diff.additions as usize;
                                    deletions += diff.deletions as usize;
                                }
                            }
                        }
                    }
                }

                if let Ok(sessions) = list_sessions(&item.dir) {
                    for s in sessions {
                        usage_inputs.push((
                            id.clone(),
                            item.readme.meta.id.clone(),
                            item.readme.meta.title.clone(),
                            item.dir.clone(),
                            s.clone(),
                        ));
                        sessions_total += 1;
                        let is_running = s.status == SessionStatus::Running;
                        if is_running {
                            sessions_running += 1;
                        }
                        let entry = runner_map.entry(s.runner.clone()).or_insert_with(|| {
                            RunnerMetricsDto {
                                runner: s.runner.clone(),
                                total_sessions: 0,
                                running_sessions: 0,
                                chat_sessions: 0,
                                terminal_sessions: 0,
                            }
                        });
                        entry.total_sessions += 1;
                        if is_running {
                            entry.running_sessions += 1;
                        }
                        match s.mode {
                            SessionMode::Chat => entry.chat_sessions += 1,
                            SessionMode::Terminal => entry.terminal_sessions += 1,
                        }
                        recent_sessions.push(DashboardSessionDto {
                            id: s.id,
                            workspace: id.clone(),
                            work_item_id: item.readme.meta.id.clone(),
                            work_item_title: item.readme.meta.title.clone(),
                            stage: s.stage,
                            ticket: s.ticket,
                            runner: s.runner,
                            mode: s.mode,
                            status: s.status,
                            created_at: s.created_at,
                        });
                    }
                }
            }
        }

        workspaces.push(WorkspaceMetricsDto {
            id: id.clone(),
            active,
            targets_count,
            missing_targets_count,
            work_items_total,
            drafts_count,
            archived_count,
            awaiting_approval_count,
            rewind_required_count,
            tickets_total,
            tickets_done,
            tickets_in_progress,
            tickets_awaiting_review,
            tickets_blocked,
            sessions_total,
            sessions_running,
            files_changed,
            additions,
            deletions,
        });
    }

    let mut runners: Vec<RunnerMetricsDto> = runner_map.into_values().collect();
    runners.sort_by(|a, b| {
        b.total_sessions
            .cmp(&a.total_sessions)
            .then_with(|| a.runner.cmp(&b.runner))
    });

    recent_sessions.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    recent_sessions.truncate(15);

    let usage_refs: Vec<usage::SessionUsageInput<'_>> = usage_inputs
        .iter()
        .map(
            |(ws_id, item_id, item_title, item_dir, rec)| usage::SessionUsageInput {
                workspace: ws_id,
                work_item_id: item_id,
                work_item_title: item_title,
                item_dir,
                record: rec,
            },
        )
        .collect();
    let ai_usage = usage::aggregate_engineer_usage(&usage_refs);

    Ok(Json(DashboardSummaryDto {
        workspaces,
        runners,
        recent_sessions,
        ai_usage,
        features_count,
        issues_count,
        delivered_count,
        tickets_running,
        tickets_merged,
        stage_counts,
        attention_queue,
    }))
}

#[derive(Debug, Deserialize)]
struct LimitsQuery {
    #[serde(default)]
    refresh: Option<bool>,
}

async fn get_agent_limits(
    State(state): State<Arc<AppState>>,
    Query(q): Query<LimitsQuery>,
) -> Result<Json<usage::AgentLimitsResponseDto>, ApiErr> {
    let force = q.refresh.unwrap_or(false);
    if !force {
        let guard = state.limits_cache.lock().await;
        if let Some((fetched_at, cached)) = guard.as_ref() {
            if fetched_at.elapsed() < Duration::from_secs(60) {
                return Ok(Json(cached.clone()));
            }
        }
    }

    let global = GlobalConfig::load(&state.global_config_path)?;
    let fresh = usage::collect_all_agent_limits(&global).await;
    {
        let mut guard = state.limits_cache.lock().await;
        *guard = Some((std::time::Instant::now(), fresh.clone()));
    }
    Ok(Json(fresh))
}

fn list_board_items(ws: &WorkspaceConfig) -> Result<Vec<(WorkItem, bool)>, ApiErr> {
    let active = list_work_items(ws)?;
    let archived = list_archived_work_items(ws)?;
    let active_ids: std::collections::HashSet<_> =
        active.iter().map(|item| &item.readme.meta.id).collect();
    let archived = archived
        .into_iter()
        .filter(|item| !active_ids.contains(&item.readme.meta.id))
        .map(|item| (item, true))
        .collect::<Vec<_>>();
    Ok(active
        .into_iter()
        .map(|item| (item, false))
        .chain(archived)
        .collect())
}

async fn get_work_items(
    State(state): State<Arc<AppState>>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<Vec<WorkItemSummaryDto>>, ApiErr> {
    let ws = load_ws(&state, &q.workspace)?;
    let items = list_board_items(&ws)?
        .into_iter()
        .map(|(item, archived)| summarize_item(&item, archived))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Json(items))
}

async fn get_tickets(
    State(state): State<Arc<AppState>>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<Vec<TicketCardDto>>, ApiErr> {
    let ws = load_ws(&state, &q.workspace)?;
    let mut out = Vec::new();
    for (item, _) in list_board_items(&ws)? {
        if item.readme.meta.draft {
            continue;
        }
        let parent_id = item.readme.meta.id.clone();
        let parent_title = item.readme.meta.title.clone();
        let exec_state_doc = load_execution_state(&item.dir).unwrap_or_default();
        for (file, doc) in item.read_tickets()?.into_iter().filter_map(Result::ok) {
            let board_stage = match doc.meta.status {
                TicketStatus::Ready => Stage::Tickets,
                TicketStatus::InProgress => Stage::Dev,
                TicketStatus::Verification => Stage::Verification,
                TicketStatus::Done => Stage::Delivery,
            };
            let title = doc
                .body
                .lines()
                .find_map(|l| l.trim().strip_prefix("# "))
                .unwrap_or(&doc.meta.id)
                .to_string();
            let t_exec = exec_state_doc
                .tickets
                .get(&doc.meta.id)
                .cloned()
                .unwrap_or_default();
            out.push(TicketCardDto {
                id: doc.meta.id,
                file,
                parent_id: parent_id.clone(),
                parent_title: parent_title.clone(),
                title,
                status: doc.meta.status,
                board_stage,
                target_repo: doc.meta.target_repo,
                target_paths: doc.meta.target_paths,
                depends_on: doc.meta.depends_on,
                priority: doc.meta.priority,
                severity: doc.meta.severity,
                order: doc.meta.order,
                auto_work: doc.meta.auto_work,
                agent_config: doc.meta.agent_config,
                exec_state: t_exec.exec_state,
                has_worktree: t_exec
                    .worktree_path
                    .as_ref()
                    .is_some_and(|p| Path::new(p).exists()),
                work_branch: t_exec.work_branch,
                session_id: t_exec.session_id,
                last_error: t_exec.last_error,
                diff_stats: t_exec.diff_stats,
            });
        }
    }
    Ok(Json(out))
}

async fn post_ticket_status(
    State(state): State<Arc<AppState>>,
    AxumPath((id, file)): AxumPath<(String, String)>,
    Query(q): Query<WorkspaceQuery>,
    Json(body): Json<TicketStatusBody>,
) -> Result<Json<serde_json::Value>, ApiErr> {
    let rel = sanitize_relative_path(&file)?;
    if rel.components().count() != 1 {
        return Err(ApiErr(
            StatusCode::BAD_REQUEST,
            "invalid ticket filename".to_string(),
        ));
    }
    if body.status == TicketStatus::InProgress {
        let exec = state
            .orchestrator
            .trigger_manual_in_progress(&q.workspace, &id, &file)
            .await
            .map_err(|e| ApiErr(StatusCode::BAD_REQUEST, e))?;
        return Ok(Json(serde_json::json!({
            "message": format!("Ticket {file} -> {:?}", body.status),
            "execution": exec,
        })));
    }
    let _guard = state.mutations.lock().unwrap();
    let ws = load_ws(&state, &q.workspace)?;
    let mut item = load_work_item(&ws, &id)?;
    transition_ticket(&mut item, &file, body.status)?;
    if body.status == TicketStatus::Done
        && matches!(item.readme.meta.stage, Stage::Dev | Stage::Verification)
        && item.readme.meta.gate != Gate::RewindRequired
        && item.readme.meta.gate != Gate::AwaitingApproval
    {
        let all_done = item
            .load_tickets()
            .map(|ts| !ts.is_empty() && ts.iter().all(|(_, d)| d.meta.status == TicketStatus::Done))
            .unwrap_or(false);
        if all_done {
            if let Ok(mut exec) = load_execution_state(&item.dir) {
                if exec.sequence_active {
                    exec.sequence_active = false;
                    let _ = engineer_core::execution::save_execution_state(&item.dir, &exec);
                }
            }
            while item.readme.meta.stage != Stage::Delivery {
                if advance_work_item(&ws, &mut item).is_err() {
                    break;
                }
            }
        }
    }
    Ok(Json(
        serde_json::json!({ "message": format!("Ticket {file} -> {:?}", body.status) }),
    ))
}

#[derive(Debug, Deserialize)]
struct PatchTicketMetaBody {
    priority: Option<TicketPriority>,
    severity: Option<TicketSeverity>,
    order: Option<u32>,
    auto_work: Option<bool>,
    depends_on: Option<Vec<String>>,
    agent_config: Option<TaskAgentConfig>,
}

#[derive(Debug, Deserialize)]
struct RequestChangesBody {
    feedback: String,
}

async fn get_execution(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<WorkItemExecutionState>, ApiErr> {
    let ws = load_ws(&state, &q.workspace)?;
    let item = load_work_item(&ws, &id)?;
    let exec = load_execution_state(&item.dir)?;
    Ok(Json(exec))
}

async fn post_execution_start(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<WorkItemExecutionState>, ApiErr> {
    let exec = state
        .orchestrator
        .start_sequence(&q.workspace, &id)
        .await
        .map_err(|e| ApiErr(StatusCode::BAD_REQUEST, e))?;
    Ok(Json(exec))
}

async fn post_execution_pause(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<WorkItemExecutionState>, ApiErr> {
    let exec = state
        .orchestrator
        .pause_sequence(&q.workspace, &id)
        .await
        .map_err(|e| ApiErr(StatusCode::BAD_REQUEST, e))?;
    Ok(Json(exec))
}

async fn patch_ticket_meta(
    State(state): State<Arc<AppState>>,
    AxumPath((id, ticket)): AxumPath<(String, String)>,
    Query(q): Query<WorkspaceQuery>,
    Json(body): Json<PatchTicketMetaBody>,
) -> Result<Json<TicketMeta>, ApiErr> {
    let _guard = state.mutations.lock().unwrap();
    let ws = load_ws(&state, &q.workspace)?;
    let item = load_work_item(&ws, &id)?;
    let (file, _) = item
        .load_tickets()?
        .into_iter()
        .find(|(f, d)| d.meta.id == ticket || *f == ticket)
        .ok_or_else(|| {
            ApiErr(
                StatusCode::NOT_FOUND,
                format!("Ticket `{ticket}` not found"),
            )
        })?;
    let path = item.dir.join("tickets").join(&file);
    let mut doc = Document::<TicketMeta>::read_from(&path)?;
    if let Some(p) = body.priority {
        doc.meta.priority = p;
    }
    if let Some(s) = body.severity {
        doc.meta.severity = s;
    }
    if let Some(o) = body.order {
        doc.meta.order = Some(o);
    }
    if let Some(aw) = body.auto_work {
        doc.meta.auto_work = aw;
    }
    if let Some(deps) = body.depends_on {
        doc.meta.depends_on = deps;
    }
    if let Some(ac) = body.agent_config {
        doc.meta.agent_config = ac;
    }
    doc.write_to(&path)?;
    Ok(Json(doc.meta))
}

async fn get_ticket_diff(
    State(state): State<Arc<AppState>>,
    AxumPath((id, ticket)): AxumPath<(String, String)>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<git_worktree::TaskDiffResponse>, ApiErr> {
    let ws = load_ws(&state, &q.workspace)?;
    let item = load_work_item(&ws, &id)?;
    let (_, doc) = item
        .load_tickets()?
        .into_iter()
        .find(|(f, d)| d.meta.id == ticket || *f == ticket)
        .ok_or_else(|| {
            ApiErr(
                StatusCode::NOT_FOUND,
                format!("Ticket `{ticket}` not found"),
            )
        })?;
    let exec = load_execution_state(&item.dir)?;
    let t_exec = exec.tickets.get(&doc.meta.id);
    let trunk = orchestrator::Orchestrator::trunk_branch(&id);
    let task_br = t_exec
        .and_then(|t| t.work_branch.clone())
        .unwrap_or_else(|| orchestrator::Orchestrator::task_branch(&id, &doc.meta.id));
    let wt_path = t_exec
        .and_then(|t| t.worktree_path.as_ref().map(PathBuf::from))
        .unwrap_or_else(|| orchestrator::Orchestrator::worktree_path(&ws, &id, &doc.meta.id));

    if !wt_path.exists() {
        return Ok(Json(git_worktree::TaskDiffResponse {
            trunk_branch: trunk,
            task_branch: task_br,
            total_additions: 0,
            total_deletions: 0,
            files_changed: 0,
            uncommitted_changes: false,
            commits: Vec::new(),
            files: Vec::new(),
        }));
    }

    let diff = git_worktree::compute_task_diff(&wt_path, &trunk, &task_br)
        .map_err(|e| ApiErr(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    Ok(Json(diff))
}

async fn post_approve_merge(
    State(state): State<Arc<AppState>>,
    AxumPath((id, ticket)): AxumPath<(String, String)>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<serde_json::Value>, ApiErr> {
    let (outcome, execution) = state
        .orchestrator
        .approve_and_merge(&q.workspace, &id, &ticket)
        .await
        .map_err(|e| ApiErr(StatusCode::BAD_REQUEST, e))?;
    match outcome {
        git_worktree::MergeOutcome::Merged => Ok(Json(serde_json::json!({
            "outcome": "merged",
            "execution": execution,
        }))),
        git_worktree::MergeOutcome::Conflict { conflicted_files } => Ok(Json(serde_json::json!({
            "outcome": "conflict",
            "conflicted_files": conflicted_files,
            "execution": execution,
        }))),
    }
}

async fn post_request_changes(
    State(state): State<Arc<AppState>>,
    AxumPath((id, ticket)): AxumPath<(String, String)>,
    Query(q): Query<WorkspaceQuery>,
    Json(body): Json<RequestChangesBody>,
) -> Result<Json<WorkItemExecutionState>, ApiErr> {
    let exec = state
        .orchestrator
        .request_changes(&q.workspace, &id, &ticket, &body.feedback)
        .await
        .map_err(|e| ApiErr(StatusCode::BAD_REQUEST, e))?;
    Ok(Json(exec))
}

async fn post_resume_ticket(
    State(state): State<Arc<AppState>>,
    AxumPath((id, ticket)): AxumPath<(String, String)>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<WorkItemExecutionState>, ApiErr> {
    let exec = state
        .orchestrator
        .resume_interrupted(&q.workspace, &id, &ticket)
        .await
        .map_err(|e| ApiErr(StatusCode::BAD_REQUEST, e))?;
    Ok(Json(exec))
}

#[derive(Debug, Deserialize)]
struct FailVerificationBody {
    reason: String,
}

async fn post_fail_verification(
    State(state): State<Arc<AppState>>,
    AxumPath((id, ticket)): AxumPath<(String, String)>,
    Query(q): Query<WorkspaceQuery>,
    Json(body): Json<FailVerificationBody>,
) -> Result<Json<WorkItemExecutionState>, ApiErr> {
    let reason = body.reason.trim();
    if reason.is_empty() {
        return Err(ApiErr(
            StatusCode::BAD_REQUEST,
            "Failure reason is required".to_string(),
        ));
    }
    let exec = state
        .orchestrator
        .fail_verification(&q.workspace, &id, &ticket, reason)
        .await
        .map_err(|e| ApiErr(StatusCode::BAD_REQUEST, e))?;
    Ok(Json(exec))
}

#[derive(Debug, Deserialize)]
struct RewindRequestBody {
    target_stage: Stage,
    reason: String,
}

async fn post_rewind_request(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
    Json(body): Json<RewindRequestBody>,
) -> Result<Json<serde_json::Value>, ApiErr> {
    let reason = body.reason.trim();
    if reason.is_empty() {
        return Err(ApiErr(
            StatusCode::BAD_REQUEST,
            "Rewind reason is required".to_string(),
        ));
    }
    {
        let _guard = state.mutations.lock().unwrap();
        let ws = load_ws(&state, &q.workspace)?;
        let mut item = load_work_item(&ws, &id)?;
        request_rewind(&mut item, body.target_stage, reason)?;
    }
    let _ = state.orchestrator.pause_sequence(&q.workspace, &id).await;
    Ok(Json(serde_json::json!({
        "message": format!("Rewind requested -> {}", body.target_stage.as_str()),
        "target_stage": body.target_stage,
    })))
}

async fn post_work_item(
    State(state): State<Arc<AppState>>,
    Query(q): Query<WorkspaceQuery>,
    Json(body): Json<CreateWorkItemBody>,
) -> Result<Json<WorkItemSummaryDto>, ApiErr> {
    let _guard = state.mutations.lock().unwrap();
    let ws = load_ws(&state, &q.workspace)?;
    let item = create_work_item_with_options(
        &ws,
        &body.id,
        &body.title,
        body.work_type,
        body.description.as_deref(),
        body.draft,
        &body.tags,
    )?;
    Ok(Json(summarize_item(&item, false)?))
}

async fn put_work_item_tags(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
    Json(body): Json<UpdateTagsBody>,
) -> Result<Json<WorkItemSummaryDto>, ApiErr> {
    let _guard = state.mutations.lock().unwrap();
    let ws = load_ws(&state, &q.workspace)?;
    let mut item = load_work_item(&ws, &id)?;
    set_work_item_tags(&mut item, &body.tags)?;
    Ok(Json(summarize_item(&item, false)?))
}

const WORKSPACE_SESSION_KEY: &str = "__workspace__";

fn workspace_sessions_root(ws: &WorkspaceConfig) -> PathBuf {
    ws.artifacts_dir.join(".workspace")
}

async fn post_work_items_batch(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
    Json(body): Json<BatchCreateWorkItemsBody>,
) -> Result<Json<Vec<WorkItemSummaryDto>>, ApiErr> {
    let _guard = state.mutations.lock().unwrap();
    let ws = load_ws(&state, &workspace)?;
    let mut created = Vec::with_capacity(body.items.len());
    for entry in &body.items {
        let item = create_work_item_with_options(
            &ws,
            &entry.id,
            &entry.title,
            entry.work_type,
            entry.description.as_deref(),
            entry.draft,
            &entry.tags,
        )?;
        created.push(summarize_item(&item, false)?);
    }
    Ok(Json(created))
}

#[derive(Serialize)]
struct WorkspaceSessionDto {
    #[serde(flatten)]
    record: SessionRecord,
    active_turn: bool,
}

async fn get_workspace_sessions(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
) -> Result<Json<Vec<WorkspaceSessionDto>>, ApiErr> {
    let ws = load_ws(&state, &workspace)?;
    let root = workspace_sessions_root(&ws);
    let records = list_sessions(&root)?;
    let mut sessions = Vec::with_capacity(records.len());
    for mut record in records {
        let key = chat::ChatHub::key(&workspace, WORKSPACE_SESSION_KEY, &record.id);
        let active_turn = if let Some(chat) = state.chat_hub.get(&key) {
            record.status = SessionStatus::Running;
            chat.active_turn().await
        } else {
            record.status = SessionStatus::Closed;
            false
        };
        record.empty = session_is_empty(&root, &record);
        sessions.push(WorkspaceSessionDto {
            record,
            active_turn,
        });
    }
    Ok(Json(sessions))
}

async fn post_workspace_session(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
    Json(body): Json<CreateWorkspaceSessionBody>,
) -> Result<Json<SessionRecord>, ApiErr> {
    let ws = load_ws(&state, &workspace)?;
    let root = workspace_sessions_root(&ws);
    let runner = body.runner.unwrap_or_else(|| "claude".to_string());
    let title = body
        .title
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let purpose = body
        .purpose
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let rec = create_session_with_metadata(
        &root,
        None,
        None,
        &runner,
        SessionMode::Chat,
        title,
        purpose,
    )?;
    Ok(Json(rec))
}

async fn get_workspace_session_chat(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, sid)): AxumPath<(String, String)>,
) -> Result<Json<serde_json::Value>, ApiErr> {
    validate_session_id(&sid)?;
    let ws = load_ws(&state, &workspace)?;
    let root = workspace_sessions_root(&ws);
    let messages = chat::load_persisted_chat_messages(&root, &sid);
    Ok(Json(serde_json::json!({ "id": sid, "messages": messages })))
}

fn get_usage_for_session(
    item_dir: &std::path::Path,
    sid: &str,
) -> Result<Json<usage::SessionUsageDto>, ApiErr> {
    let record = list_sessions(item_dir)?
        .into_iter()
        .find(|record| record.id == sid)
        .ok_or_else(|| {
            ApiErr(
                StatusCode::NOT_FOUND,
                format!("Session `{sid}` was not found"),
            )
        })?;
    Ok(Json(usage::session_usage(item_dir, &record)))
}

async fn get_workspace_session_usage(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, sid)): AxumPath<(String, String)>,
) -> Result<Json<usage::SessionUsageDto>, ApiErr> {
    validate_session_id(&sid)?;
    let ws = load_ws(&state, &workspace)?;
    let root = workspace_sessions_root(&ws);
    get_usage_for_session(&root, &sid)
}

async fn put_workspace_session_title(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, sid)): AxumPath<(String, String)>,
    Json(body): Json<UpdateSessionTitleBody>,
) -> Result<Json<serde_json::Value>, ApiErr> {
    let ws = load_ws(&state, &workspace)?;
    let root = workspace_sessions_root(&ws);
    update_session_title(&root, &sid, &body.title)?;
    Ok(Json(
        serde_json::json!({ "id": sid, "title": body.title.trim() }),
    ))
}

async fn delete_workspace_session(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, sid)): AxumPath<(String, String)>,
) -> Result<Json<serde_json::Value>, ApiErr> {
    validate_session_id(&sid).map_err(|err| ApiErr(StatusCode::BAD_REQUEST, err.to_string()))?;
    let ws = load_ws(&state, &workspace)?;
    let root = workspace_sessions_root(&ws);
    let _guard = state.mutations.lock().unwrap();
    let key = chat::ChatHub::key(&workspace, WORKSPACE_SESSION_KEY, &sid);
    if state.chat_hub.is_alive(&key) {
        return Err(EngineerError::SessionNotDeletable(sid).into());
    }
    delete_session(&root, &sid)?;
    Ok(Json(serde_json::json!({ "id": sid })))
}

async fn put_workspace_session_archive(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, sid)): AxumPath<(String, String)>,
    Json(body): Json<ArchiveSessionBody>,
) -> Result<Json<serde_json::Value>, ApiErr> {
    let ws = load_ws(&state, &workspace)?;
    let root = workspace_sessions_root(&ws);
    let _guard = state.mutations.lock().unwrap();
    if body.archived {
        let chat_key = chat::ChatHub::key(&workspace, WORKSPACE_SESSION_KEY, &sid);
        let _ = state.chat_hub.kill(&chat_key, &root, &sid);
    }
    set_session_archived(&root, &sid, body.archived)?;
    Ok(Json(
        serde_json::json!({ "id": sid, "archived": body.archived }),
    ))
}

async fn post_kill_workspace_session(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, sid)): AxumPath<(String, String)>,
) -> Result<Json<serde_json::Value>, ApiErr> {
    let ws = load_ws(&state, &workspace)?;
    let root = workspace_sessions_root(&ws);
    let chat_key = chat::ChatHub::key(&workspace, WORKSPACE_SESSION_KEY, &sid);
    let _guard = state.mutations.lock().unwrap();
    let killed = state.chat_hub.kill(&chat_key, &root, &sid);
    Ok(Json(serde_json::json!({ "killed": killed, "id": sid })))
}

async fn post_workspace_attachment(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
    Json(body): Json<UploadAttachmentBody>,
) -> Result<Json<serde_json::Value>, ApiErr> {
    let ws = load_ws(&state, &workspace)?;
    let root = workspace_sessions_root(&ws);
    let raw_b64 = body
        .data_base64
        .split_once(",")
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
struct SwitchWorkspaceGitBody {
    #[serde(default)]
    branch: Option<String>,
    #[serde(default)]
    worktree_path: Option<String>,
    #[serde(default)]
    create: bool,
}

async fn get_workspace_git(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
) -> Result<Json<git_worktree::WorkspaceGitStatus>, ApiErr> {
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

async fn post_switch_workspace_git(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
    Json(body): Json<SwitchWorkspaceGitBody>,
) -> Result<Json<git_worktree::WorkspaceGitStatus>, ApiErr> {
    let _guard = state.mutations.lock().unwrap();
    let mut ws = load_ws(&state, &workspace)?;
    let Some(target) = ws.targets.first_mut() else {
        return Err(ApiErr(
            StatusCode::BAD_REQUEST,
            "This workspace has no source folder configured".to_string(),
        ));
    };

    let outcome = git_worktree::switch_workspace_git(
        &target.path,
        body.branch.as_deref(),
        body.worktree_path.as_deref(),
        body.create,
    )
    .map_err(|e| ApiErr(StatusCode::CONFLICT, e))?;

    target.base_branch = outcome.branch.clone();
    target.path = outcome.path.clone();
    let target_name = target.name.clone();
    let target_path = target.path.clone();
    let base_branch = target.base_branch.clone();
    ws.save()?;

    Ok(Json(git_worktree::inspect_workspace_git(
        &target_path,
        &target_name,
        &base_branch,
    )))
}

async fn get_workspace_attachment(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, filename)): AxumPath<(String, String)>,
) -> Result<Response, ApiErr> {
    let ws = load_ws(&state, &workspace)?;
    let root = workspace_sessions_root(&ws);
    let path = resolve_attachment_path(&root, &filename)?;
    let bytes = std::fs::read(&path)
        .map_err(|e| ApiErr(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(attachment_response(&filename, bytes))
}

async fn delete_workspace_attachment(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, filename)): AxumPath<(String, String)>,
) -> Result<StatusCode, ApiErr> {
    let _guard = state.mutations.lock().unwrap();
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

async fn get_workspace_file(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, filename)): AxumPath<(String, String)>,
) -> Result<Response, ApiErr> {
    let ws = load_ws(&state, &workspace)?;
    let root = workspace_sessions_root(&ws);
    let path = resolve_workspace_file_path(&root, &filename)?;
    let bytes = std::fs::read(&path)
        .map_err(|e| ApiErr(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(attachment_response(&filename, bytes))
}

async fn delete_workspace_file_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, filename)): AxumPath<(String, String)>,
) -> Result<StatusCode, ApiErr> {
    let _guard = state.mutations.lock().unwrap();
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

async fn post_plan(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<WorkItemSummaryDto>, ApiErr> {
    let _guard = state.mutations.lock().unwrap();
    let ws = load_ws(&state, &q.workspace)?;
    let mut item = load_work_item(&ws, &id)?;
    move_draft_to_planning(&mut item)?;
    Ok(Json(summarize_item(&item, false)?))
}

async fn get_manifest(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<serde_json::Value>, ApiErr> {
    let ws = load_ws(&state, &q.workspace)?;
    let item = load_work_item_for_review(&ws, &id)?;
    let manifest = build_context_manifest(&ws, &item)?;
    Ok(Json(serde_json::to_value(manifest).unwrap_or_default()))
}

async fn get_readme(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<ReadmeView>, ApiErr> {
    let ws = load_ws(&state, &q.workspace)?;
    let item = load_work_item_for_review(&ws, &id)?;
    Ok(Json(ReadmeView::from_document(&item.readme)))
}

async fn put_readme(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
    Json(body): Json<SaveReadmeBody>,
) -> Result<Json<ReadmeView>, ApiErr> {
    let _guard = state.mutations.lock().unwrap();
    let ws = load_ws(&state, &q.workspace)?;
    let mut item = load_work_item(&ws, &id)?;
    let mut view = ReadmeView::from_document(&item.readme);
    let changed = view.meta.title != body.title
        || view.description.trim() != body.description.trim()
        || view.explanation.trim() != body.explanation.trim();
    view.meta.title = body.title;
    view.meta.active_ticket = body.active_ticket;
    view.description = body.description;
    view.explanation = body.explanation;
    view.artifact_index = body.artifact_index;
    item.readme = view.to_document();
    if changed {
        append_revision_log(
            &mut item.readme.body,
            "[human-edit]",
            "Updated README.md via Control Plane.",
        );
    }
    item.save_readme()?;
    Ok(Json(ReadmeView::from_document(&item.readme)))
}

async fn get_artifact(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<ArtifactQuery>,
) -> Result<Json<serde_json::Value>, ApiErr> {
    let ws = load_ws(&state, &q.workspace)?;
    let item = load_work_item_for_review(&ws, &id)?;
    let rel = sanitize_relative_path(&q.file)?;
    let full = item.dir.join(rel);
    let content = std::fs::read_to_string(&full)
        .map_err(|source| EngineerError::Io { path: full, source })?;
    Ok(Json(
        serde_json::json!({ "file": q.file, "content": content }),
    ))
}

async fn put_artifact(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
    Json(body): Json<SaveArtifactBody>,
) -> Result<Json<serde_json::Value>, ApiErr> {
    let _guard = state.mutations.lock().unwrap();
    let ws = load_ws(&state, &q.workspace)?;
    let mut item = load_work_item(&ws, &id)?;
    let rel = sanitize_relative_path(&body.file)?;
    let full = item.dir.join(&rel);
    if let Some(parent) = full.parent() {
        std::fs::create_dir_all(parent).map_err(|source| EngineerError::Io {
            path: parent.to_path_buf(),
            source,
        })?;
    }
    let prev = std::fs::read_to_string(&full).unwrap_or_default();
    std::fs::write(&full, &body.content)
        .map_err(|source| EngineerError::Io { path: full, source })?;
    if rel == Path::new("brief.md") || rel.starts_with(EVIDENCE_DIR) {
        sync_brief_additional_notes(&item)?;
    }
    if body.file != "README.md" && prev != body.content {
        sync_artifact_index(&mut item);
        append_revision_log(
            &mut item.readme.body,
            "[human-edit]",
            &format!("Updated {}.", body.file),
        );
        item.save_readme()?;
    }
    let parity_warnings = check_stage_parity(&item, &body.file);
    Ok(Json(serde_json::json!({
        "saved": body.file,
        "parity_warnings": parity_warnings,
    })))
}

async fn post_approve(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<serde_json::Value>, ApiErr> {
    let _guard = state.mutations.lock().unwrap();
    let ws = load_ws(&state, &q.workspace)?;
    let mut item = load_work_item(&ws, &id)?;
    approve_work_item(&mut item)?;
    Ok(Json(serde_json::json!({ "message": "Approved" })))
}

async fn post_advance(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<serde_json::Value>, ApiErr> {
    let _guard = state.mutations.lock().unwrap();
    let ws = load_ws(&state, &q.workspace)?;
    let mut item = load_work_item(&ws, &id)?;
    let next = advance_work_item(&ws, &mut item)?;
    Ok(Json(
        serde_json::json!({ "message": format!("Advanced to {next}") }),
    ))
}

async fn post_approve_advance(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<serde_json::Value>, ApiErr> {
    let _guard = state.mutations.lock().unwrap();
    let ws = load_ws(&state, &q.workspace)?;
    let mut item = load_work_item(&ws, &id)?;
    if item.readme.meta.gate == Gate::AwaitingApproval {
        approve_work_item(&mut item)?;
    }
    let next = advance_work_item(&ws, &mut item)?;
    Ok(Json(
        serde_json::json!({ "message": format!("Approved & advanced to {next}") }),
    ))
}

async fn post_bypass(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<serde_json::Value>, ApiErr> {
    let _guard = state.mutations.lock().unwrap();
    let ws = load_ws(&state, &q.workspace)?;
    let mut item = load_work_item(&ws, &id)?;
    let next = bypass_triage_gate(&ws, &mut item)?;
    Ok(Json(
        serde_json::json!({ "message": format!("Bypassed playbook -> {next}") }),
    ))
}

async fn post_rewind_resolve(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
    Json(body): Json<RewindResolveBody>,
) -> Result<Json<serde_json::Value>, ApiErr> {
    let _guard = state.mutations.lock().unwrap();
    let ws = load_ws(&state, &q.workspace)?;
    let mut item = load_work_item(&ws, &id)?;
    let stage = resolve_rewind(&mut item, body.apply)?;
    Ok(Json(
        serde_json::json!({ "message": format!("Rewind resolved -> {stage}") }),
    ))
}

struct VerificationSlot {
    state: Arc<AppState>,
    item_dir: PathBuf,
}

impl VerificationSlot {
    fn acquire(state: Arc<AppState>, item_dir: &Path) -> Result<Self, ApiErr> {
        if !state
            .verification_runs
            .lock()
            .unwrap()
            .insert(item_dir.to_owned())
        {
            return Err(ApiErr(
                StatusCode::CONFLICT,
                "Layer 1 verification is already running for this item.".into(),
            ));
        }
        Ok(Self {
            state,
            item_dir: item_dir.to_owned(),
        })
    }
}

impl Drop for VerificationSlot {
    fn drop(&mut self) {
        self.state
            .verification_runs
            .lock()
            .unwrap()
            .remove(&self.item_dir);
    }
}

async fn post_verify_stream(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Response, ApiErr> {
    let ws = load_ws(&state, &q.workspace)?;
    let item = load_work_item(&ws, &id)?;
    let slot = VerificationSlot::acquire(state, &item.dir)?;
    let (tx, mut rx) = tokio::sync::mpsc::channel(128);

    tokio::task::spawn_blocking(move || {
        let result = run_layer1_verify_with_output(&ws, &item, &|text| {
            let _ = tx.blocking_send(serde_json::json!({ "type": "output", "text": text }));
        });
        drop(slot);
        let event = match result {
            Ok(report) => serde_json::json!({
                "type": "finished",
                "passed": report.layer1_passed,
                "skipped": report.verify_cmd.is_none(),
                "exitCode": report.exit_code,
            }),
            Err(error) => serde_json::json!({ "type": "error", "message": error.to_string() }),
        };
        let _ = tx.blocking_send(event);
    });

    let events = async_stream::stream! {
        while let Some(event) = rx.recv().await {
            yield Ok::<_, Infallible>(format!("{event}\n"));
        }
    };
    Ok((
        [
            (header::CONTENT_TYPE, "application/x-ndjson"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        Body::from_stream(events),
    )
        .into_response())
}

async fn post_verify(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<serde_json::Value>, ApiErr> {
    let ws = load_ws(&state, &q.workspace)?;
    let item = load_work_item(&ws, &id)?;
    let slot = VerificationSlot::acquire(state, &item.dir)?;
    let report = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        run_layer1_verify(&ws, &item)
    })
    .await
    .map_err(|e| ApiErr(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))??;
    Ok(Json(serde_json::json!({
        "message": if report.layer1_passed { "Layer 1 verify PASSED" } else { "Layer 1 verify FAILED" },
        "report": report
    })))
}

async fn get_sessions(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<Vec<SessionRecord>>, ApiErr> {
    let ws = load_ws(&state, &q.workspace)?;
    let item = load_work_item_for_review(&ws, &id)?;
    let mut sessions = list_sessions(&item.dir)?;
    for s in &mut sessions {
        let pty_key = pty::SessionHub::key(&q.workspace, &id, &s.id);
        let chat_key = chat::ChatHub::key(&q.workspace, &id, &s.id);
        if s.status == SessionStatus::Running
            && !state.hub.is_alive(&pty_key)
            && !state.chat_hub.is_alive(&chat_key)
        {
            s.status = SessionStatus::Closed;
        }
        s.empty = session_is_empty(&item.dir, s);
    }
    Ok(Json(sessions))
}

fn session_is_empty(item_dir: &Path, rec: &SessionRecord) -> bool {
    if rec.mode == SessionMode::Chat || rec.log_file.ends_with(".chat.jsonl") {
        return chat::load_persisted_chat_messages(item_dir, &rec.id).is_empty();
    }
    read_session_log(item_dir, &rec.id)
        .map(|log| log.is_empty())
        .unwrap_or(true)
}

fn latest_empty_session_for_launch(
    item_dir: &Path,
    item: &WorkItem,
    q: &PtyQuery,
    mode: SessionMode,
) -> Option<SessionRecord> {
    if q.resume_session.is_some() || q.attach.is_some() {
        return None;
    }
    let (stage, ticket) = if q.work_scope.unwrap_or(false) {
        (None, None)
    } else if let Some(ticket) = &q.ticket {
        (Some(Stage::Dev), Some(ticket.clone()))
    } else {
        (Some(item.readme.meta.stage), None)
    };
    let latest = list_sessions(item_dir)
        .ok()?
        .into_iter()
        .find(|s| !s.archived && s.stage == stage && s.ticket == ticket)?;
    if latest.mode != mode {
        return None;
    }
    session_is_empty(item_dir, &latest).then_some(latest)
}

async fn post_kill_session(
    State(state): State<Arc<AppState>>,
    AxumPath((id, sid)): AxumPath<(String, String)>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<serde_json::Value>, ApiErr> {
    let ws = load_ws(&state, &q.workspace)?;
    let item = load_work_item_for_review(&ws, &id)?;
    let pty_key = pty::SessionHub::key(&q.workspace, &id, &sid);
    let chat_key = chat::ChatHub::key(&q.workspace, &id, &sid);
    let killed = state.hub.kill(&pty_key, &item.dir, &sid)
        || state.chat_hub.kill(&chat_key, &item.dir, &sid);
    Ok(Json(serde_json::json!({ "killed": killed, "id": sid })))
}

async fn get_session_log(
    State(state): State<Arc<AppState>>,
    AxumPath((id, sid)): AxumPath<(String, String)>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<serde_json::Value>, ApiErr> {
    let ws = load_ws(&state, &q.workspace)?;
    let item = load_work_item_for_review(&ws, &id)?;
    let log = read_session_log(&item.dir, &sid)?;
    Ok(Json(serde_json::json!({ "id": sid, "log": log })))
}

async fn get_session_chat(
    State(state): State<Arc<AppState>>,
    AxumPath((id, sid)): AxumPath<(String, String)>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<serde_json::Value>, ApiErr> {
    validate_session_id(&sid)?;
    let ws = load_ws(&state, &q.workspace)?;
    let item = load_work_item_for_review(&ws, &id)?;
    let messages = chat::load_persisted_chat_messages(&item.dir, &sid);
    Ok(Json(serde_json::json!({ "id": sid, "messages": messages })))
}

async fn get_session_usage(
    State(state): State<Arc<AppState>>,
    AxumPath((id, sid)): AxumPath<(String, String)>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<usage::SessionUsageDto>, ApiErr> {
    validate_session_id(&sid)?;
    let ws = load_ws(&state, &q.workspace)?;
    let item = load_work_item_for_review(&ws, &id)?;
    get_usage_for_session(&item.dir, &sid)
}

#[derive(Debug, Deserialize)]
struct UploadAttachmentBody {
    filename: String,
    data_base64: String,
}

async fn post_attachment(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
    Json(body): Json<UploadAttachmentBody>,
) -> Result<Json<serde_json::Value>, ApiErr> {
    let ws = load_ws(&state, &q.workspace)?;
    let item = load_work_item_for_review(&ws, &id)?;
    let raw_b64 = body
        .data_base64
        .split_once(",")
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
    let meta = save_attachment(&item.dir, &body.filename, &bytes)?;
    let url = format!(
        "/api/work-items/{}/attachments/{}?workspace={}",
        id, meta.filename, q.workspace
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

fn attachment_response(filename: &str, bytes: Vec<u8>) -> Response {
    let (mime, is_image) = detect_attachment_mime(filename, &bytes);
    let safe_inline = is_image && mime != "image/svg+xml";
    let disposition = if safe_inline { "inline" } else { "attachment" };
    (
        [
            (header::CONTENT_TYPE, mime),
            (header::CONTENT_DISPOSITION, disposition),
            (
                header::HeaderName::from_static("x-content-type-options"),
                "nosniff",
            ),
            (
                header::HeaderName::from_static("content-security-policy"),
                "default-src 'none'; sandbox",
            ),
        ],
        Body::from(bytes),
    )
        .into_response()
}

async fn get_attachment(
    State(state): State<Arc<AppState>>,
    AxumPath((id, filename)): AxumPath<(String, String)>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Response, ApiErr> {
    let ws = load_ws(&state, &q.workspace)?;
    let item = load_work_item_for_review(&ws, &id)?;
    let path = resolve_attachment_path(&item.dir, &filename)?;
    let bytes = std::fs::read(&path)
        .map_err(|e| ApiErr(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(attachment_response(&filename, bytes))
}

async fn delete_attachment_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((id, filename)): AxumPath<(String, String)>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<StatusCode, ApiErr> {
    let _guard = state.mutations.lock().unwrap();
    let ws = load_ws(&state, &q.workspace)?;
    let item = load_work_item_for_review(&ws, &id)?;
    let rel_path = item
        .dir
        .strip_prefix(&ws.artifacts_dir)
        .ok()
        .map(|p| p.join("attachments").join(&filename));
    delete_attachment(&item.dir, &filename)?;
    if let Some(rel) = rel_path {
        let _ = context_resources::unlink_if_linked(
            &ws,
            engineer_core::rag::ResourceSourceKind::Attachment,
            &rel,
        );
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn get_workspace_files(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
) -> Result<Json<WorkspaceFilesResponse>, ApiErr> {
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

/// Files/dirs inside the workspace's source folders, for `@file:`/`@dir:`
/// chat mention autocomplete.
async fn get_workspace_mention_files(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
    Query(q): Query<MentionQuery>,
) -> Result<Json<MentionFilesResponse>, ApiErr> {
    let ws = load_ws(&state, &workspace)?;
    let targets: Vec<(String, PathBuf)> = ws
        .targets
        .iter()
        .map(|t| (t.name.clone(), t.path.clone()))
        .collect();
    let query = q.q.unwrap_or_default();
    let files = tokio::task::spawn_blocking(move || mentions::search_mentions(&targets, &query))
        .await
        .unwrap_or_default();
    Ok(Json(MentionFilesResponse { files }))
}

/// Open GitHub issues from the workspace's linked repositories, for
/// `@gh-issue:` chat mention autocomplete.
async fn get_workspace_mention_issues(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
    Query(q): Query<MentionQuery>,
) -> Result<Json<MentionIssuesResponse>, ApiErr> {
    let ws = load_ws(&state, &workspace)?;
    let repos = github::workspace_repositories(&ws).await;
    let query = q.q.unwrap_or_default();
    let issues = mentions::search_issues(&state.mention_issues, &repos, &query)
        .await
        .map_err(|error| ApiErr(StatusCode::BAD_GATEWAY, error))?;
    Ok(Json(MentionIssuesResponse { issues }))
}

async fn sse_events(
    State(state): State<Arc<AppState>>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, ApiErr> {
    let ws = load_ws(&state, &q.workspace)?;
    let watch_dirs = [ws.active_work_dir(), ws.archive_dir()];
    let (tx, mut rx) = broadcast::channel::<String>(32);
    let tx_exec = tx.clone();

    std::thread::spawn(move || {
        let tx_clone = tx.clone();
        let mut watcher =
            match notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
                if let Ok(ev) = res {
                    if !matches!(ev.kind, EventKind::Access(_)) {
                        let _ = tx_clone.send("change".to_string());
                    }
                }
            }) {
                Ok(w) => w,
                Err(_) => return,
            };
        for dir in watch_dirs {
            if dir.exists() {
                let _ = watcher.watch(&dir, RecursiveMode::Recursive);
            }
        }
        // Keep thread alive while any SSE receiver is subscribed.
        while tx.receiver_count() > 0 {
            std::thread::sleep(Duration::from_millis(500));
        }
    });

    let mut exec_rx = state.orchestrator.subscribe();
    let ws_name = q.workspace.clone();
    tokio::spawn(async move {
        loop {
            match exec_rx.recv().await {
                Ok(ev) => {
                    if tx_exec.receiver_count() == 0 {
                        break;
                    }
                    if ev.workspace == ws_name
                        && tx_exec.send("execution_updated".to_string()).is_err()
                    {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    if tx_exec.receiver_count() == 0 {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    });

    let stream = async_stream::stream! {
        while let Ok(msg) = rx.recv().await {
            yield Ok(Event::default().data(msg));
        }
    };

    Ok(Sse::new(stream).keep_alive(KeepAlive::default()))
}

struct PreparedSession {
    workspace_name: String,
    item_id: String,
    cwd: PathBuf,
    runner: String,
    session_id: String,
    stage: Option<Stage>,
    item_dir: PathBuf,
    artifacts_dir: PathBuf,
    extra_source_dirs: Vec<PathBuf>,
    seed_prompt: String,
    resume: bool,
    effective_model: Option<String>,
    effective_thinking_level: Option<String>,
    sql_mcp_enabled: bool,
    sql_mcp_internal: bool,
    agent_session_id: Option<String>,
}

fn prepare_session_launch(
    state: &AppState,
    ws: &WorkspaceConfig,
    item: &mut WorkItem,
    item_id: String,
    q: PtyQuery,
    mode: SessionMode,
    default_runner: &str,
) -> Result<PreparedSession, ApiErr> {
    let previous = q
        .resume_session
        .as_deref()
        .map(|id| {
            list_sessions(&item.dir)?
                .into_iter()
                .find(|session| session.id == id)
                .ok_or_else(|| {
                    ApiErr(
                        StatusCode::NOT_FOUND,
                        format!("Session `{id}` was not found"),
                    )
                })
        })
        .transpose()?;
    let previous_empty = previous
        .as_ref()
        .is_some_and(|p| session_is_empty(&item.dir, p));
    let (stage, ticket) = if let Some(previous) = &previous {
        (previous.stage, previous.ticket.clone())
    } else if q.work_scope.unwrap_or(false) {
        (None, None)
    } else if let Some(ticket) = q.ticket {
        (Some(Stage::Dev), Some(ticket))
    } else {
        (Some(item.readme.meta.stage), None)
    };

    let global = GlobalConfig::load(&state.global_config_path).unwrap_or_default();
    let runner = previous
        .as_ref()
        .map(|s| s.runner.clone())
        .or(q.runner)
        .unwrap_or_else(|| default_runner.to_string());
    if mode == SessionMode::Chat && !chat::supports_chat_mode(&runner) {
        return Err(ApiErr(
            StatusCode::BAD_REQUEST,
            format!("Runner `{runner}` does not support Chat Mode"),
        ));
    }

    let (cwd, mut seed_prompt) = if let Some(stage) = stage {
        item.readme.meta.stage = stage;
        let cwd = if let Some(file) = &ticket {
            let doc = item
                .read_tickets()?
                .into_iter()
                .filter_map(Result::ok)
                .find_map(|(name, doc)| (name == *file || doc.meta.id == *file).then_some(doc))
                .ok_or_else(|| {
                    ApiErr(
                        StatusCode::NOT_FOUND,
                        format!("Task `{file}` was not found"),
                    )
                })?;
            if !matches!(
                doc.meta.status,
                TicketStatus::InProgress | TicketStatus::Verification
            ) {
                return Err(ApiErr(
                    StatusCode::CONFLICT,
                    "The task must be in progress or verification to start an agent session"
                        .to_string(),
                ));
            }
            item.readme.meta.active_ticket = Some(file.clone());
            resolve_ticket_cwd(ws, item, &doc.meta)?
        } else {
            resolve_stage_cwd(ws, item, stage)
        };
        (cwd, build_stage_seed_prompt(ws, item, stage)?)
    } else {
        let cwd = if let Some(target) = ws.targets.first() {
            let _guard = state.mutations.lock().unwrap();
            let branch = orchestrator::Orchestrator::trunk_branch(&item_id);
            let worktree = ws
                .artifacts_dir
                .join(".worktrees")
                .join("work-items")
                .join(&item_id);
            git_worktree::open_work_trunk(&target.path, &target.base_branch, &branch, &worktree)
                .map_err(|err| {
                    ApiErr(
                        StatusCode::CONFLICT,
                        format!("Could not open {branch}: {err}"),
                    )
                })?
        } else {
            item.dir.clone()
        };
        let targets = ws
            .targets
            .iter()
            .enumerate()
            .map(|(index, target)| {
                let path = if index == 0 { &cwd } else { &target.path };
                format!("- {} ({})", target.name, path.display())
            })
            .collect::<Vec<_>>()
            .join("\n");
        (
            cwd,
            format!(
                "You are assisting with Work Item `{}` ({}). Its artifacts are in {}. \
                 Use any relevant work item artifacts and source folders. Follow the user's instructions. \
                 Wait for the user to specify what to work on.\nSource folders:\n{}",
                item_id,
                item.readme.meta.title,
                item.dir.display(),
                targets
            ),
        )
    };
    engineer_core::config::apply_gcloud_prompt_rule(&mut seed_prompt, &global.gcloud);
    let ctx_ready = engineer_core::embeddings::embedding_setup_state(&global.embeddings).ready;
    engineer_core::config::apply_workspace_context_resources_prompt_rule_with_embeddings(
        &mut seed_prompt,
        ws,
        ctx_ready,
    );

    let extra_source_dirs = if stage.is_none() {
        ws.targets
            .iter()
            .skip(1)
            .map(|target| target.path.clone())
            .collect()
    } else {
        Vec::new()
    };
    let session = if let Some(prev) = &previous {
        reopen_session(&item.dir, &prev.id)?
    } else if mode == SessionMode::Chat {
        create_session_with_mode(&item.dir, stage, ticket, &runner, SessionMode::Chat)?
    } else {
        create_session(&item.dir, stage, ticket, &runner)?
    };
    let (effective_model, effective_thinking_level) = if let Some(previous) = &previous {
        (previous.model.clone(), previous.thinking_level.clone())
    } else {
        (
            q.model
                .map(|model| model.trim().to_owned())
                .filter(|model| !model.is_empty())
                .or_else(|| global.agents.default_model(&runner).map(str::to_owned)),
            q.thinking_level
                .map(|level| level.trim().to_owned())
                .filter(|level| !level.is_empty())
                .or_else(|| {
                    global
                        .agents
                        .default_thinking_level(&runner)
                        .map(str::to_owned)
                }),
        )
    };

    Ok(PreparedSession {
        workspace_name: q.workspace,
        item_id,
        cwd,
        runner,
        session_id: session.id,
        stage,
        item_dir: item.dir.clone(),
        artifacts_dir: ws.artifacts_dir.clone(),
        extra_source_dirs,
        seed_prompt,
        resume: (previous.is_some() && !previous_empty) || q.resume.unwrap_or(false),
        effective_model,
        effective_thinking_level,
        sql_mcp_enabled: global.sql_mcp.enabled,
        sql_mcp_internal: global.sql_mcp.mcp_internal,
        agent_session_id: if previous_empty {
            None
        } else {
            previous.as_ref().and_then(|p| p.agent_session_id.clone())
        },
    })
}

async fn ws_pty(
    ws_upgrade: WebSocketUpgrade,
    State(state): State<Arc<AppState>>,
    Query(mut q): Query<PtyQuery>,
) -> Result<Response, ApiErr> {
    let ws = load_ws(&state, &q.workspace)?;
    let item_id = q.item.clone().ok_or_else(|| {
        ApiErr(
            StatusCode::BAD_REQUEST,
            "PTY session must be bound to a Work Item (`item` query param)".to_string(),
        )
    })?;
    let mut item = load_work_item_for_review(&ws, &item_id)?;
    if item.readme.meta.draft {
        return Err(ApiErr(
            StatusCode::CONFLICT,
            "Move the draft to Planning before starting an agent session".to_string(),
        ));
    }
    if let Some(attach_sid) = q.attach.as_deref() {
        let key = pty::SessionHub::key(&q.workspace, &item_id, attach_sid);
        if let Some(running) = state.hub.get(&key) {
            let session_id = attach_sid.to_string();
            return Ok(ws_upgrade
                .on_upgrade(move |socket| pty::attach_pty_socket(socket, running, session_id)));
        }
        return Err(ApiErr(
            StatusCode::NOT_FOUND,
            format!("Running session `{attach_sid}` is no longer active"),
        ));
    }
    if let Some(resume_sid) = q.resume_session.as_deref() {
        let key = pty::SessionHub::key(&q.workspace, &item_id, resume_sid);
        if let Some(running) = state.hub.get(&key) {
            let session_id = resume_sid.to_string();
            return Ok(ws_upgrade
                .on_upgrade(move |socket| pty::attach_pty_socket(socket, running, session_id)));
        }
    }
    if q.resume_session.is_none() {
        if let Some(reusable) =
            latest_empty_session_for_launch(&item.dir, &item, &q, SessionMode::Terminal)
        {
            let key = pty::SessionHub::key(&q.workspace, &item_id, &reusable.id);
            if let Some(running) = state.hub.get(&key) {
                return Ok(ws_upgrade.on_upgrade(move |socket| {
                    pty::attach_pty_socket(socket, running, reusable.id)
                }));
            }
            q.resume_session = Some(reusable.id);
        }
    }

    let prep = prepare_session_launch(
        &state,
        &ws,
        &mut item,
        item_id,
        q,
        SessionMode::Terminal,
        "shell",
    )?;
    let cfg = pty::PtyLaunchConfig {
        workspace: prep.workspace_name,
        cwd: prep.cwd,
        runner: prep.runner,
        session_id: prep.session_id,
        item_id: prep.item_id,
        stage: prep.stage.map(|s| s.as_str().to_string()),
        item_dir: prep.item_dir,
        artifacts_dir: prep.artifacts_dir,
        extra_source_dirs: prep.extra_source_dirs,
        seed_prompt: (!prep.resume).then_some(prep.seed_prompt),
        resume: prep.resume,
        sql_mcp_enabled: prep.sql_mcp_enabled,
        sql_mcp_internal: prep.sql_mcp_internal,
    };
    let hub = Arc::clone(&state.hub);

    Ok(ws_upgrade.on_upgrade(move |socket| pty::handle_pty_socket(socket, cfg, hub)))
}

#[derive(Debug, Deserialize)]
struct TerminalQuery {
    workspace: String,
    id: Option<String>,
    title: Option<String>,
    cwd: Option<String>,
    attach: Option<String>,
}

async fn list_terminals(
    State(state): State<Arc<AppState>>,
    axum::extract::Path(workspace): axum::extract::Path<String>,
) -> Result<Json<Vec<pty::TerminalInfo>>, ApiErr> {
    let _ws = load_ws(&state, &workspace)?;
    Ok(Json(state.terminal_hub.list_for_workspace(&workspace)))
}

async fn delete_terminal(
    State(state): State<Arc<AppState>>,
    axum::extract::Path((workspace, id)): axum::extract::Path<(String, String)>,
) -> Result<StatusCode, ApiErr> {
    let _ws = load_ws(&state, &workspace)?;
    let _ = state.terminal_hub.kill(&workspace, &id);
    Ok(StatusCode::NO_CONTENT)
}

async fn ws_terminal(
    ws_upgrade: WebSocketUpgrade,
    State(state): State<Arc<AppState>>,
    Query(q): Query<TerminalQuery>,
) -> Result<Response, ApiErr> {
    let ws = load_ws(&state, &q.workspace)?;
    if let Some(attach_id) = q.attach.as_deref() {
        if let Some(running) = state.terminal_hub.get(&q.workspace, attach_id) {
            return Ok(
                ws_upgrade.on_upgrade(move |socket| pty::attach_terminal_socket(socket, running))
            );
        }
        return Err(ApiErr(
            StatusCode::NOT_FOUND,
            format!("Terminal `{attach_id}` is no longer active"),
        ));
    }

    let id =
        q.id.map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("term-{}", chrono::Utc::now().timestamp_millis()));

    if let Some(existing) = state.terminal_hub.get(&q.workspace, &id) {
        return Ok(
            ws_upgrade.on_upgrade(move |socket| pty::attach_terminal_socket(socket, existing))
        );
    }

    let cwd = q
        .cwd
        .as_deref()
        .and_then(|requested| {
            let trimmed = requested.trim();
            ws.targets
                .iter()
                .find(|t| t.name == trimmed || t.path.to_string_lossy() == trimmed)
                .map(|t| t.path.clone())
        })
        .or_else(|| ws.targets.first().map(|t| t.path.clone()))
        .unwrap_or_else(|| ws.artifacts_dir.clone());

    let default_title = cwd
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "Terminal".to_string());
    let title = q
        .title
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or(default_title);

    let cfg = pty::TerminalLaunchConfig {
        workspace: q.workspace,
        id,
        title,
        cwd,
    };
    let hub = Arc::clone(&state.terminal_hub);
    Ok(ws_upgrade.on_upgrade(move |socket| pty::handle_terminal_socket(socket, cfg, hub)))
}

fn workspace_chat_preferences(
    global: &GlobalConfig,
    runner: &str,
    query: &PtyQuery,
    previous: Option<&SessionRecord>,
) -> (Option<String>, Option<String>) {
    let model = query
        .model
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .or_else(|| previous.and_then(|session| session.model.as_deref()))
        .or_else(|| global.agents.default_model(runner));
    let thinking_level = query
        .thinking_level
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .or_else(|| previous.and_then(|session| session.thinking_level.as_deref()))
        .or_else(|| global.agents.default_thinking_level(runner));
    (model.map(str::to_owned), thinking_level.map(str::to_owned))
}

async fn ws_chat(
    ws_upgrade: WebSocketUpgrade,
    State(state): State<Arc<AppState>>,
    Query(mut q): Query<PtyQuery>,
) -> Result<Response, ApiErr> {
    let ws = load_ws(&state, &q.workspace)?;
    if q.scope.as_deref() == Some("workspace") {
        let workspace_name = q.workspace.clone();
        let item_id = WORKSPACE_SESSION_KEY.to_string();
        let root = workspace_sessions_root(&ws);
        if let Some(attach_sid) = q.attach.as_deref() {
            let key = chat::ChatHub::key(&workspace_name, &item_id, attach_sid);
            if let Some(running) = state.chat_hub.get(&key) {
                return Ok(ws_upgrade.on_upgrade(move |socket| {
                    chat::attach_chat_socket(socket, running, workspace_name, item_id)
                }));
            }
            return Err(ApiErr(
                StatusCode::NOT_FOUND,
                format!("Running workspace chat session `{attach_sid}` is no longer active"),
            ));
        }

        let global = GlobalConfig::load(&state.global_config_path)?;
        let purpose = q.purpose.clone().unwrap_or_else(|| "general".to_string());
        let previous = if let Some(sid) = q.resume_session.clone() {
            let key = chat::ChatHub::key(&workspace_name, &item_id, &sid);
            if let Some(running) = state.chat_hub.get(&key) {
                return Ok(ws_upgrade.on_upgrade(move |socket| {
                    chat::attach_chat_socket(socket, running, workspace_name, item_id)
                }));
            }
            validate_session_id(&sid)
                .map_err(|err| ApiErr(StatusCode::BAD_REQUEST, err.to_string()))?;
            let record = get_session_record(&root, &sid)
                .ok_or_else(|| EngineerError::SessionNotFound(sid.clone()))?;
            if record.archived {
                return Err(ApiErr(
                    StatusCode::CONFLICT,
                    "Unarchive the session before resuming it.".into(),
                ));
            }
            Some(record)
        } else {
            None
        };
        let runner = previous
            .as_ref()
            .map(|session| session.runner.clone())
            .or_else(|| q.runner.clone())
            .unwrap_or_else(|| "claude".into());
        let (model, thinking_level) =
            workspace_chat_preferences(&global, &runner, &q, previous.as_ref());
        let session_id = if let Some(session) = &previous {
            session.id.clone()
        } else {
            let rec = create_session_with_metadata(
                &root,
                None,
                None,
                &runner,
                SessionMode::Chat,
                q.title.clone(),
                Some(purpose.clone()),
            )?;
            rec.id
        };
        let cwd = ws
            .targets
            .first()
            .map(|t| t.path.clone())
            .unwrap_or_else(|| ws.artifacts_dir.clone());
        let mut instruction = if purpose == "intake" {
            intake_prompt().to_string()
        } else {
            workspace_prompt().to_string()
        };
        let ctx_ready = GlobalConfig::load(&state.global_config_path)
            .map(|global| {
                engineer_core::embeddings::embedding_setup_state(&global.embeddings).ready
            })
            .unwrap_or(false);
        engineer_core::config::apply_workspace_context_resources_prompt_rule_with_embeddings(
            &mut instruction,
            &ws,
            ctx_ready,
        );
        let system_instruction = (!instruction.trim().is_empty()).then_some(instruction);
        let mut cfg = chat::ChatLaunchConfig {
            workspace: workspace_name,
            cwd,
            runner,
            session_id,
            item_id,
            stage: None,
            item_dir: root,
            artifacts_dir: ws.artifacts_dir.clone(),
            extra_source_dirs: ws.targets.iter().map(|t| t.path.clone()).collect(),
            mention_targets: ws
                .targets
                .iter()
                .map(|t| (t.name.clone(), t.path.clone()))
                .collect(),
            mention_issue_cache: Arc::clone(&state.mention_issues),
            seed_prompt: None,
            system_instruction,
            resume: previous.is_some(),
            model,
            thinking_level,
            sql_mcp_enabled: false,
            sql_mcp_internal: false,
            agent_session_id: None,
        };
        return Ok(ws_upgrade.on_upgrade(move |socket| async move {
            let workspace = cfg.workspace.clone();
            let item_id = cfg.item_id.clone();
            let running = {
                let _guard = state.mutations.lock().unwrap();
                let key = chat::ChatHub::key(&cfg.workspace, &cfg.item_id, &cfg.session_id);
                if let Some(chat) = state.chat_hub.get(&key) {
                    chat
                } else {
                    let Some(record) = get_session_record(&cfg.item_dir, &cfg.session_id) else {
                        return;
                    };
                    if record.archived {
                        return;
                    }
                    if cfg.resume && reopen_session(&cfg.item_dir, &cfg.session_id).is_err() {
                        return;
                    }
                    cfg.agent_session_id = record.agent_session_id;
                    chat::start_chat(cfg, Arc::clone(&state.chat_hub))
                }
            };
            chat::attach_chat_socket(socket, running, workspace, item_id).await;
        }));
    }
    let item_id = q.item.clone().ok_or_else(|| {
        ApiErr(
            StatusCode::BAD_REQUEST,
            "Chat session must be bound to a Work Item (`item` query param)".to_string(),
        )
    })?;
    let mut item = load_work_item_for_review(&ws, &item_id)?;
    if item.readme.meta.draft {
        return Err(ApiErr(
            StatusCode::CONFLICT,
            "Move the draft to Planning before starting an agent session".to_string(),
        ));
    }
    if let Some(attach_sid) = q.attach.as_deref() {
        let workspace_name = q.workspace.clone();
        let key = chat::ChatHub::key(&workspace_name, &item_id, attach_sid);
        if let Some(running) = state.chat_hub.get(&key) {
            return Ok(ws_upgrade.on_upgrade(move |socket| {
                chat::attach_chat_socket(socket, running, workspace_name, item_id)
            }));
        }
        return Err(ApiErr(
            StatusCode::NOT_FOUND,
            format!("Running chat session `{attach_sid}` is no longer active"),
        ));
    }

    if let Some(resume_sid) = q.resume_session.as_deref() {
        let workspace_name = q.workspace.clone();
        let key = chat::ChatHub::key(&workspace_name, &item_id, resume_sid);
        if let Some(running) = state.chat_hub.get(&key) {
            return Ok(ws_upgrade.on_upgrade(move |socket| {
                chat::attach_chat_socket(socket, running, workspace_name, item_id)
            }));
        }
    }
    if q.resume_session.is_none() {
        if let Some(reusable) =
            latest_empty_session_for_launch(&item.dir, &item, &q, SessionMode::Chat)
        {
            let workspace_name = q.workspace.clone();
            let key = chat::ChatHub::key(&workspace_name, &item_id, &reusable.id);
            if let Some(running) = state.chat_hub.get(&key) {
                return Ok(ws_upgrade.on_upgrade(move |socket| {
                    chat::attach_chat_socket(socket, running, workspace_name, item_id)
                }));
            }
            q.resume_session = Some(reusable.id);
        }
    }

    let prep = prepare_session_launch(
        &state,
        &ws,
        &mut item,
        item_id,
        q,
        SessionMode::Chat,
        "claude",
    )?;
    let mention_targets = ws
        .targets
        .iter()
        .enumerate()
        .map(|(index, target)| {
            let path = if prep.stage.is_none() && index == 0 {
                prep.cwd.clone()
            } else {
                target.path.clone()
            };
            (target.name.clone(), path)
        })
        .collect();
    let cfg = chat::ChatLaunchConfig {
        workspace: prep.workspace_name,
        cwd: prep.cwd,
        runner: prep.runner,
        session_id: prep.session_id,
        item_id: prep.item_id,
        stage: prep.stage.map(|s| s.as_str().to_string()),
        item_dir: prep.item_dir,
        artifacts_dir: prep.artifacts_dir,
        extra_source_dirs: prep.extra_source_dirs,
        mention_targets,
        mention_issue_cache: Arc::clone(&state.mention_issues),
        seed_prompt: None,
        system_instruction: (!prep.resume).then_some(prep.seed_prompt),
        resume: prep.resume,
        model: prep.effective_model,
        thinking_level: prep.effective_thinking_level,
        sql_mcp_enabled: prep.sql_mcp_enabled,
        sql_mcp_internal: prep.sql_mcp_internal,
        agent_session_id: prep.agent_session_id,
    };
    let chat_hub = Arc::clone(&state.chat_hub);

    Ok(ws_upgrade.on_upgrade(move |socket| chat::handle_chat_socket(socket, cfg, chat_hub)))
}

fn resolve_ticket_cwd(
    ws: &WorkspaceConfig,
    item: &WorkItem,
    meta: &TicketMeta,
) -> Result<PathBuf, ApiErr> {
    if let Ok(exec) = load_execution_state(&item.dir) {
        if let Some(wt) = exec
            .tickets
            .get(&meta.id)
            .and_then(|t| t.worktree_path.as_deref())
        {
            let wt_path = PathBuf::from(wt);
            if wt_path.exists() {
                return Ok(wt_path);
            }
        }
    }
    Ok(ws.target(&meta.target_repo)?.path.clone())
}

fn resolve_stage_cwd(ws: &WorkspaceConfig, item: &WorkItem, stage: Stage) -> PathBuf {
    match stage {
        Stage::Brief | Stage::Spec | Stage::Tickets | Stage::Delivery => item.dir.clone(),
        Stage::Dev => {
            let mut chosen = ws.targets.first().map(|t| t.path.clone());
            if let Some(ticket_name) = &item.readme.meta.active_ticket {
                if let Ok(tickets) = item.load_tickets() {
                    if let Some((_, doc)) = tickets.iter().find(|(n, _)| n == ticket_name) {
                        if let Ok(target) = ws.target(&doc.meta.target_repo) {
                            chosen = Some(target.path.clone());
                        }
                    }
                }
            }
            chosen.unwrap_or_else(|| item.dir.clone())
        }
        Stage::Triage | Stage::Design | Stage::Verification => ws
            .targets
            .first()
            .map(|t| t.path.clone())
            .unwrap_or_else(|| item.dir.clone()),
    }
}

fn build_stage_seed_prompt(
    ws: &WorkspaceConfig,
    item: &WorkItem,
    stage: Stage,
) -> Result<String, ApiErr> {
    let manifest = build_context_manifest(ws, item)?;
    let mounted = manifest
        .mounted_files
        .iter()
        .map(|p| format!("- {}", p.display()))
        .collect::<Vec<_>>()
        .join("\n");
    let reference = manifest
        .reference_files
        .iter()
        .map(|p| format!("- {}", p.display()))
        .collect::<Vec<_>>()
        .join("\n");
    let excluded = manifest
        .excluded_contexts
        .iter()
        .map(|e| format!("- {e}"))
        .collect::<Vec<_>>()
        .join("\n");
    let targets_info = manifest
        .targets
        .iter()
        .map(|t| {
            format!(
                "- {} (path: {}, base_branch: {}, read_only: {})",
                t.name,
                t.path.display(),
                t.base_branch,
                t.read_only
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    let reference_section = if reference.is_empty() {
        String::new()
    } else {
        format!(
            "\nReference files (read on demand ONLY when mounted files lack exact details, enums, contracts, or for upstream conflict checks):\n{reference}\n"
        )
    };
    Ok(format!(
        "You are executing Work Item `{}` (\"{}\") at stage `{}`.\n\
         Artifact folder: {}\n\
         \n\
         Target repositories:\n{}\n\
         \n\
         Mounted files (primary context; also use reference files when listed below, target paths, and workspace Context Resources MCP tools when needed):\n{}\n\
         {}\
         \n\
         Excluded contexts (DO NOT read):\n{}\n\
         \n\
         Stage instructions:\n{}\n\
         \n\
         Workflow & Ticket State Rules (STRICT):\n\
         - NEVER edit `README.md` or `tickets/*.md` YAML frontmatter (`status`, `stage`, `gate`) or `execution_state.yaml` directly.\n\
         - Valid ticket statuses are strictly `ready`, `in_progress`, `verification`, `done` (managed by Engineer).\n\
         - Use `engineer-mcp` tools for all state transitions: `fail_ticket_verification` (send a failed verification task back to `in_progress`), `request_rewind` (request upstream redesign to `design`/`spec`/`brief`/`tickets`), `run_verification`, `submit_stage_artifact`, `request_human_approval`.\n\
         \n\
         Begin immediately by following the stage instructions and writing outputs into {}.",
        item.readme.meta.id,
        item.readme.meta.title,
        stage,
        item.dir.display(),
        if targets_info.is_empty() { "- (none)" } else { &targets_info },
        if mounted.is_empty() { "- (none)" } else { &mounted },
        reference_section,
        if excluded.is_empty() { "- (none)" } else { &excluded },
        manifest.prompt,
        item.dir.display()
    ))
}

async fn serve_static(uri: Uri) -> Response {
    if uri.path() == "/api" || uri.path().starts_with("/api/") {
        return ApiErr(
            StatusCode::NOT_FOUND,
            "Unknown Engineer API endpoint".to_string(),
        )
        .into_response();
    }
    let raw_path = uri.path().trim_start_matches('/');
    let path = if raw_path.is_empty() {
        "index.html"
    } else {
        raw_path
    };
    match WebAssets::get(path) {
        Some(content) => {
            let mime = mime_guess::from_path(path).first_or_octet_stream();
            ([(header::CONTENT_TYPE, mime.as_ref())], content.data).into_response()
        }
        None => match WebAssets::get("index.html") {
            Some(content) => (
                [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
                content.data,
            )
                .into_response(),
            None => (StatusCode::NOT_FOUND, "UI assets not found").into_response(),
        },
    }
}

fn load_ws(state: &AppState, name: &str) -> Result<WorkspaceConfig, ApiErr> {
    let global = GlobalConfig::load(&state.global_config_path)?;
    let dir = global
        .workspaces
        .get(name)
        .ok_or_else(|| EngineerError::WorkspaceNotFound(name.to_string()))?;
    Ok(WorkspaceConfig::load_from_dir(dir)?)
}

fn summarize_item(item: &WorkItem, archived: bool) -> Result<WorkItemSummaryDto, ApiErr> {
    let candidate_files = [
        "README.md",
        "inquiry.md",
        "brief.md",
        "spec.md",
        "design.md",
        "rewind-request.md",
        "verification-report.md",
    ];
    let mut artifacts: Vec<String> = candidate_files
        .iter()
        .filter(|f| item.dir.join(f).exists())
        .map(|f| (*f).to_string())
        .collect();
    artifacts.extend(list_evidence_files(item));
    if let Ok(entries) = std::fs::read_dir(&item.dir) {
        let mut extras: Vec<String> = entries
            .filter_map(Result::ok)
            .filter_map(|entry| {
                let ft = entry.file_type().ok()?;
                if !ft.is_file() {
                    return None;
                }
                let name = entry.file_name().into_string().ok()?;
                if name.starts_with('.')
                    || name == "execution_state.yaml"
                    || candidate_files.contains(&name.as_str())
                {
                    return None;
                }
                Some(name)
            })
            .collect();
        extras.sort();
        artifacts.extend(extras);
    }
    let attachments = list_attachments(&item.dir)
        .into_iter()
        .map(|att| AttachmentDto {
            id: att.id,
            filename: att.filename,
            mime_type: att.mime_type,
            size: att.size,
            is_image: att.is_image,
        })
        .collect();
    let mut tickets = Vec::new();
    let mut ticket_errors = Vec::new();
    for result in item.read_tickets()? {
        match result {
            Ok((name, _)) => tickets.push(name),
            Err(error) => ticket_errors.push(error.to_string()),
        }
    }
    let m = &item.readme.meta;
    let sequence_active = load_execution_state(&item.dir)
        .map(|s| s.sequence_active)
        .unwrap_or(false);
    Ok(WorkItemSummaryDto {
        id: m.id.clone(),
        title: m.title.clone(),
        work_type: m.work_type,
        stage: m.stage,
        gate: m.gate,
        rewind_target: m.rewind_target,
        active_ticket: m.active_ticket.clone(),
        archived,
        draft: m.draft,
        tags: m.tags.clone(),
        github_linked: github::linked_issue(item)?.is_some(),
        sequence_active,
        artifacts,
        attachments,
        tickets,
        ticket_errors,
    })
}

fn sanitize_relative_path(raw: &str) -> Result<PathBuf, ApiErr> {
    if raw.trim().is_empty() {
        return Err(ApiErr(
            StatusCode::BAD_REQUEST,
            "invalid artifact path".to_string(),
        ));
    }
    let p = Path::new(raw);
    let mut count = 0usize;
    for comp in p.components() {
        if !matches!(comp, Component::Normal(_)) {
            return Err(ApiErr(
                StatusCode::BAD_REQUEST,
                "invalid artifact path".to_string(),
            ));
        }
        count += 1;
    }
    if count == 0 {
        return Err(ApiErr(
            StatusCode::BAD_REQUEST,
            "invalid artifact path".to_string(),
        ));
    }
    Ok(p.to_path_buf())
}

#[derive(Debug)]
struct ApiErr(StatusCode, String);

impl IntoResponse for ApiErr {
    fn into_response(self) -> Response {
        (self.0, Json(serde_json::json!({ "error": self.1 }))).into_response()
    }
}

impl From<EngineerError> for ApiErr {
    fn from(err: EngineerError) -> Self {
        let code = match &err {
            EngineerError::WorkspaceNotFound(_)
            | EngineerError::WorkItemNotFound(_)
            | EngineerError::SessionNotFound(_) => StatusCode::NOT_FOUND,
            EngineerError::SessionNotDeletable(_) => StatusCode::CONFLICT,
            EngineerError::InvalidTransition(_)
            | EngineerError::MissingArtifact { .. }
            | EngineerError::Frontmatter { .. } => StatusCode::BAD_REQUEST,
            _ => StatusCode::INTERNAL_SERVER_ERROR,
        };
        Self(code, err.to_string())
    }
}

#[cfg(test)]
mod api_tests {
    use super::*;
    use engineer_core::config::{init_workspace, AgentProfile, DevExecutionConfig, MergeStrategy};
    use engineer_core::state::{
        create_work_item, TaskAgentConfig, TaskAgentMode, TicketPriority, TicketSeverity, WorkType,
    };
    use tempfile::TempDir;

    #[test]
    fn resuming_work_chat_uses_saved_runner_model_and_effort() {
        use engineer_core::sessions::{update_session_model, update_session_thinking_level};

        let tmp = TempDir::new().unwrap();
        let config = tmp.path().join("config.yaml");
        let repo = tmp.path().join("repo");
        std::fs::create_dir(&repo).unwrap();
        for args in [
            &["init", "-b", "main"][..],
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "commit",
                "--allow-empty",
                "-m",
                "initial",
            ],
            &["checkout", "-b", "epic/square"],
        ] {
            let output = std::process::Command::new("git")
                .current_dir(&repo)
                .args(args)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        }
        let ws = init_workspace(
            "demo",
            &tmp.path().join("artifacts"),
            "app",
            &repo,
            "main",
            None,
            &config,
        )
        .unwrap();
        let mut global = GlobalConfig::load(&config).unwrap();
        global.agents.set_default_model("agy", Some("neon"));
        global
            .agents
            .set_default_thinking_level("agy", Some("high"));
        global.save(&config).unwrap();
        let state = app_state(config);
        let mut item = create_work_item(&ws, "FEAT-1", "Work chat", WorkType::Feature).unwrap();
        let session =
            create_session_with_mode(&item.dir, None, None, "agy", SessionMode::Chat).unwrap();
        update_session_model(&item.dir, &session.id, Some("gemini-4-hydrogen-low")).unwrap();
        update_session_thinking_level(&item.dir, &session.id, Some("low")).unwrap();

        let resume = |item: &mut WorkItem| {
            let query = serde_json::from_value(serde_json::json!({
                "workspace": "demo",
                "resume_session": session.id,
                "runner": "claude",
                "model": "neon",
                "thinking_level": "high",
            }))
            .unwrap();
            prepare_session_launch(
                &state,
                &ws,
                item,
                "FEAT-1".into(),
                query,
                SessionMode::Chat,
                "claude",
            )
            .unwrap()
        };
        let saved = resume(&mut item);
        assert_eq!(
            detect_git_branch(&saved.cwd).as_deref(),
            Some("work/FEAT-1")
        );
        assert_eq!(detect_git_branch(&repo).as_deref(), Some("epic/square"));
        assert_eq!(resume(&mut item).cwd, saved.cwd);
        let fresh_query = serde_json::from_value(serde_json::json!({
            "workspace": "demo",
            "work_scope": true,
        }))
        .unwrap();
        let fresh = prepare_session_launch(
            &state,
            &ws,
            &mut item,
            "FEAT-1".into(),
            fresh_query,
            SessionMode::Terminal,
            "shell",
        )
        .unwrap();
        assert_eq!(fresh.cwd, saved.cwd);
        assert_eq!(saved.session_id, session.id);
        assert_eq!(saved.runner, "agy");
        assert_eq!(
            saved.effective_model.as_deref(),
            Some("gemini-4-hydrogen-low")
        );
        assert_eq!(saved.effective_thinking_level.as_deref(), Some("low"));

        update_session_thinking_level(&item.dir, &session.id, None).unwrap();
        assert_eq!(resume(&mut item).effective_thinking_level, None);
    }

    #[test]
    fn workspace_chat_uses_settings_defaults_for_every_chat_runner() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("config.yaml");
        let runners = [
            ("agy", "gemini-4-hydrogen-low"),
            ("claude", "claude-sonnet"),
            ("codex", "gpt-codex"),
            ("opencode", "provider/model"),
            ("commandcode", "command-model"),
        ];
        let mut global = GlobalConfig::default();
        for (runner, model) in runners {
            assert!(chat::supports_chat_mode(runner));
            global.agents.set_default_model(runner, Some(model));
            global
                .agents
                .set_default_thinking_level(runner, Some("low"));
        }
        global.save(&path).unwrap();
        let global = GlobalConfig::load(&path).unwrap();
        for (runner, model) in runners {
            let launch =
                serde_json::json!({ "workspace": "demo", "scope": "workspace", "runner": runner });
            let mut query: PtyQuery = serde_json::from_value(launch).unwrap();
            let expected = (Some(model.to_owned()), Some("low".to_owned()));
            assert_eq!(
                workspace_chat_preferences(&global, runner, &query, None),
                expected
            );
            query.model = Some("  ".into());
            query.thinking_level = Some("  ".into());
            assert_eq!(
                workspace_chat_preferences(&global, runner, &query, None),
                expected
            );

            let mut previous =
                create_session_with_mode(tmp.path(), None, None, runner, SessionMode::Chat)
                    .unwrap();
            previous.model = Some("previous-model".into());
            previous.thinking_level = Some("medium".into());
            assert_eq!(
                workspace_chat_preferences(&global, runner, &query, Some(&previous)),
                (previous.model.clone(), previous.thinking_level.clone()),
            );
            query.model = Some(" explicit-model ".into());
            query.thinking_level = Some(" high ".into());
            assert_eq!(
                workspace_chat_preferences(&global, runner, &query, Some(&previous)),
                (Some("explicit-model".into()), Some("high".into())),
            );
        }
    }

    #[tokio::test]
    async fn patch_ticket_meta_and_execution_and_workspace_dev_execution_endpoints() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        let ws =
            init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg).unwrap();
        let item = create_work_item(&ws, "FEAT-1", "API Test", WorkType::Feature).unwrap();
        std::fs::create_dir_all(item.dir.join("tickets")).unwrap();
        std::fs::write(
            item.dir.join("tickets/T1.md"),
            "---\nid: T1\nparent: FEAT-1\nstatus: ready\ntarget_repo: app\n---\n\n# T1: First\n",
        )
        .unwrap();

        let state = app_state(global_cfg);

        // 1. PATCH ticket meta
        let updated_meta = patch_ticket_meta(
            State(Arc::clone(&state)),
            AxumPath(("FEAT-1".to_string(), "T1.md".to_string())),
            Query(WorkspaceQuery {
                workspace: "demo".to_string(),
            }),
            Json(PatchTicketMetaBody {
                priority: Some(TicketPriority::Urgent),
                severity: Some(TicketSeverity::Critical),
                order: Some(1),
                auto_work: Some(false),
                depends_on: Some(vec!["T0".to_string()]),
                agent_config: Some(TaskAgentConfig {
                    mode: TaskAgentMode::Custom,
                    agent: Some("codex".to_string()),
                    model: Some("o3".to_string()),
                    thinking_level: Some("high".to_string()),
                }),
            }),
        )
        .await
        .unwrap();
        assert_eq!(updated_meta.0.priority, TicketPriority::Urgent);
        assert!(!updated_meta.0.auto_work);

        // 2. Enriched get_tickets includes new fields
        let cards = get_tickets(
            State(Arc::clone(&state)),
            Query(WorkspaceQuery {
                workspace: "demo".to_string(),
            }),
        )
        .await
        .unwrap();
        assert_eq!(cards.0[0].priority, TicketPriority::Urgent);
        assert_eq!(cards.0[0].severity, TicketSeverity::Critical);
        assert_eq!(cards.0[0].order, Some(1));
        assert!(!cards.0[0].auto_work);

        // 3. GET execution state
        let exec = get_execution(
            State(Arc::clone(&state)),
            AxumPath("FEAT-1".to_string()),
            Query(WorkspaceQuery {
                workspace: "demo".to_string(),
            }),
        )
        .await
        .unwrap();
        assert!(!exec.0.sequence_active);

        // 4. PUT workspace settings with dev_execution + GET workspaces
        settings::put_workspace_settings(
            State(Arc::clone(&state)),
            AxumPath("demo".to_string()),
            Json(settings::WorkspaceSettings {
                folders: vec![repo.clone()],
                projects: vec![],
                dev_execution: Some(DevExecutionConfig {
                    default_agent: AgentProfile {
                        agent: "codex".to_string(),
                        model: Some("gpt-5".to_string()),
                        thinking_level: Some("high".to_string()),
                    },
                    max_parallel_tasks: 4,
                    merge_strategy: MergeStrategy::RebaseFf,
                }),
            }),
        )
        .await
        .unwrap();

        let workspaces = get_workspaces(State(Arc::clone(&state))).await.unwrap();
        assert_eq!(workspaces.0[0].dev_execution.max_parallel_tasks, 4);
        assert_eq!(
            workspaces.0[0].dev_execution.merge_strategy,
            MergeStrategy::RebaseFf
        );
    }

    #[tokio::test]
    async fn marking_last_ticket_done_advances_parent_to_delivery() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        let ws =
            init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg).unwrap();
        let mut item = create_work_item(&ws, "FEAT-2", "Auto deliver", WorkType::Feature).unwrap();
        item.readme.meta.stage = Stage::Dev;
        item.save_readme().unwrap();
        std::fs::create_dir_all(item.dir.join("tickets")).unwrap();
        std::fs::write(
            item.dir.join("tickets/T1.md"),
            "---\nid: T1\nparent: FEAT-2\nstatus: verification\ntarget_repo: app\n---\n\n# T1\n",
        )
        .unwrap();

        let state = app_state(global_cfg);
        let _ = post_ticket_status(
            State(Arc::clone(&state)),
            AxumPath(("FEAT-2".to_string(), "T1.md".to_string())),
            Query(WorkspaceQuery {
                workspace: "demo".to_string(),
            }),
            Json(TicketStatusBody {
                status: TicketStatus::Done,
            }),
        )
        .await
        .unwrap();

        let delivered = load_work_item_for_review(&ws, "FEAT-2").unwrap();
        assert_eq!(delivered.readme.meta.stage, Stage::Delivery);
    }

    #[tokio::test]
    async fn deletes_only_archived_workspace_sessions_and_preserves_session_ids() {
        use engineer_core::sessions::{session_chat_path, session_handoff_path, session_log_path};

        let tmp = TempDir::new().unwrap();
        let config = tmp.path().join("config.yaml");
        let repo = tmp.path().join("repo");
        std::fs::create_dir(&repo).unwrap();
        let ws = init_workspace(
            "demo",
            &tmp.path().join("artifacts"),
            "app",
            &repo,
            "main",
            None,
            &config,
        )
        .unwrap();
        let state = app_state(config);
        let root = workspace_sessions_root(&ws);
        let other =
            create_session_with_mode(&root, None, None, "claude", SessionMode::Chat).unwrap();
        let session =
            create_session_with_mode(&root, None, None, "claude", SessionMode::Chat).unwrap();
        let log = session_log_path(&root, &session.id);
        let chat = session_chat_path(&root, &session.id);
        let handoff = session_handoff_path(&root, &session.id);
        let usage = root
            .join("sessions")
            .join(format!("{}.usage.json", session.id));
        for path in [&log, &chat, &handoff, &usage] {
            std::fs::write(path, "history").unwrap();
        }

        let delete = || {
            delete_workspace_session(
                State(Arc::clone(&state)),
                AxumPath(("demo".into(), session.id.clone())),
            )
        };
        assert_eq!(delete().await.unwrap_err().0, StatusCode::CONFLICT);
        engineer_core::sessions::mark_session_closed(&root, &session.id).unwrap();
        assert_eq!(delete().await.unwrap_err().0, StatusCode::CONFLICT);
        set_session_archived(&root, &session.id, true).unwrap();

        assert_eq!(delete().await.unwrap().0["id"], session.id);
        assert_eq!(delete().await.unwrap_err().0, StatusCode::NOT_FOUND);
        assert_eq!(list_sessions(&root).unwrap(), vec![other.clone()]);
        assert!(session_chat_path(&root, &other.id).exists());
        for path in [&log, &chat, &handoff, &usage] {
            assert!(!path.exists());
        }

        let next =
            create_session_with_mode(&root, None, None, "claude", SessionMode::Chat).unwrap();
        assert_eq!(next.id, "sess-003");
    }

    #[tokio::test]
    async fn manages_workspace_attachment_files_and_safe_open_target() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        let ws =
            init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg).unwrap();
        let item = create_work_item(&ws, "FEAT-3", "Files test", WorkType::Feature).unwrap();
        let state = app_state(global_cfg);

        // Upload an attachment
        let payload = base64::engine::general_purpose::STANDARD.encode(b"hello world");
        let uploaded = post_attachment(
            State(Arc::clone(&state)),
            AxumPath("FEAT-3".to_string()),
            Query(WorkspaceQuery {
                workspace: "demo".to_string(),
            }),
            Json(UploadAttachmentBody {
                filename: "notes.txt".to_string(),
                data_base64: payload,
            }),
        )
        .await
        .unwrap();
        let saved_name = uploaded.0["filename"].as_str().unwrap().to_string();

        // Upload a workspace chat / PRD intake attachment
        let prd_payload = base64::engine::general_purpose::STANDARD.encode(b"# PRD");
        let prd_uploaded = post_workspace_attachment(
            State(Arc::clone(&state)),
            AxumPath("demo".to_string()),
            Json(UploadAttachmentBody {
                filename: "prd.md".to_string(),
                data_base64: prd_payload,
            }),
        )
        .await
        .unwrap();
        let prd_name = prd_uploaded.0["filename"].as_str().unwrap().to_string();

        // Direct workspace files (e.g. markdown produced by workspace chat in .workspace/)
        let ws_root = workspace_sessions_root(&ws);
        std::fs::create_dir_all(&ws_root).unwrap();
        std::fs::write(ws_root.join("trd-draft.md"), b"# TRD").unwrap();
        std::fs::write(ws_root.join(".DS_Store"), b"ignored").unwrap();

        // Workspace files list includes work item attachments, workspace chat attachments, and direct workspace files
        let files = get_workspace_files(State(Arc::clone(&state)), AxumPath("demo".to_string()))
            .await
            .unwrap();
        assert_eq!(files.0.files.len(), 3);
        assert!(files
            .0
            .files
            .iter()
            .any(|f| f.work_item_id == "FEAT-3" && f.filename == saved_name));
        assert!(files.0.files.iter().any(|f| {
            f.work_item_id == WORKSPACE_SESSION_KEY
                && f.filename == prd_name
                && f.relative_path == format!(".workspace/attachments/{prd_name}")
                && f.url == format!("/api/workspaces/demo/attachments/{prd_name}")
        }));
        assert!(files.0.files.iter().any(|f| {
            f.work_item_id == WORKSPACE_SESSION_KEY
                && f.filename == "trd-draft.md"
                && f.relative_path == ".workspace/trd-draft.md"
                && f.url == "/api/workspaces/demo/files/trd-draft.md"
                && f.mime_type == "text/markdown"
        }));
        assert!(!files.0.files.iter().any(|f| f.filename == ".DS_Store"));
        assert_eq!(files.0.total_size, 21);

        // Serving direct workspace file enforces sandbox headers; dotfiles and traversal are rejected
        let md_resp = get_workspace_file(
            State(Arc::clone(&state)),
            AxumPath(("demo".to_string(), "trd-draft.md".to_string())),
        )
        .await
        .unwrap();
        assert_eq!(
            md_resp.headers().get(header::CONTENT_TYPE).unwrap(),
            "text/markdown"
        );
        assert_eq!(
            md_resp.headers().get("x-content-type-options").unwrap(),
            "nosniff"
        );
        assert_eq!(
            md_resp.headers().get("content-security-policy").unwrap(),
            "default-src 'none'; sandbox"
        );
        assert!(resolve_workspace_file_path(&ws_root, ".DS_Store").is_err());
        assert!(resolve_workspace_file_path(&ws_root, "../workspace.yaml").is_err());
        assert!(resolve_workspace_file_path(&ws_root, "sessions/index.json").is_err());

        // Delete direct workspace file removes it
        let del_file_status = delete_workspace_file_handler(
            State(Arc::clone(&state)),
            AxumPath(("demo".to_string(), "trd-draft.md".to_string())),
        )
        .await
        .unwrap();
        assert_eq!(del_file_status, StatusCode::NO_CONTENT);
        assert!(!ws_root.join("trd-draft.md").exists());

        // Delete workspace chat attachment removes it
        let del_ws_status = delete_workspace_attachment(
            State(Arc::clone(&state)),
            AxumPath(("demo".to_string(), prd_name.clone())),
        )
        .await
        .unwrap();
        assert_eq!(del_ws_status, StatusCode::NO_CONTENT);

        // Safe open target resolves artifacts dir and rejects traversal
        assert!(settings::resolve_workspace_open_target(&ws.artifacts_dir, None).is_ok());
        assert!(
            settings::resolve_workspace_open_target(&ws.artifacts_dir, Some("active-work")).is_ok()
        );
        assert!(
            settings::resolve_workspace_open_target(&ws.artifacts_dir, Some("../repo")).is_err()
        );

        // Delete attachment removes it
        let status = delete_attachment_handler(
            State(Arc::clone(&state)),
            AxumPath(("FEAT-3".to_string(), saved_name.clone())),
            Query(WorkspaceQuery {
                workspace: "demo".to_string(),
            }),
        )
        .await
        .unwrap();
        assert_eq!(status, StatusCode::NO_CONTENT);
        assert!(!item.dir.join("attachments").join(&saved_name).exists());

        let after = get_workspace_files(State(Arc::clone(&state)), AxumPath("demo".to_string()))
            .await
            .unwrap();
        assert!(after.0.files.is_empty());
        assert_eq!(after.0.total_size, 0);
    }

    #[tokio::test]
    async fn workspace_and_work_item_attachments_enforce_sandbox_headers() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        let ws =
            init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg).unwrap();
        let _item = create_work_item(&ws, "FEAT-4", "Headers test", WorkType::Feature).unwrap();
        let state = app_state(global_cfg);

        // Workspace SVG attachment must be forced to attachment + nosniff + sandbox CSP
        let svg_b64 = base64::engine::general_purpose::STANDARD
            .encode(b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");
        let uploaded_ws = post_workspace_attachment(
            State(Arc::clone(&state)),
            AxumPath("demo".to_string()),
            Json(UploadAttachmentBody {
                filename: "xss.svg".to_string(),
                data_base64: svg_b64,
            }),
        )
        .await
        .unwrap();
        let ws_name = uploaded_ws.0["filename"].as_str().unwrap().to_string();
        let resp = get_workspace_attachment(
            State(Arc::clone(&state)),
            AxumPath(("demo".to_string(), ws_name)),
        )
        .await
        .unwrap();
        assert_eq!(
            resp.headers().get(header::CONTENT_TYPE).unwrap(),
            "image/svg+xml"
        );
        assert_eq!(
            resp.headers().get(header::CONTENT_DISPOSITION).unwrap(),
            "attachment"
        );
        assert_eq!(
            resp.headers().get("x-content-type-options").unwrap(),
            "nosniff"
        );
        assert_eq!(
            resp.headers().get("content-security-policy").unwrap(),
            "default-src 'none'; sandbox"
        );

        // Safe PNG attachment can render inline while keeping nosniff + sandbox CSP
        let png_b64 = base64::engine::general_purpose::STANDARD
            .encode(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR");
        let uploaded_png = post_workspace_attachment(
            State(Arc::clone(&state)),
            AxumPath("demo".to_string()),
            Json(UploadAttachmentBody {
                filename: "pic.png".to_string(),
                data_base64: png_b64,
            }),
        )
        .await
        .unwrap();
        let png_name = uploaded_png.0["filename"].as_str().unwrap().to_string();
        let png_resp = get_workspace_attachment(
            State(Arc::clone(&state)),
            AxumPath(("demo".to_string(), png_name)),
        )
        .await
        .unwrap();
        assert_eq!(
            png_resp.headers().get(header::CONTENT_TYPE).unwrap(),
            "image/png"
        );
        assert_eq!(
            png_resp.headers().get(header::CONTENT_DISPOSITION).unwrap(),
            "inline"
        );
        assert_eq!(
            png_resp.headers().get("x-content-type-options").unwrap(),
            "nosniff"
        );
        assert_eq!(
            png_resp.headers().get("content-security-policy").unwrap(),
            "default-src 'none'; sandbox"
        );
    }
}
