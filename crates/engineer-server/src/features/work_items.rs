//! HTTP routes for work items, tickets, execution orchestration, artifacts, gates,
//! verification runs, and work-item attachments.

use std::convert::Infallible;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Path as AxumPath, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post, put};
use axum::{Json, Router};
use base64::Engine as _;
use engineer_core::config::WorkspaceConfig;
use engineer_core::error::EngineerError;
use engineer_core::execution::{
    load_execution_state, DiffStats, ExecState, WorkItemExecutionState,
};
use engineer_core::frontmatter::Document;
use engineer_core::manifest::build_context_manifest;
use engineer_core::rewind::{request_rewind, resolve_rewind};
use engineer_core::sessions::{
    delete_attachment, list_attachments, resolve_attachment_path, save_attachment,
};
use engineer_core::state::{
    advance_work_item, append_revision_log, approve_work_item, bypass_triage_gate,
    check_stage_parity, create_work_item_with_options, list_evidence_files, load_work_item,
    load_work_item_for_review, move_draft_to_planning, scan_archived_work_items, scan_work_items,
    set_work_item_tags, sync_artifact_index, sync_brief_additional_notes, transition_ticket, Gate,
    GitHubAssignee, PullRequestState, ReadmeView, Stage, TaskAgentConfig, TicketMeta,
    TicketPriority, TicketSeverity, TicketStatus, UnreadableWorkItem, WorkItem, WorkType,
    EVIDENCE_DIR,
};
use engineer_core::verification::{VerificationOutcome, VERIFICATION_STATE_FILE};
use engineer_core::verify::{run_layer1_verify, run_layer1_verify_with_output};
use serde::{Deserialize, Serialize};

use crate::http::workspace::{
    attachment_response, load_ws, sanitize_relative_path, UploadAttachmentBody, WorkspaceQuery,
};
use crate::http::{lock_unpoisoned, ApiError};
use crate::{context_resources, git_worktree, github, orchestrator, AppState};

pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route(
            "/api/workspaces/{workspace}/work-items/batch",
            post(post_work_items_batch),
        )
        .route("/api/work-items/{id}/plan", post(post_plan))
        .route("/api/work-items/{id}/tags", put(put_work_item_tags))
        .route("/api/work-items", get(get_work_items).post(post_work_item))
        .route("/api/tickets", get(get_tickets))
        .route(
            "/api/workspaces/{workspace}/unreadable-items",
            get(get_unreadable_items),
        )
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
        .route(
            "/api/work-items/{id}/attachments",
            post(post_attachment).layer(DefaultBodyLimit::max(32 * 1024 * 1024)),
        )
        .route(
            "/api/work-items/{id}/attachments/{filename}",
            get(get_attachment).delete(delete_attachment_handler),
        )
}

#[derive(Debug, Serialize)]
pub(crate) struct AttachmentDto {
    id: String,
    filename: String,
    mime_type: String,
    size: u64,
    is_image: bool,
}

#[derive(Debug, Serialize)]
pub(crate) struct PullRequestSummaryDto {
    repo: String,
    number: u64,
    url: String,
    title: String,
    state: PullRequestState,
    conflict: bool,
}

#[derive(Debug, Serialize)]
pub(crate) struct WorkItemSummaryDto {
    id: String,
    pub(crate) title: String,
    #[serde(rename = "type")]
    pub(crate) work_type: WorkType,
    stage: Stage,
    gate: Gate,
    rewind_target: Option<Stage>,
    active_ticket: Option<String>,
    archived: bool,
    pub(crate) draft: bool,
    pub(crate) tags: Vec<String>,
    github_linked: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    github_issue_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    github_issue_state: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    github_assignees: Vec<GitHubAssignee>,
    sequence_active: bool,
    artifacts: Vec<String>,
    attachments: Vec<AttachmentDto>,
    tickets: Vec<String>,
    ticket_errors: Vec<String>,
    pull_requests: Vec<PullRequestSummaryDto>,
}

#[derive(Debug, Serialize)]
pub(crate) struct TicketCardDto {
    pub(crate) id: String,
    pub(crate) file: String,
    pub(crate) parent_id: String,
    pub(crate) parent_title: String,
    pub(crate) title: String,
    pub(crate) status: TicketStatus,
    pub(crate) board_stage: Stage,
    pub(crate) target_repo: String,
    pub(crate) target_paths: Vec<String>,
    pub(crate) depends_on: Vec<String>,
    pub(crate) priority: TicketPriority,
    pub(crate) severity: TicketSeverity,
    pub(crate) order: Option<u32>,
    pub(crate) auto_work: bool,
    pub(crate) agent_config: TaskAgentConfig,
    pub(crate) exec_state: ExecState,
    pub(crate) has_worktree: bool,
    pub(crate) work_branch: Option<String>,
    pub(crate) session_id: Option<String>,
    pub(crate) last_error: Option<String>,
    pub(crate) diff_stats: Option<DiffStats>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct ArtifactQuery {
    pub(crate) workspace: String,
    file: String,
}

#[derive(Debug, Deserialize)]
pub(crate) struct BatchCreateWorkItemsBody {
    pub(crate) items: Vec<CreateWorkItemBody>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct TicketStatusBody {
    pub(crate) status: TicketStatus,
}

#[derive(Debug, Deserialize)]
pub(crate) struct CreateWorkItemBody {
    id: String,
    pub(crate) title: String,
    #[serde(rename = "type")]
    pub(crate) work_type: WorkType,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    pub(crate) draft: bool,
    #[serde(default)]
    pub(crate) tags: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct UpdateTagsBody {
    pub(crate) tags: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct SaveArtifactBody {
    file: String,
    pub(crate) content: String,
}

#[derive(Debug, Deserialize)]
struct SaveReadmeBody {
    pub(crate) title: String,
    active_ticket: Option<String>,
    description: String,
    explanation: String,
    artifact_index: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct RewindResolveBody {
    apply: bool,
}

pub(crate) fn list_board_items(ws: &WorkspaceConfig) -> Result<Vec<(WorkItem, bool)>, ApiError> {
    let active = scan_work_items(ws)?;
    let active_ids: std::collections::HashSet<String> = active
        .items
        .iter()
        .map(|item| item.readme.meta.id.clone())
        .chain(active.unreadable.iter().map(|item| item.id.clone()))
        .collect();
    let archived = scan_archived_work_items(ws)?
        .items
        .into_iter()
        .filter(|item| !active_ids.contains(&item.readme.meta.id))
        .map(|item| (item, true));
    Ok(active
        .items
        .into_iter()
        .map(|item| (item, false))
        .chain(archived)
        .collect())
}

/// The board's items, and those it has to leave out because a file cannot be read.
fn summarize_board(
    ws: &WorkspaceConfig,
) -> Result<(Vec<WorkItemSummaryDto>, Vec<UnreadableWorkItem>), ApiError> {
    let mut unreadable = scan_work_items(ws)?.unreadable;
    unreadable.extend(scan_archived_work_items(ws)?.unreadable);
    let mut items = Vec::new();
    for (item, archived) in list_board_items(ws)? {
        match summarize_item(&item, archived) {
            Ok(summary) => items.push(summary),
            Err(err) => unreadable.push(UnreadableWorkItem {
                id: item.readme.meta.id,
                path: item.dir.clone(),
                error: err.to_string(),
                dir: item.dir,
            }),
        }
    }
    Ok((items, unreadable))
}

/// The items the board cannot show, so the page can say so instead of leaving them out.
async fn get_unreadable_items(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
) -> Result<Json<Vec<UnreadableWorkItem>>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    Ok(Json(summarize_board(&ws)?.1))
}

async fn get_work_items(
    State(state): State<Arc<AppState>>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<Vec<WorkItemSummaryDto>>, ApiError> {
    let ws = load_ws(&state, &q.workspace)?;
    Ok(Json(summarize_board(&ws)?.0))
}

pub(crate) async fn get_tickets(
    State(state): State<Arc<AppState>>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<Vec<TicketCardDto>>, ApiError> {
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

/// Runs work that starts an agent or merges its changes to the end, even if the browser
/// closes the request. Stopping halfway would leave a ticket without its agent.
async fn run_to_end<T: Send + 'static>(
    work: impl std::future::Future<Output = Result<T, String>> + Send + 'static,
) -> Result<T, ApiError> {
    tokio::spawn(work)
        .await
        .map_err(|err| ApiError::internal(err.to_string()))?
        .map_err(ApiError::bad_request)
}

pub(crate) async fn post_ticket_status(
    State(state): State<Arc<AppState>>,
    AxumPath((id, file)): AxumPath<(String, String)>,
    Query(q): Query<WorkspaceQuery>,
    Json(body): Json<TicketStatusBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let rel = sanitize_relative_path(&file)?;
    if rel.components().count() != 1 {
        return Err(ApiError::bad_request("invalid ticket filename".to_string()));
    }
    if body.status == TicketStatus::InProgress {
        let message = format!("Ticket {file} -> {:?}", body.status);
        let orch = Arc::clone(&state.orchestrator);
        let exec = run_to_end(async move {
            orch.trigger_manual_in_progress(&q.workspace, &id, &file)
                .await
        })
        .await?;
        return Ok(Json(serde_json::json!({
            "message": message,
            "execution": exec,
        })));
    }
    let _guard = lock_unpoisoned(&state.mutations);
    let ws = load_ws(&state, &q.workspace)?;
    let mut item = load_work_item(&ws, &id)?;
    transition_ticket(&mut item, &file, body.status)?;
    let mut not_delivered = None;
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
                if let Err(err) = advance_work_item(&ws, &mut item) {
                    not_delivered = Some(err);
                    break;
                }
            }
        }
    }
    let moved = format!("Ticket {file} -> {:?}", body.status);
    let message = match not_delivered {
        Some(reason) => format!("{moved}. Not delivered yet: {reason}"),
        None => moved,
    };
    Ok(Json(serde_json::json!({ "message": message })))
}

#[derive(Debug, Deserialize)]
pub(crate) struct PatchTicketMetaBody {
    pub(crate) priority: Option<TicketPriority>,
    pub(crate) severity: Option<TicketSeverity>,
    pub(crate) order: Option<u32>,
    pub(crate) auto_work: Option<bool>,
    pub(crate) depends_on: Option<Vec<String>>,
    pub(crate) agent_config: Option<TaskAgentConfig>,
}

#[derive(Debug, Deserialize)]
struct RequestChangesBody {
    feedback: String,
}

pub(crate) async fn get_execution(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<WorkItemExecutionState>, ApiError> {
    let ws = load_ws(&state, &q.workspace)?;
    let item = load_work_item(&ws, &id)?;
    let exec = load_execution_state(&item.dir)?;
    Ok(Json(exec))
}

async fn post_execution_start(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<WorkItemExecutionState>, ApiError> {
    let orch = Arc::clone(&state.orchestrator);
    let exec = run_to_end(async move { orch.start_sequence(&q.workspace, &id).await }).await?;
    Ok(Json(exec))
}

async fn post_execution_pause(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<WorkItemExecutionState>, ApiError> {
    let exec = state
        .orchestrator
        .pause_sequence(&q.workspace, &id)
        .await
        .map_err(ApiError::bad_request)?;
    Ok(Json(exec))
}

pub(crate) async fn patch_ticket_meta(
    State(state): State<Arc<AppState>>,
    AxumPath((id, ticket)): AxumPath<(String, String)>,
    Query(q): Query<WorkspaceQuery>,
    Json(body): Json<PatchTicketMetaBody>,
) -> Result<Json<TicketMeta>, ApiError> {
    let _guard = lock_unpoisoned(&state.mutations);
    let ws = load_ws(&state, &q.workspace)?;
    let item = load_work_item(&ws, &id)?;
    let (file, _) = item
        .load_tickets()?
        .into_iter()
        .find(|(f, d)| d.meta.id == ticket || *f == ticket)
        .ok_or_else(|| ApiError::not_found(format!("Ticket `{ticket}` not found")))?;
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
) -> Result<Json<git_worktree::TaskDiffResponse>, ApiError> {
    let ws = load_ws(&state, &q.workspace)?;
    let item = load_work_item(&ws, &id)?;
    let (_, doc) = item
        .load_tickets()?
        .into_iter()
        .find(|(f, d)| d.meta.id == ticket || *f == ticket)
        .ok_or_else(|| ApiError::not_found(format!("Ticket `{ticket}` not found")))?;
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

    let diff =
        git_worktree::compute_task_diff(&wt_path, &trunk, &task_br).map_err(ApiError::internal)?;
    Ok(Json(diff))
}

async fn post_approve_merge(
    State(state): State<Arc<AppState>>,
    AxumPath((id, ticket)): AxumPath<(String, String)>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let orch = Arc::clone(&state.orchestrator);
    let (outcome, execution) =
        run_to_end(async move { orch.approve_and_merge(&q.workspace, &id, &ticket).await }).await?;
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
) -> Result<Json<WorkItemExecutionState>, ApiError> {
    let orch = Arc::clone(&state.orchestrator);
    let exec = run_to_end(async move {
        orch.request_changes(&q.workspace, &id, &ticket, &body.feedback)
            .await
    })
    .await?;
    Ok(Json(exec))
}

async fn post_resume_ticket(
    State(state): State<Arc<AppState>>,
    AxumPath((id, ticket)): AxumPath<(String, String)>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<WorkItemExecutionState>, ApiError> {
    let orch = Arc::clone(&state.orchestrator);
    let exec = run_to_end(async move { orch.resume_interrupted(&q.workspace, &id, &ticket).await })
        .await?;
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
) -> Result<Json<WorkItemExecutionState>, ApiError> {
    let reason = body.reason.trim().to_string();
    if reason.is_empty() {
        return Err(ApiError::bad_request(
            "Failure reason is required".to_string(),
        ));
    }
    let orch = Arc::clone(&state.orchestrator);
    let exec = run_to_end(async move {
        orch.fail_verification(&q.workspace, &id, &ticket, &reason)
            .await
    })
    .await?;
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
) -> Result<Json<serde_json::Value>, ApiError> {
    let reason = body.reason.trim();
    if reason.is_empty() {
        return Err(ApiError::bad_request(
            "Rewind reason is required".to_string(),
        ));
    }
    {
        let _guard = lock_unpoisoned(&state.mutations);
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
) -> Result<Json<WorkItemSummaryDto>, ApiError> {
    let _guard = lock_unpoisoned(&state.mutations);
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
) -> Result<Json<WorkItemSummaryDto>, ApiError> {
    let _guard = lock_unpoisoned(&state.mutations);
    let ws = load_ws(&state, &q.workspace)?;
    let mut item = load_work_item(&ws, &id)?;
    set_work_item_tags(&mut item, &body.tags)?;
    Ok(Json(summarize_item(&item, false)?))
}

pub(crate) async fn post_work_items_batch(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
    Json(body): Json<BatchCreateWorkItemsBody>,
) -> Result<Json<Vec<WorkItemSummaryDto>>, ApiError> {
    let _guard = lock_unpoisoned(&state.mutations);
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

async fn post_plan(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<WorkItemSummaryDto>, ApiError> {
    let _guard = lock_unpoisoned(&state.mutations);
    let ws = load_ws(&state, &q.workspace)?;
    let mut item = load_work_item(&ws, &id)?;
    move_draft_to_planning(&mut item)?;
    Ok(Json(summarize_item(&item, false)?))
}

async fn get_manifest(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let ws = load_ws(&state, &q.workspace)?;
    let item = load_work_item_for_review(&ws, &id)?;
    let manifest = build_context_manifest(&ws, &item)?;
    Ok(Json(serde_json::to_value(manifest).unwrap_or_default()))
}

async fn get_readme(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<ReadmeView>, ApiError> {
    let ws = load_ws(&state, &q.workspace)?;
    let item = load_work_item_for_review(&ws, &id)?;
    Ok(Json(ReadmeView::from_document(&item.readme)))
}

async fn put_readme(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
    Json(body): Json<SaveReadmeBody>,
) -> Result<Json<ReadmeView>, ApiError> {
    let _guard = lock_unpoisoned(&state.mutations);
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
) -> Result<Json<serde_json::Value>, ApiError> {
    let ws = load_ws(&state, &q.workspace)?;
    let item = load_work_item_for_review(&ws, &id)?;
    let rel = sanitize_relative_path(&q.file)?;
    let full = item.dir.join(rel);
    let content = std::fs::read_to_string(&full).map_err(|source| {
        if source.kind() == std::io::ErrorKind::NotFound {
            ApiError::not_found(format!("Artifact not found: {}", q.file))
        } else {
            EngineerError::Io { path: full, source }.into()
        }
    })?;
    Ok(Json(
        serde_json::json!({ "file": q.file, "content": content }),
    ))
}

pub(crate) async fn put_artifact(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
    Json(body): Json<SaveArtifactBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let _guard = lock_unpoisoned(&state.mutations);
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
    engineer_core::config::write_document(&full, body.content.as_bytes())?;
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
) -> Result<Json<serde_json::Value>, ApiError> {
    let _guard = lock_unpoisoned(&state.mutations);
    let ws = load_ws(&state, &q.workspace)?;
    let mut item = load_work_item(&ws, &id)?;
    approve_work_item(&mut item)?;
    Ok(Json(serde_json::json!({ "message": "Approved" })))
}

async fn post_advance(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let _guard = lock_unpoisoned(&state.mutations);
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
) -> Result<Json<serde_json::Value>, ApiError> {
    let _guard = lock_unpoisoned(&state.mutations);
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
) -> Result<Json<serde_json::Value>, ApiError> {
    let _guard = lock_unpoisoned(&state.mutations);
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
) -> Result<Json<serde_json::Value>, ApiError> {
    let _guard = lock_unpoisoned(&state.mutations);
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
    fn acquire(state: Arc<AppState>, item_dir: &Path) -> Result<Self, ApiError> {
        if !state
            .verification_runs
            .lock()
            .unwrap()
            .insert(item_dir.to_owned())
        {
            return Err(ApiError::conflict(
                "Layer 1 verification is already running for this item.",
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
) -> Result<Response, ApiError> {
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
                "outcome": report.outcome,
                "exitCode": report.failure().and_then(|check| check.exit_code),
                "unchecked": report.unchecked(),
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
) -> Result<Json<serde_json::Value>, ApiError> {
    let ws = load_ws(&state, &q.workspace)?;
    let item = load_work_item(&ws, &id)?;
    let slot = VerificationSlot::acquire(state, &item.dir)?;
    let report = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        run_layer1_verify(&ws, &item)
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))??;
    Ok(Json(serde_json::json!({
        "message": match report.outcome {
            VerificationOutcome::Passed => "Layer 1 verify PASSED",
            VerificationOutcome::Failed => "Layer 1 verify FAILED",
            VerificationOutcome::NoCommand => "Layer 1 verify NOT RUN: no verification command is set",
        },
        "report": report
    })))
}

pub(crate) async fn post_attachment(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<WorkspaceQuery>,
    Json(body): Json<UploadAttachmentBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let ws = load_ws(&state, &q.workspace)?;
    let item = load_work_item_for_review(&ws, &id)?;
    let raw_b64 = body
        .data_base64
        .split_once(",")
        .map(|(_, b)| b)
        .unwrap_or(&body.data_base64);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(raw_b64.trim())
        .map_err(|e| ApiError::bad_request(format!("Invalid base64 payload: {e}")))?;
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

async fn get_attachment(
    State(state): State<Arc<AppState>>,
    AxumPath((id, filename)): AxumPath<(String, String)>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<Response, ApiError> {
    let ws = load_ws(&state, &q.workspace)?;
    let item = load_work_item_for_review(&ws, &id)?;
    let path = resolve_attachment_path(&item.dir, &filename)?;
    let bytes = std::fs::read(&path).map_err(|e| ApiError::internal(e.to_string()))?;
    Ok(attachment_response(&filename, bytes))
}

pub(crate) async fn delete_attachment_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((id, filename)): AxumPath<(String, String)>,
    Query(q): Query<WorkspaceQuery>,
) -> Result<StatusCode, ApiError> {
    let _guard = lock_unpoisoned(&state.mutations);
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

fn summarize_item(item: &WorkItem, archived: bool) -> Result<WorkItemSummaryDto, ApiError> {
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
                    || name == VERIFICATION_STATE_FILE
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
    let github_issue = m.github_issue.as_ref();
    let sequence_active = load_execution_state(&item.dir)
        .map(|s| s.sequence_active)
        .unwrap_or(false);
    let mut pull_requests = m.pull_requests.iter().collect::<Vec<_>>();
    pull_requests.sort_by_key(|pr| pr.number);
    let pull_requests = pull_requests
        .into_iter()
        .map(|pr| PullRequestSummaryDto {
            repo: pr.repo.clone(),
            number: pr.number,
            url: pr.url.clone(),
            title: pr.title.clone(),
            state: pr.state,
            conflict: pr.conflict,
        })
        .collect();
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
        github_issue_type: github_issue.and_then(|issue| issue.issue_type.clone()),
        github_issue_state: github_issue.and_then(|issue| issue.state.clone()),
        github_assignees: github_issue
            .map(|issue| issue.assignees.clone())
            .unwrap_or_default(),
        sequence_active,
        artifacts,
        attachments,
        tickets,
        ticket_errors,
        pull_requests,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use engineer_core::config::init_workspace;
    use engineer_core::state::{
        create_work_item, load_work_item, set_pull_requests, PullRequest, WorkType,
    };
    use tempfile::TempDir;

    fn test_workspace(tmp: &TempDir) -> WorkspaceConfig {
        init_workspace(
            "demo",
            &tmp.path().join("artifacts"),
            "app",
            tmp.path(),
            "main",
            None,
            &tmp.path().join("config.yaml"),
        )
        .unwrap()
    }

    #[tokio::test]
    async fn one_unreadable_item_does_not_hide_the_rest_of_the_board() {
        let tmp = TempDir::new().unwrap();
        let ws = test_workspace(&tmp);
        create_work_item(&ws, "FEAT-1", "Readable", WorkType::Feature).unwrap();
        let broken = create_work_item(&ws, "FEAT-2", "Broken", WorkType::Feature).unwrap();
        std::fs::write(broken.dir.join("README.md"), "---\nid: [\n---\n").unwrap();
        let unsummarized = create_work_item(&ws, "GH-12", "Issue", WorkType::Issue).unwrap();
        std::fs::write(unsummarized.dir.join("inquiry.md"), [0xff, 0xfe]).unwrap();
        let state = crate::app_state(tmp.path().join("config.yaml"));
        let query = || {
            Query(WorkspaceQuery {
                workspace: "demo".to_string(),
            })
        };

        let Json(items) = get_work_items(State(Arc::clone(&state)), query())
            .await
            .unwrap_or_else(|_| panic!("the board must still load"));
        let ids: Vec<&str> = items.iter().map(|item| item.id.as_str()).collect();
        assert_eq!(ids, ["FEAT-1"]);
        assert!(get_tickets(State(Arc::clone(&state)), query())
            .await
            .is_ok());
        let Json(unreadable) = get_unreadable_items(State(state), AxumPath("demo".to_string()))
            .await
            .unwrap_or_else(|_| panic!("unreadable items must be listed"));
        let ids: Vec<&str> = unreadable.iter().map(|item| item.id.as_str()).collect();
        assert_eq!(ids, ["FEAT-2", "GH-12"]);
        assert_eq!(unreadable[0].path, broken.dir.join("README.md"));
        assert!(!unreadable[0].error.is_empty());
    }

    fn sample_pull_request(number: u64, state: PullRequestState, conflict: bool) -> PullRequest {
        PullRequest {
            repo: "acme/app".to_string(),
            number,
            url: format!("https://github.com/acme/app/pull/{number}"),
            title: format!("PR {number}"),
            state,
            head_branch: format!("feat/{number}"),
            base_branch: "main".to_string(),
            author: "ade".to_string(),
            check_status: Some("success".to_string()),
            conflict,
        }
    }

    #[test]
    fn summary_always_serializes_pull_requests_for_legacy_items() {
        let tmp = TempDir::new().unwrap();
        let ws = test_workspace(&tmp);
        let item = create_work_item(&ws, "GH-1", "Legacy", WorkType::Issue).unwrap();
        let raw = std::fs::read_to_string(item.readme_path()).unwrap();
        assert!(!raw.contains("pull_requests:"));

        let json = serde_json::to_value(summarize_item(&item, false).unwrap()).unwrap();
        assert_eq!(json["pull_requests"], serde_json::json!([]));
    }

    #[test]
    fn summary_lists_sorted_pull_requests_with_summary_fields_only() {
        let tmp = TempDir::new().unwrap();
        let ws = test_workspace(&tmp);
        let mut item = create_work_item(&ws, "GH-2", "PRs", WorkType::Issue).unwrap();
        set_pull_requests(
            &mut item,
            vec![
                sample_pull_request(9, PullRequestState::Draft, true),
                sample_pull_request(3, PullRequestState::Open, false),
            ],
        )
        .unwrap();

        let reloaded = load_work_item(&ws, "GH-2").unwrap();
        let json = serde_json::to_value(summarize_item(&reloaded, false).unwrap()).unwrap();
        let prs = json["pull_requests"].as_array().unwrap();
        assert_eq!(prs.len(), 2);
        assert_eq!(
            prs[0],
            serde_json::json!({
                "repo": "acme/app",
                "number": 3,
                "url": "https://github.com/acme/app/pull/3",
                "title": "PR 3",
                "state": "open",
                "conflict": false,
            })
        );
        assert_eq!(prs[1]["number"], 9);
        assert_eq!(prs[1]["state"], "draft");
        assert!(prs[1]["conflict"].as_bool().unwrap());
        for pr in prs {
            let object = pr.as_object().unwrap();
            assert_eq!(object.len(), 6);
            for field in ["head_branch", "base_branch", "author", "check_status"] {
                assert!(!object.contains_key(field), "{field} leaked into summary");
            }
        }
    }

    #[tokio::test]
    async fn readme_endpoint_returns_full_pull_request_records() {
        let tmp = TempDir::new().unwrap();
        let ws = test_workspace(&tmp);
        let mut item = create_work_item(&ws, "GH-3", "Detail", WorkType::Issue).unwrap();
        set_pull_requests(
            &mut item,
            vec![sample_pull_request(7, PullRequestState::Merged, false)],
        )
        .unwrap();

        let state = crate::app_state(tmp.path().join("config.yaml"));
        let Json(view) = get_readme(
            State(state),
            AxumPath("GH-3".to_string()),
            Query(WorkspaceQuery {
                workspace: "demo".to_string(),
            }),
        )
        .await
        .unwrap();

        let json = serde_json::to_value(view).unwrap();
        assert_eq!(
            json["meta"]["pull_requests"][0],
            serde_json::json!({
                "repo": "acme/app",
                "number": 7,
                "url": "https://github.com/acme/app/pull/7",
                "title": "PR 7",
                "state": "merged",
                "head_branch": "feat/7",
                "base_branch": "main",
                "author": "ade",
                "check_status": "success",
                "conflict": false,
            })
        );
    }

    #[test]
    fn malformed_stored_pull_requests_are_ignored_while_valid_records_are_exposed() {
        let tmp = TempDir::new().unwrap();
        let ws = test_workspace(&tmp);
        let item = create_work_item(&ws, "GH-4", "Malformed", WorkType::Issue).unwrap();
        std::fs::write(
            item.readme_path(),
            r#"---
id: GH-4
title: Malformed
type: ISSUE
stage: dev
gate: pending
pull_requests:
  - repo: acme/app
    number: 12
    url: https://github.com/acme/app/pull/12
    title: Valid open
    state: open
    head_branch: feat/12
    base_branch: main
    author: ade
    check_status: success
    conflict: false
  - repo: acme/app
    number: not-a-number
    url: https://github.com/acme/app/pull/13
    state: open
  - repo: acme/app
    number: 14
    url: https://github.com/acme/app/pull/14
    state: bogus
  - number: 15
    url: https://github.com/acme/app/pull/15
    state: open
  - repo: ""
    number: 16
    url: https://github.com/acme/app/pull/16
    state: closed
  - repo: acme/app
    number: 17
    url: https://github.com/acme/app/pull/17
    title: Valid merged
    state: merged
    head_branch: feat/17
    base_branch: main
    author: ade
    conflict: true
---

# GH-4: Malformed
"#,
        )
        .unwrap();

        let reloaded = load_work_item(&ws, "GH-4").unwrap();
        let summary = serde_json::to_value(summarize_item(&reloaded, false).unwrap()).unwrap();
        let prs = summary["pull_requests"].as_array().unwrap();
        let numbers: Vec<u64> = prs
            .iter()
            .map(|pr| pr["number"].as_u64().unwrap())
            .collect();
        assert_eq!(numbers, vec![12, 17]);
        assert_eq!(prs[1]["state"], "merged");

        let detail = serde_json::to_value(ReadmeView::from_document(&reloaded.readme)).unwrap();
        let detail_prs = detail["meta"]["pull_requests"].as_array().unwrap();
        assert_eq!(detail_prs.len(), 2);
        assert_eq!(detail_prs[1]["head_branch"], "feat/17");
        assert!(detail_prs[1].get("check_status").is_none());
        assert!(detail_prs[1]["conflict"].as_bool().unwrap());
    }

    #[tokio::test]
    async fn get_artifact_returns_not_found_when_missing() {
        let tmp = tempfile::TempDir::new().unwrap();
        let cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        let ws = engineer_core::config::init_workspace(
            "demo", &artifacts, "app", &repo, "main", None, &cfg,
        )
        .unwrap();
        create_work_item(&ws, "ITEM-1", "Missing artifact", WorkType::Feature).unwrap();

        let state = crate::app_state(cfg);
        let err = get_artifact(
            State(state),
            AxumPath("ITEM-1".to_string()),
            Query(ArtifactQuery {
                workspace: "demo".to_string(),
                file: "brief.md".to_string(),
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(err.status(), axum::http::StatusCode::NOT_FOUND);
    }
}
