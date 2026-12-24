//! HTTP and WebSocket routes for workspace sessions, work-item sessions,
//! interactive PTY terminals, and structured agent chat streams.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::extract::ws::WebSocketUpgrade;
use axum::extract::{Path as AxumPath, Query, State};
use axum::response::Response;
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use engineer_core::config::{GlobalConfig, WorkspaceConfig};
use engineer_core::error::EngineerError;
use engineer_core::execution::{load_execution_state, save_execution_state};
use engineer_core::manifest::build_context_manifest;
use engineer_core::playbook::{intake_prompt, workspace_prompt};
use engineer_core::sessions::{
    create_session, create_session_with_metadata, create_session_with_mode, delete_session,
    get_session_record, list_sessions, read_session_log, reopen_session, set_session_archived,
    update_session_title, validate_session_id, SessionMode, SessionRecord, SessionStatus,
};
use engineer_core::state::{load_work_item_for_review, Stage, TicketMeta, TicketStatus, WorkItem};
use serde::{Deserialize, Serialize};

use crate::http::workspace::{load_ws, WorkspaceQuery};
use crate::http::{lock_unpoisoned, ApiError};
use crate::{chat, git_worktree, orchestrator, pty, usage, AppState};

pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route(
            "/api/workspaces/{workspace}/sessions",
            get(get_workspace_sessions).post(post_workspace_session),
        )
        .route(
            "/api/workspaces/{workspace}/sessions/{sid}",
            delete(delete_workspace_session),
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
        .route("/api/pty", get(ws_pty))
        .route("/api/terminal", get(ws_terminal))
        .route("/api/chat", get(ws_chat))
}

#[derive(Debug, Deserialize)]
pub(crate) struct PtyQuery {
    pub(crate) worktree_path: Option<String>,
    pub(crate) workspace: String,
    pub(crate) runner: Option<String>,
    pub(crate) item: Option<String>,
    pub(crate) ticket: Option<String>,
    pub(crate) resume: Option<bool>,
    pub(crate) resume_session: Option<String>,
    pub(crate) work_scope: Option<bool>,
    pub(crate) attach: Option<String>,
    pub(crate) model: Option<String>,
    pub(crate) thinking_level: Option<String>,
    pub(crate) scope: Option<String>,
    pub(crate) purpose: Option<String>,
    pub(crate) title: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct CreateWorkspaceSessionBody {
    runner: Option<String>,
    title: Option<String>,
    purpose: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct UpdateSessionTitleBody {
    title: String,
}

#[derive(Debug, Deserialize)]
pub(crate) struct ArchiveSessionBody {
    archived: bool,
}

pub(crate) const WORKSPACE_SESSION_KEY: &str = "__workspace__";

pub(crate) fn workspace_sessions_root(ws: &WorkspaceConfig) -> PathBuf {
    ws.artifacts_dir.join(".workspace")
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
) -> Result<Json<Vec<WorkspaceSessionDto>>, ApiError> {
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

pub(crate) async fn post_workspace_session(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
    Json(body): Json<CreateWorkspaceSessionBody>,
) -> Result<Json<SessionRecord>, ApiError> {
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
) -> Result<Json<serde_json::Value>, ApiError> {
    validate_session_id(&sid)?;
    let ws = load_ws(&state, &workspace)?;
    let root = workspace_sessions_root(&ws);
    let messages = chat::load_persisted_chat_messages(&root, &sid);
    Ok(Json(serde_json::json!({ "id": sid, "messages": messages })))
}

fn get_usage_for_session(
    item_dir: &std::path::Path,
    sid: &str,
) -> Result<Json<usage::SessionUsageDto>, ApiError> {
    let record = list_sessions(item_dir)?
        .into_iter()
        .find(|record| record.id == sid)
        .ok_or_else(|| ApiError::not_found(format!("Session `{sid}` was not found")))?;
    Ok(Json(usage::session_usage(item_dir, &record)))
}

async fn get_workspace_session_usage(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, sid)): AxumPath<(String, String)>,
) -> Result<Json<usage::SessionUsageDto>, ApiError> {
    validate_session_id(&sid)?;
    let ws = load_ws(&state, &workspace)?;
    let root = workspace_sessions_root(&ws);
    get_usage_for_session(&root, &sid)
}

pub(crate) async fn put_workspace_session_title(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, sid)): AxumPath<(String, String)>,
    Json(body): Json<UpdateSessionTitleBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let root = workspace_sessions_root(&ws);
    update_session_title(&root, &sid, &body.title)?;
    Ok(Json(
        serde_json::json!({ "id": sid, "title": body.title.trim() }),
    ))
}

pub(crate) async fn delete_workspace_session(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, sid)): AxumPath<(String, String)>,
) -> Result<Json<serde_json::Value>, ApiError> {
    validate_session_id(&sid).map_err(|err| ApiError::bad_request(err.to_string()))?;
    let ws = load_ws(&state, &workspace)?;
    let root = workspace_sessions_root(&ws);
    let _guard = lock_unpoisoned(&state.mutations);
    let key = chat::ChatHub::key(&workspace, WORKSPACE_SESSION_KEY, &sid);
    if state.chat_hub.is_alive(&key) {
        return Err(EngineerError::SessionNotDeletable(sid).into());
    }
    delete_session(&root, &sid)?;
    Ok(Json(serde_json::json!({ "id": sid })))
}

pub(crate) async fn put_workspace_session_archive(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, sid)): AxumPath<(String, String)>,
    Json(body): Json<ArchiveSessionBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let root = workspace_sessions_root(&ws);
    let _guard = lock_unpoisoned(&state.mutations);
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
) -> Result<Json<serde_json::Value>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let root = workspace_sessions_root(&ws);
    let chat_key = chat::ChatHub::key(&workspace, WORKSPACE_SESSION_KEY, &sid);
    let _guard = lock_unpoisoned(&state.mutations);
    let killed = state.chat_hub.kill(&chat_key, &root, &sid);
    Ok(Json(serde_json::json!({ "killed": killed, "id": sid })))
}

async fn get_sessions(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<Vec<SessionRecord>>, ApiError> {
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
) -> Result<Json<serde_json::Value>, ApiError> {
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
) -> Result<Json<serde_json::Value>, ApiError> {
    let ws = load_ws(&state, &q.workspace)?;
    let item = load_work_item_for_review(&ws, &id)?;
    let log = read_session_log(&item.dir, &sid)?;
    Ok(Json(serde_json::json!({ "id": sid, "log": log })))
}

async fn get_session_chat(
    State(state): State<Arc<AppState>>,
    AxumPath((id, sid)): AxumPath<(String, String)>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<serde_json::Value>, ApiError> {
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
) -> Result<Json<usage::SessionUsageDto>, ApiError> {
    validate_session_id(&sid)?;
    let ws = load_ws(&state, &q.workspace)?;
    let item = load_work_item_for_review(&ws, &id)?;
    get_usage_for_session(&item.dir, &sid)
}

pub(crate) struct PreparedSession {
    pub(crate) workspace_name: String,
    pub(crate) item_id: String,
    pub(crate) cwd: PathBuf,
    pub(crate) runner: String,
    pub(crate) session_id: String,
    pub(crate) stage: Option<Stage>,
    pub(crate) item_dir: PathBuf,
    pub(crate) artifacts_dir: PathBuf,
    pub(crate) extra_source_dirs: Vec<PathBuf>,
    pub(crate) seed_prompt: String,
    pub(crate) resume: bool,
    pub(crate) effective_model: Option<String>,
    pub(crate) effective_thinking_level: Option<String>,
    pub(crate) sql_mcp_enabled: bool,
    pub(crate) sql_mcp_internal: bool,
    pub(crate) agent_session_id: Option<String>,
}

pub(crate) fn prepare_session_launch(
    state: &AppState,
    ws: &WorkspaceConfig,
    item: &mut WorkItem,
    item_id: String,
    q: PtyQuery,
    mode: SessionMode,
    default_runner: &str,
) -> Result<PreparedSession, ApiError> {
    let previous = q
        .resume_session
        .as_deref()
        .map(|id| {
            list_sessions(&item.dir)?
                .into_iter()
                .find(|session| session.id == id)
                .ok_or_else(|| ApiError::not_found(format!("Session `{id}` was not found")))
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
        return Err(ApiError::bad_request(format!(
            "Runner `{runner}` does not support Chat Mode"
        )));
    }

    if stage == Some(Stage::Dev) && ticket.is_none() {
        let t = ws
            .targets
            .first()
            .ok_or_else(|| ApiError::conflict("Dev requires a Git repository"))?;
        git_worktree::require_repo(&t.path).map_err(ApiError::conflict)?;
    }
    let (cwd, mut seed_prompt) = if let Some(stage) = stage {
        item.readme.meta.stage = stage;
        let cwd = if let Some(file) = &ticket {
            let doc = item
                .read_tickets()?
                .into_iter()
                .filter_map(Result::ok)
                .find_map(|(name, doc)| (name == *file || doc.meta.id == *file).then_some(doc))
                .ok_or_else(|| ApiError::not_found(format!("Task `{file}` was not found")))?;
            if !matches!(
                doc.meta.status,
                TicketStatus::InProgress | TicketStatus::Verification
            ) {
                return Err(ApiError::conflict(
                    "The task must be in progress or verification to start an agent session"
                        .to_string(),
                ));
            }
            item.readme.meta.active_ticket = Some(file.clone());
            let cwd = resolve_ticket_cwd(ws, item, &doc.meta)?;
            git_worktree::require_repo(&cwd).map_err(ApiError::conflict)?;
            cwd
        } else {
            resolve_stage_cwd(ws, item, stage)
        };
        (cwd, build_stage_seed_prompt(ws, item, stage)?)
    } else {
        let cwd = if let Some(target) = ws.targets.first() {
            let _guard = lock_unpoisoned(&state.mutations);
            let branch = orchestrator::Orchestrator::trunk_branch(&item_id);
            let worktree = ws
                .artifacts_dir
                .join(".worktrees")
                .join("work-items")
                .join(&item_id);
            let cwd = git_worktree::open_work_trunk(
                &target.path,
                &target.base_branch,
                &branch,
                &worktree,
            )
            .map_err(|err| ApiError::conflict(format!("Could not open {branch}: {err}")))?;
            let mut execution = load_execution_state(&item.dir)?;
            if execution.work_trunks.get(&target.name) != Some(&branch) {
                execution.work_trunks.insert(target.name.clone(), branch);
                save_execution_state(&item.dir, &execution)?;
            }
            cwd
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
    seed_prompt.push_str("\n\n");
    seed_prompt.push_str(engineer_core::citations::CODE_CITATION_PROMPT);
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
) -> Result<Response, ApiError> {
    let ws = load_ws(&state, &q.workspace)?;
    let item_id = q.item.clone().ok_or_else(|| {
        ApiError::bad_request(
            "PTY session must be bound to a Work Item (`item` query param)".to_string(),
        )
    })?;
    let mut item = load_work_item_for_review(&ws, &item_id)?;
    if item.readme.meta.draft {
        return Err(ApiError::conflict(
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
        return Err(ApiError::not_found(format!(
            "Running session `{attach_sid}` is no longer active"
        )));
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

async fn ws_terminal(
    ws_upgrade: WebSocketUpgrade,
    State(state): State<Arc<AppState>>,
    Query(q): Query<TerminalQuery>,
) -> Result<Response, ApiError> {
    let ws = load_ws(&state, &q.workspace)?;
    if let Some(attach_id) = q.attach.as_deref() {
        if let Some(running) = state.terminal_hub.get(&q.workspace, attach_id) {
            return Ok(
                ws_upgrade.on_upgrade(move |socket| pty::attach_terminal_socket(socket, running))
            );
        }
        return Err(ApiError::not_found(format!(
            "Terminal `{attach_id}` is no longer active"
        )));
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

    let cwd = match q.cwd.as_deref().filter(|v| !v.is_empty()) {
        Some(path) => match ws
            .targets
            .iter()
            .find(|t| t.name == path || t.path.to_string_lossy() == path)
        {
            Some(t) => t.path.clone(),
            None => registered_tree(&ws, path)?.path,
        },
        None => ws
            .targets
            .first()
            .map(|t| t.path.clone())
            .unwrap_or_else(|| ws.artifacts_dir.clone()),
    };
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

pub(crate) fn workspace_chat_preferences(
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

pub(crate) fn registered_tree(
    ws: &WorkspaceConfig,
    path: &str,
) -> Result<git_worktree::SwitchOutcome, ApiError> {
    let t = ws
        .targets
        .first()
        .ok_or_else(|| ApiError::conflict("No source folder configured"))?;
    git_worktree::switch_workspace_git(&t.path, None, Some(path), false, None)
        .map_err(|e| ApiError::conflict(e.to_string()))
}

async fn ws_chat(
    ws_upgrade: WebSocketUpgrade,
    State(state): State<Arc<AppState>>,
    Query(mut q): Query<PtyQuery>,
) -> Result<Response, ApiError> {
    let mut ws = load_ws(&state, &q.workspace)?;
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
            return Err(ApiError::not_found(format!(
                "Running workspace chat session `{attach_sid}` is no longer active"
            )));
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
            validate_session_id(&sid).map_err(|err| ApiError::bad_request(err.to_string()))?;
            let record = get_session_record(&root, &sid)
                .ok_or_else(|| EngineerError::SessionNotFound(sid.clone()))?;
            if record.archived {
                return Err(ApiError::conflict(
                    "Unarchive the session before resuming it.",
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
        let requested = match &previous {
            Some(rec) => rec.worktree_path.as_ref().and_then(|p| p.to_str()),
            None => q.worktree_path.as_deref(),
        };
        let checkout = if let Some(path) = requested {
            let tree = registered_tree(&ws, path)?;
            if previous
                .as_ref()
                .and_then(|r| r.branch.as_ref())
                .is_some_and(|b| b != &tree.branch)
            {
                return Err(ApiError::conflict(
                    "The session worktree has changed branches.",
                ));
            }
            ws.targets[0].path = tree.path.clone();
            Some((tree.path, tree.branch))
        } else {
            None
        };
        let session_id = if let Some(session) = &previous {
            session.id.clone()
        } else {
            let rec = engineer_core::sessions::create_session_in_checkout(
                &root,
                None,
                None,
                &runner,
                SessionMode::Chat,
                q.title.clone(),
                Some(purpose.clone()),
                checkout,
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
        instruction.push_str("\n\n");
        instruction.push_str(engineer_core::citations::CODE_CITATION_PROMPT);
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
                let _guard = lock_unpoisoned(&state.mutations);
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
        ApiError::bad_request(
            "Chat session must be bound to a Work Item (`item` query param)".to_string(),
        )
    })?;
    let mut item = load_work_item_for_review(&ws, &item_id)?;
    if item.readme.meta.draft {
        return Err(ApiError::conflict(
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
        return Err(ApiError::not_found(format!(
            "Running chat session `{attach_sid}` is no longer active"
        )));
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
    let managed_task = if prep.stage == Some(Stage::Dev) {
        load_execution_state(&prep.item_dir)?
            .tickets
            .into_iter()
            .find_map(|(ticket, exec)| {
                let branch = exec.work_branch?;
                let path = Path::new(exec.worktree_path.as_deref()?);
                (exec.session_id.as_deref() == Some(prep.session_id.as_str()) && path == prep.cwd)
                    .then_some((ticket, branch))
            })
    } else {
        None
    };
    let mut instruction = (!prep.resume || prep.runner == "claude").then_some(prep.seed_prompt);
    if let Some((_, branch)) = &managed_task {
        let commit_instruction = orchestrator::task_commit_instruction(branch);
        if let Some(prompt) = &mut instruction {
            prompt.push_str("\n\n");
            prompt.push_str(&commit_instruction);
        } else {
            instruction = Some(commit_instruction);
        }
    }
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
        system_instruction: instruction,
        resume: prep.resume,
        model: prep.effective_model,
        thinking_level: prep.effective_thinking_level,
        sql_mcp_enabled: prep.sql_mcp_enabled,
        sql_mcp_internal: prep.sql_mcp_internal,
        agent_session_id: prep.agent_session_id,
    };
    let chat_hub = Arc::clone(&state.chat_hub);

    let orchestrator = Arc::clone(&state.orchestrator);
    Ok(ws_upgrade.on_upgrade(move |socket| async move {
        let workspace = cfg.workspace.clone();
        let item_id = cfg.item_id.clone();
        let session_id = cfg.session_id.clone();
        let key = chat::ChatHub::key(&workspace, &item_id, &session_id);
        let running = if let Some(running) = chat_hub.get(&key) {
            running
        } else {
            let (running, turns) = chat::start_chat_with_turns(cfg, chat_hub);
            if let Some((ticket, _)) = managed_task {
                orchestrator.spawn_turn_watcher(
                    workspace.clone(),
                    item_id.clone(),
                    ticket,
                    session_id,
                    false,
                    turns,
                );
            }
            running
        };
        chat::attach_chat_socket(socket, running, workspace, item_id).await;
    }))
}

pub(crate) fn resolve_ticket_cwd(
    ws: &WorkspaceConfig,
    item: &WorkItem,
    meta: &TicketMeta,
) -> Result<PathBuf, ApiError> {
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

pub(crate) fn resolve_stage_cwd(ws: &WorkspaceConfig, item: &WorkItem, stage: Stage) -> PathBuf {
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

pub(crate) fn build_stage_seed_prompt(
    ws: &WorkspaceConfig,
    item: &WorkItem,
    stage: Stage,
) -> Result<String, ApiError> {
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
