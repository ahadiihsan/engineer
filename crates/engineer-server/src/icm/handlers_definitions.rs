//! HTTP endpoints for ICM workflow definitions, templates, context policies,
//! dry-run policy preview, and workspace actor directories.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use chrono::Utc;
use engineer_core::config::{GlobalConfig, WorkflowBinding, WorkspaceConfig};
use engineer_icm::context::{resolve_context_snapshot, ResolveContextInput};
use engineer_icm::model::{
    ActorDirectory, AuthorityEnforcement, ContextPolicyDef, ContextSource, EnforcementLevel,
    IcmWorkItem, ManagedTask, NodeExecStatus, NodeExecution, NodeKind, PolicyRef, PolicyScope,
    RunExecutionState, RunStatus, WorkflowDef, WorkflowRun,
};
use engineer_icm::store::{PolicySummary, WorkflowSummary};
use engineer_icm::templates::get_template;
use engineer_icm::{has_errors, validate_slug, validate_workflow_with_policies};

use crate::http::{load_ws, ApiError};
use crate::icm::dto::{
    EnforcementBoundarySummary, InstallTemplateBody, InstallTemplateResponse, PolicyPreviewRequest,
    PolicyPreviewResponse, SavePolicyBody, SaveWorkflowBody, ValidationResponse,
};
use crate::icm::{icm_err_to_api, parse_scope, workplace_of};
use crate::AppState;

static PREVIEW_SEQ: AtomicU64 = AtomicU64::new(0);

const GLOBAL_WORKSPACE_SENTINEL: &str = "__global__";

#[derive(serde::Deserialize, Default)]
struct OptionalWorkspaceQuery {
    #[serde(default)]
    workspace: String,
}

#[derive(serde::Deserialize)]
struct WorkflowListQuery {
    #[serde(default)]
    workspace: String,
    #[serde(default)]
    include_usage: bool,
}

fn is_global_workspace_param(raw: &str) -> bool {
    let trimmed = raw.trim();
    trimmed.is_empty() || trimmed == GLOBAL_WORKSPACE_SENTINEL
}

fn resolve_def_store(
    state: &AppState,
    workspace: &str,
    scope: Option<PolicyScope>,
) -> Result<(Option<WorkspaceConfig>, engineer_icm::IcmStore), ApiError> {
    if is_global_workspace_param(workspace) {
        if scope == Some(PolicyScope::Workspace) {
            return Err(ApiError::bad_request(
                "A workspace is required for workspace-scoped workflows and policies.",
            ));
        }
        return Ok((None, state.icm.global_store(&state.global_config_path)));
    }
    let ws = load_ws(state, workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    Ok((Some(ws), store))
}

#[derive(serde::Serialize)]
struct WorkflowListEntry {
    #[serde(flatten)]
    summary: WorkflowSummary,
    #[serde(skip_serializing_if = "Option::is_none")]
    run_count: Option<usize>,
}

/// Sub-router registering all workflow, template, policy, preview, and actor routes.
pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route(
            "/api/icm/workflows",
            get(list_workflows).post(create_workflow),
        )
        .route(
            "/api/icm/workflows/from-template",
            post(install_workflow_from_template),
        )
        .route(
            "/api/icm/workflows/{scope}/{id}/draft",
            get(get_workflow_draft).put(put_workflow_draft),
        )
        .route(
            "/api/icm/workflows/{scope}/{id}/validate",
            post(validate_workflow_handler),
        )
        .route(
            "/api/icm/workflows/{scope}/{id}/publish",
            post(publish_workflow_handler),
        )
        .route(
            "/api/icm/workflows/{scope}/{id}/versions/{version}",
            get(get_workflow_version),
        )
        .route("/api/icm/policies", get(list_policies).post(create_policy))
        .route(
            "/api/icm/policies/{scope}/{id}/draft",
            get(get_policy_draft).put(put_policy_draft),
        )
        .route(
            "/api/icm/policies/{scope}/{id}/publish",
            post(publish_policy_handler),
        )
        .route("/api/icm/policies/preview", post(preview_policy))
        .route(
            "/api/icm/workspaces/{workspace}/actors",
            get(get_actors).put(put_actors),
        )
        .route(
            "/api/icm/workflow-assignments",
            get(get_workflow_assignments),
        )
        .route(
            "/api/icm/workflow-assignments/global",
            put(put_global_workflow_assignment),
        )
        .route(
            "/api/icm/workspaces/{workspace}/workflow-assignment",
            put(put_workspace_workflow_assignment),
        )
        .route(
            "/api/icm/workspaces/{workspace}/board",
            get(get_workspace_board),
        )
}

async fn list_workflows(
    State(state): State<Arc<AppState>>,
    Query(query): Query<WorkflowListQuery>,
) -> Result<Json<Vec<WorkflowListEntry>>, ApiError> {
    let (ws_opt, store) = resolve_def_store(&state, &query.workspace, None)?;
    let summaries = store
        .list_workflows()
        .map_err(icm_err_to_api)?
        .into_iter()
        .filter(|s| ws_opt.is_some() || s.scope == PolicyScope::Global)
        .collect::<Vec<_>>();
    let mut run_counts = BTreeMap::new();
    if query.include_usage && ws_opt.is_some() {
        for item in store.list_work_items().map_err(icm_err_to_api)? {
            for run in store.list_runs(&item.id).map_err(icm_err_to_api)? {
                *run_counts
                    .entry((run.workflow_scope, run.workflow_id))
                    .or_insert(0) += 1;
            }
        }
    }

    Ok(Json(
        summaries
            .into_iter()
            .map(|summary| WorkflowListEntry {
                run_count: query.include_usage.then(|| {
                    run_counts
                        .get(&(summary.scope, summary.id.clone()))
                        .copied()
                        .unwrap_or_default()
                }),
                summary,
            })
            .collect(),
    ))
}

async fn create_workflow(
    State(state): State<Arc<AppState>>,
    Json(mut body): Json<SaveWorkflowBody>,
) -> Result<(StatusCode, Json<WorkflowDef>), ApiError> {
    let (_ws, store) = resolve_def_store(&state, &body.workspace, Some(body.workflow.scope))?;
    body.workflow.updated_at = Some(Utc::now());
    store
        .save_workflow_draft(&body.workflow)
        .map_err(icm_err_to_api)?;
    Ok((StatusCode::CREATED, Json(body.workflow)))
}

async fn install_workflow_from_template(
    State(state): State<Arc<AppState>>,
    Json(body): Json<InstallTemplateBody>,
) -> Result<(StatusCode, Json<InstallTemplateResponse>), ApiError> {
    let (_ws, store) = resolve_def_store(&state, &body.workspace, body.scope)?;

    let bundle = get_template(&body.template_id).ok_or_else(|| {
        ApiError::not_found(format!(
            "ICM workflow template '{}' not found",
            body.template_id
        ))
    })?;

    let mut installed_policies = Vec::new();
    let mut reused_policies = Vec::new();

    for policy in bundle.policies {
        let key = format!("{}:{}", policy.scope, policy.id);
        match store
            .latest_policy_version(policy.scope, &policy.id)
            .map_err(icm_err_to_api)?
        {
            Some(version) => {
                reused_policies.push(format!("{key}@{version}"));
            }
            None => {
                store.save_policy_draft(&policy).map_err(icm_err_to_api)?;
                let published = store
                    .publish_policy(policy.scope, &policy.id)
                    .map_err(icm_err_to_api)?;
                installed_policies.push(format!("{key}@{}", published.version));
            }
        }
    }

    let mut workflow = bundle.workflow;
    if let Some(scope) = body.scope {
        workflow.scope = scope;
    }
    if let Some(id) = body.workflow_id {
        workflow.id = id;
    }
    if let Some(name) = body.name {
        let trimmed = name.trim();
        if !trimmed.is_empty() {
            workflow.name = trimmed.to_owned();
        }
    }
    if let Some(description) = body.description {
        workflow.description = description.trim().to_owned();
    }
    workflow.updated_at = Some(Utc::now());

    store
        .save_workflow_draft(&workflow)
        .map_err(icm_err_to_api)?;
    let published_workflow = store
        .publish_workflow(workflow.scope, &workflow.id)
        .map_err(icm_err_to_api)?;

    Ok((
        StatusCode::CREATED,
        Json(InstallTemplateResponse {
            workflow: published_workflow,
            installed_policies,
            reused_policies,
        }),
    ))
}

async fn get_workflow_draft(
    State(state): State<Arc<AppState>>,
    AxumPath((scope_raw, id)): AxumPath<(String, String)>,
    Query(query): Query<OptionalWorkspaceQuery>,
) -> Result<Json<WorkflowDef>, ApiError> {
    let scope = parse_scope(&scope_raw)?;
    let (_ws, store) = resolve_def_store(&state, &query.workspace, Some(scope))?;
    Ok(Json(
        store
            .load_workflow_draft(scope, &id)
            .map_err(icm_err_to_api)?,
    ))
}

async fn put_workflow_draft(
    State(state): State<Arc<AppState>>,
    AxumPath((scope_raw, id)): AxumPath<(String, String)>,
    Query(query): Query<OptionalWorkspaceQuery>,
    Json(mut workflow): Json<WorkflowDef>,
) -> Result<Json<WorkflowDef>, ApiError> {
    let scope = parse_scope(&scope_raw)?;
    if workflow.id != id {
        return Err(ApiError::bad_request(format!(
            "Workflow payload id '{}' does not match path id '{id}'",
            workflow.id
        )));
    }
    let (_ws, store) = resolve_def_store(&state, &query.workspace, Some(scope))?;
    workflow.scope = scope;
    workflow.updated_at = Some(Utc::now());
    store
        .save_workflow_draft(&workflow)
        .map_err(icm_err_to_api)?;
    Ok(Json(workflow))
}

async fn validate_workflow_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((scope_raw, id)): AxumPath<(String, String)>,
    Query(query): Query<OptionalWorkspaceQuery>,
    body: Bytes,
) -> Result<Json<ValidationResponse>, ApiError> {
    let scope = parse_scope(&scope_raw)?;
    let (_ws, store) = resolve_def_store(&state, &query.workspace, Some(scope))?;

    let workflow = if body.iter().all(u8::is_ascii_whitespace) {
        store
            .load_workflow_draft(scope, &id)
            .map_err(icm_err_to_api)?
    } else {
        serde_json::from_slice::<WorkflowDef>(&body)
            .map_err(|err| ApiError::bad_request(format!("Invalid workflow JSON: {err}")))?
    };

    let issues =
        validate_workflow_with_policies(&workflow, |pref| store.resolve_policy_ref(pref).ok());
    Ok(Json(ValidationResponse {
        valid: !has_errors(&issues),
        issues,
    }))
}

async fn publish_workflow_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((scope_raw, id)): AxumPath<(String, String)>,
    Query(query): Query<OptionalWorkspaceQuery>,
) -> Result<Json<WorkflowDef>, ApiError> {
    let scope = parse_scope(&scope_raw)?;
    let (_ws, store) = resolve_def_store(&state, &query.workspace, Some(scope))?;
    Ok(Json(
        store.publish_workflow(scope, &id).map_err(icm_err_to_api)?,
    ))
}

async fn get_workflow_version(
    State(state): State<Arc<AppState>>,
    AxumPath((scope_raw, id, version)): AxumPath<(String, String, u32)>,
    Query(query): Query<OptionalWorkspaceQuery>,
) -> Result<Json<WorkflowDef>, ApiError> {
    let scope = parse_scope(&scope_raw)?;
    let (_ws, store) = resolve_def_store(&state, &query.workspace, Some(scope))?;
    Ok(Json(
        store
            .load_workflow_version(scope, &id, version)
            .map_err(icm_err_to_api)?,
    ))
}

async fn list_policies(
    State(state): State<Arc<AppState>>,
    Query(query): Query<OptionalWorkspaceQuery>,
) -> Result<Json<Vec<PolicySummary>>, ApiError> {
    let (ws_opt, store) = resolve_def_store(&state, &query.workspace, None)?;
    let policies = store
        .list_policies()
        .map_err(icm_err_to_api)?
        .into_iter()
        .filter(|p| ws_opt.is_some() || p.scope == PolicyScope::Global)
        .collect();
    Ok(Json(policies))
}

async fn create_policy(
    State(state): State<Arc<AppState>>,
    Json(mut body): Json<SavePolicyBody>,
) -> Result<(StatusCode, Json<ContextPolicyDef>), ApiError> {
    let (_ws, store) = resolve_def_store(&state, &body.workspace, Some(body.policy.scope))?;
    body.policy.updated_at = Some(Utc::now());
    store
        .save_policy_draft(&body.policy)
        .map_err(icm_err_to_api)?;
    Ok((StatusCode::CREATED, Json(body.policy)))
}

async fn get_policy_draft(
    State(state): State<Arc<AppState>>,
    AxumPath((scope_raw, id)): AxumPath<(String, String)>,
    Query(query): Query<OptionalWorkspaceQuery>,
) -> Result<Json<ContextPolicyDef>, ApiError> {
    let scope = parse_scope(&scope_raw)?;
    let (_ws, store) = resolve_def_store(&state, &query.workspace, Some(scope))?;
    Ok(Json(
        store
            .load_policy_draft(scope, &id)
            .map_err(icm_err_to_api)?,
    ))
}

async fn put_policy_draft(
    State(state): State<Arc<AppState>>,
    AxumPath((scope_raw, id)): AxumPath<(String, String)>,
    Query(query): Query<OptionalWorkspaceQuery>,
    Json(mut policy): Json<ContextPolicyDef>,
) -> Result<Json<ContextPolicyDef>, ApiError> {
    let scope = parse_scope(&scope_raw)?;
    if policy.id != id {
        return Err(ApiError::bad_request(format!(
            "Policy payload id '{}' does not match path id '{id}'",
            policy.id
        )));
    }
    let (_ws, store) = resolve_def_store(&state, &query.workspace, Some(scope))?;
    policy.scope = scope;
    policy.updated_at = Some(Utc::now());
    store.save_policy_draft(&policy).map_err(icm_err_to_api)?;
    Ok(Json(policy))
}

async fn publish_policy_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((scope_raw, id)): AxumPath<(String, String)>,
    Query(query): Query<OptionalWorkspaceQuery>,
) -> Result<Json<ContextPolicyDef>, ApiError> {
    let scope = parse_scope(&scope_raw)?;
    let (_ws, store) = resolve_def_store(&state, &query.workspace, Some(scope))?;
    Ok(Json(
        store.publish_policy(scope, &id).map_err(icm_err_to_api)?,
    ))
}

struct ScratchDir {
    path: PathBuf,
}

impl ScratchDir {
    fn new(prefix: &str) -> Result<Self, ApiError> {
        let seq = PREVIEW_SEQ.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!("{prefix}-{}-{seq}", std::process::id()));
        std::fs::create_dir_all(&path)
            .map_err(|err| ApiError::internal(format!("Failed to create preview dir: {err}")))?;
        Ok(Self { path })
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

struct TempAttemptCleanup {
    attempt_dir: PathBuf,
    node_dir: PathBuf,
    active: bool,
}

impl Drop for TempAttemptCleanup {
    fn drop(&mut self) {
        if self.active {
            let _ = std::fs::remove_dir_all(&self.attempt_dir);
            let _ = std::fs::remove_dir(&self.node_dir);
        }
    }
}

fn has_node_artifact_source(
    node: &engineer_icm::model::NodeDef,
    policies: &[ContextPolicyDef],
) -> bool {
    let sources = policies
        .iter()
        .flat_map(|p| p.mount.iter().chain(p.reference.iter()))
        .chain(node.context.mount.iter())
        .chain(node.context.reference.iter());
    !node.inputs.is_empty()
        || sources
            .into_iter()
            .any(|src| matches!(src, ContextSource::NodeArtifact { .. }))
}

pub(crate) fn enforcement_summary(
    session_isolation: EnforcementLevel,
) -> Vec<EnforcementBoundarySummary> {
    let (session_level, session_label) = match session_isolation {
        EnforcementLevel::Enforced => ("enforced", "Enforced"),
        EnforcementLevel::Advisory => ("advisory", "Advisory"),
    };
    vec![
        EnforcementBoundarySummary {
            boundary: "artifact_write_containment",
            level: "enforced",
            label: "Enforced",
            description: "Server and MCP enforce canonical path containment inside attempts/<n>/artifacts/.",
        },
        EnforcementBoundarySummary {
            boundary: "reference_allowlist_and_hard_exclude",
            level: "enforced",
            label: "Enforced",
            description: "On-demand reference reads require snapshot allowlist membership and respect hard_exclude.",
        },
        EnforcementBoundarySummary {
            boundary: "task_write_scope_merge_gate",
            level: "enforced",
            label: "Enforced",
            description: "Out-of-scope edits are flagged by task diff and unconditionally block /merge.",
        },
        EnforcementBoundarySummary {
            boundary: "fresh_agent_session",
            level: session_level,
            label: session_label,
            description: "Fresh ChatHub session isolation per node attempt when launched by the server.",
        },
        EnforcementBoundarySummary {
            boundary: "preventive_fs_isolation",
            level: "advisory",
            label: "Advisory",
            description: "Declared in context_snapshot.yaml and prompts; v1 has no OS-level filesystem sandbox.",
        },
        EnforcementBoundarySummary {
            boundary: "local_actor_role_governance",
            level: "advisory_local",
            label: "AdvisoryLocal",
            description: "Local actor/role identity is recorded for provenance; v1 has no multi-user auth server.",
        },
    ]
}

async fn preview_policy(
    State(state): State<Arc<AppState>>,
    Json(body): Json<PolicyPreviewRequest>,
) -> Result<Json<PolicyPreviewResponse>, ApiError> {
    let (ws_opt, store) = resolve_def_store(&state, &body.workspace, None)?;
    let now = Utc::now();

    let refs: Vec<PolicyRef> = if body.policy_refs.is_empty() {
        body.node.context.policy_refs.clone()
    } else {
        body.policy_refs.clone()
    };

    let mut policies = Vec::with_capacity(refs.len() + body.inline_policies.len());
    for pref in &refs {
        policies.push(store.resolve_policy_ref(pref).map_err(icm_err_to_api)?);
    }
    policies.extend(body.inline_policies.clone());

    let scratch = ScratchDir::new("engineer-icm-preview")?;
    let synthetic_run_id = body.run_id.as_deref().unwrap_or("preview").to_owned();
    let synthetic_wi_id = body.work_item_id.as_deref().unwrap_or("preview").to_owned();

    let (run, work_item_dir, run_dir, attempt, _cleanup) = match (&body.work_item_id, &body.run_id)
    {
        (Some(wi_id), Some(run_id)) => {
            let loaded_run = store.load_run(wi_id, run_id).map_err(icm_err_to_api)?;
            let wi_dir = store.work_item_dir(wi_id).map_err(icm_err_to_api)?;
            if has_node_artifact_source(&body.node, &policies) {
                let real_run_dir = store.run_dir(wi_id, run_id).map_err(icm_err_to_api)?;
                let preview_attempt = u32::MAX;
                let node_dir = real_run_dir.join("attempts").join(&body.node.id);
                let attempt_dir = node_dir.join(format!("attempt-{preview_attempt}"));
                let cleanup = TempAttemptCleanup {
                    active: !attempt_dir.exists(),
                    attempt_dir,
                    node_dir,
                };
                (loaded_run, wi_dir, real_run_dir, preview_attempt, cleanup)
            } else {
                let scratch_run_dir = scratch.path().join("run");
                std::fs::create_dir_all(&scratch_run_dir).map_err(|err| {
                    ApiError::internal(format!("Failed to create preview run dir: {err}"))
                })?;
                (
                    loaded_run,
                    wi_dir,
                    scratch_run_dir,
                    1,
                    TempAttemptCleanup {
                        attempt_dir: PathBuf::new(),
                        node_dir: PathBuf::new(),
                        active: false,
                    },
                )
            }
        }
        (Some(wi_id), None) => {
            let _ = store.load_work_item(wi_id).map_err(icm_err_to_api)?;
            let wi_dir = store.work_item_dir(wi_id).map_err(icm_err_to_api)?;
            let scratch_run_dir = scratch.path().join("run");
            std::fs::create_dir_all(&scratch_run_dir).map_err(|err| {
                ApiError::internal(format!("Failed to create preview run dir: {err}"))
            })?;
            let synthetic_run = WorkflowRun {
                id: synthetic_run_id,
                work_item_id: wi_id.clone(),
                workflow_id: "preview".to_owned(),
                workflow_scope: PolicyScope::Workspace,
                workflow_version: 0,
                epoch: 1,
                status: RunStatus::Active,
                pinned_policies: BTreeMap::new(),
                executions: Vec::new(),
                edge_states: BTreeMap::new(),
                revisions: Vec::new(),
                reconciliation_items: Vec::new(),
                created_at: now,
                updated_at: now,
            };
            (
                synthetic_run,
                wi_dir,
                scratch_run_dir,
                1,
                TempAttemptCleanup {
                    attempt_dir: PathBuf::new(),
                    node_dir: PathBuf::new(),
                    active: false,
                },
            )
        }
        (None, Some(_)) => {
            return Err(ApiError::bad_request(
                "work_item_id is required when run_id is specified for preview",
            ));
        }
        (None, None) => {
            let scratch_wi_dir = scratch.path().join("work-item");
            let scratch_run_dir = scratch.path().join("run");
            std::fs::create_dir_all(&scratch_wi_dir).map_err(|err| {
                ApiError::internal(format!("Failed to create preview work-item dir: {err}"))
            })?;
            std::fs::create_dir_all(&scratch_run_dir).map_err(|err| {
                ApiError::internal(format!("Failed to create preview run dir: {err}"))
            })?;
            let synthetic_run = WorkflowRun {
                id: synthetic_run_id,
                work_item_id: synthetic_wi_id,
                workflow_id: "preview".to_owned(),
                workflow_scope: PolicyScope::Workspace,
                workflow_version: 0,
                epoch: 1,
                status: RunStatus::Active,
                pinned_policies: BTreeMap::new(),
                executions: Vec::new(),
                edge_states: BTreeMap::new(),
                revisions: Vec::new(),
                reconciliation_items: Vec::new(),
                created_at: now,
                updated_at: now,
            };
            (
                synthetic_run,
                scratch_wi_dir,
                scratch_run_dir,
                1,
                TempAttemptCleanup {
                    attempt_dir: PathBuf::new(),
                    node_dir: PathBuf::new(),
                    active: false,
                },
            )
        }
    };

    let repo_roots = ws_opt
        .as_ref()
        .map(|ws| workplace_of(ws).repo_roots)
        .unwrap_or_default();
    let preview_artifacts_dir = ws_opt
        .as_ref()
        .map(|ws| ws.artifacts_dir.clone())
        .unwrap_or_else(|| scratch.path().join("artifacts"));
    let session_isolation = body.session_isolation.unwrap_or(EnforcementLevel::Enforced);

    let snapshot = resolve_context_snapshot(ResolveContextInput {
        node: &body.node,
        attempt,
        epoch: run.epoch,
        run: &run,
        policies: &policies,
        artifacts_dir: &preview_artifacts_dir,
        work_item_dir: &work_item_dir,
        run_dir: &run_dir,
        repo_roots: &repo_roots,
        session_isolation,
        now,
    })
    .map_err(icm_err_to_api)?;

    Ok(Json(PolicyPreviewResponse {
        is_preview: true,
        preview_note:
            "Dry-run preview only (is_preview: true). No attempt state or run history was mutated."
                .to_owned(),
        enforcement: enforcement_summary(snapshot.session_isolation),
        snapshot,
    }))
}

async fn get_actors(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
) -> Result<Json<ActorDirectory>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    Ok(Json(store.load_actors().map_err(icm_err_to_api)?))
}

async fn put_actors(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
    Json(mut directory): Json<ActorDirectory>,
) -> Result<Json<ActorDirectory>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let mut seen = HashSet::new();
    for actor in &directory.actors {
        validate_slug(&actor.id).map_err(icm_err_to_api)?;
        if actor.name.trim().is_empty() {
            return Err(ApiError::bad_request(format!(
                "Actor '{}' must have a non-empty name",
                actor.id
            )));
        }
        if !seen.insert(actor.id.as_str()) {
            return Err(ApiError::bad_request(format!(
                "Duplicate actor id '{}'",
                actor.id
            )));
        }
    }
    // Honest v1 enforcement: actor identity is always advisory local provenance.
    directory.enforcement = AuthorityEnforcement::AdvisoryLocal;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    store.save_actors(&directory).map_err(icm_err_to_api)?;
    Ok(Json(directory))
}

// ============================================================================
// Global & workspace workflow assignments + board projection endpoint
// ============================================================================

#[derive(Debug, Clone, serde::Serialize)]
struct WorkflowRefInfo {
    scope: PolicyScope,
    id: String,
    name: String,
    latest_version: u32,
}

#[derive(Debug, Clone, serde::Serialize)]
struct BlockingRunItem {
    workspace_id: String,
    work_item_id: String,
    title: String,
    run_id: String,
    run_status: RunStatus,
    active_nodes: Vec<String>,
}

#[derive(Debug, Clone, serde::Serialize)]
struct WorkspaceAssignmentDto {
    workspace_id: String,
    uses_global: bool,
    workflow_override: Option<WorkflowBinding>,
    effective_workflow: Option<WorkflowRefInfo>,
    active_run_count: usize,
    blocking_items: Vec<BlockingRunItem>,
}

#[derive(Debug, Clone, serde::Serialize)]
struct WorkflowAssignmentsResponse {
    global_workflow: Option<WorkflowRefInfo>,
    workspaces: Vec<WorkspaceAssignmentDto>,
    global_options: Vec<WorkflowRefInfo>,
}

#[derive(Debug, Clone, serde::Deserialize)]
struct SetGlobalWorkflowBody {
    workflow: Option<WorkflowBinding>,
}

#[derive(Debug, Clone, serde::Deserialize)]
struct SetWorkspaceWorkflowBody {
    workflow: Option<WorkflowBinding>,
}

#[derive(Debug, Clone, serde::Serialize)]
struct BoardWorkItemEntry {
    work_item: IcmWorkItem,
    run: Option<WorkflowRun>,
    workflow: Option<WorkflowDef>,
    execution_state: RunExecutionState,
    tasks: Vec<ManagedTask>,
}

#[derive(Debug, Clone, serde::Serialize)]
struct WorkspaceBoardResponse {
    workspace_id: String,
    effective_workflow: Option<WorkflowRefInfo>,
    workflow_def: Option<WorkflowDef>,
    items: Vec<BoardWorkItemEntry>,
}

fn binding_to_scope(raw: &str) -> Result<PolicyScope, ApiError> {
    parse_scope(raw)
}

fn resolve_workflow_info(
    store: &engineer_icm::IcmStore,
    binding: &WorkflowBinding,
) -> Option<WorkflowRefInfo> {
    let scope = parse_scope(&binding.scope).ok()?;
    let summaries = store.list_workflows().ok()?;
    summaries
        .into_iter()
        .find(|s| s.scope == scope && s.id == binding.id)
        .map(|s| WorkflowRefInfo {
            scope: s.scope,
            id: s.id,
            name: s.name,
            latest_version: s.latest_version.unwrap_or(0),
        })
}

fn load_latest_workflow_def(
    store: &engineer_icm::IcmStore,
    info: &WorkflowRefInfo,
) -> Option<WorkflowDef> {
    if info.latest_version > 0 {
        store
            .load_workflow_version(info.scope, &info.id, info.latest_version)
            .ok()
    } else {
        store.load_workflow_draft(info.scope, &info.id).ok()
    }
}

fn latest_exec_by_node(run: &WorkflowRun) -> BTreeMap<String, &NodeExecution> {
    let mut map: BTreeMap<String, &NodeExecution> = BTreeMap::new();
    for exec in &run.executions {
        let replace = map
            .get(&exec.node_id)
            .is_none_or(|prev| exec.attempt >= prev.attempt);
        if replace {
            map.insert(exec.node_id.clone(), exec);
        }
    }
    map
}

fn find_blocking_items_for_ws(
    state: &AppState,
    ws: &WorkspaceConfig,
) -> (usize, Vec<BlockingRunItem>) {
    let store = state.icm.store_for(&state.global_config_path, ws);
    let Ok(items) = store.list_work_items() else {
        return (0, Vec::new());
    };
    let mut active_run_count = 0usize;
    let mut blocking = Vec::new();
    for item in items {
        let Some(ref run_id) = item.active_run_id else {
            continue;
        };
        let Ok(run) = store.load_run(&item.id, run_id) else {
            continue;
        };
        if matches!(run.status, RunStatus::Completed | RunStatus::Cancelled) {
            continue;
        }
        active_run_count += 1;
        let wf = store
            .load_workflow_version(run.workflow_scope, &run.workflow_id, run.workflow_version)
            .ok();
        let latest = latest_exec_by_node(&run);
        let active_nodes: Vec<String> = latest
            .values()
            .filter(|exec| {
                !matches!(
                    exec.status,
                    NodeExecStatus::Pending
                        | NodeExecStatus::Completed
                        | NodeExecStatus::Skipped
                        | NodeExecStatus::Superseded
                        | NodeExecStatus::Cancelled
                )
            })
            .filter(|exec| {
                let kind = wf
                    .as_ref()
                    .and_then(|w| w.node(&exec.node_id))
                    .map(|n| &n.kind);
                !matches!(kind, Some(NodeKind::Start) | Some(NodeKind::End))
            })
            .map(|exec| {
                wf.as_ref()
                    .and_then(|w| w.node(&exec.node_id))
                    .map(|n| n.name.clone())
                    .unwrap_or_else(|| exec.node_id.clone())
            })
            .collect();

        if !active_nodes.is_empty() {
            blocking.push(BlockingRunItem {
                workspace_id: ws.id.clone(),
                work_item_id: item.id,
                title: item.title,
                run_id: run.id,
                run_status: run.status,
                active_nodes,
            });
        }
    }
    (active_run_count, blocking)
}

fn build_assignments_response(state: &AppState) -> Result<WorkflowAssignmentsResponse, ApiError> {
    let global = GlobalConfig::load(&state.global_config_path)
        .map_err(|e| ApiError::internal(e.to_string()))?;
    let mut global_workflow = None;
    let mut global_options = Vec::new();
    let mut workspaces = Vec::new();

    // Collect global workflow options from the global ICM store (works even with zero workspaces).
    let global_store = state.icm.global_store(&state.global_config_path);
    if let Ok(summaries) = global_store.list_workflows() {
        for s in summaries {
            if let Some(latest_version) = s.latest_version.filter(|&v| v > 0) {
                if s.scope == PolicyScope::Global {
                    global_options.push(WorkflowRefInfo {
                        scope: s.scope,
                        id: s.id,
                        name: s.name,
                        latest_version,
                    });
                }
            }
        }
    }
    if let Some(ref binding) = global.icm_default_workflow {
        global_workflow = resolve_workflow_info(&global_store, binding);
    }

    for (ws_id, ws_path) in &global.workspaces {
        let Ok(ws) = WorkspaceConfig::load_from_dir(ws_path) else {
            continue;
        };
        let store = state.icm.store_for(&state.global_config_path, &ws);
        let uses_global = ws.icm_workflow.is_none();
        let effective_binding = ws
            .icm_workflow
            .as_ref()
            .or(global.icm_default_workflow.as_ref());
        let effective_workflow =
            effective_binding.and_then(|binding| resolve_workflow_info(&store, binding));
        let (active_run_count, blocking_items) = find_blocking_items_for_ws(state, &ws);
        workspaces.push(WorkspaceAssignmentDto {
            workspace_id: ws_id.clone(),
            uses_global,
            workflow_override: ws.icm_workflow.clone(),
            effective_workflow,
            active_run_count,
            blocking_items,
        });
    }

    Ok(WorkflowAssignmentsResponse {
        global_workflow,
        workspaces,
        global_options,
    })
}

fn conflict_with_blockers(message: String, blocking_items: Vec<BlockingRunItem>) -> Response {
    (
        StatusCode::CONFLICT,
        Json(serde_json::json!({
            "error": message,
            "blocking_items": blocking_items,
        })),
    )
        .into_response()
}

async fn get_workflow_assignments(
    State(state): State<Arc<AppState>>,
) -> Result<Json<WorkflowAssignmentsResponse>, ApiError> {
    Ok(Json(build_assignments_response(&state)?))
}

async fn put_global_workflow_assignment(
    State(state): State<Arc<AppState>>,
    Json(body): Json<SetGlobalWorkflowBody>,
) -> Response {
    let mut global = match GlobalConfig::load(&state.global_config_path) {
        Ok(cfg) => cfg,
        Err(err) => return ApiError::internal(err.to_string()).into_response(),
    };

    if let Some(ref binding) = body.workflow {
        let scope = match binding_to_scope(&binding.scope) {
            Ok(s) => s,
            Err(err) => return err.into_response(),
        };
        if scope != PolicyScope::Global {
            return ApiError::bad_request("Global default workflow must have scope 'global'")
                .into_response();
        }
        if let Err(err) = validate_slug(&binding.id).map_err(icm_err_to_api) {
            return err.into_response();
        }
        if let Some((_, first_path)) = global.workspaces.iter().next() {
            if let Ok(first_ws) = WorkspaceConfig::load_from_dir(first_path) {
                let store = state.icm.store_for(&state.global_config_path, &first_ws);
                match resolve_workflow_info(&store, binding) {
                    Some(info) if info.latest_version > 0 => {}
                    Some(_) => {
                        return ApiError::bad_request(format!(
                            "Global workflow '{}' must be published before setting it as default",
                            binding.id
                        ))
                        .into_response();
                    }
                    None => {
                        return ApiError::not_found(format!(
                            "Global workflow '{}' not found",
                            binding.id
                        ))
                        .into_response();
                    }
                }
            }
        }
    }

    if global.icm_default_workflow == body.workflow {
        return match build_assignments_response(&state) {
            Ok(resp) => Json(resp).into_response(),
            Err(err) => err.into_response(),
        };
    }

    // Block changing the global default if any workspace inheriting global has in-flight items not at Start/End.
    let mut all_blockers = Vec::new();
    for ws_path in global.workspaces.values() {
        if let Ok(ws) = WorkspaceConfig::load_from_dir(ws_path) {
            if ws.icm_workflow.is_none() {
                let (_, blockers) = find_blocking_items_for_ws(&state, &ws);
                all_blockers.extend(blockers);
            }
        }
    }
    if !all_blockers.is_empty() {
        return conflict_with_blockers(
            format!(
                "Cannot change global workflow while {} work item(s) across global-inheriting workspaces are not in Start or End state.",
                all_blockers.len()
            ),
            all_blockers,
        );
    }

    global.icm_default_workflow = body.workflow;
    if let Err(err) = global.save(&state.global_config_path) {
        return ApiError::internal(err.to_string()).into_response();
    }
    match build_assignments_response(&state) {
        Ok(resp) => Json(resp).into_response(),
        Err(err) => err.into_response(),
    }
}

async fn put_workspace_workflow_assignment(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
    Json(body): Json<SetWorkspaceWorkflowBody>,
) -> Response {
    let global = match GlobalConfig::load(&state.global_config_path) {
        Ok(cfg) => cfg,
        Err(err) => return ApiError::internal(err.to_string()).into_response(),
    };
    let mut ws = match load_ws(&state, &workspace) {
        Ok(cfg) => cfg,
        Err(err) => return err.into_response(),
    };
    let store = state.icm.store_for(&state.global_config_path, &ws);

    if let Some(ref binding) = body.workflow {
        if let Err(err) = binding_to_scope(&binding.scope) {
            return err.into_response();
        }
        if let Err(err) = validate_slug(&binding.id).map_err(icm_err_to_api) {
            return err.into_response();
        }
        match resolve_workflow_info(&store, binding) {
            Some(info) if info.latest_version > 0 => {}
            Some(_) => {
                return ApiError::bad_request(format!(
                    "Workflow '{}' must be published before assigning it to a workspace",
                    binding.id
                ))
                .into_response();
            }
            None => {
                return ApiError::not_found(format!(
                    "Workflow '{}:{}' not found",
                    binding.scope, binding.id
                ))
                .into_response();
            }
        }
    }

    let prev_effective = ws
        .icm_workflow
        .as_ref()
        .or(global.icm_default_workflow.as_ref());
    let next_effective = body
        .workflow
        .as_ref()
        .or(global.icm_default_workflow.as_ref());

    if prev_effective != next_effective {
        let (_, blockers) = find_blocking_items_for_ws(&state, &ws);
        if !blockers.is_empty() {
            return conflict_with_blockers(
                format!(
                    "Cannot change workflow for '{}' while {} work item(s) are not in Start or End state.",
                    ws.id,
                    blockers.len()
                ),
                blockers,
            );
        }
    }

    ws.icm_workflow = body.workflow;
    if let Err(err) = ws.save() {
        return ApiError::internal(err.to_string()).into_response();
    }
    match build_assignments_response(&state) {
        Ok(resp) => Json(resp).into_response(),
        Err(err) => err.into_response(),
    }
}

async fn get_workspace_board(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
) -> Result<Json<WorkspaceBoardResponse>, ApiError> {
    let global = GlobalConfig::load(&state.global_config_path)
        .map_err(|e| ApiError::internal(e.to_string()))?;
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);

    let effective_binding = ws
        .icm_workflow
        .as_ref()
        .or(global.icm_default_workflow.as_ref());
    let effective_workflow =
        effective_binding.and_then(|binding| resolve_workflow_info(&store, binding));
    let workflow_def = effective_workflow
        .as_ref()
        .and_then(|info| load_latest_workflow_def(&store, info));

    let work_items = store.list_work_items().map_err(icm_err_to_api)?;
    let mut items = Vec::with_capacity(work_items.len());
    for work_item in work_items {
        let (run, workflow, execution_state, tasks) =
            if let Some(ref run_id) = work_item.active_run_id {
                match store.load_run(&work_item.id, run_id) {
                    Ok(run) => {
                        let wf = store
                            .load_workflow_version(
                                run.workflow_scope,
                                &run.workflow_id,
                                run.workflow_version,
                            )
                            .ok();
                        let exec_state = store
                            .load_execution_state(&work_item.id, run_id)
                            .unwrap_or_default();
                        let tasks = store
                            .list_managed_tasks(&work_item.id, run_id)
                            .unwrap_or_default();
                        (Some(run), wf, exec_state, tasks)
                    }
                    Err(_) => (None, None, RunExecutionState::default(), Vec::new()),
                }
            } else {
                (None, None, RunExecutionState::default(), Vec::new())
            };
        items.push(BoardWorkItemEntry {
            work_item,
            run,
            workflow,
            execution_state,
            tasks,
        });
    }

    Ok(Json(WorkspaceBoardResponse {
        workspace_id: ws.id,
        effective_workflow,
        workflow_def,
        items,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::{to_bytes, Body};
    use axum::http::{header, Request, StatusCode};
    use engineer_core::config::{init_workspace, WorkspaceConfig};
    use engineer_icm::model::{
        EdgeDef, EdgeKind, ExecutionProfile, GovernanceSpec, IcmWorkItem, NodeContextSpec, NodeDef,
        NodeKind, ParticipantSpec, ResourceResolutionMode, RunExecutionState, TargetAccessMode,
        TargetAccessRule, TaskExecRecord, TaskExecStatus, TaskPolicy,
    };
    use serde_json::{json, Value};
    use tempfile::TempDir;
    use tower::ServiceExt as _;

    struct TestEnv {
        _tmp: TempDir,
        global_cfg: PathBuf,
        ws: WorkspaceConfig,
        repo: PathBuf,
        router: Router,
        state: Arc<AppState>,
    }

    fn setup_env() -> TestEnv {
        let tmp = TempDir::new().expect("tempdir");
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).expect("create repo");
        std::fs::write(repo.join("README.md"), "# Demo Repo\n").expect("write readme");
        std::fs::write(repo.join(".env"), "SECRET=123\n").expect("write env");

        let ws = init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg)
            .expect("ws");
        std::fs::write(ws.artifacts_dir.join("guide.md"), "# Workspace Guide\n")
            .expect("write guide");
        let state = crate::app_state(global_cfg.clone());
        let router = crate::http::router::routes(Arc::clone(&state));
        TestEnv {
            _tmp: tmp,
            global_cfg,
            ws,
            repo,
            router,
            state,
        }
    }

    async fn send_json(
        router: &Router,
        method: &str,
        uri: &str,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let mut builder = Request::builder().method(method).uri(uri);
        let req_body = match body {
            Some(val) => {
                builder = builder.header(header::CONTENT_TYPE, "application/json");
                Body::from(serde_json::to_vec(&val).expect("serialize body"))
            }
            None => Body::empty(),
        };
        let req = builder.body(req_body).expect("request");
        let resp = router.clone().oneshot(req).await.expect("response");
        let status = resp.status();
        let bytes = to_bytes(resp.into_body(), usize::MAX).await.expect("bytes");
        let val = if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes).expect("json response")
        };
        (status, val)
    }

    fn minimal_node(id: &str, kind: NodeKind) -> NodeDef {
        NodeDef {
            id: id.to_owned(),
            name: id.to_owned(),
            description: String::new(),
            instructions: String::new(),
            instruction_constraints: Vec::new(),
            kind,
            context: NodeContextSpec::default(),
            participant: ParticipantSpec::System,
            profile: ExecutionProfile::Cognitive,
            requires_repo: false,
            targets: Vec::new(),
            automation: None,
            task_policy: TaskPolicy::default(),
            inputs: Vec::new(),
            outputs: Vec::new(),
            governance: GovernanceSpec::default(),
            board_group: None,
            assignee: None,
            position_x: 0.0,
            position_y: 0.0,
        }
    }

    #[tokio::test]
    async fn installs_product_prd_template_and_reuses_policy_on_second_install() {
        let env = setup_env();

        let (status, installed) = send_json(
            &env.router,
            "POST",
            "/api/icm/workflows/from-template",
            Some(json!({
                "workspace": "demo",
                "template_id": "product_prd"
            })),
        )
        .await;
        assert_eq!(status, StatusCode::CREATED, "resp={installed}");
        assert_eq!(installed["workflow"]["id"], "product_prd");
        assert_eq!(installed["workflow"]["version"], 1);
        assert_eq!(
            installed["installed_policies"],
            json!(["global:icm-product-context@1"])
        );
        assert_eq!(installed["reused_policies"], json!([]));

        // Verify list workflows and versions/{version}
        let (list_status, list_body) = send_json(
            &env.router,
            "GET",
            "/api/icm/workflows?workspace=demo",
            None,
        )
        .await;
        assert_eq!(list_status, StatusCode::OK);
        assert_eq!(list_body.as_array().expect("array").len(), 1);
        assert_eq!(list_body[0]["latest_version"], 1);
        assert!(list_body[0].get("run_count").is_none());

        let (ver_status, ver_body) = send_json(
            &env.router,
            "GET",
            "/api/icm/workflows/global/product_prd/versions/1?workspace=demo",
            None,
        )
        .await;
        assert_eq!(ver_status, StatusCode::OK);
        assert_eq!(ver_body["id"], "product_prd");
        assert_eq!(ver_body["version"], 1);

        // Verify isolated global ICM root was used (under tmp dir)
        assert!(env
            .global_cfg
            .parent()
            .expect("parent")
            .join("icm/workflows/product_prd/v1.yaml")
            .is_file());

        // Second install under workspace scope with new ID reuses already-published policy.
        let (status2, installed2) = send_json(
            &env.router,
            "POST",
            "/api/icm/workflows/from-template",
            Some(json!({
                "workspace": "demo",
                "template_id": "product_prd",
                "scope": "workspace",
                "workflow_id": "prd_custom",
                "name": "Custom PRD Flow",
                "description": "Our workspace PRD process."
            })),
        )
        .await;
        assert_eq!(status2, StatusCode::CREATED, "resp={installed2}");
        assert_eq!(installed2["workflow"]["scope"], "workspace");
        assert_eq!(installed2["workflow"]["id"], "prd_custom");
        assert_eq!(installed2["workflow"]["name"], "Custom PRD Flow");
        assert_eq!(
            installed2["workflow"]["description"],
            "Our workspace PRD process."
        );
        assert_eq!(installed2["workflow"]["version"], 1);
        assert_eq!(installed2["installed_policies"], json!([]));
        assert_eq!(
            installed2["reused_policies"],
            json!(["global:icm-product-context@1"])
        );

        // Unknown template returns 404.
        let (missing_status, _) = send_json(
            &env.router,
            "POST",
            "/api/icm/workflows/from-template",
            Some(json!({
                "workspace": "demo",
                "template_id": "does_not_exist"
            })),
        )
        .await;
        assert_eq!(missing_status, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn workflow_usage_counts_runs_only_in_the_requested_workspace() {
        let env = setup_env();
        init_workspace(
            "other",
            &env._tmp.path().join("other-artifacts"),
            "app",
            &env.repo,
            "main",
            None,
            &env.global_cfg,
        )
        .expect("other workspace");
        let (installed, _) = send_json(
            &env.router,
            "POST",
            "/api/icm/workflows/from-template",
            Some(json!({"workspace": "demo", "template_id": "product_prd"})),
        )
        .await;
        assert_eq!(installed, StatusCode::CREATED);
        let (created, _) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/work-items",
            Some(json!({"id": "audit", "title": "Audit the PRD workflow"})),
        )
        .await;
        assert_eq!(created, StatusCode::CREATED);
        let (started, _) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/work-items/audit/runs",
            Some(json!({"workflow_id": "product_prd", "workflow_scope": "global"})),
        )
        .await;
        assert_eq!(started, StatusCode::CREATED);

        for (workspace, expected) in [("demo", 1), ("other", 0)] {
            let (status, list) = send_json(
                &env.router,
                "GET",
                &format!("/api/icm/workflows?workspace={workspace}&include_usage=true"),
                None,
            )
            .await;
            assert_eq!(status, StatusCode::OK);
            assert_eq!(list[0]["id"], "product_prd");
            assert_eq!(list[0]["run_count"], expected);
        }
    }

    #[tokio::test]
    async fn validates_twelve_rules_blocks_invalid_publish_and_preserves_immutable_versions() {
        let env = setup_env();

        // Build an intentionally broken workflow violating multiple static rules:
        // - no Start/End, unreachable/cycle, invalid Join, invalid Revision target,
        //   Decision without outgoing, missing policy, Execution missing target policy,
        //   invalid input producer, Approval with System participant.
        let mut exec_node = minimal_node("exec", NodeKind::Task);
        exec_node.profile = ExecutionProfile::Execution;
        exec_node.requires_repo = true;
        exec_node.context.policy_refs.push(PolicyRef {
            scope: PolicyScope::Workspace,
            id: "missing-pol".to_owned(),
            version: None,
        });
        exec_node.inputs.push(engineer_icm::model::ArtifactRef {
            node_id: "ghost".to_owned(),
            path: "out.md".to_owned(),
            required: true,
            require_approved: false,
            allow_if_branch_not_taken: false,
            allow_rejected_evidence: false,
        });

        let broken = WorkflowDef {
            id: "broken_flow".to_owned(),
            scope: PolicyScope::Workspace,
            name: "Broken".to_owned(),
            description: String::new(),
            version: 0,
            nodes: vec![
                exec_node,
                minimal_node(
                    "join_bad",
                    NodeKind::Join {
                        policy: engineer_icm::model::JoinPolicy::AllActivated,
                    },
                ),
                minimal_node("dec_bad", NodeKind::Decision),
                minimal_node("appr_bad", NodeKind::Approval),
            ],
            edges: vec![
                EdgeDef {
                    id: "cycle_a".to_owned(),
                    from: "exec".to_owned(),
                    to: "join_bad".to_owned(),
                    kind: EdgeKind::Forward,
                    label: None,
                    priority: 0,
                    is_default: false,
                    condition: None,
                },
                EdgeDef {
                    id: "cycle_b".to_owned(),
                    from: "join_bad".to_owned(),
                    to: "exec".to_owned(),
                    kind: EdgeKind::Forward,
                    label: None,
                    priority: 0,
                    is_default: false,
                    condition: None,
                },
                EdgeDef {
                    id: "bad_rev".to_owned(),
                    from: "appr_bad".to_owned(),
                    to: "dec_bad".to_owned(),
                    kind: EdgeKind::Revision,
                    label: None,
                    priority: 0,
                    is_default: false,
                    condition: None,
                },
            ],
            updated_at: None,
        };

        let (create_status, _) = send_json(
            &env.router,
            "POST",
            "/api/icm/workflows",
            Some(json!({ "workspace": "demo", "workflow": broken })),
        )
        .await;
        assert_eq!(create_status, StatusCode::CREATED);

        // Validate saved draft (empty body).
        let (val_status, val_body) = send_json(
            &env.router,
            "POST",
            "/api/icm/workflows/workspace/broken_flow/validate?workspace=demo",
            None,
        )
        .await;
        assert_eq!(val_status, StatusCode::OK);
        assert_eq!(val_body["valid"], false);
        let codes: HashSet<String> = val_body["issues"]
            .as_array()
            .expect("issues")
            .iter()
            .map(|i| i["code"].as_str().expect("code").to_owned())
            .collect();
        for expected in [
            "NO_START_NODE",
            "NO_END_NODE",
            "FORWARD_CYCLE",
            "INVALID_JOIN",
            "DECISION_NO_OUTGOING",
            "MISSING_POLICY",
            "EXECUTION_MISSING_TARGET_POLICY",
            "INVALID_INPUT_PRODUCER",
            "INVALID_PARTICIPANT_FOR_KIND",
            "INVALID_REVISION_TARGET",
        ] {
            assert!(
                codes.contains(expected),
                "expected validation code '{expected}' in {codes:?}"
            );
        }

        // Publishing invalid draft fails with 400 Bad Request.
        let (pub_err_status, _) = send_json(
            &env.router,
            "POST",
            "/api/icm/workflows/workspace/broken_flow/publish?workspace=demo",
            None,
        )
        .await;
        assert_eq!(pub_err_status, StatusCode::BAD_REQUEST);

        // Replace draft with a valid workflow and publish v1, then edit draft and verify v1 is unchanged.
        let valid_wf = WorkflowDef {
            id: "broken_flow".to_owned(),
            scope: PolicyScope::Workspace,
            name: "Fixed v1".to_owned(),
            description: String::new(),
            version: 0,
            nodes: vec![
                minimal_node("start", NodeKind::Start),
                minimal_node("end", NodeKind::End),
            ],
            edges: vec![EdgeDef {
                id: "e1".to_owned(),
                from: "start".to_owned(),
                to: "end".to_owned(),
                kind: EdgeKind::Forward,
                label: None,
                priority: 0,
                is_default: false,
                condition: None,
            }],
            updated_at: None,
        };

        // In-memory validation via JSON body succeeds before saving.
        let (inline_val_status, inline_val_body) = send_json(
            &env.router,
            "POST",
            "/api/icm/workflows/workspace/broken_flow/validate?workspace=demo",
            Some(serde_json::to_value(&valid_wf).expect("json")),
        )
        .await;
        assert_eq!(inline_val_status, StatusCode::OK);
        assert_eq!(inline_val_body["valid"], true);

        let (put_status, _) = send_json(
            &env.router,
            "PUT",
            "/api/icm/workflows/workspace/broken_flow/draft?workspace=demo",
            Some(serde_json::to_value(&valid_wf).expect("json")),
        )
        .await;
        assert_eq!(put_status, StatusCode::OK);

        let (pub_status, pub_body) = send_json(
            &env.router,
            "POST",
            "/api/icm/workflows/workspace/broken_flow/publish?workspace=demo",
            None,
        )
        .await;
        assert_eq!(pub_status, StatusCode::OK);
        assert_eq!(pub_body["version"], 1);
        assert_eq!(pub_body["name"], "Fixed v1");

        // Update draft to v2 candidate; v1 remains immutable.
        let mut draft_v2 = valid_wf;
        draft_v2.name = "Draft v2".to_owned();
        let (put2_status, _) = send_json(
            &env.router,
            "PUT",
            "/api/icm/workflows/workspace/broken_flow/draft?workspace=demo",
            Some(serde_json::to_value(&draft_v2).expect("json")),
        )
        .await;
        assert_eq!(put2_status, StatusCode::OK);

        let (draft_get_status, draft_get_body) = send_json(
            &env.router,
            "GET",
            "/api/icm/workflows/workspace/broken_flow/draft?workspace=demo",
            None,
        )
        .await;
        assert_eq!(draft_get_status, StatusCode::OK);
        assert_eq!(draft_get_body["name"], "Draft v2");

        let (v1_status, v1_body) = send_json(
            &env.router,
            "GET",
            "/api/icm/workflows/workspace/broken_flow/versions/1?workspace=demo",
            None,
        )
        .await;
        assert_eq!(v1_status, StatusCode::OK);
        assert_eq!(v1_body["name"], "Fixed v1");

        // Path/payload id mismatch rejected with 400.
        let mut wrong_id = draft_v2;
        wrong_id.id = "other_id".to_owned();
        let (mismatch_status, _) = send_json(
            &env.router,
            "PUT",
            "/api/icm/workflows/workspace/broken_flow/draft?workspace=demo",
            Some(serde_json::to_value(&wrong_id).expect("json")),
        )
        .await;
        assert_eq!(mismatch_status, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn policy_crud_publish_and_dry_run_preview_with_honest_enforcement_labels() {
        let env = setup_env();
        let policy = ContextPolicyDef {
            id: "docs-only".to_owned(),
            scope: PolicyScope::Workspace,
            name: "Docs Only".to_owned(),
            description: "Mount README and guide, hard-exclude .env".to_owned(),
            version: 0,
            mount: vec![
                ContextSource::RepoFile {
                    repo: "app".to_owned(),
                    path: "README.md".to_owned(),
                    resolution_mode: ResourceResolutionMode::LiveWithHashCheck,
                },
                ContextSource::RepoFile {
                    repo: "app".to_owned(),
                    path: ".env".to_owned(),
                    resolution_mode: ResourceResolutionMode::LiveWithHashCheck,
                },
            ],
            reference: vec![ContextSource::WorkspaceFile {
                path: "guide.md".to_owned(),
                resolution_mode: ResourceResolutionMode::LiveWithHashCheck,
            }],
            exclude: Vec::new(),
            hard_exclude: vec!["**/.env".to_owned()],
            targets: vec![TargetAccessRule {
                repo: "app".to_owned(),
                mode: TargetAccessMode::ReadWrite,
                allowed_paths: vec!["README.md".to_owned()],
                excluded_paths: Vec::new(),
            }],
            instruction_constraints: vec!["Never expose secrets.".to_owned()],
            updated_at: None,
        };

        let (create_status, _) = send_json(
            &env.router,
            "POST",
            "/api/icm/policies",
            Some(json!({ "workspace": "demo", "policy": policy })),
        )
        .await;
        assert_eq!(create_status, StatusCode::CREATED);

        let (get_draft_status, draft_body) = send_json(
            &env.router,
            "GET",
            "/api/icm/policies/workspace/docs-only/draft?workspace=demo",
            None,
        )
        .await;
        assert_eq!(get_draft_status, StatusCode::OK);
        assert_eq!(draft_body["id"], "docs-only");

        let (pub_status, pub_body) = send_json(
            &env.router,
            "POST",
            "/api/icm/policies/workspace/docs-only/publish?workspace=demo",
            None,
        )
        .await;
        assert_eq!(pub_status, StatusCode::OK);
        assert_eq!(pub_body["version"], 1);

        let (list_status, list_body) =
            send_json(&env.router, "GET", "/api/icm/policies?workspace=demo", None).await;
        assert_eq!(list_status, StatusCode::OK);
        assert_eq!(list_body.as_array().expect("array").len(), 1);
        assert_eq!(list_body[0]["latest_version"], 1);

        // Cognitive node referencing policy + inline note: preview must clamp to ReadOnly,
        // hard-exclude .env, report Enforced/Advisory/AdvisoryLocal honestly, and write nothing
        // into the workspace's icm/work-items directory.
        let mut node = minimal_node("spec", NodeKind::Task);
        node.profile = ExecutionProfile::Cognitive;
        node.context.policy_refs.push(PolicyRef {
            scope: PolicyScope::Workspace,
            id: "docs-only".to_owned(),
            version: None,
        });
        node.context.mount.push(ContextSource::InlineNote {
            name: "note.md".to_owned(),
            content: "Preview note".to_owned(),
            resolution_mode: ResourceResolutionMode::CapturedCopy,
        });

        let (prev_status, prev_body) = send_json(
            &env.router,
            "POST",
            "/api/icm/policies/preview",
            Some(json!({
                "workspace": "demo",
                "node": node
            })),
        )
        .await;
        assert_eq!(prev_status, StatusCode::OK, "resp={prev_body}");
        assert_eq!(prev_body["is_preview"], true);
        assert!(prev_body["preview_note"]
            .as_str()
            .expect("note")
            .contains("is_preview: true"));

        let mounted = prev_body["snapshot"]["mounted_files"]
            .as_array()
            .expect("mounted");
        let mounted_sources: Vec<&str> = mounted
            .iter()
            .map(|f| f["logical_source"].as_str().expect("logical"))
            .collect();
        assert!(mounted_sources.contains(&"repo:app:README.md"));
        assert!(mounted_sources.contains(&"inline:note.md"));
        assert!(!mounted_sources.iter().any(|s| s.contains(".env")));

        let targets = prev_body["snapshot"]["targets"]
            .as_array()
            .expect("targets");
        assert_eq!(targets[0]["mode"], "read_only");
        assert_eq!(targets[0]["clamped_by_profile"], true);
        assert_eq!(targets[0]["enforcement"], "advisory");

        let labels: Vec<&str> = prev_body["enforcement"]
            .as_array()
            .expect("enforcement")
            .iter()
            .map(|e| e["label"].as_str().expect("label"))
            .collect();
        assert!(labels.contains(&"Enforced"));
        assert!(labels.contains(&"Advisory"));
        assert!(labels.contains(&"AdvisoryLocal"));

        // Confirm dry-run created no work-items directory inside workspace ICM store.
        assert!(!env.ws.artifacts_dir.join("icm/work-items").exists());
        assert!(env.repo.join(".env").is_file());
    }

    #[tokio::test]
    async fn actors_crud_forces_advisory_local_and_validates_ids() {
        let env = setup_env();

        let (get_status, default_body) =
            send_json(&env.router, "GET", "/api/icm/workspaces/demo/actors", None).await;
        assert_eq!(get_status, StatusCode::OK);
        assert_eq!(default_body["enforcement"], "advisory_local");
        assert_eq!(default_body["actors"], json!([]));

        let (put_status, saved_body) = send_json(
            &env.router,
            "PUT",
            "/api/icm/workspaces/demo/actors",
            Some(json!({
                "enforcement": "advisory_local",
                "actors": [
                    { "id": "alice", "name": "Alice", "roles": ["pm", "approver"], "description": "PM lead" },
                    { "id": "bob", "name": "Bob", "roles": ["tech_lead"], "description": "" }
                ]
            })),
        )
        .await;
        assert_eq!(put_status, StatusCode::OK);
        assert_eq!(saved_body["actors"].as_array().expect("actors").len(), 2);

        let (get2_status, get2_body) =
            send_json(&env.router, "GET", "/api/icm/workspaces/demo/actors", None).await;
        assert_eq!(get2_status, StatusCode::OK);
        assert_eq!(get2_body, saved_body);

        // Duplicate actor ID rejected with 400.
        let (dup_status, _) = send_json(
            &env.router,
            "PUT",
            "/api/icm/workspaces/demo/actors",
            Some(json!({
                "actors": [
                    { "id": "alice", "name": "Alice 1" },
                    { "id": "alice", "name": "Alice 2" }
                ]
            })),
        )
        .await;
        assert_eq!(dup_status, StatusCode::BAD_REQUEST);

        // Invalid slug rejected with 400.
        let (bad_id_status, _) = send_json(
            &env.router,
            "PUT",
            "/api/icm/workspaces/demo/actors",
            Some(json!({
                "actors": [
                    { "id": "../evil", "name": "Evil" }
                ]
            })),
        )
        .await;
        assert_eq!(bad_id_status, StatusCode::BAD_REQUEST);

        // Invalid scope segment on workflow route returns 400.
        let (bad_scope_status, _) = send_json(
            &env.router,
            "GET",
            "/api/icm/workflows/invalid/foo/draft?workspace=demo",
            None,
        )
        .await;
        assert_eq!(bad_scope_status, StatusCode::BAD_REQUEST);
    }

    #[test]
    fn recover_interrupted_tasks_transitions_only_running_records() {
        let env = setup_env();
        let store = env.state.icm.store_for(&env.global_cfg, &env.ws);
        let now = Utc::now();

        store
            .save_work_item(&IcmWorkItem {
                id: "wi-1".to_owned(),
                title: "Recovery test".to_owned(),
                objective: String::new(),
                work_type: "feature".to_owned(),
                tags: Vec::new(),
                metadata: BTreeMap::new(),
                active_run_id: Some("run-1".to_owned()),
                created_at: now,
                updated_at: now,
            })
            .expect("save work item");

        store
            .save_run(&WorkflowRun {
                id: "run-1".to_owned(),
                work_item_id: "wi-1".to_owned(),
                workflow_id: "product_prd".to_owned(),
                workflow_scope: PolicyScope::Global,
                workflow_version: 1,
                epoch: 1,
                status: RunStatus::Active,
                pinned_policies: BTreeMap::new(),
                executions: Vec::new(),
                edge_states: BTreeMap::new(),
                revisions: Vec::new(),
                reconciliation_items: Vec::new(),
                created_at: now,
                updated_at: now,
            })
            .expect("save run");

        let mut tasks = BTreeMap::new();
        tasks.insert(
            "t-running".to_owned(),
            TaskExecRecord {
                task_id: "t-running".to_owned(),
                status: TaskExecStatus::Running,
                task_exec_attempt: 1,
                executor_attempt: 1,
                executor_node_id: Some("exec".to_owned()),
                repo: Some("app".to_owned()),
                branch: Some("icm/task/t-running".to_owned()),
                worktree_path: None,
                dirty_worktree: false,
                existing_commits: Vec::new(),
                scope_violations: Vec::new(),
                diff_stats: None,
                last_error: None,
                updated_at: None,
            },
        );
        tasks.insert(
            "t-merged".to_owned(),
            TaskExecRecord {
                task_id: "t-merged".to_owned(),
                status: TaskExecStatus::Merged,
                task_exec_attempt: 1,
                executor_attempt: 1,
                executor_node_id: Some("exec".to_owned()),
                repo: Some("app".to_owned()),
                branch: Some("icm/task/t-merged".to_owned()),
                worktree_path: None,
                dirty_worktree: false,
                existing_commits: Vec::new(),
                scope_violations: Vec::new(),
                diff_stats: None,
                last_error: None,
                updated_at: None,
            },
        );

        store
            .save_execution_state(
                "wi-1",
                "run-1",
                &RunExecutionState {
                    active: true,
                    trunks: BTreeMap::new(),
                    tasks,
                },
            )
            .expect("save exec state");

        env.state
            .icm
            .recover_interrupted_tasks(&env.global_cfg, std::slice::from_ref(&env.ws));

        let recovered = store
            .load_execution_state("wi-1", "run-1")
            .expect("load recovered");
        assert!(!recovered.active);
        assert_eq!(
            recovered.tasks["t-running"].status,
            TaskExecStatus::Interrupted
        );
        assert!(recovered.tasks["t-running"].updated_at.is_some());
        assert_eq!(recovered.tasks["t-merged"].status, TaskExecStatus::Merged);
    }
}
