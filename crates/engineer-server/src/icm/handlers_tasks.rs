//! HTTP endpoints for ICM managed tasks, post-rewind task reconciliation,
//! governed scope revision, standalone runner control, task diff/merge gates,
//! and explicit human-triggered trunk delivery integration.
//!
//! This module is intentionally decoupled from the legacy board orchestrator and
//! work-item state machine: it MUST NOT import `crate::orchestrator` or
//! `engineer_core::state::{Stage, Gate, WorkItem, TicketMeta}`.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::extract::{Path as AxumPath, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::Utc;
use engineer_icm::context::validate_task_target_subset;
use engineer_icm::error::IcmError;
use engineer_icm::model::{
    unsatisfied_task_dependencies, ContextSnapshot, ManagedTask, ManagedTaskStatus,
    ScopeExceptionRecord, TaskDiffStats, TaskExecRecord, TaskExecStatus, TrunkState,
};
use engineer_icm::task_scope::{owning_node, task_repo};
use engineer_icm::TaskChanges;

use crate::http::ApiError;
use crate::icm::auto_finish::{complete_when_all_kept, complete_when_all_merged, FinishedBy};
use crate::icm::chat_sessions::AgentChoice;
use crate::icm::check_runner::start_check;
use crate::icm::dto::{
    CreateManagedTaskRequest, ExecuteTaskRequest, ExecutionControlResponse, IntegrateMode,
    IntegrateTrunkRequest, IntegrateTrunkResponse, MergeTaskRequest, MergeTaskResponse,
    ReconcileTaskAction, ReconcileTaskRequest, ReviseScopeRequest, ReviseScopeResponse,
    RunDetailDto, RunLookupQuery, StartExecutionRequest, StopExecutionRequest, TaskDiffResponse,
};
use crate::icm::git::{
    compute_task_diff, ensure_worktree_fully_committed, integrate_trunk_to_base, merge_task_branch,
    remove_merged_task_worktree, run_trunk_branch, set_merged_branch_aside, task_branch_name,
    task_worktree_dir, IcmDiffSummary, IcmMergeOutcome,
};
use crate::icm::handlers_runs::{
    build_run_detail, open_run, resolve_work_item_id, RUN_LOCK_TIMEOUT_MS,
};
use crate::icm::runner::{
    launch_task_execution, resolve_ws_target, start_execution, stop_execution,
};
use crate::icm::settle::{has_running_task, settle};
use crate::icm::supervisor::RunKey;
use crate::icm::trunk_check::TrunkCheck;
use crate::icm::{icm_err_to_api, workplace_of};
use crate::{load_ws, AppState};

/// Sub-router registering all managed task, runner control, scope revision,
/// diff/merge, and trunk integration endpoints.
pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route(
            "/api/icm/workspaces/{workspace}/runs/{run_id}/tasks",
            get(list_tasks_handler).post(create_task_handler),
        )
        .route(
            "/api/icm/workspaces/{workspace}/runs/{run_id}/tasks/{task_id}",
            patch(update_task_handler),
        )
        .route(
            "/api/icm/workspaces/{workspace}/runs/{run_id}/tasks/{task_id}/reconcile",
            post(reconcile_task_handler),
        )
        .route(
            "/api/icm/workspaces/{workspace}/runs/{run_id}/tasks/{task_id}/revise-scope",
            post(revise_scope_handler),
        )
        .route(
            "/api/icm/workspaces/{workspace}/runs/{run_id}/execution/start",
            post(start_execution_handler),
        )
        .route(
            "/api/icm/workspaces/{workspace}/runs/{run_id}/execution/stop",
            post(stop_execution_handler),
        )
        .route(
            "/api/icm/workspaces/{workspace}/runs/{run_id}/tasks/{task_id}/execute",
            post(execute_task_handler),
        )
        .route(
            "/api/icm/workspaces/{workspace}/runs/{run_id}/tasks/{task_id}/diff",
            get(get_task_diff_handler),
        )
        .route(
            "/api/icm/workspaces/{workspace}/runs/{run_id}/tasks/{task_id}/merge",
            post(merge_task_handler),
        )
        .route(
            "/api/icm/workspaces/{workspace}/runs/{run_id}/trunks/{repo}/integrate",
            post(integrate_trunk_handler),
        )
        .route(
            "/api/icm/workspaces/{workspace}/runs/{run_id}/trunks/{repo}/check",
            post(check_trunk_handler),
        )
}

fn effective_excluded_patterns(snapshot: &ContextSnapshot, repo: &str) -> Vec<String> {
    let mut set: BTreeSet<String> = snapshot.hard_excluded_paths.iter().cloned().collect();
    if let Some(target) = snapshot
        .targets
        .iter()
        .find(|t| t.repo == repo)
        .or_else(|| snapshot.targets.iter().find(|t| t.repo == "*"))
    {
        set.extend(target.excluded_paths.iter().cloned());
    }
    set.into_iter().collect()
}

fn compute_diff_for_task(
    repo_path: &Path,
    run_id: &str,
    task: &ManagedTask,
    rec: Option<&TaskExecRecord>,
    trunk_branch: &str,
    snapshot: &ContextSnapshot,
    repo_name: &str,
) -> Result<IcmDiffSummary, ApiError> {
    let task_branch = rec
        .and_then(|r| r.branch.clone())
        .unwrap_or_else(|| task_branch_name(run_id, &task.meta.id));
    let wt_dir = rec
        .and_then(|r| r.worktree_path.as_deref().map(PathBuf::from))
        .unwrap_or_else(|| task_worktree_dir(repo_path, run_id, &task.meta.id));
    let git_dir = if wt_dir.exists() && wt_dir.join(".git").exists() {
        wt_dir.as_path()
    } else {
        repo_path
    };

    let allowed_paths = if !task.meta.target_paths.is_empty() {
        task.meta.target_paths.clone()
    } else {
        snapshot
            .targets
            .iter()
            .find(|t| t.repo == repo_name)
            .or_else(|| snapshot.targets.iter().find(|t| t.repo == "*"))
            .map(|t| t.allowed_paths.clone())
            .unwrap_or_default()
    };
    let excluded = effective_excluded_patterns(snapshot, repo_name);

    compute_task_diff(
        git_dir,
        trunk_branch,
        &task_branch,
        &allowed_paths,
        &excluded,
    )
    .map_err(ApiError::conflict)
}

fn validate_non_empty<'a>(value: &'a str, field: &str) -> Result<&'a str, ApiError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(ApiError::bad_request(format!("{field} must not be empty")));
    }
    Ok(trimmed)
}

fn path_matches_hard_exclude(pattern: &str, candidate: &str) -> bool {
    let norm_pat = pattern
        .trim()
        .replace('\\', "/")
        .trim_start_matches("./")
        .trim_end_matches('/')
        .to_owned();
    let norm_cand = candidate
        .trim()
        .replace('\\', "/")
        .trim_start_matches("./")
        .trim_end_matches('/')
        .to_owned();
    if norm_pat.is_empty() || norm_cand.is_empty() {
        return false;
    }
    if norm_pat == "*" || norm_pat == "**" {
        return true;
    }
    if let Some(prefix) = norm_pat.strip_suffix("/**") {
        return norm_cand == prefix || norm_cand.starts_with(&format!("{prefix}/"));
    }
    if !norm_pat.contains('/') {
        return norm_cand.split('/').any(|seg| seg == norm_pat);
    }
    norm_cand == norm_pat || norm_cand.starts_with(&format!("{norm_pat}/"))
}

// ============================================================================
// Route handlers
// ============================================================================

async fn list_tasks_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id)): AxumPath<(String, String)>,
    Query(query): Query<RunLookupQuery>,
) -> Result<Json<Vec<ManagedTask>>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, query.work_item_id.as_deref())?;
    let tasks = store
        .list_managed_tasks(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;
    Ok(Json(tasks))
}

async fn create_task_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id)): AxumPath<(String, String)>,
    Query(query): Query<RunLookupQuery>,
    Json(body): Json<CreateManagedTaskRequest>,
) -> Result<(StatusCode, Json<ManagedTask>), ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, query.work_item_id.as_deref())?;
    let key = RunKey::new(&workspace, &work_item_id, &run_id);
    let (_inproc, mut open) = open_run(&state, &key, &store).await?;
    let created = open
        .create_tasks(
            &workplace_of(&ws),
            &body.origin_node_id,
            body.expected_attempt,
            vec![body.task],
            Utc::now(),
        )
        .map_err(icm_err_to_api)?;
    let task = created
        .into_iter()
        .next()
        .ok_or_else(|| ApiError::internal("no task was created"))?;
    Ok((StatusCode::CREATED, Json(task)))
}

async fn update_task_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id, task_id)): AxumPath<(String, String, String)>,
    Query(query): Query<RunLookupQuery>,
    Json(changes): Json<TaskChanges>,
) -> Result<Json<ManagedTask>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, query.work_item_id.as_deref())?;

    let key = RunKey::new(&workspace, &work_item_id, &run_id);
    let (_inproc, mut open) = open_run(&state, &key, &store).await?;
    let now = Utc::now();
    let task = open
        .change_task(&workplace_of(&ws), &task_id, changes, now)
        .map_err(icm_err_to_api)?;
    // Without this task, everything that is left may be merged already.
    settle(&state, &key, &mut open, now).await;
    Ok(Json(task))
}

async fn reconcile_task_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id, task_id)): AxumPath<(String, String, String)>,
    Query(query): Query<RunLookupQuery>,
    Json(body): Json<ReconcileTaskRequest>,
) -> Result<Json<ManagedTask>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, query.work_item_id.as_deref())?;
    let actor_id = validate_non_empty(&body.actor_id, "actor_id")?.to_owned();

    let key = RunKey::new(&workspace, &work_item_id, &run_id);
    let (_inproc, mut open) = open_run(&state, &key, &store).await?;
    let mut task = open
        .required_task(&task_id)
        .map_err(icm_err_to_api)?
        .clone();

    if task.meta.status != ManagedTaskStatus::ReconciliationRequired {
        return Err(icm_err_to_api(IcmError::InvalidTransition(format!(
            "cannot reconcile task '{task_id}' from status {:?}; expected ReconciliationRequired",
            task.meta.status
        ))));
    }

    let now = Utc::now();
    match body.action {
        ReconcileTaskAction::Retain => {
            // Merged work that is kept is still on the trunk, so there is nothing left to merge.
            task.meta.status = if open.is_merged(&task_id) {
                ManagedTaskStatus::Done
            } else if task.meta.executor_node_id.is_some() {
                ManagedTaskStatus::Assigned
            } else {
                ManagedTaskStatus::Open
            };
            task.meta.retained_in_epoch = Some(open.run.epoch);
        }
        ReconcileTaskAction::Rework => {
            task.meta.status = ManagedTaskStatus::Open;
            task.meta.retained_in_epoch = Some(open.run.epoch);
            let mut exec_state = open.execution.clone();
            if let Some(rec) = exec_state.tasks.get_mut(&task_id) {
                if rec.status != TaskExecStatus::Running {
                    if rec.status == TaskExecStatus::Merged {
                        let repo = rec.repo.as_deref().unwrap_or_default();
                        let (repo_path, _) = resolve_ws_target(&ws, repo)?;
                        set_merged_branch_aside(&repo_path, &run_id, &task_id)
                            .map_err(ApiError::conflict)?;
                        rec.branch = None;
                        rec.worktree_path = None;
                    }
                    rec.status = TaskExecStatus::Idle;
                    rec.scope_violations.clear();
                    rec.last_error = None;
                    rec.updated_at = Some(now);
                    open.save_execution(exec_state).map_err(icm_err_to_api)?;
                }
            }
        }
        ReconcileTaskAction::Cancel => {
            task.meta.status = ManagedTaskStatus::Cancelled;
            task.meta.retained_in_epoch = None;
        }
    }
    task.meta.updated_at = now;
    open.save_task(&task).map_err(icm_err_to_api)?;

    if body.action != ReconcileTaskAction::Rework {
        if let Ok(owner) = owning_node(&open.workflow, &task).map(|owner| owner.id.clone()) {
            let by = FinishedBy {
                actor_id,
                actor_role: None,
            };
            complete_when_all_kept(&mut open, &owner, by, now).map_err(icm_err_to_api)?;
        }
    }
    settle(&state, &key, &mut open, now).await;
    Ok(Json(task))
}

async fn revise_scope_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id, task_id)): AxumPath<(String, String, String)>,
    Query(query): Query<RunLookupQuery>,
    Json(body): Json<ReviseScopeRequest>,
) -> Result<Json<ReviseScopeResponse>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, query.work_item_id.as_deref())?;
    let actor_id = validate_non_empty(&body.actor_id, "actor_id")?.to_owned();
    let actor_role = validate_non_empty(&body.actor_role, "actor_role")?.to_owned();
    let reason = validate_non_empty(&body.reason, "reason")?.to_owned();
    if body.added_paths.is_empty() {
        return Err(ApiError::bad_request("added_paths must not be empty"));
    }

    let key = RunKey::new(&workspace, &work_item_id, &run_id);
    let (_inproc, open) = open_run(&state, &key, &store).await?;
    let (run, wf) = (&open.run, &open.workflow);
    let mut task = open
        .required_task(&task_id)
        .map_err(icm_err_to_api)?
        .clone();
    let mut exec_state = open.execution.clone();

    let owner = owning_node(wf, &task).map_err(icm_err_to_api)?;
    run.latest_attempt(&owner.id, body.expected_attempt)
        .map_err(icm_err_to_api)?;

    let blocking = unsatisfied_task_dependencies(&task, &open.tasks);
    if !blocking.is_empty() {
        return Err(icm_err_to_api(IcmError::InvalidTransition(format!(
            "cannot execute task '{task_id}': waiting on dependencies: {}",
            blocking.join(", ")
        ))));
    }
    let snapshot = store
        .node_context(
            &workplace_of(&ws),
            run,
            owner,
            body.expected_attempt,
            Utc::now(),
        )
        .map_err(icm_err_to_api)?;
    let repo_name = task_repo(&task, &snapshot).map_err(icm_err_to_api)?;

    // Reject any path matching hard_excluded_patterns unconditionally.
    for path in &body.added_paths {
        for pat in &snapshot.hard_excluded_paths {
            if path_matches_hard_exclude(pat, path) {
                return Err(icm_err_to_api(IcmError::ScopeViolation(format!(
                    "cannot revise scope to add '{path}': blocked by hard_exclude pattern '{pat}'"
                ))));
            }
        }
    }

    // Validate added_paths strictly against the executing node's ResolvedTarget.allowed_paths.
    validate_task_target_subset(&snapshot.targets, &repo_name, &body.added_paths)
        .map_err(icm_err_to_api)?;

    let now = Utc::now();
    let exception = ScopeExceptionRecord {
        actor_id,
        actor_role,
        reason,
        added_paths: body.added_paths.clone(),
        approved_at: now,
    };

    let mut existing: BTreeSet<String> = task.meta.target_paths.iter().cloned().collect();
    for path in &body.added_paths {
        if existing.insert(path.clone()) {
            task.meta.target_paths.push(path.clone());
        }
    }
    task.meta.scope_exceptions.push(exception.clone());
    task.meta.updated_at = now;

    store
        .save_managed_task(&work_item_id, &run_id, &task)
        .map_err(icm_err_to_api)?;

    // Re-compute diff against the updated target scope when repo & branch are available.
    let diff = match resolve_ws_target(&ws, &repo_name) {
        Ok((repo_path, _base)) => {
            let trunk_branch = exec_state
                .trunks
                .get(&repo_name)
                .map(|t| t.trunk_branch.clone())
                .unwrap_or_else(|| run_trunk_branch(&run.id));
            let rec_ref = exec_state.tasks.get(&task_id);
            match compute_diff_for_task(
                &repo_path,
                &run_id,
                &task,
                rec_ref,
                &trunk_branch,
                &snapshot,
                &repo_name,
            ) {
                Ok(d) => {
                    if let Some(rec) = exec_state.tasks.get_mut(&task_id) {
                        rec.scope_violations = d.scope_violations.clone();
                        rec.diff_stats = Some(TaskDiffStats {
                            files_changed: d.files_changed,
                            additions: d.additions,
                            deletions: d.deletions,
                        });
                        rec.updated_at = Some(now);
                        let _ = store.save_execution_state(&work_item_id, &run_id, &exec_state);
                    }
                    Some(d)
                }
                Err(_) => None,
            }
        }
        Err(_) => None,
    };

    Ok(Json(ReviseScopeResponse {
        task,
        exception,
        diff,
    }))
}

async fn start_execution_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id)): AxumPath<(String, String)>,
    Query(query): Query<RunLookupQuery>,
    body: Option<Json<StartExecutionRequest>>,
) -> Result<Json<ExecutionControlResponse>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, query.work_item_id.as_deref())?;
    let req = body.map(|Json(b)| b).unwrap_or_default();

    let key = RunKey::new(&workspace, &work_item_id, &run_id);
    let agent = AgentChoice::new(req.runner, req.model, req.thinking_level);
    let resp = start_execution(&state, &key, req.node_id, agent).await?;
    Ok(Json(resp))
}

async fn stop_execution_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id)): AxumPath<(String, String)>,
    Query(query): Query<RunLookupQuery>,
    body: Option<Json<StopExecutionRequest>>,
) -> Result<Json<ExecutionControlResponse>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, query.work_item_id.as_deref())?;
    let req = body.map(|Json(b)| b).unwrap_or_default();

    let key = RunKey::new(&workspace, &work_item_id, &run_id);
    let resp = stop_execution(&state, &key, req.node_id).await?;
    Ok(Json(resp))
}

async fn execute_task_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id, task_id)): AxumPath<(String, String, String)>,
    Query(query): Query<RunLookupQuery>,
    Json(body): Json<ExecuteTaskRequest>,
) -> Result<Json<TaskExecRecord>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, query.work_item_id.as_deref())?;

    let key = RunKey::new(&workspace, &work_item_id, &run_id);
    let (_inproc, open) = open_run(&state, &key, &store).await?;
    let (run, wf) = (&open.run, &open.workflow);
    let mut task = open
        .required_task(&task_id)
        .map_err(icm_err_to_api)?
        .clone();
    let mut exec_state = open.execution.clone();

    let owner = owning_node(wf, &task).map_err(icm_err_to_api)?;
    run.latest_attempt(&owner.id, body.expected_attempt)
        .map_err(icm_err_to_api)?;

    let blocking = unsatisfied_task_dependencies(&task, &open.tasks);
    if !blocking.is_empty() {
        return Err(icm_err_to_api(IcmError::InvalidTransition(format!(
            "cannot execute task '{task_id}': waiting on dependencies: {}",
            blocking.join(", ")
        ))));
    }

    let record = launch_task_execution(
        &state,
        &key,
        &ws,
        &store,
        run,
        owner,
        body.expected_attempt,
        &mut task,
        &mut exec_state,
        AgentChoice::new(body.runner, body.model, body.thinking_level),
    )?;

    Ok(Json(record))
}

async fn get_task_diff_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id, task_id)): AxumPath<(String, String, String)>,
    Query(query): Query<RunLookupQuery>,
) -> Result<Json<TaskDiffResponse>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, query.work_item_id.as_deref())?;

    let run = store
        .load_run(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;
    let wf = store
        .load_workflow_version(run.workflow_scope, &run.workflow_id, run.workflow_version)
        .map_err(icm_err_to_api)?;
    let task = store
        .load_managed_task(&work_item_id, &run_id, &task_id)
        .map_err(icm_err_to_api)?;
    let exec_state = store
        .load_execution_state(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;

    let owner = owning_node(&wf, &task).map_err(icm_err_to_api)?;
    let owner_attempt = run
        .latest_execution(&owner.id)
        .map(|e| e.attempt)
        .unwrap_or(1);
    let snapshot = store
        .node_context(&workplace_of(&ws), &run, owner, owner_attempt, Utc::now())
        .map_err(icm_err_to_api)?;
    let repo_name = task_repo(&task, &snapshot).map_err(icm_err_to_api)?;
    let (repo_path, _base) = resolve_ws_target(&ws, &repo_name)?;

    let trunk_branch = exec_state
        .trunks
        .get(&repo_name)
        .map(|t| t.trunk_branch.clone())
        .unwrap_or_else(|| run_trunk_branch(&run.id));
    let rec = exec_state.tasks.get(&task_id);
    let diff = compute_diff_for_task(
        &repo_path,
        &run_id,
        &task,
        rec,
        &trunk_branch,
        &snapshot,
        &repo_name,
    )?;

    Ok(Json(TaskDiffResponse {
        task_id: task.meta.id,
        task_exec_attempt: rec.map(|r| r.task_exec_attempt).unwrap_or(0),
        executor_attempt: rec.map(|r| r.executor_attempt).unwrap_or(owner_attempt),
        diff,
        scope_exceptions: task.meta.scope_exceptions,
    }))
}

async fn merge_task_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id, task_id)): AxumPath<(String, String, String)>,
    Query(query): Query<RunLookupQuery>,
    Json(body): Json<MergeTaskRequest>,
) -> Result<Json<MergeTaskResponse>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, query.work_item_id.as_deref())?;
    let actor_id = validate_non_empty(&body.actor_id, "actor_id")?.to_owned();
    let actor_role = validate_non_empty(&body.actor_role, "actor_role")?.to_owned();

    let key = RunKey::new(&workspace, &work_item_id, &run_id);
    let (_inproc, mut open) = open_run(&state, &key, &store).await?;
    let mut task = store
        .load_managed_task(&work_item_id, &run_id, &task_id)
        .map_err(icm_err_to_api)?;
    let mut exec_state = open.execution.clone();

    if matches!(
        task.meta.status,
        ManagedTaskStatus::ReconciliationRequired
            | ManagedTaskStatus::Cancelled
            | ManagedTaskStatus::Done
    ) {
        return Err(icm_err_to_api(IcmError::InvalidTransition(format!(
            "cannot merge task '{task_id}' from status {:?}",
            task.meta.status
        ))));
    }

    let owner = owning_node(&open.workflow, &task)
        .map_err(icm_err_to_api)?
        .clone();
    open.run
        .latest_attempt(&owner.id, body.expected_attempt)
        .map_err(icm_err_to_api)?;

    // Verify expected_task_exec_attempt to reject stale merges from earlier retries.
    let current_exec_attempt = exec_state
        .tasks
        .get(&task_id)
        .map(|r| r.task_exec_attempt)
        .ok_or_else(|| {
            icm_err_to_api(IcmError::NotFound(format!(
                "execution record not found for task '{task_id}'"
            )))
        })?;
    if current_exec_attempt != body.expected_task_exec_attempt {
        return Err(icm_err_to_api(IcmError::StaleAttempt {
            node_id: format!("task:{task_id}"),
            expected: body.expected_task_exec_attempt,
            current: current_exec_attempt,
        }));
    }

    if exec_state
        .tasks
        .get(&task_id)
        .is_some_and(|r| r.status == TaskExecStatus::Running)
    {
        return Err(ApiError::conflict(format!(
            "task '{task_id}' is still running; wait for it to finish or stop it before merging"
        )));
    }

    let snapshot = store
        .node_context(
            &workplace_of(&ws),
            &open.run,
            &owner,
            body.expected_attempt,
            Utc::now(),
        )
        .map_err(icm_err_to_api)?;
    let repo_name = task_repo(&task, &snapshot).map_err(icm_err_to_api)?;
    let (repo_path, base_branch) = resolve_ws_target(&ws, &repo_name)?;

    let trunk_branch = exec_state
        .trunks
        .get(&repo_name)
        .map(|t| t.trunk_branch.clone())
        .unwrap_or_else(|| run_trunk_branch(&run_id));
    let task_branch = exec_state
        .tasks
        .get(&task_id)
        .and_then(|r| r.branch.clone())
        .unwrap_or_else(|| task_branch_name(&run_id, &task_id));
    let wt_dir = exec_state
        .tasks
        .get(&task_id)
        .and_then(|r| r.worktree_path.as_deref().map(PathBuf::from))
        .unwrap_or_else(|| task_worktree_dir(&repo_path, &run_id, &task_id));

    let diff = compute_diff_for_task(
        &repo_path,
        &run_id,
        &task,
        exec_state.tasks.get(&task_id),
        &trunk_branch,
        &snapshot,
        &repo_name,
    )?;

    // Unconditionally reject merge on any out-of-scope or hard-excluded file change.
    let now = Utc::now();
    if !diff.scope_violations.is_empty() {
        if let Some(rec) = exec_state.tasks.get_mut(&task_id) {
            rec.scope_violations = diff.scope_violations.clone();
            rec.last_error = Some(format!(
                "ScopeViolation: out-of-scope edits in {:?}",
                diff.scope_violations
            ));
            rec.updated_at = Some(now);
            let _ = store.save_execution_state(&work_item_id, &run_id, &exec_state);
        }
        return Err(ApiError::conflict(format!(
            "ScopeViolation: task '{task_id}' has out-of-scope changes: {}; use /revise-scope for governed scope expansion",
            diff.scope_violations.join(", ")
        )));
    }

    ensure_worktree_fully_committed(&wt_dir, &task_branch).map_err(ApiError::conflict)?;

    let strategy = body.strategy.unwrap_or(ws.dev_execution.merge_strategy);
    let outcome = merge_task_branch(&repo_path, &trunk_branch, &task_branch, strategy)
        .map_err(ApiError::conflict)?;

    if let IcmMergeOutcome::Conflict { files } = outcome {
        if let Some(rec) = exec_state.tasks.get_mut(&task_id) {
            rec.status = TaskExecStatus::Conflict;
            rec.last_error = Some(format!("merge conflict in: {}", files.join(", ")));
            rec.updated_at = Some(now);
            store
                .save_execution_state(&work_item_id, &run_id, &exec_state)
                .map_err(icm_err_to_api)?;
        }
        return Err(ApiError::conflict(format!(
            "This task and the merged work changed the same lines of {}. Merge '{trunk_branch}' into '{task_branch}' and settle that there, then merge the task again.",
            files.join(", ")
        )));
    }

    // The merge has landed, so a failed cleanup must not fail the request. Keep the
    // worktree on record instead, so whatever is left in it stays findable.
    let cleanup_error = remove_merged_task_worktree(&repo_path, &wt_dir)
        .err()
        .map(|err| format!("merged, but the task worktree was kept: {err}"));

    let trunk = exec_state
        .trunks
        .entry(repo_name.clone())
        .or_insert_with(|| TrunkState {
            repo: repo_name,
            base_branch,
            trunk_branch,
            merged_tasks: Vec::new(),
            integrated: false,
            handoff_pr_url: None,
            verification: None,
        });
    if !trunk.merged_tasks.contains(&task_id) {
        trunk.merged_tasks.push(task_id.clone());
    }
    // What was verified, integrated or handed off before does not include this merge.
    trunk.verification = None;
    trunk.integrated = false;
    trunk.handoff_pr_url = None;
    let trunk_snapshot = trunk.clone();

    let updated_rec = {
        let rec = exec_state.tasks.get_mut(&task_id).ok_or_else(|| {
            ApiError::internal(format!("missing execution record for task '{task_id}'"))
        })?;
        rec.status = TaskExecStatus::Merged;
        if cleanup_error.is_none() {
            rec.worktree_path = None;
        }
        rec.dirty_worktree = false;
        rec.scope_violations.clear();
        rec.diff_stats = Some(TaskDiffStats {
            files_changed: diff.files_changed,
            additions: diff.additions,
            deletions: diff.deletions,
        });
        rec.last_error = cleanup_error;
        rec.updated_at = Some(now);
        rec.clone()
    };
    exec_state.active =
        has_running_task(&exec_state) || !state.icm.supervisor.schedules(&key).is_empty();

    task.meta.status = ManagedTaskStatus::Done;
    task.meta.updated_at = now;

    store
        .save_managed_task(&work_item_id, &run_id, &task)
        .map_err(icm_err_to_api)?;
    store
        .save_execution_state(&work_item_id, &run_id, &exec_state)
        .map_err(icm_err_to_api)?;

    open.execution = exec_state;
    open.tasks = store
        .list_managed_tasks(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;
    let node_auto_completed = complete_when_all_merged(
        &mut open,
        &owner,
        body.expected_attempt,
        FinishedBy {
            actor_id,
            actor_role: Some(actor_role),
        },
        now,
    )
    .map_err(icm_err_to_api)?;
    // Finishing the step can satisfy a join, which calls off the branches it no longer needs.
    settle(&state, &key, &mut open, now).await;

    let run_detail = build_run_detail(
        &state,
        &ws,
        &store,
        &open.run,
        &open.work_item,
        &open.workflow,
    )?;
    Ok(Json(MergeTaskResponse {
        task,
        exec_record: updated_rec,
        trunk: trunk_snapshot,
        node_auto_completed,
        run: run_detail,
    }))
}

/// Starts the check of a trunk because a person asked for it. The run says when it is over.
async fn check_trunk_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id, repo)): AxumPath<(String, String, String)>,
    Query(query): Query<RunLookupQuery>,
) -> Result<Json<RunDetailDto>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, query.work_item_id.as_deref())?;

    let key = RunKey::new(&workspace, &work_item_id, &run_id);
    let (_inproc, open) = open_run(&state, &key, &store).await?;
    start_check(&state, &key, &repo)?;
    let detail = build_run_detail(
        &state,
        &ws,
        &store,
        &open.run,
        &open.work_item,
        &open.workflow,
    )?;
    Ok(Json(detail))
}

async fn integrate_trunk_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id, repo)): AxumPath<(String, String, String)>,
    Query(query): Query<RunLookupQuery>,
    Json(body): Json<IntegrateTrunkRequest>,
) -> Result<Json<IntegrateTrunkResponse>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, query.work_item_id.as_deref())?;
    let _actor_id = validate_non_empty(&body.actor_id, "actor_id")?;

    let key = RunKey::new(&workspace, &work_item_id, &run_id);
    let lock = state.icm.run_lock(&key).await;
    let _inproc = lock.lock().await;
    let _file_lock = store
        .acquire_run_lock(&work_item_id, &run_id, RUN_LOCK_TIMEOUT_MS)
        .map_err(icm_err_to_api)?;

    let (repo_path, base_branch) = resolve_ws_target(&ws, &repo)?;
    let mut exec_state = store
        .load_execution_state(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;

    let trunk = exec_state
        .trunks
        .entry(repo.clone())
        .or_insert_with(|| TrunkState {
            repo: repo.clone(),
            base_branch: base_branch.clone(),
            trunk_branch: run_trunk_branch(&run_id),
            merged_tasks: Vec::new(),
            integrated: false,
            handoff_pr_url: None,
            verification: None,
        });
    // Code that is integrated already only gets a link to its pull request here.
    if ws.dev_execution.require_passing_check && !trunk.integrated {
        let running = state.icm.checks.repos(&store, &work_item_id, &run_id);
        let check = TrunkCheck::of(trunk, &ws, running.contains(&repo));
        check.ensure_passed(&trunk.trunk_branch)?;
    }

    match body.mode {
        IntegrateMode::Merge => {
            let strategy = body.strategy.unwrap_or(ws.dev_execution.merge_strategy);
            let outcome = integrate_trunk_to_base(
                &repo_path,
                &trunk.base_branch,
                &trunk.trunk_branch,
                strategy,
            )
            .map_err(ApiError::conflict)?;
            if let IcmMergeOutcome::Conflict { files } = outcome {
                return Err(ApiError::conflict(format!(
                    "'{base}' and the merged tasks changed the same lines of {}. Merge '{base}' into '{}' and settle that there, then check and integrate it again.",
                    files.join(", "),
                    trunk.trunk_branch,
                    base = trunk.base_branch,
                )));
            }
            trunk.integrated = true;
            if let Some(url) = body.handoff_pr_url.filter(|u| !u.trim().is_empty()) {
                trunk.handoff_pr_url = Some(url.trim().to_owned());
            }
        }
        IntegrateMode::PrExport => {
            let pr_url = body
                .handoff_pr_url
                .as_deref()
                .map(str::trim)
                .filter(|u| !u.is_empty())
                .ok_or_else(|| {
                    ApiError::bad_request("handoff_pr_url is required when mode is 'pr_export'")
                })?;
            trunk.handoff_pr_url = Some(pr_url.to_owned());
            trunk.integrated = true;
        }
    }

    let trunk_snapshot = trunk.clone();
    store
        .save_execution_state(&work_item_id, &run_id, &exec_state)
        .map_err(icm_err_to_api)?;

    Ok(Json(IntegrateTrunkResponse {
        trunk: trunk_snapshot,
        mode: body.mode,
    }))
}

#[cfg(test)]
pub(in crate::icm) mod tests {
    use super::*;
    use crate::icm::git::{branch_commit, ensure_run_trunk};
    use crate::icm::supervisor::{register_agent, Agent};
    use crate::icm::task_turns::{follow_task_session, record_turn, TaskSession};
    use axum::body::{to_bytes, Body};
    use axum::http::{header, Request, StatusCode};
    use engineer_core::config::init_workspace;
    use engineer_icm::model::{
        ContextPolicyDef, EdgeDef, EdgeKind, ExecutionProfile, GovernanceSpec,
        ManagedTaskCompletionRule, ManagedTaskPolicy, NodeContextSpec, NodeDef, NodeKind,
        ParticipantSpec, PolicyRef, PolicyScope, TargetAccessMode, TargetAccessRule, WorkflowDef,
    };
    use serde_json::{json, Value};
    use std::fs;
    use std::path::Path;
    use std::process::Command;
    use tempfile::TempDir;
    use tower::ServiceExt as _;

    pub(in crate::icm) struct TaskTestEnv {
        _tmp: TempDir,
        pub(in crate::icm) repo: PathBuf,
        pub(in crate::icm) router: Router,
        pub(in crate::icm) state: Arc<AppState>,
        pub(in crate::icm) ws_id: String,
    }

    fn git(cwd: &Path, args: &[&str]) {
        let out = Command::new("git")
            .arg("-C")
            .arg(cwd)
            .args(args)
            .output()
            .expect("run git");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    }

    pub(in crate::icm) fn setup_task_env() -> TaskTestEnv {
        let tmp = TempDir::new().expect("tempdir");
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        fs::create_dir_all(repo.join("src/backend")).expect("mkdir backend");
        fs::create_dir_all(repo.join("src/frontend")).expect("mkdir frontend");
        fs::write(repo.join("src/backend/mod.rs"), "pub fn api() {}\n").expect("write be");
        fs::write(
            repo.join("src/frontend/app.tsx"),
            "export const App = () => null;\n",
        )
        .expect("write fe");
        fs::write(repo.join(".env"), "SECRET=1\n").expect("write env");

        git(&repo, &["init", "-b", "main"]);
        git(&repo, &["config", "user.name", "ICM Test"]);
        git(&repo, &["config", "user.email", "icm@example.com"]);
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-m", "initial"]);

        let ws = init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg)
            .expect("init ws");
        let state = crate::app_state(global_cfg);
        let router = crate::http::router::routes(Arc::clone(&state));
        TaskTestEnv {
            _tmp: tmp,
            repo,
            router,
            state,
            ws_id: ws.id,
        }
    }

    pub(in crate::icm) async fn send_json(
        router: &Router,
        method: &str,
        uri: &str,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let mut builder = Request::builder().method(method).uri(uri);
        let req_body = match body {
            Some(val) => {
                builder = builder.header(header::CONTENT_TYPE, "application/json");
                Body::from(serde_json::to_vec(&val).expect("serialize"))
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

    pub(in crate::icm) async fn seed_exec_workflow_and_run(
        env: &TaskTestEnv,
        approval_required: bool,
    ) -> (String, String) {
        let ws = load_ws(&env.state, &env.ws_id).expect("ws");
        let store = env.state.icm.store_for(&env.state.global_config_path, &ws);

        let policy = ContextPolicyDef {
            id: "dev-policy".to_owned(),
            scope: PolicyScope::Workspace,
            name: "Dev Policy".to_owned(),
            description: String::new(),
            version: 0,
            mount: Vec::new(),
            reference: Vec::new(),
            exclude: Vec::new(),
            hard_exclude: vec![".env".to_owned(), "secrets/**".to_owned()],
            targets: vec![TargetAccessRule {
                repo: "app".to_owned(),
                mode: TargetAccessMode::ReadWrite,
                allowed_paths: vec!["src/**".to_owned()],
                excluded_paths: Vec::new(),
            }],
            instruction_constraints: vec!["Stay inside allowed paths".to_owned()],
            updated_at: None,
        };
        store.save_policy_draft(&policy).expect("save policy");
        store
            .publish_policy(PolicyScope::Workspace, "dev-policy")
            .expect("publish policy");

        let wf = WorkflowDef {
            id: "exec-wf".to_owned(),
            scope: PolicyScope::Workspace,
            name: "Exec WF".to_owned(),
            description: String::new(),
            version: 0,
            nodes: vec![
                NodeDef {
                    id: "start".to_owned(),
                    name: "Start".to_owned(),
                    description: String::new(),
                    instructions: String::new(),
                    instruction_constraints: Vec::new(),
                    kind: NodeKind::Start,
                    context: NodeContextSpec::default(),
                    participant: ParticipantSpec::System,
                    profile: ExecutionProfile::Cognitive,
                    requires_repo: false,
                    targets: Vec::new(),
                    automation: None,
                    task_policy: Default::default(),
                    inputs: Vec::new(),
                    outputs: Vec::new(),
                    governance: GovernanceSpec::default(),
                    board_group: None,
                    assignee: None,
                    position_x: 0.0,
                    position_y: 0.0,
                },
                NodeDef {
                    id: "build".to_owned(),
                    name: "Build".to_owned(),
                    description: String::new(),
                    instructions: "Execute tasks".to_owned(),
                    instruction_constraints: Vec::new(),
                    kind: NodeKind::Task,
                    context: NodeContextSpec {
                        policy_refs: vec![PolicyRef {
                            scope: PolicyScope::Workspace,
                            id: "dev-policy".to_owned(),
                            version: Some(1),
                        }],
                        ..Default::default()
                    },
                    participant: ParticipantSpec::Agent {
                        runner: "claude".to_owned(),
                        model: None,
                        thinking_level: None,
                    },
                    profile: ExecutionProfile::Execution,
                    requires_repo: true,
                    targets: vec![TargetAccessRule {
                        repo: "app".to_owned(),
                        mode: TargetAccessMode::ReadWrite,
                        allowed_paths: vec!["src/**".to_owned()],
                        excluded_paths: Vec::new(),
                    }],
                    automation: None,
                    task_policy: engineer_icm::model::TaskPolicy {
                        internal_tasks: Vec::new(),
                        managed_tasks: Some(ManagedTaskPolicy {
                            task_group: Some("backend".to_owned()),
                            generates_tasks: false,
                            executes_tasks: true,
                            min_tasks_required: 0,
                            max_parallel_tasks: 2,
                            completion_rule: ManagedTaskCompletionRule::AllDone {
                                allow_zero_done: false,
                            },
                        }),
                    },
                    inputs: Vec::new(),
                    outputs: Vec::new(),
                    governance: GovernanceSpec {
                        approval_required,
                        approver_roles: if approval_required {
                            vec!["lead".to_owned()]
                        } else {
                            Vec::new()
                        },
                        allow_unlisted_ancestor_revision: false,
                    },
                    board_group: None,
                    assignee: None,
                    position_x: 200.0,
                    position_y: 0.0,
                },
                NodeDef {
                    id: "end".to_owned(),
                    name: "End".to_owned(),
                    description: String::new(),
                    instructions: String::new(),
                    instruction_constraints: Vec::new(),
                    kind: NodeKind::End,
                    context: NodeContextSpec::default(),
                    participant: ParticipantSpec::System,
                    profile: ExecutionProfile::Cognitive,
                    requires_repo: false,
                    targets: Vec::new(),
                    automation: None,
                    task_policy: Default::default(),
                    inputs: Vec::new(),
                    outputs: Vec::new(),
                    governance: GovernanceSpec::default(),
                    board_group: None,
                    assignee: None,
                    position_x: 400.0,
                    position_y: 0.0,
                },
            ],
            edges: vec![
                EdgeDef {
                    id: "e1".to_owned(),
                    from: "start".to_owned(),
                    to: "build".to_owned(),
                    kind: EdgeKind::Forward,
                    label: None,
                    condition: None,
                    is_default: false,
                    priority: 0,
                },
                EdgeDef {
                    id: "e2".to_owned(),
                    from: "build".to_owned(),
                    to: "end".to_owned(),
                    kind: EdgeKind::Forward,
                    label: None,
                    condition: None,
                    is_default: false,
                    priority: 0,
                },
            ],
            updated_at: None,
        };
        store.save_workflow_draft(&wf).expect("save wf");
        store
            .publish_workflow(PolicyScope::Workspace, "exec-wf")
            .expect("publish wf");

        let (st, wi) = send_json(
            &env.router,
            "POST",
            &format!("/api/icm/workspaces/{}/work-items", env.ws_id),
            Some(json!({ "id": "wi-1", "title": "Feature" })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED, "create wi: {wi}");

        let (st, run) = send_json(
            &env.router,
            "POST",
            &format!("/api/icm/workspaces/{}/work-items/wi-1/runs", env.ws_id),
            Some(json!({
                "id": "run-1",
                "workflow_id": "exec-wf",
                "workflow_scope": "workspace",
                "workflow_version": 1
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED, "create run: {run}");

        let (st, ctx) = send_json(
            &env.router,
            "POST",
            &format!(
                "/api/icm/workspaces/{}/runs/run-1/nodes/build/start",
                env.ws_id
            ),
            Some(json!({ "expected_attempt": 1 })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "start build: {ctx}");

        ("wi-1".to_owned(), "run-1".to_owned())
    }

    pub(in crate::icm) fn seed_task_branch_with_files(
        env: &TaskTestEnv,
        wi_id: &str,
        run_id: &str,
        task_id: &str,
        files: &[(&str, &str)],
        task_exec_attempt: u32,
    ) {
        let ws = load_ws(&env.state, &env.ws_id).expect("ws");
        let store = env.state.icm.store_for(&env.state.global_config_path, &ws);
        let trunk = run_trunk_branch(run_id);
        let branch = task_branch_name(run_id, task_id);
        let wt = task_worktree_dir(&env.repo, run_id, task_id);
        ensure_run_trunk(&env.repo, "main", &trunk).expect("trunk");
        crate::icm::git::create_task_worktree(&env.repo, &trunk, &branch, &wt).expect("wt");

        for (rel, content) in files {
            let full = wt.join(rel);
            if let Some(parent) = full.parent() {
                fs::create_dir_all(parent).expect("parent");
            }
            fs::write(&full, content).expect("write file");
        }
        git(&wt, &["add", "."]);
        git(&wt, &["commit", "-m", &format!("implement {task_id}")]);

        let mut exec_state = store
            .load_execution_state(wi_id, run_id)
            .expect("load exec");
        exec_state
            .trunks
            .entry("app".to_owned())
            .or_insert_with(|| TrunkState {
                repo: "app".to_owned(),
                base_branch: "main".to_owned(),
                trunk_branch: trunk,
                merged_tasks: Vec::new(),
                integrated: false,
                handoff_pr_url: None,
                verification: None,
            });
        exec_state.tasks.insert(
            task_id.to_owned(),
            TaskExecRecord {
                task_id: task_id.to_owned(),
                status: TaskExecStatus::AwaitingReview,
                task_exec_attempt,
                executor_attempt: 1,
                executor_node_id: Some("build".to_owned()),
                repo: Some("app".to_owned()),
                branch: Some(branch),
                worktree_path: Some(wt.to_string_lossy().into_owned()),
                dirty_worktree: false,
                existing_commits: Vec::new(),
                scope_violations: Vec::new(),
                diff_stats: None,
                last_error: None,
                updated_at: Some(Utc::now()),
            },
        );
        store
            .save_execution_state(wi_id, run_id, &exec_state)
            .expect("save exec");
    }

    #[tokio::test]
    async fn out_of_scope_merge_blocked_until_governed_revise_scope_and_hard_exclude_rejected() {
        let env = setup_task_env();
        let (wi_id, run_id) = seed_exec_workflow_and_run(&env, false).await;

        let (st, created) = send_json(
            &env.router,
            "POST",
            &format!("/api/icm/workspaces/{}/runs/{run_id}/tasks", env.ws_id),
            Some(json!({
                "id": "t-be",
                "title": "Backend change",
                "origin_node_id": "build",
                "expected_attempt": 1,
                "executor_node_id": "build",
                "task_group": "backend",
                "target_repo": "app",
                "target_paths": ["src/backend/**"]
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED, "create task: {created}");

        // Modify both an in-scope backend file AND an out-of-scope frontend file.
        seed_task_branch_with_files(
            &env,
            &wi_id,
            &run_id,
            "t-be",
            &[
                ("src/backend/mod.rs", "pub fn api() -> u8 { 1 }\n"),
                ("src/frontend/app.tsx", "export const App = () => 1;\n"),
            ],
            2,
        );

        // Diff reports the scope violation.
        let (st, diff) = send_json(
            &env.router,
            "GET",
            &format!(
                "/api/icm/workspaces/{}/runs/{run_id}/tasks/t-be/diff",
                env.ws_id
            ),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK, "diff: {diff}");
        assert_eq!(diff["scope_violations"], json!(["src/frontend/app.tsx"]));

        // Stale task_exec_attempt is rejected with 409 Conflict.
        let (st, stale) = send_json(
            &env.router,
            "POST",
            &format!(
                "/api/icm/workspaces/{}/runs/{run_id}/tasks/t-be/merge",
                env.ws_id
            ),
            Some(json!({
                "expected_attempt": 1,
                "expected_task_exec_attempt": 1,
                "actor_id": "alice",
                "actor_role": "lead"
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CONFLICT, "stale attempt: {stale}");

        // Even with fresh task_exec_attempt, out-of-scope edit is unconditionally blocked with 409.
        let (st, blocked) = send_json(
            &env.router,
            "POST",
            &format!(
                "/api/icm/workspaces/{}/runs/{run_id}/tasks/t-be/merge",
                env.ws_id
            ),
            Some(json!({
                "expected_attempt": 1,
                "expected_task_exec_attempt": 2,
                "actor_id": "alice",
                "actor_role": "lead"
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CONFLICT, "scope block: {blocked}");
        assert!(
            blocked.to_string().contains("ScopeViolation"),
            "expected ScopeViolation message, got {blocked}"
        );

        // revise-scope STILL rejects hard_exclude paths (.env) with 403 Forbidden.
        let (st, hard_err) = send_json(
            &env.router,
            "POST",
            &format!(
                "/api/icm/workspaces/{}/runs/{run_id}/tasks/t-be/revise-scope",
                env.ws_id
            ),
            Some(json!({
                "expected_attempt": 1,
                "added_paths": [".env"],
                "actor_id": "alice",
                "actor_role": "lead",
                "reason": "Need env"
            })),
        )
        .await;
        assert_eq!(
            st,
            StatusCode::FORBIDDEN,
            "hard_exclude rejected: {hard_err}"
        );

        // revise-scope allows governed expansion inside node allowed_paths (src/**).
        let (st, revised) = send_json(
            &env.router,
            "POST",
            &format!(
                "/api/icm/workspaces/{}/runs/{run_id}/tasks/t-be/revise-scope",
                env.ws_id
            ),
            Some(json!({
                "expected_attempt": 1,
                "added_paths": ["src/frontend/app.tsx"],
                "actor_id": "alice",
                "actor_role": "lead",
                "reason": "Update matching client type"
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "revise scope: {revised}");
        assert_eq!(revised["diff"]["scope_violations"], json!([]));
        assert_eq!(
            revised["task"]["meta"]["scope_exceptions"]
                .as_array()
                .unwrap()
                .len(),
            1
        );

        // Merge now succeeds and records trunk integrated=false until explicit /integrate.
        let (st, merged) = send_json(
            &env.router,
            "POST",
            &format!(
                "/api/icm/workspaces/{}/runs/{run_id}/tasks/t-be/merge",
                env.ws_id
            ),
            Some(json!({
                "expected_attempt": 1,
                "expected_task_exec_attempt": 2,
                "actor_id": "alice",
                "actor_role": "lead"
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "merge ok: {merged}");
        assert_eq!(merged["task"]["meta"]["status"], "done");
        assert_eq!(merged["exec_record"]["status"], "merged");
        assert_eq!(merged["trunk"]["integrated"], false);
        assert_eq!(merged["node_auto_completed"], true);

        // Explicit human-triggered /trunks/app/integrate marks integrated=true.
        let (st, integrated) = send_json(
            &env.router,
            "POST",
            &format!(
                "/api/icm/workspaces/{}/runs/{run_id}/trunks/app/integrate",
                env.ws_id
            ),
            Some(json!({
                "mode": "merge",
                "actor_id": "alice"
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "integrate: {integrated}");
        assert_eq!(integrated["trunk"]["integrated"], true);
    }

    #[tokio::test]
    async fn final_task_merge_preserves_governance_approval_required() {
        let env = setup_task_env();
        let (wi_id, run_id) = seed_exec_workflow_and_run(&env, true).await;

        let (st, created) = send_json(
            &env.router,
            "POST",
            &format!("/api/icm/workspaces/{}/runs/{run_id}/tasks", env.ws_id),
            Some(json!({
                "id": "t-gov",
                "title": "Governed backend change",
                "origin_node_id": "build",
                "expected_attempt": 1,
                "executor_node_id": "build",
                "task_group": "backend",
                "target_repo": "app",
                "target_paths": ["src/backend/**"]
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED, "create task: {created}");

        seed_task_branch_with_files(
            &env,
            &wi_id,
            &run_id,
            "t-gov",
            &[("src/backend/mod.rs", "pub fn api() -> u8 { 42 }\n")],
            1,
        );

        let (st, merged) = send_json(
            &env.router,
            "POST",
            &format!(
                "/api/icm/workspaces/{}/runs/{run_id}/tasks/t-gov/merge",
                env.ws_id
            ),
            Some(json!({
                "expected_attempt": 1,
                "expected_task_exec_attempt": 1,
                "actor_id": "alice",
                "actor_role": "lead"
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "merge ok: {merged}");
        assert_eq!(merged["node_auto_completed"], true);

        let build_exec = merged["run"]["executions"]
            .as_array()
            .expect("executions")
            .iter()
            .find(|e| e["node_id"] == "build")
            .expect("build exec");
        assert_eq!(
            build_exec["status"], "awaiting_approval",
            "approval_required=true must enter awaiting_approval, NOT completed"
        );
        assert_eq!(build_exec["governance_state"], "pending");
        assert_eq!(merged["run"]["status"], "waiting_human");
    }

    #[tokio::test]
    async fn merge_refuses_to_drop_work_the_task_branch_does_not_contain() {
        let env = setup_task_env();
        let (wi_id, run_id) = seed_exec_workflow_and_run(&env, false).await;
        let (st, created) = send_json(
            &env.router,
            "POST",
            &format!("/api/icm/workspaces/{}/runs/{run_id}/tasks", env.ws_id),
            Some(json!({
                "id": "t-wip",
                "title": "Backend change",
                "origin_node_id": "build",
                "expected_attempt": 1,
                "executor_node_id": "build",
                "task_group": "backend",
                "target_repo": "app",
                "target_paths": ["src/backend/**"]
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED, "create task: {created}");
        seed_task_branch_with_files(
            &env,
            &wi_id,
            &run_id,
            "t-wip",
            &[("src/backend/mod.rs", "pub fn api() -> u8 { 1 }\n")],
            1,
        );
        let wt = task_worktree_dir(&env.repo, &run_id, "t-wip");
        let merge_uri = format!(
            "/api/icm/workspaces/{}/runs/{run_id}/tasks/t-wip/merge",
            env.ws_id
        );
        let merge_body = json!({
            "expected_attempt": 1,
            "expected_task_exec_attempt": 1,
            "actor_id": "alice",
            "actor_role": "lead"
        });

        // An untracked, in-scope file was never committed by the agent.
        let unsaved = wt.join("src/backend/unsaved.rs");
        fs::write(&unsaved, "pub fn unsaved() {}\n").expect("write unsaved");
        let (st, err) = send_json(&env.router, "POST", &merge_uri, Some(merge_body.clone())).await;
        assert_eq!(st, StatusCode::CONFLICT, "dirty merge: {err}");
        assert!(err.to_string().contains("uncommitted"), "{err}");
        assert!(unsaved.exists(), "refused merge must keep the file");

        // Committed, but on a detached HEAD the task branch does not contain.
        git(&wt, &["checkout", "--detach"]);
        git(&wt, &["add", "."]);
        git(&wt, &["commit", "-m", "stray commit"]);
        let (st, err) = send_json(&env.router, "POST", &merge_uri, Some(merge_body.clone())).await;
        assert_eq!(st, StatusCode::CONFLICT, "stray commit merge: {err}");
        assert!(unsaved.exists());

        // Once the branch holds everything, the merge lands and cleans up.
        let branch = task_branch_name(&run_id, "t-wip");
        git(&wt, &["checkout", "-B", &branch]);
        let (st, merged) = send_json(&env.router, "POST", &merge_uri, Some(merge_body)).await;
        assert_eq!(st, StatusCode::OK, "merge ok: {merged}");
        assert!(!wt.exists(), "clean worktree is removed after the merge");
        git(
            &env.repo,
            &[
                "cat-file",
                "-e",
                &format!("{}:src/backend/unsaved.rs", run_trunk_branch(&run_id)),
            ],
        );
    }

    #[tokio::test]
    async fn merge_refuses_while_the_task_agent_is_running() {
        let env = setup_task_env();
        let (wi_id, run_id) = seed_exec_workflow_and_run(&env, false).await;
        let (st, created) = send_json(
            &env.router,
            "POST",
            &format!("/api/icm/workspaces/{}/runs/{run_id}/tasks", env.ws_id),
            Some(json!({
                "id": "t-run",
                "title": "Backend change",
                "origin_node_id": "build",
                "expected_attempt": 1,
                "executor_node_id": "build",
                "task_group": "backend",
                "target_repo": "app",
                "target_paths": ["src/backend/**"]
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED, "create task: {created}");
        seed_task_branch_with_files(
            &env,
            &wi_id,
            &run_id,
            "t-run",
            &[("src/backend/mod.rs", "pub fn api() -> u8 { 1 }\n")],
            1,
        );
        let ws = load_ws(&env.state, &env.ws_id).expect("ws");
        let store = env.state.icm.store_for(&env.state.global_config_path, &ws);
        let mut exec_state = store
            .load_execution_state(&wi_id, &run_id)
            .expect("load exec");
        exec_state.tasks.get_mut("t-run").expect("record").status = TaskExecStatus::Running;
        store
            .save_execution_state(&wi_id, &run_id, &exec_state)
            .expect("save exec");
        let key = RunKey::new(&env.ws_id, &wi_id, &run_id);
        let agent = Agent {
            node_id: "build".to_owned(),
            attempt: 1,
            task_id: Some("t-run".to_owned()),
            session_id: format!("{run_id}:build:t-run:exec-1"),
            item_dir: env.repo.clone(),
        };
        let _agent = register_agent(&env.state, &key, agent);

        let (st, err) = send_json(
            &env.router,
            "POST",
            &format!(
                "/api/icm/workspaces/{}/runs/{run_id}/tasks/t-run/merge",
                env.ws_id
            ),
            Some(json!({
                "expected_attempt": 1,
                "expected_task_exec_attempt": 1,
                "actor_id": "alice",
                "actor_role": "lead"
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CONFLICT, "running merge: {err}");
        assert!(task_worktree_dir(&env.repo, &run_id, "t-run").exists());
    }

    #[tokio::test]
    async fn reconcile_task_handles_retain_rework_and_cancel() {
        let env = setup_task_env();
        let (wi_id, run_id) = seed_exec_workflow_and_run(&env, false).await;

        let (st, _) = send_json(
            &env.router,
            "POST",
            &format!("/api/icm/workspaces/{}/runs/{run_id}/tasks", env.ws_id),
            Some(json!({
                "id": "t-rec",
                "title": "Reconciled task",
                "origin_node_id": "build",
                "executor_node_id": "build",
                "task_group": "backend",
                "target_repo": "app",
                "target_paths": ["src/backend/**"]
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);

        let ws = load_ws(&env.state, &env.ws_id).expect("ws");
        let store = env.state.icm.store_for(&env.state.global_config_path, &ws);
        let mut task = store
            .load_managed_task(&wi_id, &run_id, "t-rec")
            .expect("load");
        task.meta.status = ManagedTaskStatus::ReconciliationRequired;
        store
            .save_managed_task(&wi_id, &run_id, &task)
            .expect("save");

        let (st, retained) = send_json(
            &env.router,
            "POST",
            &format!(
                "/api/icm/workspaces/{}/runs/{run_id}/tasks/t-rec/reconcile",
                env.ws_id
            ),
            Some(json!({ "action": "retain", "actor_id": "alice" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "retain: {retained}");
        assert_eq!(retained["meta"]["status"], "assigned");
        assert_eq!(retained["meta"]["retained_in_epoch"], 1);

        // Rework resets a non-running exec record to Idle and keeps task retained.
        let mut task = store
            .load_managed_task(&wi_id, &run_id, "t-rec")
            .expect("load");
        task.meta.status = ManagedTaskStatus::ReconciliationRequired;
        store
            .save_managed_task(&wi_id, &run_id, &task)
            .expect("save");
        let mut exec_state = store.load_execution_state(&wi_id, &run_id).expect("exec");
        exec_state.tasks.insert(
            "t-rec".to_owned(),
            TaskExecRecord {
                task_id: "t-rec".to_owned(),
                status: TaskExecStatus::Failed,
                task_exec_attempt: 1,
                executor_attempt: 1,
                executor_node_id: Some("build".to_owned()),
                repo: Some("app".to_owned()),
                branch: None,
                worktree_path: None,
                dirty_worktree: false,
                existing_commits: Vec::new(),
                scope_violations: vec!["bad.rs".to_owned()],
                diff_stats: None,
                last_error: Some("boom".to_owned()),
                updated_at: Some(Utc::now()),
            },
        );
        store
            .save_execution_state(&wi_id, &run_id, &exec_state)
            .expect("save exec");

        let (st, reworked) = send_json(
            &env.router,
            "POST",
            &format!(
                "/api/icm/workspaces/{}/runs/{run_id}/tasks/t-rec/reconcile",
                env.ws_id
            ),
            Some(json!({ "action": "rework", "actor_id": "alice" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "rework: {reworked}");
        assert_eq!(reworked["meta"]["status"], "open");
        let exec_after = store.load_execution_state(&wi_id, &run_id).expect("exec");
        assert_eq!(exec_after.tasks["t-rec"].status, TaskExecStatus::Idle);
        assert!(exec_after.tasks["t-rec"].scope_violations.is_empty());

        // Cancel clears retained_in_epoch and marks task Cancelled.
        let mut task = store
            .load_managed_task(&wi_id, &run_id, "t-rec")
            .expect("load");
        task.meta.status = ManagedTaskStatus::ReconciliationRequired;
        store
            .save_managed_task(&wi_id, &run_id, &task)
            .expect("save");
        let (st, cancelled) = send_json(
            &env.router,
            "POST",
            &format!(
                "/api/icm/workspaces/{}/runs/{run_id}/tasks/t-rec/reconcile",
                env.ws_id
            ),
            Some(json!({ "action": "cancel", "actor_id": "alice" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "cancel: {cancelled}");
        assert_eq!(cancelled["meta"]["status"], "cancelled");
        assert!(cancelled["meta"].get("retained_in_epoch").is_none());
    }

    #[tokio::test]
    async fn patch_guards_reconciliation_done_and_owner_policy_and_merge_rejects_cancelled_or_done()
    {
        let env = setup_task_env();
        let (wi_id, run_id) = seed_exec_workflow_and_run(&env, false).await;

        let (st, created) = send_json(
            &env.router,
            "POST",
            &format!("/api/icm/workspaces/{}/runs/{run_id}/tasks", env.ws_id),
            Some(json!({
                "id": "t-guard",
                "title": "Guarded coding task",
                "origin_node_id": "build",
                "expected_attempt": 1,
                "executor_node_id": "build",
                "task_group": "backend",
                "target_repo": "app",
                "target_paths": ["src/backend/**"]
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED, "create: {created}");

        // 1. PATCH cannot mark a coding task (target_repo set) directly Done.
        let (st, err) = send_json(
            &env.router,
            "PATCH",
            &format!(
                "/api/icm/workspaces/{}/runs/{run_id}/tasks/t-guard",
                env.ws_id
            ),
            Some(json!({ "status": "done" })),
        )
        .await;
        assert_eq!(st, StatusCode::CONFLICT, "direct done blocked: {err}");

        // 2. PATCH rejects unknown executor_node_id.
        let (st, err) = send_json(
            &env.router,
            "PATCH",
            &format!(
                "/api/icm/workspaces/{}/runs/{run_id}/tasks/t-guard",
                env.ws_id
            ),
            Some(json!({ "executor_node_id": "nonexistent" })),
        )
        .await;
        assert_eq!(st, StatusCode::NOT_FOUND, "unknown executor: {err}");

        // 3. PATCH re-validates target_paths when reassigning to a node without ReadWrite target access (`end`).
        let (st, err) = send_json(
            &env.router,
            "PATCH",
            &format!(
                "/api/icm/workspaces/{}/runs/{run_id}/tasks/t-guard",
                env.ws_id
            ),
            Some(json!({ "executor_node_id": "end" })),
        )
        .await;
        assert_eq!(
            st,
            StatusCode::FORBIDDEN,
            "reassigned scope violation: {err}"
        );

        // 4. PATCH cannot transition out of ReconciliationRequired.
        let ws = load_ws(&env.state, &env.ws_id).expect("ws");
        let store = env.state.icm.store_for(&env.state.global_config_path, &ws);
        let mut task = store
            .load_managed_task(&wi_id, &run_id, "t-guard")
            .expect("load");
        task.meta.status = ManagedTaskStatus::ReconciliationRequired;
        store
            .save_managed_task(&wi_id, &run_id, &task)
            .expect("save");

        let (st, err) = send_json(
            &env.router,
            "PATCH",
            &format!(
                "/api/icm/workspaces/{}/runs/{run_id}/tasks/t-guard",
                env.ws_id
            ),
            Some(json!({ "status": "open" })),
        )
        .await;
        assert_eq!(st, StatusCode::CONFLICT, "reconcile bypass blocked: {err}");

        // 5. POST /merge rejects both Cancelled and already-Done tasks.
        seed_task_branch_with_files(
            &env,
            &wi_id,
            &run_id,
            "t-guard",
            &[("src/backend/mod.rs", "pub fn api() -> u8 { 7 }\n")],
            1,
        );
        for blocked_status in [ManagedTaskStatus::Cancelled, ManagedTaskStatus::Done] {
            let mut task = store
                .load_managed_task(&wi_id, &run_id, "t-guard")
                .expect("load");
            task.meta.status = blocked_status;
            store
                .save_managed_task(&wi_id, &run_id, &task)
                .expect("save");

            let (st, err) = send_json(
                &env.router,
                "POST",
                &format!(
                    "/api/icm/workspaces/{}/runs/{run_id}/tasks/t-guard/merge",
                    env.ws_id
                ),
                Some(json!({
                    "expected_attempt": 1,
                    "expected_task_exec_attempt": 1,
                    "actor_id": "alice",
                    "actor_role": "lead"
                })),
            )
            .await;
            assert_eq!(
                st,
                StatusCode::CONFLICT,
                "merge should reject {blocked_status:?}: {err}"
            );
        }
    }

    #[tokio::test]
    async fn task_settings_lock_agent_config_order_and_dependency_integrity() {
        let env = setup_task_env();
        let (wi_id, run_id) = seed_exec_workflow_and_run(&env, false).await;
        let base = format!("/api/icm/workspaces/{}/runs/{run_id}/tasks", env.ws_id);

        // Create task A with new settings fields.
        let (st, a) = send_json(
            &env.router,
            "POST",
            &base,
            Some(json!({
                "id": "t-a",
                "title": "Task A",
                "origin_node_id": "build",
                "expected_attempt": 1,
                "executor_node_id": "build",
                "priority": "high",
                "severity": "major",
                "order": 2,
                "auto_work": false,
                "agent_config": {
                    "mode": "custom",
                    "agent": "codex",
                    "model": "gpt-5",
                    "thinking_level": "high"
                }
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED, "create t-a: {a}");
        assert_eq!(a["meta"]["severity"], "major");
        assert_eq!(a["meta"]["order"], 2);
        assert_eq!(a["meta"]["auto_work"], false);
        assert_eq!(a["meta"]["agent_config"]["mode"], "custom");
        assert_eq!(a["meta"]["agent_config"]["agent"], "codex");

        // Reject custom agent_config missing agent.
        let (st, err) = send_json(
            &env.router,
            "POST",
            &base,
            Some(json!({
                "id": "t-bad-agent",
                "title": "Bad Agent",
                "origin_node_id": "build",
                "expected_attempt": 1,
                "agent_config": { "mode": "custom" }
            })),
        )
        .await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "empty custom agent: {err}");

        // Reject unknown dependency and self-dependency on create.
        let (st, err) = send_json(
            &env.router,
            "POST",
            &base,
            Some(json!({
                "id": "t-bad-dep",
                "title": "Bad Dep",
                "origin_node_id": "build",
                "expected_attempt": 1,
                "depends_on": ["missing"]
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CONFLICT, "unknown dep: {err}");

        let (st, err) = send_json(
            &env.router,
            "POST",
            &base,
            Some(json!({
                "id": "t-self",
                "title": "Self Dep",
                "origin_node_id": "build",
                "expected_attempt": 1,
                "depends_on": ["t-self"]
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CONFLICT, "self dep: {err}");

        // Create task B depending on A.
        let (st, b) = send_json(
            &env.router,
            "POST",
            &base,
            Some(json!({
                "id": "t-b",
                "title": "Task B",
                "origin_node_id": "build",
                "expected_attempt": 1,
                "executor_node_id": "build",
                "depends_on": ["t-a", "t-a", " "]
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED, "create t-b: {b}");
        assert_eq!(b["meta"]["depends_on"], json!(["t-a"]));

        // Reject cycle when patching A to depend on B.
        let (st, err) = send_json(
            &env.router,
            "PATCH",
            &format!("{base}/t-a"),
            Some(json!({ "depends_on": ["t-b"] })),
        )
        .await;
        assert_eq!(st, StatusCode::CONFLICT, "cycle rejected: {err}");

        // Clear order with null and reset agent_config to default while Open.
        let (st, patched) = send_json(
            &env.router,
            "PATCH",
            &format!("{base}/t-a"),
            Some(json!({
                "order": null,
                "severity": "critical",
                "auto_work": true,
                "agent_config": { "mode": "default" }
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "patch t-a: {patched}");
        assert!(patched["meta"].get("order").is_none());
        assert_eq!(patched["meta"]["severity"], "critical");
        assert_eq!(patched["meta"]["auto_work"], true);
        assert_eq!(patched["meta"]["agent_config"]["mode"], "default");

        // Manual execute on B is blocked while A is not Done.
        let (st, err) = send_json(
            &env.router,
            "POST",
            &format!("{base}/t-b/execute"),
            Some(json!({ "expected_attempt": 1 })),
        )
        .await;
        assert_eq!(st, StatusCode::CONFLICT, "execute blocked by dep: {err}");

        // Lock settings once task A moves to InProgress.
        let ws = load_ws(&env.state, &env.ws_id).expect("ws");
        let store = env.state.icm.store_for(&env.state.global_config_path, &ws);
        let mut task_a = store
            .load_managed_task(&wi_id, &run_id, "t-a")
            .expect("load");
        task_a.meta.status = ManagedTaskStatus::InProgress;
        store
            .save_managed_task(&wi_id, &run_id, &task_a)
            .expect("save");

        let (st, err) = send_json(
            &env.router,
            "PATCH",
            &format!("{base}/t-a"),
            Some(json!({ "priority": "low" })),
        )
        .await;
        assert_eq!(st, StatusCode::CONFLICT, "locked settings rejected: {err}");

        // Even while status is Open, active/awaiting_review exec record locks settings.
        let mut exec_state = store.load_execution_state(&wi_id, &run_id).expect("exec");
        exec_state.tasks.insert(
            "t-b".to_owned(),
            TaskExecRecord {
                task_id: "t-b".to_owned(),
                status: TaskExecStatus::AwaitingReview,
                task_exec_attempt: 1,
                executor_attempt: 1,
                executor_node_id: Some("build".to_owned()),
                repo: None,
                branch: None,
                worktree_path: None,
                dirty_worktree: false,
                existing_commits: Vec::new(),
                scope_violations: Vec::new(),
                diff_stats: None,
                last_error: None,
                updated_at: Some(Utc::now()),
            },
        );
        store
            .save_execution_state(&wi_id, &run_id, &exec_state)
            .expect("save exec");

        let (st, err) = send_json(
            &env.router,
            "PATCH",
            &format!("{base}/t-b"),
            Some(json!({ "severity": "trivial" })),
        )
        .await;
        assert_eq!(st, StatusCode::CONFLICT, "locked by exec record: {err}");
    }

    const NO_SUCH_AGENT: &str = "not-an-agent";

    pub(in crate::icm) fn run_url(env: &TaskTestEnv, run_id: &str, rest: &str) -> String {
        format!("/api/icm/workspaces/{}/runs/{run_id}/{rest}", env.ws_id)
    }

    pub(in crate::icm) async fn create_build_task(
        env: &TaskTestEnv,
        run_id: &str,
        task_id: &str,
        paths: Value,
    ) {
        let (st, body) = send_json(
            &env.router,
            "POST",
            &run_url(env, run_id, "tasks"),
            Some(json!({
                "id": task_id,
                "title": "Build it",
                "origin_node_id": "build",
                "expected_attempt": 1,
                "executor_node_id": "build",
                "task_group": "backend",
                "target_repo": "app",
                "target_paths": paths,
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED, "create task: {body}");
    }

    /// The session of an agent that works on `t-1`.
    fn task_session(
        env: &TaskTestEnv,
        wi_id: &str,
        run_id: &str,
        task_exec_attempt: u32,
    ) -> TaskSession {
        TaskSession {
            run: RunKey::new(&env.ws_id, wi_id, run_id),
            task_id: "t-1".to_owned(),
            node_id: "build".to_owned(),
            node_attempt: 1,
            task_exec_attempt,
            session_id: format!("{run_id}:build:t-1:exec-{task_exec_attempt}"),
            item_dir: env.repo.clone(),
        }
    }

    /// Waits until the task has stopped running at `exec_attempt` or later.
    async fn wait_until_stopped(
        env: &TaskTestEnv,
        wi_id: &str,
        run_id: &str,
        task_id: &str,
        exec_attempt: u32,
    ) -> TaskExecRecord {
        let ws = load_ws(&env.state, &env.ws_id).expect("ws");
        let store = env.state.icm.store_for(&env.state.global_config_path, &ws);
        for _ in 0..200 {
            let state = store.load_execution_state(wi_id, run_id).expect("state");
            if let Some(rec) = state.tasks.get(task_id) {
                if rec.status != TaskExecStatus::Running && rec.task_exec_attempt >= exec_attempt {
                    return rec.clone();
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        panic!("task '{task_id}' never stopped running");
    }

    /// Merges `t-1` into the trunk of a new run, and returns the run's id and store.
    async fn run_with_merged_task(env: &TaskTestEnv) -> (String, String, engineer_icm::IcmStore) {
        let (wi_id, run_id) = seed_exec_workflow_and_run(env, false).await;
        create_build_task(env, &run_id, "t-1", json!(["src/a.rs"])).await;
        let files = [("src/a.rs", "pub fn a() {}\n")];
        seed_task_branch_with_files(env, &wi_id, &run_id, "t-1", &files, 1);
        let merge = json!({
            "expected_attempt": 1,
            "expected_task_exec_attempt": 1,
            "actor_id": "alice",
            "actor_role": "lead"
        });
        let uri = run_url(env, &run_id, "tasks/t-1/merge");
        let (st, merged) = send_json(&env.router, "POST", &uri, Some(merge)).await;
        assert_eq!(st, StatusCode::OK, "merge: {merged}");
        let ws = load_ws(&env.state, &env.ws_id).expect("ws");
        let store = env.state.icm.store_for(&env.state.global_config_path, &ws);
        (wi_id, run_id, store)
    }

    #[tokio::test]
    async fn only_a_workspace_that_asks_for_it_needs_a_passing_check_to_integrate() {
        use engineer_icm::model::VerificationOutcome::{Failed, NoCommand, Passed};

        let env = setup_task_env();
        let (wi_id, run_id, store) = run_with_merged_task(&env).await;
        let head = |branch: &str| branch_commit(&env.repo, branch).expect("branch commit");
        let (old, current) = (head("main"), head(&run_trunk_branch(&run_id)));
        let cases = [
            (None, "not_checked"),
            (Some((NoCommand, &current)), "not_checked"),
            (Some((Failed, &current)), "failed"),
            (Some((Passed, &old)), "outdated"),
            (Some((Failed, &old)), "outdated"),
            (Some((Passed, &current)), "passed"),
        ];
        let integrate_uri = run_url(&env, &run_id, "trunks/app/integrate");
        let bodies = [
            json!({ "mode": "pr_export", "actor_id": "alice", "handoff_pr_url": "https://example.com/1" }),
            json!({ "mode": "merge", "actor_id": "alice" }),
        ];
        for is_required in [true, false] {
            let mut ws = load_ws(&env.state, &env.ws_id).expect("ws");
            ws.dev_execution.require_passing_check = is_required;
            ws.dev_execution.check_automatically = false;
            ws.targets[0].verify_cmd = Some("true".to_owned());
            ws.save().expect("save workspace");
            for (check, name) in &cases {
                let mut state = store.load_execution_state(&wi_id, &run_id).expect("state");
                state.trunks.get_mut("app").expect("trunk").verification =
                    check.map(|(outcome, commit)| engineer_icm::model::TrunkVerification {
                        outcome,
                        commit: commit.clone(),
                        command: None,
                        exit_code: None,
                        output: None,
                        checked_at: Utc::now(),
                    });
                store
                    .save_execution_state(&wi_id, &run_id, &state)
                    .expect("save");

                let uri = format!("/api/icm/workspaces/{}/runs/{run_id}", env.ws_id);
                let (_, detail) = send_json(&env.router, "GET", &uri, None).await;
                assert_eq!(detail["trunk_checks"]["app"], *name);
                assert_eq!(detail["requires_passing_check"], is_required);

                let is_allowed = !is_required || *name == "passed";
                for body in &bodies {
                    let (st, reply) =
                        send_json(&env.router, "POST", &integrate_uri, Some(body.clone())).await;
                    let expected = if is_allowed {
                        StatusCode::OK
                    } else {
                        StatusCode::CONFLICT
                    };
                    assert_eq!(st, expected, "{name}, required {is_required}: {reply}");
                }
            }
        }
    }

    #[tokio::test]
    async fn a_merged_task_that_is_kept_does_not_have_to_be_merged_again() {
        let env = setup_task_env();
        let (wi_id, run_id, store) = run_with_merged_task(&env).await;
        for (decision, status) in [("retain", "done"), ("rework", "open")] {
            let mut task = store
                .load_managed_task(&wi_id, &run_id, "t-1")
                .expect("load");
            task.meta.status = ManagedTaskStatus::ReconciliationRequired;
            store
                .save_managed_task(&wi_id, &run_id, &task)
                .expect("save");
            let uri = run_url(&env, &run_id, "tasks/t-1/reconcile");
            let body = json!({ "action": decision, "actor_id": "alice" });
            let (st, reply) = send_json(&env.router, "POST", &uri, Some(body)).await;
            assert_eq!(st, StatusCode::OK, "{decision}: {reply}");
            assert_eq!(reply["meta"]["status"], status, "{decision}");
            assert_eq!(reply["meta"]["retained_in_epoch"], 1, "{decision}");
        }
    }

    #[tokio::test]
    async fn merging_more_work_means_the_trunk_must_be_integrated_again() {
        let env = setup_task_env();
        let (wi_id, run_id) = seed_exec_workflow_and_run(&env, false).await;
        create_build_task(&env, &run_id, "t-1", json!(["src/a.rs"])).await;
        let files = [("src/a.rs", "pub fn a() {}\n")];
        seed_task_branch_with_files(&env, &wi_id, &run_id, "t-1", &files, 1);
        let ws = load_ws(&env.state, &env.ws_id).expect("ws");
        let store = env.state.icm.store_for(&env.state.global_config_path, &ws);
        let mut state = store.load_execution_state(&wi_id, &run_id).expect("state");
        let trunk = state.trunks.get_mut("app").expect("trunk");
        trunk.integrated = true;
        trunk.handoff_pr_url = Some("https://example.com/pull/1".to_owned());
        trunk.verification = Some(engineer_icm::model::TrunkVerification {
            outcome: engineer_icm::model::VerificationOutcome::Passed,
            commit: "abc".to_owned(),
            command: None,
            exit_code: Some(0),
            output: None,
            checked_at: Utc::now(),
        });
        store
            .save_execution_state(&wi_id, &run_id, &state)
            .expect("save");

        let (st, merged) = send_json(
            &env.router,
            "POST",
            &run_url(&env, &run_id, "tasks/t-1/merge"),
            Some(json!({
                "expected_attempt": 1,
                "expected_task_exec_attempt": 1,
                "actor_id": "alice",
                "actor_role": "lead"
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "merge: {merged}");
        assert_eq!(merged["trunk"]["integrated"], false);
        assert_eq!(merged["trunk"]["handoff_pr_url"], Value::Null);
        assert_eq!(merged["trunk"]["verification"], Value::Null);
    }

    #[tokio::test]
    async fn a_conflict_with_the_base_branch_is_explained_and_changes_nothing() {
        let env = setup_task_env();
        let (wi_id, run_id) = seed_exec_workflow_and_run(&env, false).await;
        create_build_task(&env, &run_id, "t-1", json!(["src/a.rs"])).await;
        let files = [("src/a.rs", "pub fn a() {}\n")];
        seed_task_branch_with_files(&env, &wi_id, &run_id, "t-1", &files, 1);
        let merge = json!({
            "expected_attempt": 1,
            "expected_task_exec_attempt": 1,
            "actor_id": "alice",
            "actor_role": "lead"
        });
        let merge_uri = run_url(&env, &run_id, "tasks/t-1/merge");
        let (st, merged) = send_json(&env.router, "POST", &merge_uri, Some(merge)).await;
        assert_eq!(st, StatusCode::OK, "merge: {merged}");
        let base = merged["trunk"]["base_branch"]
            .as_str()
            .expect("base")
            .to_owned();
        fs::write(env.repo.join("src/a.rs"), "pub fn b() {}\n").expect("write");
        git(&env.repo, &["add", "src/a.rs"]);
        git(&env.repo, &["commit", "-m", "made elsewhere"]);
        let before = branch_commit(&env.repo, &base);

        let (st, refused) = send_json(
            &env.router,
            "POST",
            &run_url(&env, &run_id, "trunks/app/integrate"),
            Some(json!({ "mode": "merge", "actor_id": "alice" })),
        )
        .await;

        assert_eq!(st, StatusCode::CONFLICT, "{refused}");
        let message = refused.to_string();
        for part in ["src/a.rs", &base, "settle that there"] {
            assert!(message.contains(part), "{part} in {message}");
        }
        assert_eq!(branch_commit(&env.repo, &base), before);
        let ws = load_ws(&env.state, &env.ws_id).expect("ws");
        let store = env.state.icm.store_for(&env.state.global_config_path, &ws);
        let state = store.load_execution_state(&wi_id, &run_id).expect("state");
        assert!(!state.trunks["app"].integrated);
    }

    #[tokio::test]
    async fn agents_can_be_stopped_while_a_task_file_is_damaged() {
        let env = setup_task_env();
        let (wi_id, run_id) = seed_exec_workflow_and_run(&env, false).await;
        create_build_task(&env, &run_id, "t-1", json!(["src/a.rs"])).await;
        let files = [("src/a.rs", "pub fn a() {}\n")];
        seed_task_branch_with_files(&env, &wi_id, &run_id, "t-1", &files, 1);
        let ws = load_ws(&env.state, &env.ws_id).expect("ws");
        let store = env.state.icm.store_for(&env.state.global_config_path, &ws);
        let mut state = store.load_execution_state(&wi_id, &run_id).expect("state");
        state.tasks.get_mut("t-1").expect("record").status = TaskExecStatus::Running;
        store
            .save_execution_state(&wi_id, &run_id, &state)
            .expect("save");
        let tasks = store.run_dir(&wi_id, &run_id).expect("dir").join("tasks");
        fs::write(tasks.join("t-1.md"), "---\nid: [\n---\n").expect("damage");
        assert!(store.list_managed_tasks(&wi_id, &run_id).is_err());

        let uri = run_url(&env, &run_id, "execution/stop");
        let (st, reply) = send_json(&env.router, "POST", &uri, Some(json!({}))).await;
        assert_eq!(st, StatusCode::OK, "{reply}");
        let state = store.load_execution_state(&wi_id, &run_id).expect("state");
        assert_eq!(state.tasks["t-1"].status, TaskExecStatus::Interrupted);
    }

    #[tokio::test]
    async fn a_failed_task_can_change_agent_and_run_again() {
        let env = setup_task_env();
        let (wi_id, run_id) = seed_exec_workflow_and_run(&env, false).await;
        create_build_task(&env, &run_id, "t-1", json!(["src/a.rs"])).await;
        let execute = run_url(&env, &run_id, "tasks/t-1/execute");
        let body = json!({ "expected_attempt": 1, "runner": NO_SUCH_AGENT });

        let (st, started) = send_json(&env.router, "POST", &execute, Some(body.clone())).await;
        assert_eq!(st, StatusCode::OK, "execute: {started}");
        let failed = wait_until_stopped(&env, &wi_id, &run_id, "t-1", 1).await;
        assert_eq!(failed.status, TaskExecStatus::Failed);
        assert!(failed.last_error.is_some_and(|e| e.contains(NO_SUCH_AGENT)));

        let (st, changed) = send_json(
            &env.router,
            "PATCH",
            &run_url(&env, &run_id, "tasks/t-1"),
            Some(json!({ "agent_config": { "mode": "custom", "agent": "codex" } })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "change agent: {changed}");

        let (st, again) = send_json(&env.router, "POST", &execute, Some(body)).await;
        assert_eq!(st, StatusCode::OK, "run again: {again}");
        assert_eq!(again["task_exec_attempt"], 2);
        wait_until_stopped(&env, &wi_id, &run_id, "t-1", 2).await;
    }

    #[tokio::test]
    async fn a_task_follows_its_session_after_an_interruption_or_a_correction() {
        let env = setup_task_env();
        let (wi_id, run_id) = seed_exec_workflow_and_run(&env, false).await;
        create_build_task(&env, &run_id, "t-1", json!(["src/a.rs"])).await;
        let files = [("src/a.rs", "pub fn a() {}\n")];
        seed_task_branch_with_files(&env, &wi_id, &run_id, "t-1", &files, 1);
        let ws = load_ws(&env.state, &env.ws_id).expect("ws");
        let store = env.state.icm.store_for(&env.state.global_config_path, &ws);
        let mut task = store
            .load_managed_task(&wi_id, &run_id, "t-1")
            .expect("task");
        task.meta.status = ManagedTaskStatus::InProgress;
        store
            .save_managed_task(&wi_id, &run_id, &task)
            .expect("save task");
        let session = |task_exec_attempt| task_session(&env, &wi_id, &run_id, task_exec_attempt);
        let status = || {
            let state = store.load_execution_state(&wi_id, &run_id).expect("state");
            state.tasks["t-1"].status
        };

        for (active, turn, expected) in [
            (true, "running", TaskExecStatus::Running),
            (false, "interrupted", TaskExecStatus::Interrupted),
            (true, "running", TaskExecStatus::Running),
            (false, "idle", TaskExecStatus::AwaitingReview),
            (false, "closed", TaskExecStatus::AwaitingReview),
        ] {
            record_turn(&env.state, &session(1), active, turn)
                .await
                .expect("record");
            assert_eq!(status(), expected, "after {turn}");
        }
        // The agent may change its own task's status while it works. Its turn must
        // still end, or the task would count as running for good.
        record_turn(&env.state, &session(1), true, "running")
            .await
            .expect("record");
        task.meta.status = ManagedTaskStatus::InReview;
        store
            .save_managed_task(&wi_id, &run_id, &task)
            .expect("save task");
        for (active, turn, expected) in [
            (false, "idle", TaskExecStatus::AwaitingReview),
            (true, "running", TaskExecStatus::Running),
            (false, "idle", TaskExecStatus::AwaitingReview),
        ] {
            record_turn(&env.state, &session(1), active, turn)
                .await
                .expect("record");
            assert_eq!(status(), expected, "in review, after {turn}");
        }
        // Nobody can start work on a finished task through its old chat.
        task.meta.status = ManagedTaskStatus::Done;
        store
            .save_managed_task(&wi_id, &run_id, &task)
            .expect("save task");
        record_turn(&env.state, &session(1), true, "running")
            .await
            .expect("record");
        assert_eq!(status(), TaskExecStatus::AwaitingReview);

        // An older attempt has no say in the current one.
        record_turn(&env.state, &session(0), true, "running")
            .await
            .expect("record");
        assert_eq!(status(), TaskExecStatus::AwaitingReview);
    }

    #[tokio::test]
    async fn an_agent_that_fails_before_its_first_turn_does_not_leave_the_task_running() {
        for (was_given_work, expected) in [
            (true, TaskExecStatus::Failed),
            // A reopened chat that has not been asked anything changes nothing.
            (false, TaskExecStatus::Running),
        ] {
            let env = setup_task_env();
            let (wi_id, run_id) = seed_exec_workflow_and_run(&env, false).await;
            create_build_task(&env, &run_id, "t-1", json!(["src/a.rs"])).await;
            let files = [("src/a.rs", "pub fn a() {}\n")];
            seed_task_branch_with_files(&env, &wi_id, &run_id, "t-1", &files, 1);
            let ws = load_ws(&env.state, &env.ws_id).expect("ws");
            let store = env.state.icm.store_for(&env.state.global_config_path, &ws);
            let mut task = store
                .load_managed_task(&wi_id, &run_id, "t-1")
                .expect("task");
            task.meta.status = ManagedTaskStatus::InProgress;
            store
                .save_managed_task(&wi_id, &run_id, &task)
                .expect("save task");
            let mut state = store.load_execution_state(&wi_id, &run_id).expect("state");
            state.tasks.get_mut("t-1").expect("record").status = TaskExecStatus::Running;
            store
                .save_execution_state(&wi_id, &run_id, &state)
                .expect("save state");

            let (tx, turns) = tokio::sync::broadcast::channel(4);
            let session = task_session(&env, &wi_id, &run_id, 1);
            follow_task_session(env.state.clone(), session, was_given_work, turns);
            tx.send((false, "failed".to_owned())).expect("send");
            tokio::time::sleep(std::time::Duration::from_millis(400)).await;
            let state = store.load_execution_state(&wi_id, &run_id).expect("state");
            assert_eq!(state.tasks["t-1"].status, expected);
        }
    }

    #[tokio::test]
    async fn starting_execution_picks_up_stopped_tasks_once() {
        let env = setup_task_env();
        let (wi_id, run_id) = seed_exec_workflow_and_run(&env, false).await;
        create_build_task(&env, &run_id, "t-1", json!(["src/a.rs"])).await;
        let start = run_url(&env, &run_id, "execution/start");
        let body = json!({ "node_id": "build", "runner": NO_SUCH_AGENT });

        for attempt in 1..=2 {
            let (st, started) = send_json(&env.router, "POST", &start, Some(body.clone())).await;
            assert_eq!(st, StatusCode::OK, "start: {started}");
            assert_eq!(started["scheduled_tasks"], json!(["t-1"]));
            let rec = wait_until_stopped(&env, &wi_id, &run_id, "t-1", attempt).await;
            assert_eq!(rec.status, TaskExecStatus::Failed);
            // The runner must not keep relaunching a task that fails.
            tokio::time::sleep(std::time::Duration::from_millis(1_300)).await;
            let rec = wait_until_stopped(&env, &wi_id, &run_id, "t-1", attempt).await;
            assert_eq!(rec.task_exec_attempt, attempt);
        }
    }

    #[tokio::test]
    async fn a_task_that_has_to_wait_starts_when_there_is_room() {
        let env = setup_task_env();
        let (wi_id, run_id) = seed_exec_workflow_and_run(&env, false).await;
        for (id, path) in [
            ("t-1", "src/a.rs"),
            ("t-2", "src/b.rs"),
            ("t-3", "src/c.rs"),
        ] {
            create_build_task(&env, &run_id, id, json!([path])).await;
        }
        let start = run_url(&env, &run_id, "execution/start");
        let body = json!({ "node_id": "build", "runner": NO_SUCH_AGENT });
        let (st, started) = send_json(&env.router, "POST", &start, Some(body)).await;
        assert_eq!(st, StatusCode::OK, "start: {started}");
        assert_eq!(started["scheduled_tasks"], json!(["t-1", "t-2"]));
        for id in ["t-1", "t-2", "t-3"] {
            let rec = wait_until_stopped(&env, &wi_id, &run_id, id, 1).await;
            assert_eq!(rec.status, TaskExecStatus::Failed, "{id}");
        }
    }

    #[tokio::test]
    async fn a_task_the_runner_cannot_launch_says_why() {
        let env = setup_task_env();
        let (wi_id, run_id) = seed_exec_workflow_and_run(&env, false).await;
        create_build_task(&env, &run_id, "t-1", json!(["src/a.rs"])).await;
        // Something else already sits where the task's worktree belongs.
        let occupied = task_worktree_dir(&env.repo, &run_id, "t-1");
        fs::create_dir_all(&occupied).expect("occupy worktree dir");

        let (st, started) = send_json(
            &env.router,
            "POST",
            &run_url(&env, &run_id, "execution/start"),
            Some(json!({ "node_id": "build", "runner": NO_SUCH_AGENT })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "start: {started}");
        let rec = wait_until_stopped(&env, &wi_id, &run_id, "t-1", 0).await;
        assert_eq!(rec.status, TaskExecStatus::Failed);
        assert!(rec
            .last_error
            .is_some_and(|e| e.contains("not a git worktree")));
    }

    #[tokio::test]
    async fn a_result_is_kept_while_another_process_holds_the_run_lock() {
        let env = setup_task_env();
        let (wi_id, run_id) = seed_exec_workflow_and_run(&env, false).await;
        create_build_task(&env, &run_id, "t-1", json!(["src/a.rs"])).await;
        let ws = load_ws(&env.state, &env.ws_id).expect("ws");
        let store = env.state.icm.store_for(&env.state.global_config_path, &ws);

        let (st, started) = send_json(
            &env.router,
            "POST",
            &run_url(&env, &run_id, "tasks/t-1/execute"),
            Some(json!({ "expected_attempt": 1, "runner": NO_SUCH_AGENT })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "execute: {started}");
        // Tests run on one thread, so the agent cannot have finished before this line.
        let held = store.acquire_run_lock(&wi_id, &run_id, 0).expect("lock");
        tokio::time::sleep(std::time::Duration::from_millis(
            RUN_LOCK_TIMEOUT_MS + 1_000,
        ))
        .await;
        drop(held);

        let rec = wait_until_stopped(&env, &wi_id, &run_id, "t-1", 1).await;
        assert_eq!(rec.status, TaskExecStatus::Failed);
    }
}
