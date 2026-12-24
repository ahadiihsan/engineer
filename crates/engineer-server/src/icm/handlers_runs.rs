//! HTTP endpoints for ICM work items, workflow runs, node context snapshots,
//! on-demand reference retrieval, artifact I/O, human collaboration, approvals,
//! retries, upstream revisions (with runner cancellation & worktree quarantine),
//! internal tasks, and post-rewind reconciliation resolution.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::header::{self, HeaderMap, HeaderValue};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use engineer_core::config::WorkspaceConfig;
use engineer_icm::context::{
    detect_context_drift, resolve_context_snapshot, resolve_inputs, resolve_reference_file,
    sha256_digest, ResolveContextInput,
};
use engineer_icm::engine::runtime::{
    approve_node_with_trunks, complete_node_with_trunks, compute_candidate_digest,
    recompute_run_status, reopen_completed_node, request_revision, resolve_reconciliation,
    retry_node, start_node, start_run, submit_human_input, update_internal_task, CompleteNodeInput,
};
use engineer_icm::error::IcmError;
use engineer_icm::model::{
    ApprovalDecision, ApprovalRecord, AuthorityEnforcement, ContextPolicyDef, ContextSnapshot,
    EnforcementLevel, GovernanceState, IcmWorkItem, InternalTaskStatus, ManagedTask, NodeDef,
    NodeExecStatus, ParticipantSpec, PinnedPolicyRef, PolicyScope, RunExecutionState,
    TaskExecStatus, WorkflowDef, WorkflowRun,
};
use engineer_icm::{forward_descendants, validate_slug, IcmStore};

use crate::http::ApiError;
use crate::icm::dto::{
    ApproveNodeRequest, ArtifactWriteQuery, ArtifactWriteResponse, AttemptRequest,
    CompleteNodeRequest, CreateRunRequest, CreateWorkItemRequest, HumanInputRequest,
    NodeContextResponse, ReferenceFileResponse, ResolveReconciliationRequest, RevisionRequest,
    RunDetailDto, RunLookupQuery, UpdateInternalTaskRequest,
};
use crate::icm::git::release_moved_worktree;
use crate::icm::handlers_definitions::enforcement_summary;
use crate::icm::{icm_err_to_api, repo_roots_for};
use crate::{load_ws, AppState};

pub(crate) const RUN_LOCK_TIMEOUT_MS: u64 = 5_000;
const EXPECTED_ATTEMPT_HEADER: &str = "x-icm-expected-attempt";
const QUARANTINE_DIR_NAME: &str = ".icm-quarantine";

static ID_SEQ: AtomicU64 = AtomicU64::new(0);

/// Sub-router registering all ICM work-item, run, node, artifact, reference,
/// collaboration, approval, retry, revision, internal-task, and reconciliation routes.
pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route(
            "/api/icm/workspaces/{workspace}/work-items",
            get(list_work_items).post(create_work_item),
        )
        .route(
            "/api/icm/workspaces/{workspace}/work-items/{work_item_id}/runs",
            post(create_run),
        )
        .route(
            "/api/icm/workspaces/{workspace}/runs/{run_id}",
            get(get_run),
        )
        .route(
            "/api/icm/workspaces/{workspace}/runs/{run_id}/nodes/{node_id}/context",
            get(get_node_context),
        )
        .route(
            "/api/icm/workspaces/{workspace}/runs/{run_id}/nodes/{node_id}/references/{*path}",
            get(get_reference_file),
        )
        .route(
            "/api/icm/workspaces/{workspace}/runs/{run_id}/nodes/{node_id}/start",
            post(start_node_handler),
        )
        .route(
            "/api/icm/workspaces/{workspace}/runs/{run_id}/nodes/{node_id}/artifacts/{*path}",
            get(get_artifact).put(put_artifact),
        )
        .route(
            "/api/icm/workspaces/{workspace}/runs/{run_id}/nodes/{node_id}/human-input",
            post(human_input_handler),
        )
        .route(
            "/api/icm/workspaces/{workspace}/runs/{run_id}/nodes/{node_id}/complete",
            post(complete_node_handler),
        )
        .route(
            "/api/icm/workspaces/{workspace}/runs/{run_id}/nodes/{node_id}/approve",
            post(approve_node_handler),
        )
        .route(
            "/api/icm/workspaces/{workspace}/runs/{run_id}/nodes/{node_id}/retry",
            post(retry_node_handler),
        )
        .route(
            "/api/icm/workspaces/{workspace}/runs/{run_id}/nodes/{node_id}/reopen",
            post(reopen_node_handler),
        )
        .route(
            "/api/icm/workspaces/{workspace}/runs/{run_id}/nodes/{node_id}/revision",
            post(revision_handler),
        )
        .route(
            "/api/icm/workspaces/{workspace}/runs/{run_id}/nodes/{node_id}/internal-tasks/{task_id}",
            patch(update_internal_task_handler),
        )
        .route(
            "/api/icm/workspaces/{workspace}/runs/{run_id}/reconciliations/{item_id}/resolve",
            post(resolve_reconciliation_handler),
        )
}

pub(crate) fn generate_slug(prefix: &str) -> String {
    let ts = Utc::now().timestamp_millis().max(0);
    let seq = ID_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}-{ts}-{seq}")
}

pub(crate) fn run_lock_key(workspace: &str, work_item_id: &str, run_id: &str) -> String {
    format!("{workspace}:{work_item_id}:{run_id}")
}

pub(crate) fn node_lock_key(
    workspace: &str,
    work_item_id: &str,
    run_id: &str,
    node_id: &str,
) -> String {
    format!("{workspace}:{work_item_id}:{run_id}:{node_id}")
}

pub(crate) fn resolve_work_item_id(
    store: &IcmStore,
    run_id: &str,
    hint: Option<&str>,
) -> Result<String, ApiError> {
    if let Some(wi_id) = hint {
        validate_slug(wi_id).map_err(icm_err_to_api)?;
        let _ = store.load_run(wi_id, run_id).map_err(icm_err_to_api)?;
        return Ok(wi_id.to_owned());
    }

    validate_slug(run_id).map_err(icm_err_to_api)?;
    for item in store.list_work_items().map_err(icm_err_to_api)? {
        match store.load_run(&item.id, run_id) {
            Ok(_) => return Ok(item.id),
            Err(IcmError::NotFound(_)) => continue,
            Err(err) => return Err(icm_err_to_api(err)),
        }
    }

    Err(ApiError::not_found(format!(
        "ICM run '{run_id}' not found in workspace"
    )))
}

fn resolve_workflow_for_create(
    store: &IcmStore,
    workflow_id: &str,
    scope: Option<PolicyScope>,
    version: Option<u32>,
) -> Result<WorkflowDef, ApiError> {
    validate_slug(workflow_id).map_err(icm_err_to_api)?;
    let chosen_scope = match scope {
        Some(s) => s,
        None => {
            if store
                .latest_workflow_version(PolicyScope::Workspace, workflow_id)
                .map_err(icm_err_to_api)?
                .is_some()
            {
                PolicyScope::Workspace
            } else {
                PolicyScope::Global
            }
        }
    };
    let chosen_version = match version {
        Some(v) => v,
        None => store
            .latest_workflow_version(chosen_scope, workflow_id)
            .map_err(icm_err_to_api)?
            .ok_or_else(|| {
                ApiError::not_found(format!(
                    "No published version found for workflow '{chosen_scope}:{workflow_id}'"
                ))
            })?,
    };
    store
        .load_workflow_version(chosen_scope, workflow_id, chosen_version)
        .map_err(icm_err_to_api)
}

pub(crate) fn load_pinned_policies_for_node(
    store: &IcmStore,
    run: &WorkflowRun,
    node: &NodeDef,
) -> Result<Vec<ContextPolicyDef>, IcmError> {
    let mut policies = Vec::with_capacity(node.context.policy_refs.len());
    for pref in &node.context.policy_refs {
        let pinned = if let Some(explicit_ver) = pref.version {
            let key = PinnedPolicyRef {
                scope: pref.scope,
                id: pref.id.clone(),
                version: explicit_ver,
            }
            .key();
            run.pinned_policies.get(&key).cloned().ok_or_else(|| {
                IcmError::NotFound(format!(
                    "pinned policy '{key}' missing from run '{}'",
                    run.id
                ))
            })?
        } else {
            run.pinned_policies
                .values()
                .filter(|p| p.scope == pref.scope && p.id == pref.id)
                .max_by_key(|p| p.version)
                .cloned()
                .ok_or_else(|| {
                    IcmError::NotFound(format!(
                        "no pinned policy found for '{}:{}' in run '{}'",
                        pref.scope, pref.id, run.id
                    ))
                })?
        };
        policies.push(store.load_policy_version(pinned.scope, &pinned.id, pinned.version)?);
    }
    Ok(policies)
}

pub(crate) fn verify_latest_attempt(
    run: &WorkflowRun,
    node_id: &str,
    expected_attempt: u32,
) -> Result<usize, ApiError> {
    let (idx, current) = run
        .executions
        .iter()
        .enumerate()
        .filter(|(_, e)| e.node_id == node_id)
        .max_by_key(|(_, e)| e.attempt)
        .map(|(i, e)| (i, e.attempt))
        .ok_or_else(|| {
            icm_err_to_api(IcmError::NotFound(format!(
                "execution not found for node '{node_id}'"
            )))
        })?;
    if current != expected_attempt {
        return Err(icm_err_to_api(IcmError::StaleAttempt {
            node_id: node_id.to_owned(),
            expected: expected_attempt,
            current,
        }));
    }
    Ok(idx)
}

pub(crate) fn compute_artifact_digests(
    store: &IcmStore,
    work_item_id: &str,
    run_id: &str,
    node_id: &str,
    attempt: u32,
) -> Result<BTreeMap<String, String>, IcmError> {
    let paths = store.list_artifacts(work_item_id, run_id, node_id, attempt)?;
    let mut digests = BTreeMap::new();
    for rel_path in paths {
        let bytes = store.read_artifact(work_item_id, run_id, node_id, attempt, &rel_path)?;
        digests.insert(rel_path, sha256_digest(&bytes));
    }
    Ok(digests)
}

fn collect_completed_artifact_keys(
    run: &WorkflowRun,
    current_override: Option<(&str, &BTreeMap<String, String>)>,
) -> BTreeSet<String> {
    let mut set = BTreeSet::new();
    let node_ids: BTreeSet<&str> = run.executions.iter().map(|e| e.node_id.as_str()).collect();
    for nid in node_ids {
        if let Some(latest) = run.latest_execution(nid) {
            if latest.status == NodeExecStatus::Completed
                && latest.governance_state != GovernanceState::Rejected
            {
                if let Some(ref res) = latest.result {
                    for path in res.artifact_digests.keys() {
                        set.insert(format!("{nid}/{path}"));
                    }
                }
            }
        }
    }
    if let Some((cur_node, digests)) = current_override {
        for path in digests.keys() {
            set.insert(format!("{cur_node}/{path}"));
        }
    }
    set
}

pub(crate) fn build_run_detail(
    store: &IcmStore,
    run: &WorkflowRun,
    work_item: &IcmWorkItem,
    workflow: &WorkflowDef,
) -> Result<RunDetailDto, ApiError> {
    let execution_state = store
        .load_execution_state(&run.work_item_id, &run.id)
        .map_err(icm_err_to_api)?;
    let mut context_drift = BTreeMap::new();
    for node in &workflow.nodes {
        let Some(latest) = run.latest_execution(&node.id) else {
            continue;
        };
        if let Ok(snap) =
            store.load_context_snapshot(&run.work_item_id, &run.id, &node.id, latest.attempt)
        {
            let drifted = detect_context_drift(&snap);
            if !drifted.is_empty() {
                context_drift.insert(node.id.clone(), drifted);
            }
        }
    }
    Ok(RunDetailDto {
        run: run.clone(),
        work_item: work_item.clone(),
        workflow: workflow.clone(),
        context_drift,
        execution_state,
    })
}

fn build_run_detail_from_store(
    store: &IcmStore,
    work_item_id: &str,
    run: &WorkflowRun,
) -> Result<RunDetailDto, ApiError> {
    let work_item = store.load_work_item(work_item_id).map_err(icm_err_to_api)?;
    let wf = store
        .load_workflow_version(run.workflow_scope, &run.workflow_id, run.workflow_version)
        .map_err(icm_err_to_api)?;
    build_run_detail(store, run, &work_item, &wf)
}

pub(crate) fn resolve_preview_snapshot_for_context(
    store: &IcmStore,
    ws: &WorkspaceConfig,
    run: &WorkflowRun,
    node: &NodeDef,
    attempt: u32,
) -> Result<ContextSnapshot, ApiError> {
    let policies = load_pinned_policies_for_node(store, run, node).map_err(icm_err_to_api)?;
    let work_item_dir = store
        .work_item_dir(&run.work_item_id)
        .map_err(icm_err_to_api)?;
    let run_dir = store
        .run_dir(&run.work_item_id, &run.id)
        .map_err(icm_err_to_api)?;
    let repo_roots = repo_roots_for(ws);
    resolve_context_snapshot(ResolveContextInput {
        node,
        attempt,
        epoch: run.epoch,
        run,
        policies: &policies,
        artifacts_dir: &ws.artifacts_dir,
        work_item_dir: &work_item_dir,
        run_dir: &run_dir,
        repo_roots: &repo_roots,
        session_isolation: EnforcementLevel::Enforced,
        now: Utc::now(),
    })
    .map_err(icm_err_to_api)
}

fn build_node_context_response(
    store: &IcmStore,
    ws: &WorkspaceConfig,
    run: &WorkflowRun,
    wf: &WorkflowDef,
    node_id: &str,
    attempt_opt: Option<u32>,
) -> Result<NodeContextResponse, ApiError> {
    let node = wf.node(node_id).ok_or_else(|| {
        ApiError::not_found(format!(
            "Node '{node_id}' not found in workflow '{}'",
            wf.id
        ))
    })?;
    let exec = match attempt_opt {
        Some(att) => run
            .executions
            .iter()
            .find(|e| e.node_id == node_id && e.attempt == att)
            .ok_or_else(|| {
                ApiError::not_found(format!(
                    "Execution not found for node '{node_id}' attempt {att}"
                ))
            })?,
        None => run.latest_execution(node_id).ok_or_else(|| {
            ApiError::not_found(format!("Execution not found for node '{node_id}'"))
        })?,
    };

    let (snapshot, input_statuses) =
        match store.load_context_snapshot(&run.work_item_id, &run.id, node_id, exec.attempt) {
            Ok(snap) => {
                let inputs = snap.inputs.clone();
                (snap, inputs)
            }
            Err(IcmError::NotFound(_)) => {
                let run_dir = store
                    .run_dir(&run.work_item_id, &run.id)
                    .map_err(icm_err_to_api)?;
                let snap = resolve_preview_snapshot_for_context(store, ws, run, node, exec.attempt)
                    .unwrap_or_else(|_| ContextSnapshot {
                        node_id: node.id.clone(),
                        attempt: exec.attempt,
                        epoch: exec.epoch,
                        fresh_session: node.context.fresh_session,
                        session_isolation: EnforcementLevel::Enforced,
                        drift_policy: node.context.drift_policy,
                        artifact_write_enforcement: EnforcementLevel::Enforced,
                        reference_allowlist_enforcement: EnforcementLevel::Enforced,
                        fs_isolation_enforcement: EnforcementLevel::Advisory,
                        policy_keys: Vec::new(),
                        mounted_files: Vec::new(),
                        reference_files: Vec::new(),
                        excluded_paths: Vec::new(),
                        hard_excluded_paths: Vec::new(),
                        targets: Vec::new(),
                        instruction_constraints: node.instruction_constraints.clone(),
                        inputs: Vec::new(),
                        resolved_at: Utc::now(),
                    });
                let live_inputs = resolve_inputs(
                    node,
                    run,
                    &run_dir,
                    &snap.excluded_paths,
                    &snap.hard_excluded_paths,
                )
                .unwrap_or_else(|_| snap.inputs.clone());
                (snap, live_inputs)
            }
            Err(err) => return Err(icm_err_to_api(err)),
        };

    let context_drift = detect_context_drift(&snapshot);
    let decisions = store
        .read_decisions(&run.work_item_id, &run.id, node_id, exec.attempt)
        .map_err(icm_err_to_api)?;
    let artifacts = store
        .list_artifacts(&run.work_item_id, &run.id, node_id, exec.attempt)
        .map_err(icm_err_to_api)?;
    let all_tasks = store
        .list_managed_tasks(&run.work_item_id, &run.id)
        .map_err(icm_err_to_api)?;
    let task_group = node
        .task_policy
        .managed_tasks
        .as_ref()
        .and_then(|p| p.task_group.as_deref());
    let managed_tasks: Vec<ManagedTask> = all_tasks
        .into_iter()
        .filter(|t| {
            t.meta.origin_node_id == node_id
                || t.meta.executor_node_id.as_deref() == Some(node_id)
                || (task_group.is_some() && t.meta.task_group.as_deref() == task_group)
        })
        .collect();

    let awaiting_approval = exec.status == NodeExecStatus::AwaitingApproval;
    let current_digest = if awaiting_approval {
        let digests =
            compute_artifact_digests(store, &run.work_item_id, &run.id, node_id, exec.attempt)
                .map_err(icm_err_to_api)?;
        Some(match &exec.result {
            Some(submitted) => {
                compute_candidate_digest(&submitted.outcome, &submitted.data, &digests)
            }
            None => compute_candidate_digest("", &BTreeMap::new(), &digests),
        })
    } else {
        None
    };
    let candidate_digest = exec
        .result
        .as_ref()
        .map(|submitted| submitted.candidate_digest.clone())
        .or_else(|| current_digest.clone());
    let submission_changed = awaiting_approval && current_digest != candidate_digest;

    let session_boundary = match snapshot.session_isolation {
        EnforcementLevel::Enforced => "enforced_fresh_session",
        EnforcementLevel::Advisory => "advisory_external_session",
    };
    let enforcement = enforcement_summary(snapshot.session_isolation);

    Ok(NodeContextResponse {
        node_id: node.id.clone(),
        attempt: exec.attempt,
        epoch: exec.epoch,
        status: exec.status,
        governance_state: exec.governance_state,
        cancel_reason: exec.cancel_reason,
        blocked_reason: exec.blocked_reason.clone(),
        instructions: node.instructions.clone(),
        instruction_constraints: snapshot.instruction_constraints.clone(),
        context_snapshot: snapshot,
        input_statuses,
        context_drift,
        candidate_digest,
        submission_changed,
        decisions,
        internal_tasks: exec.internal_tasks.clone(),
        managed_tasks,
        artifacts,
        result: exec.result.clone(),
        approvals: exec.approvals.clone(),
        enforcement,
        session_boundary,
    })
}

fn artifact_content_type(path: &str) -> &'static str {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".md") || lower.ends_with(".markdown") {
        "text/markdown; charset=utf-8"
    } else if lower.ends_with(".json") {
        "application/json"
    } else if lower.ends_with(".yaml") || lower.ends_with(".yml") {
        "application/yaml; charset=utf-8"
    } else if lower.ends_with(".txt") || lower.ends_with(".log") {
        "text/plain; charset=utf-8"
    } else {
        "application/octet-stream"
    }
}

fn extract_expected_attempt(
    query: &ArtifactWriteQuery,
    headers: &HeaderMap,
) -> Result<u32, ApiError> {
    if let Some(att) = query.expected_attempt {
        return Ok(att);
    }
    if let Some(raw) = headers.get(EXPECTED_ATTEMPT_HEADER) {
        let s = raw.to_str().map_err(|_| {
            ApiError::bad_request(format!("Invalid UTF-8 in {EXPECTED_ATTEMPT_HEADER} header"))
        })?;
        return s.trim().parse::<u32>().map_err(|_| {
            ApiError::bad_request(format!(
                "Invalid integer in {EXPECTED_ATTEMPT_HEADER} header: '{s}'"
            ))
        });
    }
    Err(ApiError::bad_request(format!(
        "expected_attempt is required via query param or '{EXPECTED_ATTEMPT_HEADER}' header"
    )))
}

fn quarantine_worktree(
    run_dir: &Path,
    wt_path: &Path,
    epoch: u32,
    task_id: &str,
) -> Option<PathBuf> {
    if !wt_path.exists() {
        return None;
    }
    let dir_label = format!("epoch-{epoch}-{task_id}");
    let primary_root = run_dir.join(QUARANTINE_DIR_NAME);
    if fs::create_dir_all(&primary_root).is_ok() {
        let dest = unique_quarantine_dest(&primary_root, &dir_label);
        if fs::rename(wt_path, &dest).is_ok() {
            return Some(dest);
        }
    }
    // Fallback to sibling `.icm-quarantine/` on the same filesystem if cross-device rename fails.
    let parent = wt_path.parent()?;
    let fallback_root = parent.join(QUARANTINE_DIR_NAME);
    if fs::create_dir_all(&fallback_root).is_ok() {
        let dest = unique_quarantine_dest(&fallback_root, &dir_label);
        if fs::rename(wt_path, &dest).is_ok() {
            return Some(dest);
        }
    }
    None
}

fn unique_quarantine_dest(root: &Path, label: &str) -> PathBuf {
    let base = root.join(label);
    if !base.exists() {
        return base;
    }
    let seq = ID_SEQ.fetch_add(1, Ordering::Relaxed);
    root.join(format!("{label}-{seq}"))
}

#[allow(clippy::too_many_arguments)]
async fn cleanup_superseded_execution(
    state: &AppState,
    workspace: &str,
    store: &IcmStore,
    work_item_id: &str,
    run_id: &str,
    wf: &WorkflowDef,
    target_node_id: &str,
    new_epoch: u32,
    tasks: &[ManagedTask],
    exec_state: &mut RunExecutionState,
    now: DateTime<Utc>,
) -> Result<(), ApiError> {
    let mut affected = forward_descendants(wf, target_node_id);
    affected.insert(target_node_id.to_owned());

    // 1. Cancel active runner handles for the run and every superseded node.
    state
        .icm
        .cancel_runner(&run_lock_key(workspace, work_item_id, run_id))
        .await;
    state
        .icm
        .cancel_runner(&format!("{workspace}:{run_id}"))
        .await;
    for nid in &affected {
        let nkey = node_lock_key(workspace, work_item_id, run_id, nid);
        state.icm.cancel_runner(&nkey).await;
        state.chat_hub.kill_prefix(&format!("{nkey}:"));
    }

    // 2. Quarantine any existing task worktrees owned by superseded nodes.
    let mut affected_task_ids: BTreeSet<String> = tasks
        .iter()
        .filter(|t| {
            affected.contains(&t.meta.origin_node_id)
                || t.meta
                    .executor_node_id
                    .as_deref()
                    .is_some_and(|e| affected.contains(e))
        })
        .map(|t| t.meta.id.clone())
        .collect();
    for (tid, rec) in &exec_state.tasks {
        if rec
            .executor_node_id
            .as_deref()
            .is_some_and(|e| affected.contains(e))
        {
            affected_task_ids.insert(tid.clone());
        }
    }

    let run_dir = store
        .run_dir(work_item_id, run_id)
        .map_err(icm_err_to_api)?;
    let mut exec_changed = false;
    for tid in affected_task_ids {
        if let Some(rec) = exec_state.tasks.get_mut(&tid) {
            if let Some(wt_str) = rec.worktree_path.clone() {
                let wt_path = PathBuf::from(&wt_str);
                if let Some(dest) = quarantine_worktree(&run_dir, &wt_path, new_epoch, &tid) {
                    if let Err(err) = release_moved_worktree(&dest) {
                        eprintln!("icm: could not free the branch of task '{tid}': {err}");
                    }
                    rec.worktree_path = Some(dest.to_string_lossy().into_owned());
                    rec.updated_at = Some(now);
                    exec_changed = true;
                }
            }
            if rec.status == TaskExecStatus::Running {
                rec.status = TaskExecStatus::Interrupted;
                rec.updated_at = Some(now);
                exec_changed = true;
            }
        }
    }
    if exec_state.active
        && !exec_state
            .tasks
            .values()
            .any(|r| r.status == TaskExecStatus::Running)
    {
        exec_state.active = false;
        exec_changed = true;
    }

    if exec_changed {
        store
            .save_execution_state(work_item_id, run_id, exec_state)
            .map_err(icm_err_to_api)?;
    }

    Ok(())
}

// ============================================================================
// Route handlers
// ============================================================================

async fn list_work_items(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
) -> Result<Json<Vec<IcmWorkItem>>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    Ok(Json(store.list_work_items().map_err(icm_err_to_api)?))
}

/// Rejects an ID that is malformed or already in use. An item that exists but cannot be read
/// is an error too, never a free ID.
pub(crate) fn ensure_work_item_id_is_free(store: &IcmStore, id: &str) -> Result<(), ApiError> {
    match store.load_work_item(id) {
        Err(IcmError::NotFound(_)) => Ok(()),
        Err(err) => Err(icm_err_to_api(err)),
        Ok(_) => Err(ApiError::conflict(format!(
            "ICM work item '{id}' already exists"
        ))),
    }
}

/// Saves a freshly started run and makes it `item`'s active run, returning the updated item.
///
/// The item is written last, so it never points at a run that is not on disk.
pub(crate) fn save_new_run(
    store: &IcmStore,
    item: IcmWorkItem,
    run: &WorkflowRun,
) -> Result<IcmWorkItem, ApiError> {
    let _file_lock = store
        .acquire_run_lock(&item.id, &run.id, RUN_LOCK_TIMEOUT_MS)
        .map_err(icm_err_to_api)?;
    store.save_run(run).map_err(icm_err_to_api)?;
    store
        .save_execution_state(&item.id, &run.id, &RunExecutionState::default())
        .map_err(icm_err_to_api)?;
    let item = IcmWorkItem {
        active_run_id: Some(run.id.clone()),
        updated_at: run.created_at,
        ..item
    };
    store.save_work_item(&item).map_err(icm_err_to_api)?;
    Ok(item)
}

async fn create_work_item(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
    Json(body): Json<CreateWorkItemRequest>,
) -> Result<(StatusCode, Json<IcmWorkItem>), ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let title = body.title.trim();
    if title.is_empty() {
        return Err(ApiError::bad_request("Work item title must not be empty"));
    }
    let id = match body.id {
        Some(raw) => {
            ensure_work_item_id_is_free(&store, &raw)?;
            raw
        }
        None => generate_slug("wi"),
    };
    let now = Utc::now();
    let item = IcmWorkItem {
        id,
        title: title.to_owned(),
        objective: body.objective,
        work_type: body.work_type,
        tags: body.tags,
        metadata: body.metadata,
        active_run_id: None,
        created_at: now,
        updated_at: now,
    };
    store.create_work_item(&item).map_err(icm_err_to_api)?;
    Ok((StatusCode::CREATED, Json(item)))
}

async fn create_run(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, work_item_id)): AxumPath<(String, String)>,
    Json(body): Json<CreateRunRequest>,
) -> Result<(StatusCode, Json<RunDetailDto>), ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item = store
        .load_work_item(&work_item_id)
        .map_err(icm_err_to_api)?;

    let run_id = match body.id {
        Some(raw) => {
            validate_slug(&raw).map_err(icm_err_to_api)?;
            raw
        }
        None => generate_slug("run"),
    };

    let lkey = run_lock_key(&workspace, &work_item_id, &run_id);
    let lock = state.icm.run_lock(&lkey).await;
    let _inproc = lock.lock().await;

    if store.load_run(&work_item_id, &run_id).is_ok() {
        return Err(ApiError::conflict(format!(
            "ICM run '{run_id}' already exists under work item '{work_item_id}'"
        )));
    }

    let wf = resolve_workflow_for_create(
        &store,
        &body.workflow_id,
        body.workflow_scope,
        body.workflow_version,
    )?;
    let pinned_policies = store.resolve_pinned_policies(&wf).map_err(icm_err_to_api)?;

    let run =
        start_run(run_id, &work_item, &wf, pinned_policies, Utc::now()).map_err(icm_err_to_api)?;
    let work_item = save_new_run(&store, work_item, &run)?;

    let detail = build_run_detail(&store, &run, &work_item, &wf)?;
    Ok((StatusCode::CREATED, Json(detail)))
}

async fn get_run(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id)): AxumPath<(String, String)>,
    Query(query): Query<RunLookupQuery>,
) -> Result<Json<RunDetailDto>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, query.work_item_id.as_deref())?;
    let run = store
        .load_run(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;
    Ok(Json(build_run_detail_from_store(
        &store,
        &work_item_id,
        &run,
    )?))
}

async fn get_node_context(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id, node_id)): AxumPath<(String, String, String)>,
    Query(query): Query<RunLookupQuery>,
) -> Result<Json<NodeContextResponse>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, query.work_item_id.as_deref())?;
    let run = store
        .load_run(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;
    let wf = store
        .load_workflow_version(run.workflow_scope, &run.workflow_id, run.workflow_version)
        .map_err(icm_err_to_api)?;
    Ok(Json(build_node_context_response(
        &store,
        &ws,
        &run,
        &wf,
        &node_id,
        query.attempt,
    )?))
}

async fn get_reference_file(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id, node_id, req_path)): AxumPath<(String, String, String, String)>,
    Query(query): Query<RunLookupQuery>,
) -> Result<Json<ReferenceFileResponse>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, query.work_item_id.as_deref())?;
    let run = store
        .load_run(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;
    let attempt = match query.attempt {
        Some(att) => att,
        None => {
            run.latest_execution(&node_id)
                .ok_or_else(|| {
                    ApiError::not_found(format!("Execution not found for node '{node_id}'"))
                })?
                .attempt
        }
    };

    let snapshot = store
        .load_context_snapshot(&work_item_id, &run_id, &node_id, attempt)
        .map_err(icm_err_to_api)?;

    let work_item_dir = store.work_item_dir(&work_item_id).map_err(icm_err_to_api)?;
    let run_dir = store
        .run_dir(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;
    let repo_roots = repo_roots_for(&ws);
    let mut authorized_roots = vec![ws.artifacts_dir.clone(), work_item_dir, run_dir];
    authorized_roots.extend(repo_roots.into_values());

    let (canonical, drifted) =
        resolve_reference_file(&snapshot, &req_path, &authorized_roots).map_err(icm_err_to_api)?;
    let bytes =
        fs::read(&canonical).map_err(|source| icm_err_to_api(IcmError::io(&canonical, source)))?;
    let content = String::from_utf8_lossy(&bytes).into_owned();

    Ok(Json(ReferenceFileResponse {
        node_id,
        attempt,
        path: req_path,
        resolved_path: canonical.to_string_lossy().into_owned(),
        drifted,
        drift_policy: snapshot.drift_policy,
        content,
    }))
}

async fn start_node_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id, node_id)): AxumPath<(String, String, String)>,
    Query(query): Query<RunLookupQuery>,
    Json(body): Json<AttemptRequest>,
) -> Result<Json<NodeContextResponse>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, query.work_item_id.as_deref())?;

    let lkey = run_lock_key(&workspace, &work_item_id, &run_id);
    let lock = state.icm.run_lock(&lkey).await;
    let _inproc = lock.lock().await;
    let _file_lock = store
        .acquire_run_lock(&work_item_id, &run_id, RUN_LOCK_TIMEOUT_MS)
        .map_err(icm_err_to_api)?;

    let mut run = store
        .load_run(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;
    let wf = store
        .load_workflow_version(run.workflow_scope, &run.workflow_id, run.workflow_version)
        .map_err(icm_err_to_api)?;
    let node = wf
        .node(&node_id)
        .ok_or_else(|| {
            ApiError::not_found(format!(
                "Node '{node_id}' not found in workflow '{}'",
                wf.id
            ))
        })?
        .clone();

    // Enforce expected_attempt and startable status before writing any snapshot or captured inputs.
    let idx = verify_latest_attempt(&run, &node_id, body.expected_attempt)?;
    let current_status = run.executions[idx].status;
    if !matches!(
        current_status,
        NodeExecStatus::Ready | NodeExecStatus::Blocked
    ) {
        return Err(icm_err_to_api(IcmError::InvalidTransition(format!(
            "cannot start node '{node_id}' from status {current_status:?}"
        ))));
    }

    let policies = load_pinned_policies_for_node(&store, &run, &node).map_err(icm_err_to_api)?;
    let work_item_dir = store.work_item_dir(&work_item_id).map_err(icm_err_to_api)?;
    let run_dir = store
        .run_dir(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;
    let repo_roots = repo_roots_for(&ws);
    let now = Utc::now();

    let snapshot = resolve_context_snapshot(ResolveContextInput {
        node: &node,
        attempt: body.expected_attempt,
        epoch: run.epoch,
        run: &run,
        policies: &policies,
        artifacts_dir: &ws.artifacts_dir,
        work_item_dir: &work_item_dir,
        run_dir: &run_dir,
        repo_roots: &repo_roots,
        session_isolation: EnforcementLevel::Enforced,
        now,
    })
    .map_err(icm_err_to_api)?;

    let start_res = start_node(
        &mut run,
        &wf,
        &node_id,
        body.expected_attempt,
        &snapshot.inputs,
        now,
    );
    match start_res {
        Ok(()) => {
            store
                .save_context_snapshot(
                    &work_item_id,
                    &run_id,
                    &node_id,
                    body.expected_attempt,
                    &snapshot,
                )
                .map_err(icm_err_to_api)?;
            store.save_run(&run).map_err(icm_err_to_api)?;
            Ok(Json(build_node_context_response(
                &store,
                &ws,
                &run,
                &wf,
                &node_id,
                Some(body.expected_attempt),
            )?))
        }
        Err(err @ IcmError::InputBlocked(_)) => {
            // Persist snapshot diagnostics, Blocked status, and blocked_reason before returning 409.
            store
                .save_context_snapshot(
                    &work_item_id,
                    &run_id,
                    &node_id,
                    body.expected_attempt,
                    &snapshot,
                )
                .map_err(icm_err_to_api)?;
            store.save_run(&run).map_err(icm_err_to_api)?;
            Err(icm_err_to_api(err))
        }
        Err(err) => Err(icm_err_to_api(err)),
    }
}

async fn get_artifact(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id, node_id, rel_path)): AxumPath<(String, String, String, String)>,
    Query(query): Query<RunLookupQuery>,
) -> Result<Response, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, query.work_item_id.as_deref())?;
    let run = store
        .load_run(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;
    let attempt = match query.attempt {
        Some(att) => att,
        None => {
            run.latest_execution(&node_id)
                .ok_or_else(|| {
                    ApiError::not_found(format!("Execution not found for node '{node_id}'"))
                })?
                .attempt
        }
    };

    let bytes = store
        .read_artifact(&work_item_id, &run_id, &node_id, attempt, &rel_path)
        .map_err(icm_err_to_api)?;
    let mut resp = (StatusCode::OK, bytes).into_response();
    let headers = resp.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static(artifact_content_type(&rel_path)),
    );
    headers.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        "content-security-policy",
        HeaderValue::from_static("default-src 'none'; sandbox"),
    );
    Ok(resp)
}

async fn put_artifact(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id, node_id, rel_path)): AxumPath<(String, String, String, String)>,
    Query(query): Query<ArtifactWriteQuery>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<ArtifactWriteResponse>, ApiError> {
    let expected_attempt = extract_expected_attempt(&query, &headers)?;
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, query.work_item_id.as_deref())?;

    let lkey = run_lock_key(&workspace, &work_item_id, &run_id);
    let lock = state.icm.run_lock(&lkey).await;
    let _inproc = lock.lock().await;
    let _file_lock = store
        .acquire_run_lock(&work_item_id, &run_id, RUN_LOCK_TIMEOUT_MS)
        .map_err(icm_err_to_api)?;

    let run = store
        .load_run(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;
    let wf = store
        .load_workflow_version(run.workflow_scope, &run.workflow_id, run.workflow_version)
        .map_err(icm_err_to_api)?;
    let node = wf.node(&node_id).ok_or_else(|| {
        ApiError::not_found(format!(
            "Node '{node_id}' not found in workflow '{}'",
            wf.id
        ))
    })?;
    let is_human_edit = query.actor_kind.as_deref() == Some("human");
    if is_human_edit && matches!(node.participant, ParticipantSpec::Agent { .. }) {
        return Err(icm_err_to_api(IcmError::InvalidTransition(format!(
            "cannot edit artifact '{rel_path}' directly on Agent-owned node '{node_id}'; artifacts are written by the agent"
        ))));
    }
    let idx = verify_latest_attempt(&run, &node_id, expected_attempt)?;
    let status = run.executions[idx].status;
    if status.is_terminal() || status == NodeExecStatus::AwaitingApproval {
        return Err(icm_err_to_api(IcmError::InvalidTransition(format!(
            "cannot write artifact '{rel_path}' on shielded node '{node_id}' ({status:?}); change node status first"
        ))));
    }

    store
        .write_artifact(
            &work_item_id,
            &run_id,
            &node_id,
            expected_attempt,
            &rel_path,
            &body,
        )
        .map_err(icm_err_to_api)?;

    Ok(Json(ArtifactWriteResponse {
        path: rel_path,
        attempt: expected_attempt,
        sha256: sha256_digest(&body),
        size_bytes: body.len() as u64,
    }))
}

async fn human_input_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id, node_id)): AxumPath<(String, String, String)>,
    Query(query): Query<RunLookupQuery>,
    Json(body): Json<HumanInputRequest>,
) -> Result<Json<NodeContextResponse>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, query.work_item_id.as_deref())?;

    if body.actor_id.trim().is_empty() {
        return Err(ApiError::bad_request("actor_id must not be empty"));
    }
    if body.content.trim().is_empty() {
        return Err(ApiError::bad_request("content must not be empty"));
    }

    let lkey = run_lock_key(&workspace, &work_item_id, &run_id);
    let lock = state.icm.run_lock(&lkey).await;
    let _inproc = lock.lock().await;
    let _file_lock = store
        .acquire_run_lock(&work_item_id, &run_id, RUN_LOCK_TIMEOUT_MS)
        .map_err(icm_err_to_api)?;

    let mut run = store
        .load_run(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;
    let wf = store
        .load_workflow_version(run.workflow_scope, &run.workflow_id, run.workflow_version)
        .map_err(icm_err_to_api)?;
    let idx = verify_latest_attempt(&run, &node_id, body.expected_attempt)?;
    let status = run.executions[idx].status;
    let now = Utc::now();

    match status {
        NodeExecStatus::WaitingHuman => {
            submit_human_input(&mut run, &node_id, body.expected_attempt, now)
                .map_err(icm_err_to_api)?;
            recompute_run_status(&mut run, &wf);
        }
        NodeExecStatus::Running => {
            run.updated_at = now;
        }
        other => {
            return Err(icm_err_to_api(IcmError::InvalidTransition(format!(
                "cannot submit human input for node '{node_id}' from status {other:?}"
            ))));
        }
    }

    let entry = format!(
        "## Human Input — {} ({})\n\n{}",
        body.actor_id.trim(),
        now.to_rfc3339(),
        body.content.trim()
    );
    store
        .append_decision(
            &work_item_id,
            &run_id,
            &node_id,
            body.expected_attempt,
            &entry,
        )
        .map_err(icm_err_to_api)?;
    store.save_run(&run).map_err(icm_err_to_api)?;

    Ok(Json(build_node_context_response(
        &store,
        &ws,
        &run,
        &wf,
        &node_id,
        Some(body.expected_attempt),
    )?))
}

async fn complete_node_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id, node_id)): AxumPath<(String, String, String)>,
    Query(query): Query<RunLookupQuery>,
    Json(body): Json<CompleteNodeRequest>,
) -> Result<Json<RunDetailDto>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, query.work_item_id.as_deref())?;

    let lkey = run_lock_key(&workspace, &work_item_id, &run_id);
    let lock = state.icm.run_lock(&lkey).await;
    let _inproc = lock.lock().await;
    let _file_lock = store
        .acquire_run_lock(&work_item_id, &run_id, RUN_LOCK_TIMEOUT_MS)
        .map_err(icm_err_to_api)?;

    let mut run = store
        .load_run(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;
    let wf = store
        .load_workflow_version(run.workflow_scope, &run.workflow_id, run.workflow_version)
        .map_err(icm_err_to_api)?;
    let work_item = store
        .load_work_item(&work_item_id)
        .map_err(icm_err_to_api)?;
    let tasks = store
        .list_managed_tasks(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;
    let exec_state = store
        .load_execution_state(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;

    let _ = verify_latest_attempt(&run, &node_id, body.expected_attempt)?;
    let artifact_digests = compute_artifact_digests(
        &store,
        &work_item_id,
        &run_id,
        &node_id,
        body.expected_attempt,
    )
    .map_err(icm_err_to_api)?;

    let now = Utc::now();
    let _newly_ready = complete_node_with_trunks(
        &mut run,
        &wf,
        &work_item,
        &tasks,
        Some(&exec_state.trunks),
        &node_id,
        body.expected_attempt,
        CompleteNodeInput {
            outcome: body.outcome,
            data: body.data,
            actor_id: body.actor_id,
            actor_role: body.actor_role,
            summary: body.summary,
        },
        &artifact_digests,
        now,
    )
    .map_err(icm_err_to_api)?;

    if let Some(result) = run
        .executions
        .iter()
        .find(|e| e.node_id == node_id && e.attempt == body.expected_attempt)
        .and_then(|e| e.result.as_ref())
    {
        store
            .save_node_result(
                &work_item_id,
                &run_id,
                &node_id,
                body.expected_attempt,
                result,
            )
            .map_err(icm_err_to_api)?;
    }
    store.save_run(&run).map_err(icm_err_to_api)?;

    Ok(Json(build_run_detail(&store, &run, &work_item, &wf)?))
}

/// Returns the trimmed actor and role, or an error if the decision names nobody or uses a role
/// the node does not accept. Identity itself stays advisory: nothing proves who is asking.
fn validate_approver(
    wf: &WorkflowDef,
    node_id: &str,
    body: &ApproveNodeRequest,
) -> Result<(String, String), ApiError> {
    let actor_id = body.actor_id.trim();
    if actor_id.is_empty() {
        return Err(ApiError::bad_request("`actor_id` must name the approver"));
    }
    let actor_role = body.actor_role.trim();
    let roles = wf
        .nodes
        .iter()
        .find(|node| node.id == node_id)
        .map(|node| node.governance.approver_roles.as_slice())
        .unwrap_or_default();
    if !roles.is_empty() && !roles.iter().any(|role| role == actor_role) {
        return Err(ApiError::forbidden(format!(
            "role '{actor_role}' cannot decide on node '{node_id}'; expected one of: {}",
            roles.join(", ")
        )));
    }
    Ok((actor_id.to_owned(), actor_role.to_owned()))
}

async fn approve_node_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id, node_id)): AxumPath<(String, String, String)>,
    Query(query): Query<RunLookupQuery>,
    Json(body): Json<ApproveNodeRequest>,
) -> Result<Json<RunDetailDto>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, query.work_item_id.as_deref())?;

    let lkey = run_lock_key(&workspace, &work_item_id, &run_id);
    let lock = state.icm.run_lock(&lkey).await;
    let _inproc = lock.lock().await;
    let _file_lock = store
        .acquire_run_lock(&work_item_id, &run_id, RUN_LOCK_TIMEOUT_MS)
        .map_err(icm_err_to_api)?;

    let mut run = store
        .load_run(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;
    let wf = store
        .load_workflow_version(run.workflow_scope, &run.workflow_id, run.workflow_version)
        .map_err(icm_err_to_api)?;
    let work_item = store
        .load_work_item(&work_item_id)
        .map_err(icm_err_to_api)?;
    let mut tasks = store
        .list_managed_tasks(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;
    let mut exec_state = store
        .load_execution_state(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;

    let idx = verify_latest_attempt(&run, &node_id, body.expected_attempt)?;
    let (actor_id, actor_role) = validate_approver(&wf, &node_id, &body)?;
    let current_artifact_digests = compute_artifact_digests(
        &store,
        &work_item_id,
        &run_id,
        &node_id,
        body.expected_attempt,
    )
    .map_err(icm_err_to_api)?;

    let now = Utc::now();
    let record = ApprovalRecord {
        attempt: body.expected_attempt,
        candidate_digest: body.expected_candidate_digest.clone(),
        authority_enforcement: AuthorityEnforcement::AdvisoryLocal,
        actor_id: actor_id.clone(),
        actor_role,
        decision: body.decision.clone(),
        comment: body.comment,
        decided_at: now,
    };

    match body.decision {
        ApprovalDecision::Approved | ApprovalDecision::Rejected => {
            let known_artifacts =
                collect_completed_artifact_keys(&run, Some((&node_id, &current_artifact_digests)));
            let artifact_exists = |key: &str| known_artifacts.contains(key);
            let _newly_ready = approve_node_with_trunks(
                &mut run,
                &wf,
                &work_item,
                &tasks,
                Some(&exec_state.trunks),
                &node_id,
                body.expected_attempt,
                &body.expected_candidate_digest,
                &current_artifact_digests,
                record,
                &artifact_exists,
                now,
            )
            .map_err(icm_err_to_api)?;
            store.save_run(&run).map_err(icm_err_to_api)?;
        }
        ApprovalDecision::RevisionRequested {
            target_node_id,
            reason,
        } => {
            let exec = &run.executions[idx];
            if exec.status != NodeExecStatus::AwaitingApproval {
                return Err(icm_err_to_api(IcmError::InvalidTransition(format!(
                    "cannot approve node '{node_id}' from status {:?}",
                    exec.status
                ))));
            }
            if let Some(submitted) = &exec.result {
                if submitted.candidate_digest != body.expected_candidate_digest {
                    return Err(icm_err_to_api(IcmError::ContractViolation(format!(
                        "stored candidate_digest '{}' does not match expected '{}'",
                        submitted.candidate_digest, body.expected_candidate_digest
                    ))));
                }
            }

            let original_tasks = tasks.clone();
            if let Some(exec_mut) = run.executions.get_mut(idx) {
                exec_mut.approvals.push(record);
                exec_mut.governance_state = GovernanceState::RevisionRequested;
            }
            let _new_attempt = request_revision(
                &mut run,
                &wf,
                &mut tasks,
                &exec_state,
                &node_id,
                body.expected_attempt,
                &target_node_id,
                reason,
                actor_id,
                now,
            )
            .map_err(icm_err_to_api)?;

            for (task, orig) in tasks.iter().zip(original_tasks.iter()) {
                if task != orig {
                    store
                        .save_managed_task(&work_item_id, &run_id, task)
                        .map_err(icm_err_to_api)?;
                }
            }
            cleanup_superseded_execution(
                &state,
                &workspace,
                &store,
                &work_item_id,
                &run_id,
                &wf,
                &target_node_id,
                run.epoch,
                &tasks,
                &mut exec_state,
                now,
            )
            .await?;
            store.save_run(&run).map_err(icm_err_to_api)?;
        }
    }

    Ok(Json(build_run_detail(&store, &run, &work_item, &wf)?))
}

async fn retry_node_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id, node_id)): AxumPath<(String, String, String)>,
    Query(query): Query<RunLookupQuery>,
    Json(body): Json<AttemptRequest>,
) -> Result<Json<RunDetailDto>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, query.work_item_id.as_deref())?;

    let lkey = run_lock_key(&workspace, &work_item_id, &run_id);
    let lock = state.icm.run_lock(&lkey).await;
    let _inproc = lock.lock().await;
    let _file_lock = store
        .acquire_run_lock(&work_item_id, &run_id, RUN_LOCK_TIMEOUT_MS)
        .map_err(icm_err_to_api)?;

    let mut run = store
        .load_run(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;
    let wf = store
        .load_workflow_version(run.workflow_scope, &run.workflow_id, run.workflow_version)
        .map_err(icm_err_to_api)?;
    let _new_attempt = retry_node(&mut run, &wf, &node_id, body.expected_attempt, Utc::now())
        .map_err(icm_err_to_api)?;
    store.save_run(&run).map_err(icm_err_to_api)?;

    Ok(Json(build_run_detail_from_store(
        &store,
        &work_item_id,
        &run,
    )?))
}

async fn reopen_node_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id, node_id)): AxumPath<(String, String, String)>,
    Query(query): Query<RunLookupQuery>,
    Json(body): Json<AttemptRequest>,
) -> Result<Json<RunDetailDto>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, query.work_item_id.as_deref())?;

    let lkey = run_lock_key(&workspace, &work_item_id, &run_id);
    let lock = state.icm.run_lock(&lkey).await;
    let _inproc = lock.lock().await;
    let _file_lock = store
        .acquire_run_lock(&work_item_id, &run_id, RUN_LOCK_TIMEOUT_MS)
        .map_err(icm_err_to_api)?;

    let mut run = store
        .load_run(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;
    let wf = store
        .load_workflow_version(run.workflow_scope, &run.workflow_id, run.workflow_version)
        .map_err(icm_err_to_api)?;
    let _new_attempt =
        reopen_completed_node(&mut run, &wf, &node_id, body.expected_attempt, Utc::now())
            .map_err(icm_err_to_api)?;
    store.save_run(&run).map_err(icm_err_to_api)?;

    Ok(Json(build_run_detail_from_store(
        &store,
        &work_item_id,
        &run,
    )?))
}

async fn revision_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id, node_id)): AxumPath<(String, String, String)>,
    Query(query): Query<RunLookupQuery>,
    Json(body): Json<RevisionRequest>,
) -> Result<Json<RunDetailDto>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, query.work_item_id.as_deref())?;

    let lkey = run_lock_key(&workspace, &work_item_id, &run_id);
    let lock = state.icm.run_lock(&lkey).await;
    let _inproc = lock.lock().await;
    let _file_lock = store
        .acquire_run_lock(&work_item_id, &run_id, RUN_LOCK_TIMEOUT_MS)
        .map_err(icm_err_to_api)?;

    let mut run = store
        .load_run(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;
    let wf = store
        .load_workflow_version(run.workflow_scope, &run.workflow_id, run.workflow_version)
        .map_err(icm_err_to_api)?;
    let mut tasks = store
        .list_managed_tasks(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;
    let original_tasks = tasks.clone();
    let mut exec_state = store
        .load_execution_state(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;

    let now = Utc::now();
    let _new_attempt = request_revision(
        &mut run,
        &wf,
        &mut tasks,
        &exec_state,
        &node_id,
        body.expected_attempt,
        &body.target_node_id,
        body.reason,
        body.actor_id,
        now,
    )
    .map_err(icm_err_to_api)?;

    for (task, orig) in tasks.iter().zip(original_tasks.iter()) {
        if task != orig {
            store
                .save_managed_task(&work_item_id, &run_id, task)
                .map_err(icm_err_to_api)?;
        }
    }

    cleanup_superseded_execution(
        &state,
        &workspace,
        &store,
        &work_item_id,
        &run_id,
        &wf,
        &body.target_node_id,
        run.epoch,
        &tasks,
        &mut exec_state,
        now,
    )
    .await?;

    store.save_run(&run).map_err(icm_err_to_api)?;

    Ok(Json(build_run_detail_from_store(
        &store,
        &work_item_id,
        &run,
    )?))
}

async fn update_internal_task_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id, node_id, task_id)): AxumPath<(String, String, String, String)>,
    Query(query): Query<RunLookupQuery>,
    Json(body): Json<UpdateInternalTaskRequest>,
) -> Result<Json<NodeContextResponse>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, query.work_item_id.as_deref())?;

    let lkey = run_lock_key(&workspace, &work_item_id, &run_id);
    let lock = state.icm.run_lock(&lkey).await;
    let _inproc = lock.lock().await;
    let _file_lock = store
        .acquire_run_lock(&work_item_id, &run_id, RUN_LOCK_TIMEOUT_MS)
        .map_err(icm_err_to_api)?;

    let mut run = store
        .load_run(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;
    let wf = store
        .load_workflow_version(run.workflow_scope, &run.workflow_id, run.workflow_version)
        .map_err(icm_err_to_api)?;
    let now = Utc::now();

    update_internal_task(
        &mut run,
        &node_id,
        body.expected_attempt,
        &task_id,
        body.status,
        now,
    )
    .map_err(icm_err_to_api)?;

    if body.status == InternalTaskStatus::Skipped {
        if let Some(exec) = run
            .executions
            .iter_mut()
            .find(|e| e.node_id == node_id && e.attempt == body.expected_attempt)
        {
            if let Some(task) = exec.internal_tasks.iter_mut().find(|t| t.id == task_id) {
                task.waiver_reason = body.waiver_reason;
                task.waived_by = body.waived_by;
            }
        }
    }

    store.save_run(&run).map_err(icm_err_to_api)?;

    Ok(Json(build_node_context_response(
        &store,
        &ws,
        &run,
        &wf,
        &node_id,
        Some(body.expected_attempt),
    )?))
}

async fn resolve_reconciliation_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id, item_id)): AxumPath<(String, String, String)>,
    Query(query): Query<RunLookupQuery>,
    Json(body): Json<ResolveReconciliationRequest>,
) -> Result<Json<RunDetailDto>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, query.work_item_id.as_deref())?;

    if body.actor_id.trim().is_empty() {
        return Err(ApiError::bad_request("actor_id must not be empty"));
    }

    let lkey = run_lock_key(&workspace, &work_item_id, &run_id);
    let lock = state.icm.run_lock(&lkey).await;
    let _inproc = lock.lock().await;
    let _file_lock = store
        .acquire_run_lock(&work_item_id, &run_id, RUN_LOCK_TIMEOUT_MS)
        .map_err(icm_err_to_api)?;

    let mut run = store
        .load_run(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;
    let wf = store
        .load_workflow_version(run.workflow_scope, &run.workflow_id, run.workflow_version)
        .map_err(icm_err_to_api)?;

    resolve_reconciliation(&mut run, &item_id, &body.actor_id, body.note, Utc::now())
        .map_err(icm_err_to_api)?;
    recompute_run_status(&mut run, &wf);
    store.save_run(&run).map_err(icm_err_to_api)?;

    Ok(Json(build_run_detail_from_store(
        &store,
        &work_item_id,
        &run,
    )?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::{to_bytes, Body};
    use axum::http::{header, Request, StatusCode};
    use engineer_core::config::init_workspace;
    use engineer_icm::engine::runtime::request_human_input;
    use engineer_icm::model::{
        ArtifactContract, ContextSource, EdgeDef, EdgeKind, ExecutionProfile, GovernanceSpec,
        ManagedTaskMeta, ManagedTaskPriority, ManagedTaskStatus, NodeContextSpec, NodeKind,
        ParticipantSpec, PolicyRef, ResourceResolutionMode, TargetAccessMode, TargetAccessRule,
        TaskExecRecord, TaskPolicy, TrunkState,
    };
    use serde_json::{json, Value};
    use tempfile::TempDir;
    use tower::ServiceExt as _;

    struct TestEnv {
        tmp: TempDir,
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
        fs::create_dir_all(&repo).expect("create repo");
        fs::write(repo.join("README.md"), "# Demo Repo\n").expect("write readme");
        fs::write(repo.join(".env"), "SECRET=supersecret\n").expect("write env");

        let ws = init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg)
            .expect("init ws");
        fs::write(ws.artifacts_dir.join("guide.md"), "# Product Guide v1\n").expect("write guide");
        let state = crate::app_state(global_cfg);
        let router = crate::http::router::routes(Arc::clone(&state));
        TestEnv {
            tmp,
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

    async fn put_raw(
        router: &Router,
        uri: &str,
        content: &str,
        expected_attempt_header: Option<u32>,
    ) -> (StatusCode, Value) {
        let mut builder = Request::builder().method("PUT").uri(uri);
        if let Some(att) = expected_attempt_header {
            builder = builder.header(EXPECTED_ATTEMPT_HEADER, att.to_string());
        }
        let req = builder
            .body(Body::from(content.to_owned()))
            .expect("put request");
        let resp = router.clone().oneshot(req).await.expect("response");
        let status = resp.status();
        let bytes = to_bytes(resp.into_body(), usize::MAX).await.expect("bytes");
        let val = serde_json::from_slice(&bytes).expect("json response");
        (status, val)
    }

    async fn get_text(router: &Router, uri: &str) -> (StatusCode, String, HeaderMap) {
        let req = Request::builder()
            .method("GET")
            .uri(uri)
            .body(Body::empty())
            .expect("get request");
        let resp = router.clone().oneshot(req).await.expect("response");
        let status = resp.status();
        let headers = resp.headers().clone();
        let bytes = to_bytes(resp.into_body(), usize::MAX).await.expect("bytes");
        (
            status,
            String::from_utf8(bytes.to_vec()).expect("utf8"),
            headers,
        )
    }

    fn latest_status<'a>(run: &'a Value, node_id: &str) -> Option<&'a str> {
        run["executions"]
            .as_array()?
            .iter()
            .filter(|e| e["node_id"].as_str() == Some(node_id))
            .max_by_key(|e| e["attempt"].as_u64().unwrap_or(0))
            .and_then(|e| e["status"].as_str())
    }

    fn minimal_node(id: &str, kind: NodeKind) -> NodeDef {
        NodeDef {
            id: id.to_owned(),
            name: id.to_owned(),
            description: String::new(),
            instructions: format!("Instructions for {id}"),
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

    fn edge(id: &str, from: &str, to: &str, kind: EdgeKind) -> EdgeDef {
        EdgeDef {
            id: id.to_owned(),
            from: from.to_owned(),
            to: to.to_owned(),
            kind,
            label: None,
            priority: 0,
            is_default: false,
            condition: None,
        }
    }

    #[tokio::test]
    async fn product_prd_full_http_lifecycle_with_human_input_join_and_approval() {
        let env = setup_env();
        let store = env
            .state
            .icm
            .store_for(&env.state.global_config_path, &env.ws);

        // Install product_prd template
        let (st, inst) = send_json(
            &env.router,
            "POST",
            "/api/icm/workflows/from-template",
            Some(json!({ "workspace": "demo", "template_id": "product_prd" })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED, "install failed: {inst}");

        // Create work item & list work items
        let (st, wi) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/work-items",
            Some(json!({
                "id": "prd-onboarding",
                "title": "Onboarding PRD",
                "objective": "Improve first-run onboarding",
                "work_type": "product"
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED, "wi={wi}");

        let (st, items) = send_json(
            &env.router,
            "GET",
            "/api/icm/workspaces/demo/work-items",
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(items.as_array().expect("array").len(), 1);

        // Create run
        let (st, run) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/work-items/prd-onboarding/runs",
            Some(json!({
                "id": "run-prd-1",
                "workflow_id": "product_prd",
                "workflow_scope": "global"
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED, "run={run}");
        assert_eq!(run["epoch"], 1);
        assert_eq!(run["status"], "active");
        assert_eq!(latest_status(&run, "discovery"), Some("ready"));

        // GET run without work_item_id resolves owning work item automatically
        let (st, fetched) = send_json(
            &env.router,
            "GET",
            "/api/icm/workspaces/demo/runs/run-prd-1",
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(fetched["work_item_id"], "prd-onboarding");

        // Discovery: start -> write artifact -> read artifact -> complete
        let (st, ctx) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-prd-1/nodes/discovery/start",
            Some(json!({ "expected_attempt": 1 })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "ctx={ctx}");
        assert_eq!(ctx["status"], "running");

        let (st, art) = put_raw(
            &env.router,
            "/api/icm/workspaces/demo/runs/run-prd-1/nodes/discovery/artifacts/product/discovery-notes.md",
            "# Discovery Notes\nUsers drop off at step 2.\n",
            Some(1),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "art={art}");

        let (st, text, headers) = get_text(
            &env.router,
            "/api/icm/workspaces/demo/runs/run-prd-1/nodes/discovery/artifacts/product/discovery-notes.md",
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert!(text.contains("step 2"));
        assert_eq!(
            headers
                .get("x-content-type-options")
                .and_then(|v| v.to_str().ok()),
            Some("nosniff")
        );

        let (st, run) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-prd-1/nodes/discovery/complete",
            Some(json!({
                "expected_attempt": 1,
                "outcome": "done",
                "summary": "Captured discovery notes"
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "run={run}");
        assert_eq!(latest_status(&run, "prd_draft"), Some("ready"));

        // PRD draft
        let (st, _) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-prd-1/nodes/prd_draft/start",
            Some(json!({ "expected_attempt": 1 })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let (st, _) = put_raw(
            &env.router,
            "/api/icm/workspaces/demo/runs/run-prd-1/nodes/prd_draft/artifacts/product/prd.md?expected_attempt=1",
            "# PRD\nGuided onboarding wizard.\n",
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let (st, run) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-prd-1/nodes/prd_draft/complete",
            Some(json!({ "expected_attempt": 1, "outcome": "drafted" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "run={run}");
        assert_eq!(latest_status(&run, "ux_review"), Some("ready"));
        assert_eq!(latest_status(&run, "eng_feasibility"), Some("ready"));

        // UX review
        let (st, _) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-prd-1/nodes/ux_review/start",
            Some(json!({ "expected_attempt": 1 })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let (st, _) = put_raw(
            &env.router,
            "/api/icm/workspaces/demo/runs/run-prd-1/nodes/ux_review/artifacts/product/ux-review.md",
            "# UX Review\nApproved flow.\n",
            Some(1),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let (st, run) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-prd-1/nodes/ux_review/complete",
            Some(json!({ "expected_attempt": 1, "outcome": "ok" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        // AllActivated join still waiting on eng_feasibility
        assert_eq!(latest_status(&run, "final_approval"), Some("pending"));

        // Engineering feasibility (HumanAgent): start -> WaitingHuman -> human-input -> decisions.md -> complete
        let (st, _) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-prd-1/nodes/eng_feasibility/start",
            Some(json!({ "expected_attempt": 1 })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        // Simulate HumanAgent pausing for a human decision (as MCP icm_request_human_input does)
        let mut r = store
            .load_run("prd-onboarding", "run-prd-1")
            .expect("load run");
        request_human_input(&mut r, "eng_feasibility", 1, Utc::now()).expect("request human");
        store.save_run(&r).expect("save run");

        let (st, hi_ctx) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-prd-1/nodes/eng_feasibility/human-input",
            Some(json!({
                "expected_attempt": 1,
                "actor_id": "tech-lead-1",
                "content": "Reuse existing session store; avoid new service."
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "hi_ctx={hi_ctx}");
        assert_eq!(hi_ctx["status"], "running");
        assert!(hi_ctx["decisions"]
            .as_str()
            .expect("decisions")
            .contains("Reuse existing session store"));
        let decisions_on_disk = store
            .read_decisions("prd-onboarding", "run-prd-1", "eng_feasibility", 1)
            .expect("read decisions");
        assert!(decisions_on_disk.contains("tech-lead-1"));

        let (st, _) = put_raw(
            &env.router,
            "/api/icm/workspaces/demo/runs/run-prd-1/nodes/eng_feasibility/artifacts/product/feasibility.md",
            "# Feasibility\nFeasible in 1 sprint.\n",
            Some(1),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let (st, run) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-prd-1/nodes/eng_feasibility/complete",
            Some(json!({ "expected_attempt": 1, "outcome": "feasible" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "run={run}");
        // Join fired -> final_approval ready!
        assert_eq!(latest_status(&run, "review_join"), Some("completed"));
        assert_eq!(latest_status(&run, "final_approval"), Some("ready"));

        // Final approval: start -> AwaitingApproval -> approve -> Completed
        let (st, approval_ctx) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-prd-1/nodes/final_approval/start",
            Some(json!({ "expected_attempt": 1 })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "approval_ctx={approval_ctx}");
        assert_eq!(approval_ctx["status"], "awaiting_approval");
        let digest = approval_ctx["candidate_digest"]
            .as_str()
            .expect("candidate_digest")
            .to_owned();

        let (st, final_run) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-prd-1/nodes/final_approval/approve",
            Some(json!({
                "expected_attempt": 1,
                "expected_candidate_digest": digest,
                "actor_id": "pm-1",
                "actor_role": "pm",
                "decision": { "decision": "approved" },
                "comment": "Ship it"
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "final_run={final_run}");
        assert_eq!(final_run["status"], "completed");
        assert_eq!(latest_status(&final_run, "end"), Some("completed"));
    }

    #[tokio::test]
    async fn on_demand_reference_allows_declared_and_rejects_hard_excluded_with_403() {
        let env = setup_env();
        let store = env
            .state
            .icm
            .store_for(&env.state.global_config_path, &env.ws);

        let policy = ContextPolicyDef {
            id: "ref-policy".to_owned(),
            scope: PolicyScope::Workspace,
            name: "Ref Policy".to_owned(),
            description: String::new(),
            version: 0,
            mount: Vec::new(),
            reference: vec![ContextSource::WorkspaceFile {
                path: "guide.md".to_owned(),
                resolution_mode: ResourceResolutionMode::LiveWithHashCheck,
            }],
            exclude: Vec::new(),
            hard_exclude: vec![".env".to_owned()],
            targets: vec![TargetAccessRule {
                repo: "app".to_owned(),
                mode: TargetAccessMode::ReadOnly,
                allowed_paths: Vec::new(),
                excluded_paths: Vec::new(),
            }],
            instruction_constraints: Vec::new(),
            updated_at: Some(Utc::now()),
        };
        store.save_policy_draft(&policy).expect("save policy");
        store
            .publish_policy(PolicyScope::Workspace, "ref-policy")
            .expect("publish policy");

        let mut work = minimal_node("work", NodeKind::Task);
        work.participant = ParticipantSpec::Human { role: None };
        work.context.policy_refs = vec![PolicyRef {
            scope: PolicyScope::Workspace,
            id: "ref-policy".to_owned(),
            version: None,
        }];
        work.context.reference = vec![ContextSource::RepoFile {
            repo: "app".to_owned(),
            path: ".env".to_owned(),
            resolution_mode: ResourceResolutionMode::LiveWithHashCheck,
        }];

        let wf = WorkflowDef {
            id: "ref-wf".to_owned(),
            scope: PolicyScope::Workspace,
            name: "Ref WF".to_owned(),
            description: String::new(),
            version: 0,
            nodes: vec![
                minimal_node("start", NodeKind::Start),
                work,
                minimal_node("end", NodeKind::End),
            ],
            edges: vec![
                edge("e1", "start", "work", EdgeKind::Forward),
                edge("e2", "work", "end", EdgeKind::Forward),
            ],
            updated_at: Some(Utc::now()),
        };
        store.save_workflow_draft(&wf).expect("save wf");
        store
            .publish_workflow(PolicyScope::Workspace, "ref-wf")
            .expect("publish wf");

        let (st, _) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/work-items",
            Some(json!({ "id": "wi-ref", "title": "Ref Test" })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        let (st, _) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/work-items/wi-ref/runs",
            Some(json!({ "id": "run-ref", "workflow_id": "ref-wf" })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        let (st, _) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-ref/nodes/work/start",
            Some(json!({ "expected_attempt": 1 })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        // Declared reference succeeds
        let (st, body) = send_json(
            &env.router,
            "GET",
            "/api/icm/workspaces/demo/runs/run-ref/nodes/work/references/workspace:guide.md?attempt=1",
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK, "body={body}");
        assert_eq!(body["drifted"], false);
        assert!(body["content"]
            .as_str()
            .expect("content")
            .contains("Product Guide v1"));

        // Modifying live reference flags drift
        fs::write(
            env.ws.artifacts_dir.join("guide.md"),
            "# Product Guide v2\n",
        )
        .expect("update");
        let (st, drifted_body) = send_json(
            &env.router,
            "GET",
            "/api/icm/workspaces/demo/runs/run-ref/nodes/work/references/workspace:guide.md?attempt=1",
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(drifted_body["drifted"], true);

        // hard_excluded path rejected with 403 Forbidden
        let (st, err_body) = send_json(
            &env.router,
            "GET",
            "/api/icm/workspaces/demo/runs/run-ref/nodes/work/references/repo:app:.env?attempt=1",
            None,
        )
        .await;
        assert_eq!(st, StatusCode::FORBIDDEN, "err={err_body}");
        assert!(env.repo.join(".env").is_file());
    }

    #[tokio::test]
    async fn stale_expected_attempt_returns_409_conflict() {
        let env = setup_env();
        let (st, _) = send_json(
            &env.router,
            "POST",
            "/api/icm/workflows/from-template",
            Some(json!({ "workspace": "demo", "template_id": "product_prd" })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        let (st, _) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/work-items",
            Some(json!({ "id": "wi-stale", "title": "Stale Test" })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        let (st, _) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/work-items/wi-stale/runs",
            Some(json!({ "id": "run-stale", "workflow_id": "product_prd", "workflow_scope": "global" })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);

        // Wrong attempt on /start -> 409 Conflict
        let (st, err) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-stale/nodes/discovery/start",
            Some(json!({ "expected_attempt": 99 })),
        )
        .await;
        assert_eq!(st, StatusCode::CONFLICT, "err={err}");

        // Valid start at attempt 1, then stale PUT artifact at attempt 2 -> 409
        let (st, _) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-stale/nodes/discovery/start",
            Some(json!({ "expected_attempt": 1 })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        let (st, err) = put_raw(
            &env.router,
            "/api/icm/workspaces/demo/runs/run-stale/nodes/discovery/artifacts/product/discovery-notes.md",
            "stale write",
            Some(2),
        )
        .await;
        assert_eq!(st, StatusCode::CONFLICT, "err={err}");

        // Missing expected_attempt header & query -> 400 Bad Request
        let (st, _) = put_raw(
            &env.router,
            "/api/icm/workspaces/demo/runs/run-stale/nodes/discovery/artifacts/product/discovery-notes.md",
            "missing attempt",
            None,
        )
        .await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn artifact_edit_after_submission_invalidates_candidate_digest_on_approve() {
        let env = setup_env();
        let store = env
            .state
            .icm
            .store_for(&env.state.global_config_path, &env.ws);

        let mut draft = minimal_node("draft", NodeKind::Task);
        draft.participant = ParticipantSpec::Human {
            role: Some("pm".into()),
        };
        draft.outputs = vec![ArtifactContract {
            path: "spec.md".to_owned(),
            required: true,
            non_empty: true,
            description: "Spec".to_owned(),
        }];
        draft.governance = GovernanceSpec {
            approval_required: true,
            approver_roles: vec!["pm".to_owned()],
            allow_unlisted_ancestor_revision: false,
        };

        let wf = WorkflowDef {
            id: "digest-wf".to_owned(),
            scope: PolicyScope::Workspace,
            name: "Digest WF".to_owned(),
            description: String::new(),
            version: 0,
            nodes: vec![
                minimal_node("start", NodeKind::Start),
                draft,
                minimal_node("end", NodeKind::End),
            ],
            edges: vec![
                edge("e1", "start", "draft", EdgeKind::Forward),
                edge("e2", "draft", "end", EdgeKind::Forward),
            ],
            updated_at: Some(Utc::now()),
        };
        store.save_workflow_draft(&wf).expect("save wf");
        store
            .publish_workflow(PolicyScope::Workspace, "digest-wf")
            .expect("publish wf");

        let _ = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/work-items",
            Some(json!({ "id": "wi-dig", "title": "Digest Test" })),
        )
        .await;
        let _ = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/work-items/wi-dig/runs",
            Some(json!({ "id": "run-dig", "workflow_id": "digest-wf" })),
        )
        .await;
        let _ = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-dig/nodes/draft/start",
            Some(json!({ "expected_attempt": 1 })),
        )
        .await;
        let (st, _) = put_raw(
            &env.router,
            "/api/icm/workspaces/demo/runs/run-dig/nodes/draft/artifacts/spec.md",
            "# Spec v1\n",
            Some(1),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        let (st, submitted_run) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-dig/nodes/draft/complete",
            Some(json!({ "expected_attempt": 1, "outcome": "submitted" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "run={submitted_run}");
        assert_eq!(
            latest_status(&submitted_run, "draft"),
            Some("awaiting_approval")
        );
        let original_digest = submitted_run["executions"]
            .as_array()
            .expect("execs")
            .iter()
            .find(|e| e["node_id"] == "draft")
            .expect("draft")["result"]["candidate_digest"]
            .as_str()
            .expect("digest")
            .to_owned();

        // An approval needs a named approver holding one of the node's approver roles
        for (actor_id, actor_role, expected) in [
            ("  ", "pm", StatusCode::BAD_REQUEST),
            ("dev-1", "developer", StatusCode::FORBIDDEN),
        ] {
            for decision in [
                json!({ "decision": "approved" }),
                json!({ "decision": "rejected" }),
            ] {
                let (st, err) = send_json(
                    &env.router,
                    "POST",
                    "/api/icm/workspaces/demo/runs/run-dig/nodes/draft/approve",
                    Some(json!({
                        "expected_attempt": 1,
                        "expected_candidate_digest": original_digest,
                        "actor_id": actor_id,
                        "actor_role": actor_role,
                        "decision": decision
                    })),
                )
                .await;
                assert_eq!(st, expected, "err={err}");
            }
        }

        // A submission is fixed while it awaits approval...
        let doc = "/api/icm/workspaces/demo/runs/run-dig/nodes/draft/artifacts/spec.md";
        let (st, _) = put_raw(&env.router, doc, "# Spec v2\n", Some(1)).await;
        assert_eq!(st, StatusCode::CONFLICT);
        // ...but nothing stops a program from changing the file on disk.
        store
            .write_artifact("wi-dig", "run-dig", "draft", 1, "spec.md", b"# Spec v2\n")
            .expect("change on disk");
        let context = "/api/icm/workspaces/demo/runs/run-dig/nodes/draft/context";
        let (st, ctx) = send_json(&env.router, "GET", context, None).await;
        assert_eq!(st, StatusCode::OK, "context: {ctx}");
        assert_eq!(ctx["submission_changed"], true);

        // Approval with original digest MUST fail with 409 Conflict
        let (st, err) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-dig/nodes/draft/approve",
            Some(json!({
                "expected_attempt": 1,
                "expected_candidate_digest": original_digest,
                "actor_id": "pm-1",
                "actor_role": "pm",
                "decision": { "decision": "approved" },
                "comment": "Attempt stale approve"
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CONFLICT, "err={err}");
        assert!(err["error"]
            .as_str()
            .unwrap_or("")
            .to_lowercase()
            .contains("digest"));

        // Submitting the changed document again makes it approvable.
        let (st, run) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-dig/nodes/draft/complete",
            Some(json!({ "expected_attempt": 1, "outcome": "submitted" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "submit again: {run}");
        let (_, ctx) = send_json(&env.router, "GET", context, None).await;
        assert_eq!(ctx["submission_changed"], false);
        let (st, run) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-dig/nodes/draft/approve",
            Some(json!({
                "expected_attempt": 1,
                "expected_candidate_digest": ctx["candidate_digest"],
                "actor_id": "pm-1",
                "actor_role": "pm",
                "decision": { "decision": "approved" }
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "approve: {run}");
        assert_eq!(run["status"], "completed");
    }

    #[tokio::test]
    async fn revision_supersedes_cancels_runner_quarantines_worktree_and_reconciliation_unblocks_completed(
    ) {
        let env = setup_env();
        let store = env
            .state
            .icm
            .store_for(&env.state.global_config_path, &env.ws);

        let mut spec = minimal_node("spec", NodeKind::Task);
        spec.participant = ParticipantSpec::Human { role: None };
        let mut dev = minimal_node("dev", NodeKind::Task);
        dev.participant = ParticipantSpec::Human { role: None };

        let wf = WorkflowDef {
            id: "rev-wf".to_owned(),
            scope: PolicyScope::Workspace,
            name: "Revision WF".to_owned(),
            description: String::new(),
            version: 0,
            nodes: vec![
                minimal_node("start", NodeKind::Start),
                spec,
                dev,
                minimal_node("end", NodeKind::End),
            ],
            edges: vec![
                edge("e1", "start", "spec", EdgeKind::Forward),
                edge("e2", "spec", "dev", EdgeKind::Forward),
                edge("e3", "dev", "end", EdgeKind::Forward),
                edge("rev1", "dev", "spec", EdgeKind::Revision),
            ],
            updated_at: Some(Utc::now()),
        };
        store.save_workflow_draft(&wf).expect("save wf");
        store
            .publish_workflow(PolicyScope::Workspace, "rev-wf")
            .expect("publish wf");

        let _ = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/work-items",
            Some(json!({ "id": "wi-rev", "title": "Rev Test" })),
        )
        .await;
        let _ = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/work-items/wi-rev/runs",
            Some(json!({ "id": "run-rev", "workflow_id": "rev-wf" })),
        )
        .await;

        // Complete spec (attempt 1) and start dev (attempt 1)
        let _ = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-rev/nodes/spec/start",
            Some(json!({ "expected_attempt": 1 })),
        )
        .await;
        let _ = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-rev/nodes/spec/complete",
            Some(json!({ "expected_attempt": 1, "outcome": "ok" })),
        )
        .await;
        let _ = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-rev/nodes/dev/start",
            Some(json!({ "expected_attempt": 1 })),
        )
        .await;

        // Seed a managed task + merged trunk commit + live worktree + active runner cancel handle
        let now = Utc::now();
        let wt_dir = env.tmp.path().join("wt-task-1");
        fs::create_dir_all(&wt_dir).expect("create fake wt");
        fs::write(wt_dir.join("dirty.txt"), "wip").expect("write dirty");

        let task = ManagedTask {
            meta: ManagedTaskMeta {
                id: "task-1".to_owned(),
                title: "Implement feature".to_owned(),
                status: ManagedTaskStatus::Done,
                priority: ManagedTaskPriority::High,
                severity: engineer_icm::model::ManagedTaskSeverity::Minor,
                order: None,
                auto_work: true,
                agent_config: engineer_icm::model::ManagedTaskAgentConfig::default(),
                origin_node_id: "spec".to_owned(),
                origin_attempt: 1,
                origin_epoch: 1,
                executor_node_id: Some("dev".to_owned()),
                task_group: None,
                target_repo: Some("app".to_owned()),
                target_paths: vec!["src/lib.rs".to_owned()],
                depends_on: Vec::new(),
                retained_in_epoch: None,
                scope_exceptions: Vec::new(),
                created_at: now,
                updated_at: now,
            },
            body: "Task details".to_owned(),
        };
        store
            .save_managed_task("wi-rev", "run-rev", &task)
            .expect("save task");

        let mut exec_state = RunExecutionState {
            active: true,
            ..RunExecutionState::default()
        };
        exec_state.trunks.insert(
            "app".to_owned(),
            TrunkState {
                repo: "app".to_owned(),
                base_branch: "main".to_owned(),
                trunk_branch: "icm/trunk/run-rev".to_owned(),
                merged_tasks: vec!["task-1".to_owned()],
                integrated: false,
                handoff_pr_url: None,
                verification: None,
            },
        );
        exec_state.tasks.insert(
            "task-1".to_owned(),
            TaskExecRecord {
                task_id: "task-1".to_owned(),
                status: TaskExecStatus::Running,
                task_exec_attempt: 1,
                executor_attempt: 1,
                executor_node_id: Some("dev".to_owned()),
                repo: Some("app".to_owned()),
                branch: Some("icm/task-1".to_owned()),
                worktree_path: Some(wt_dir.to_string_lossy().into_owned()),
                dirty_worktree: true,
                existing_commits: Vec::new(),
                scope_violations: Vec::new(),
                diff_stats: None,
                last_error: None,
                updated_at: Some(now),
            },
        );
        store
            .save_execution_state("wi-rev", "run-rev", &exec_state)
            .expect("save exec state");

        let dev_cancel_rx = env
            .state
            .icm
            .register_runner_cancel(node_lock_key("demo", "wi-rev", "run-rev", "dev"))
            .await;
        assert!(!*dev_cancel_rx.borrow());

        // Trigger POST .../revision from dev -> spec
        let (st, rev_run) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-rev/nodes/dev/revision",
            Some(json!({
                "expected_attempt": 1,
                "target_node_id": "spec",
                "reason": "Need updated API contract",
                "actor_id": "eng-1"
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "rev_run={rev_run}");
        assert_eq!(rev_run["epoch"], 2);
        assert_eq!(latest_status(&rev_run, "spec"), Some("ready"));
        assert_eq!(latest_status(&rev_run, "dev"), Some("superseded"));
        assert!(
            *dev_cancel_rx.borrow(),
            "runner cancel handle must be signalled"
        );
        assert!(!wt_dir.exists(), "superseded worktree must be quarantined");

        let updated_task = store
            .load_managed_task("wi-rev", "run-rev", "task-1")
            .expect("load task");
        assert_eq!(
            updated_task.meta.status,
            ManagedTaskStatus::ReconciliationRequired
        );

        let updated_exec = store
            .load_execution_state("wi-rev", "run-rev")
            .expect("load exec");
        assert!(!updated_exec.active);
        assert_eq!(
            updated_exec.tasks["task-1"].status,
            TaskExecStatus::Interrupted
        );
        let quarantined_path = PathBuf::from(
            updated_exec.tasks["task-1"]
                .worktree_path
                .as_deref()
                .expect("quarantined path"),
        );
        assert!(quarantined_path.exists());
        assert!(quarantined_path
            .to_string_lossy()
            .contains(QUARANTINE_DIR_NAME));

        let rec_items = rev_run["reconciliation_items"].as_array().expect("items");
        assert_eq!(rec_items.len(), 1);
        let rec_id = rec_items[0]["id"].as_str().expect("rec id").to_owned();

        // Complete spec attempt 2 and dev attempt 2 -> End completes, but unresolved reconciliation blocks Completed
        let _ = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-rev/nodes/spec/start",
            Some(json!({ "expected_attempt": 2 })),
        )
        .await;
        let _ = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-rev/nodes/spec/complete",
            Some(json!({ "expected_attempt": 2, "outcome": "revised" })),
        )
        .await;
        let _ = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-rev/nodes/dev/start",
            Some(json!({ "expected_attempt": 2 })),
        )
        .await;
        let (st, blocked_run) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-rev/nodes/dev/complete",
            Some(json!({ "expected_attempt": 2, "outcome": "done" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "blocked_run={blocked_run}");
        assert_eq!(latest_status(&blocked_run, "end"), Some("completed"));
        assert_eq!(blocked_run["status"], "waiting_human");

        // Resolve reconciliation item -> unblocks RunStatus::Completed!
        let (st, completed_run) = send_json(
            &env.router,
            "POST",
            &format!("/api/icm/workspaces/demo/runs/run-rev/reconciliations/{rec_id}/resolve"),
            Some(json!({
                "actor_id": "eng-1",
                "note": "Verified previous commit remains valid"
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "completed_run={completed_run}");
        assert_eq!(completed_run["status"], "completed");
        assert_eq!(completed_run["reconciliation_items"][0]["resolved"], true);
    }

    #[tokio::test]
    async fn start_on_non_startable_node_returns_409_without_overwriting_snapshot() {
        let env = setup_env();
        let store = env
            .state
            .icm
            .store_for(&env.state.global_config_path, &env.ws);

        let (st, _) = send_json(
            &env.router,
            "POST",
            "/api/icm/workflows/from-template",
            Some(json!({ "workspace": "demo", "template_id": "product_prd" })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        let (st, _) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/work-items",
            Some(json!({ "id": "wi-guard", "title": "Start Guard Test" })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        let (st, _) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/work-items/wi-guard/runs",
            Some(json!({
                "id": "run-guard",
                "workflow_id": "product_prd",
                "workflow_scope": "global"
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);

        // Starting a Pending downstream node must fail with 409 and write no snapshot file.
        let pending_snap = store
            .attempt_dir("wi-guard", "run-guard", "prd_draft", 1)
            .expect("attempt dir")
            .join("context_snapshot.yaml");
        let (st, _) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-guard/nodes/prd_draft/start",
            Some(json!({ "expected_attempt": 1 })),
        )
        .await;
        assert_eq!(st, StatusCode::CONFLICT);
        assert!(!pending_snap.exists());

        // Start discovery normally and capture exact snapshot bytes.
        let (st, _) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-guard/nodes/discovery/start",
            Some(json!({ "expected_attempt": 1 })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let snap_path = store
            .attempt_dir("wi-guard", "run-guard", "discovery", 1)
            .expect("attempt dir")
            .join("context_snapshot.yaml");
        let original_bytes = fs::read(&snap_path).expect("read original snapshot");

        // Starting an already-Running node must return 409 and leave context_snapshot.yaml untouched.
        let (st, _) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-guard/nodes/discovery/start",
            Some(json!({ "expected_attempt": 1 })),
        )
        .await;
        assert_eq!(st, StatusCode::CONFLICT);
        assert_eq!(
            fs::read(&snap_path).expect("read snapshot after running start"),
            original_bytes
        );

        // Complete discovery, then verify starting a Completed node returns 409 and leaves snapshot untouched.
        let (st, _) = put_raw(
            &env.router,
            "/api/icm/workspaces/demo/runs/run-guard/nodes/discovery/artifacts/product/discovery-notes.md",
            "# Notes\nDone.\n",
            Some(1),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let (st, _) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-guard/nodes/discovery/complete",
            Some(json!({ "expected_attempt": 1, "outcome": "done" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        let (st, _) = send_json(
            &env.router,
            "POST",
            "/api/icm/workspaces/demo/runs/run-guard/nodes/discovery/start",
            Some(json!({ "expected_attempt": 1 })),
        )
        .await;
        assert_eq!(st, StatusCode::CONFLICT);
        assert_eq!(
            fs::read(&snap_path).expect("read snapshot after completed start"),
            original_bytes
        );
    }
}
