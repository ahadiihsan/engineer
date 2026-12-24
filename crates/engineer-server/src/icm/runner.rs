//! Standalone execution runner for custom ICM `Execution`-profile nodes.
//!
//! This module is intentionally decoupled from the legacy board orchestrator and
//! work-item state machine: it MUST NOT import `crate::orchestrator` or
//! `engineer_core::state::{Stage, Gate, WorkItem, TicketMeta}`.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use chrono::Utc;
use engineer_core::config::WorkspaceConfig;
use engineer_icm::context::{resolve_context_snapshot, validate_task_target_subset, ResolveContextInput};
use engineer_icm::error::IcmError;
use engineer_icm::model::{
    ContextSnapshot, EnforcementLevel, ExecutionProfile, ManagedTask, ManagedTaskAgentMode,
    ManagedTaskStatus, NodeDef, NodeExecStatus, RunExecutionState, TaskDiffStats, TaskExecRecord,
    TaskExecStatus, TrunkState, WorkflowDef, WorkflowRun,
};
use engineer_icm::IcmStore;
use tokio::sync::watch;

use crate::chat::{launch_headless_chat_with_turns, ChatApprovalLevel, ChatHub, ChatLaunchConfig};
use crate::http::ApiError;
use crate::icm::dto::ExecutionControlResponse;
use crate::icm::git::{
    create_task_worktree, ensure_run_trunk, inspect_task_worktree, run_trunk_branch,
    task_branch_name, task_worktree_dir, WorktreeInspection,
};
use crate::icm::handlers_runs::{
    load_pinned_policies_for_node, node_lock_key, run_lock_key, RUN_LOCK_TIMEOUT_MS,
};
use crate::icm::{icm_err_to_api, repo_roots_for};
use crate::{load_ws, AppState};

const RUNNER_POLL_INTERVAL_MS: u64 = 250;

/// Returns `true` when `task` belongs to the execution scope of `(node_id, task_group)`.
///
/// Matches `engineer_icm::engine::runtime`'s `AllDone` scoping rules exactly:
/// - when `task_group` is `Some(group)`, matches `task.meta.task_group == Some(group)`
/// - when `task_group` is `None`, matches `task.meta.executor_node_id == Some(node_id)`
pub fn task_in_node_scope(task: &ManagedTask, node_id: &str, task_group: Option<&str>) -> bool {
    match task_group {
        Some(group) => task.meta.task_group.as_deref() == Some(group),
        None => task.meta.executor_node_id.as_deref() == Some(node_id),
    }
}

/// Selects eligible managed task IDs for an `Execution` node attempt.
///
/// Filters strictly by:
/// - `matches!(task.meta.status, ManagedTaskStatus::Open | ManagedTaskStatus::Assigned)`
///   (never claiming `ReconciliationRequired`, `InProgress`, `InReview`, `Blocked`, `Done`, or `Cancelled`)
/// - matching `task_group` (when `Some(g)`) or `executor_node_id == Some(node_id)`
///   (never claiming sibling parallel execution nodes' tasks)
/// - `origin_epoch == current_epoch || retained_in_epoch == Some(current_epoch)`
/// - every ID in `depends_on` exists and has `ManagedTaskStatus::Done`
/// - not currently `Running | AwaitingReview | Merged` in `exec.tasks`
///
/// Orders candidates by `priority.rank() ASC, id ASC` (where `rank()` is `0=Critical .. 3=Low`),
/// capped by `max_parallel.saturating_sub(running_for_node)`.
pub fn select_eligible_tasks(
    tasks: &[ManagedTask],
    exec: &RunExecutionState,
    node_id: &str,
    task_group: Option<&str>,
    current_epoch: u32,
    max_parallel: usize,
) -> Vec<String> {
    if max_parallel == 0 {
        return Vec::new();
    }

    let task_by_id: BTreeMap<&str, &ManagedTask> =
        tasks.iter().map(|t| (t.meta.id.as_str(), t)).collect();

    let running_for_node = exec
        .tasks
        .values()
        .filter(|rec| {
            rec.status == TaskExecStatus::Running
                && (rec.executor_node_id.as_deref() == Some(node_id)
                    || task_by_id
                        .get(rec.task_id.as_str())
                        .is_some_and(|t| task_in_node_scope(t, node_id, task_group)))
        })
        .count();

    let capacity = max_parallel.saturating_sub(running_for_node);
    if capacity == 0 {
        return Vec::new();
    }

    let mut eligible: Vec<&ManagedTask> = tasks
        .iter()
        .filter(|task| {
            if !matches!(
                task.meta.status,
                ManagedTaskStatus::Open | ManagedTaskStatus::Assigned
            ) {
                return false;
            }
            if !task.meta.auto_work {
                return false;
            }
            if !task_in_node_scope(task, node_id, task_group) {
                return false;
            }
            if task.meta.origin_epoch != current_epoch
                && task.meta.retained_in_epoch != Some(current_epoch)
            {
                return false;
            }
            if let Some(rec) = exec.tasks.get(&task.meta.id) {
                if matches!(
                    rec.status,
                    TaskExecStatus::Running | TaskExecStatus::AwaitingReview | TaskExecStatus::Merged
                ) {
                    return false;
                }
            }
            task.meta.depends_on.iter().all(|dep_id| {
                task_by_id
                    .get(dep_id.as_str())
                    .is_some_and(|dep| dep.meta.status == ManagedTaskStatus::Done)
            })
        })
        .collect();

    // `rank()` returns 0 for Critical up to 3 for Low/Trivial; explicit order precedes unordered tasks.
    eligible.sort_by(|a, b| {
        a.meta
            .priority
            .rank()
            .cmp(&b.meta.priority.rank())
            .then_with(|| a.meta.severity.rank().cmp(&b.meta.severity.rank()))
            .then_with(|| a.meta.order.unwrap_or(u32::MAX).cmp(&b.meta.order.unwrap_or(u32::MAX)))
            .then_with(|| a.meta.id.cmp(&b.meta.id))
    });

    eligible
        .into_iter()
        .take(capacity)
        .map(|t| t.meta.id.clone())
        .collect()
}

/// Resolves the repository name authorized for `task` against `snapshot.targets`.
pub fn resolve_task_repo_name(
    task: &ManagedTask,
    snapshot: &ContextSnapshot,
) -> Result<String, IcmError> {
    if let Some(ref explicit) = task.meta.target_repo {
        if explicit.trim().is_empty() {
            return Err(IcmError::ScopeViolation(format!(
                "task '{}' has an empty target_repo",
                task.meta.id
            )));
        }
        return Ok(explicit.clone());
    }
    if snapshot.targets.len() == 1 {
        return Ok(snapshot.targets[0].repo.clone());
    }
    Err(IcmError::ScopeViolation(format!(
        "task '{}' must specify target_repo when node '{}' authorizes {} target(s)",
        task.meta.id,
        snapshot.node_id,
        snapshot.targets.len()
    )))
}

/// Validates `task`'s target paths against `snapshot.targets` and returns the
/// effective allowed paths list for diff checking.
pub fn resolve_task_allowed_paths(
    task: &ManagedTask,
    snapshot: &ContextSnapshot,
) -> Result<(String, Vec<String>), IcmError> {
    let repo = resolve_task_repo_name(task, snapshot)?;
    validate_task_target_subset(&snapshot.targets, &repo, &task.meta.target_paths)?;

    let allowed = if !task.meta.target_paths.is_empty() {
        task.meta.target_paths.clone()
    } else {
        snapshot
            .targets
            .iter()
            .find(|t| t.repo == repo)
            .or_else(|| snapshot.targets.iter().find(|t| t.repo == "*"))
            .map(|t| t.allowed_paths.clone())
            .unwrap_or_default()
    };

    Ok((repo, allowed))
}

/// Builds a strict task-scoped prompt after validating that the task's target
/// repository and paths are a strict subset of `snapshot.targets`.
///
/// Mounted files are listed by logical source (never granting broad repo access),
/// and reference files are listed for on-demand retrieval only.
pub fn build_task_prompt(
    task: &ManagedTask,
    snapshot: &ContextSnapshot,
    branch: &str,
) -> Result<String, IcmError> {
    let (repo, effective_allowed) = resolve_task_allowed_paths(task, snapshot)?;

    let mut out = String::new();
    out.push_str(&format!("# ICM Task: {} — {}\n\n", task.meta.id, task.meta.title));
    out.push_str(&format!("- Branch: `{branch}`\n"));
    out.push_str(&format!("- Authorized Repository: `{repo}`\n"));
    out.push_str(&format!(
        "- Node: `{}` (attempt {}, epoch {})\n",
        snapshot.node_id, snapshot.attempt, snapshot.epoch
    ));

    out.push_str("\n## Authorized Write Scope (Enforced at Merge Gate)\n");
    if effective_allowed.is_empty() {
        out.push_str("- Narrowed target paths: (none specified beyond node repository policy)\n");
    } else {
        for path in &effective_allowed {
            out.push_str(&format!("- `{path}`\n"));
        }
    }
    out.push_str(
        "Do NOT modify files outside the authorized paths above. Out-of-scope edits are unconditionally blocked at merge.\n",
    );

    if !snapshot.hard_excluded_paths.is_empty() || !snapshot.excluded_paths.is_empty() {
        out.push_str("\n## Excluded Paths (Do Not Read or Modify)\n");
        let mut seen = BTreeSet::new();
        for pattern in snapshot
            .hard_excluded_paths
            .iter()
            .chain(snapshot.excluded_paths.iter())
        {
            if seen.insert(pattern.as_str()) {
                out.push_str(&format!("- `{pattern}`\n"));
            }
        }
    }

    if !snapshot.instruction_constraints.is_empty() {
        out.push_str("\n## Policy Constraints\n");
        for constraint in &snapshot.instruction_constraints {
            out.push_str(&format!("- {constraint}\n"));
        }
    }

    if !snapshot.mounted_files.is_empty() {
        out.push_str("\n## Mounted Context\n");
        for file in &snapshot.mounted_files {
            out.push_str(&format!("- `{}` (sha256: `{}`)\n", file.logical_source, file.sha256));
        }
    }

    if !snapshot.reference_files.is_empty() {
        out.push_str("\n## On-Demand Reference Files (Retrieve Only If Needed)\n");
        for file in &snapshot.reference_files {
            out.push_str(&format!("- `{}`\n", file.logical_source));
        }
    }

    out.push_str("\n## Task Specification\n");
    if task.body.trim().is_empty() {
        out.push_str("(No additional description provided.)\n");
    } else {
        out.push_str(task.body.trim());
        out.push('\n');
    }

    Ok(out)
}

/// Inspects an interrupted task's worktree against `trunk_branch` and records
/// `dirty_worktree` and `existing_commits` on `record` prior to retry.
pub fn inspect_interrupted_task_worktree(
    repo: &Path,
    run_id: &str,
    task_id: &str,
    trunk_branch: &str,
    record: &mut TaskExecRecord,
) -> Result<WorktreeInspection, String> {
    let wt_dir = record
        .worktree_path
        .as_deref()
        .map(PathBuf::from)
        .unwrap_or_else(|| task_worktree_dir(repo, run_id, task_id));
    let inspection = inspect_task_worktree(&wt_dir, trunk_branch)?;
    record.dirty_worktree = inspection.dirty_worktree;
    record.existing_commits = inspection.existing_commits.clone();
    if inspection.exists {
        record.worktree_path = Some(wt_dir.to_string_lossy().into_owned());
    }
    Ok(inspection)
}

/// Finds the owning `Execution`-profile node for `task`.
///
/// Priority:
/// 1. Explicit `task.meta.executor_node_id`
/// 2. Unique `Execution` node whose `managed_tasks.task_group` matches `task.meta.task_group`
/// 3. Fallback to `task.meta.origin_node_id` if no execution node matches
pub(crate) fn find_owning_node<'a>(wf: &'a WorkflowDef, task: &ManagedTask) -> Result<&'a NodeDef, ApiError> {
    if let Some(ref exec_id) = task.meta.executor_node_id {
        if let Some(node) = wf.node(exec_id) {
            return Ok(node);
        }
        return Err(ApiError::not_found(format!(
            "Executor node '{exec_id}' referenced by task '{}' not found in workflow '{}'",
            task.meta.id, wf.id
        )));
    }

    if let Some(ref group) = task.meta.task_group {
        let mut matches = wf.nodes.iter().filter(|n| {
            n.profile == ExecutionProfile::Execution
                && n.task_policy
                    .managed_tasks
                    .as_ref()
                    .and_then(|p| p.task_group.as_deref())
                    == Some(group.as_str())
        });
        if let Some(first) = matches.next() {
            if matches.next().is_none() {
                return Ok(first);
            }
            return Err(ApiError::conflict(format!(
                "Task '{}' task_group '{group}' matches multiple Execution nodes; set executor_node_id explicitly",
                task.meta.id
            )));
        }
    }

    wf.node(&task.meta.origin_node_id).ok_or_else(|| {
        ApiError::not_found(format!(
            "Origin node '{}' for task '{}' not found in workflow '{}'",
            task.meta.origin_node_id, task.meta.id, wf.id
        ))
    })
}

/// Loads the frozen `ContextSnapshot` for `(node_id, attempt)` if persisted,
/// otherwise resolves a live snapshot from pinned run policies without writing it.
pub(crate) fn resolve_node_snapshot(
    store: &IcmStore,
    ws: &WorkspaceConfig,
    run: &WorkflowRun,
    node: &NodeDef,
    attempt: u32,
) -> Result<ContextSnapshot, ApiError> {
    match store.load_context_snapshot(&run.work_item_id, &run.id, &node.id, attempt) {
        Ok(snap) => Ok(snap),
        Err(IcmError::NotFound(_)) => {
            let policies =
                load_pinned_policies_for_node(store, run, node).map_err(icm_err_to_api)?;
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
        Err(err) => Err(icm_err_to_api(err)),
    }
}

/// Resolves workspace target metadata `(repo_name, repo_path, base_branch)`.
pub(crate) fn resolve_ws_target(
    ws: &WorkspaceConfig,
    repo_name: &str,
) -> Result<(PathBuf, String), ApiError> {
    let target = ws
        .targets
        .iter()
        .find(|t| t.name == repo_name)
        .ok_or_else(|| {
            ApiError::not_found(format!(
                "Repository '{repo_name}' is not configured in workspace '{}'",
                ws.id
            ))
        })?;
    Ok((target.path.clone(), target.base_branch.clone()))
}

/// Launches execution of a single managed task (caller must hold both in-process
/// and cross-process run locks).
///
/// If the task's previous [`TaskExecRecord`] was [`TaskExecStatus::Interrupted`],
/// this inspects the existing worktree/branch via [`inspect_interrupted_task_worktree`]
/// before incrementing `task_exec_attempt` and spawning the headless agent session.
#[allow(clippy::too_many_arguments)]
pub(crate) fn launch_task_execution(
    state: Arc<AppState>,
    workspace: &str,
    ws: &WorkspaceConfig,
    store: &IcmStore,
    run: &WorkflowRun,
    node: &NodeDef,
    node_attempt: u32,
    task: &mut ManagedTask,
    exec_state: &mut RunExecutionState,
    runner_override: Option<String>,
    model_override: Option<String>,
    thinking_override: Option<String>,
) -> Result<TaskExecRecord, ApiError> {
    if matches!(
        task.meta.status,
        ManagedTaskStatus::ReconciliationRequired
            | ManagedTaskStatus::Cancelled
            | ManagedTaskStatus::Done
    ) {
        return Err(icm_err_to_api(IcmError::InvalidTransition(format!(
            "cannot execute task '{}' from status {:?}",
            task.meta.id, task.meta.status
        ))));
    }

    if let Some(prev) = exec_state.tasks.get(&task.meta.id) {
        if prev.status == TaskExecStatus::Running {
            return Err(icm_err_to_api(IcmError::InvalidTransition(format!(
                "task '{}' is already running (task_exec_attempt={})",
                task.meta.id, prev.task_exec_attempt
            ))));
        }
    }

    let snapshot = resolve_node_snapshot(store, ws, run, node, node_attempt)?;
    let (repo_name, _allowed) =
        resolve_task_allowed_paths(task, &snapshot).map_err(icm_err_to_api)?;
    let (repo_path, base_branch) = resolve_ws_target(ws, &repo_name)?;

    let trunk_branch = exec_state
        .trunks
        .get(&repo_name)
        .map(|t| t.trunk_branch.clone())
        .unwrap_or_else(|| run_trunk_branch(&run.id));
    let task_branch = task_branch_name(&run.id, &task.meta.id);
    let wt_dir = task_worktree_dir(&repo_path, &run.id, &task.meta.id);

    // Validate task target scope and build the strict prompt before touching git.
    let prompt = build_task_prompt(task, &snapshot, &task_branch).map_err(icm_err_to_api)?;

    ensure_run_trunk(&repo_path, &base_branch, &trunk_branch).map_err(ApiError::conflict)?;
    exec_state
        .trunks
        .entry(repo_name.clone())
        .or_insert_with(|| TrunkState {
            repo: repo_name.clone(),
            base_branch: base_branch.clone(),
            trunk_branch: trunk_branch.clone(),
            merged_tasks: Vec::new(),
            integrated: false,
            handoff_pr_url: None,
        });

    let mut dirty_worktree = false;
    let mut existing_commits = Vec::new();
    let prev_attempt = match exec_state.tasks.get_mut(&task.meta.id) {
        Some(prev) => {
            if prev.status == TaskExecStatus::Interrupted {
                let inspection = inspect_interrupted_task_worktree(
                    &repo_path,
                    &run.id,
                    &task.meta.id,
                    &trunk_branch,
                    prev,
                )
                .map_err(ApiError::conflict)?;
                dirty_worktree = inspection.dirty_worktree;
                existing_commits = inspection.existing_commits;
            }
            prev.task_exec_attempt
        }
        None => 0,
    };

    create_task_worktree(&repo_path, &trunk_branch, &task_branch, &wt_dir)
        .map_err(ApiError::conflict)?;

    let now = Utc::now();
    let next_exec_attempt = prev_attempt + 1;
    let record = TaskExecRecord {
        task_id: task.meta.id.clone(),
        status: TaskExecStatus::Running,
        task_exec_attempt: next_exec_attempt,
        executor_attempt: node_attempt,
        executor_node_id: Some(node.id.clone()),
        repo: Some(repo_name.clone()),
        branch: Some(task_branch.clone()),
        worktree_path: Some(wt_dir.to_string_lossy().into_owned()),
        dirty_worktree,
        existing_commits,
        scope_violations: Vec::new(),
        diff_stats: None,
        last_error: None,
        updated_at: Some(now),
    };

    task.meta.status = ManagedTaskStatus::InProgress;
    task.meta.executor_node_id = Some(node.id.clone());
    task.meta.updated_at = now;
    exec_state.tasks.insert(task.meta.id.clone(), record.clone());
    exec_state.active = true;

    store
        .save_managed_task(&run.work_item_id, &run.id, task)
        .map_err(icm_err_to_api)?;
    store
        .save_execution_state(&run.work_item_id, &run.id, exec_state)
        .map_err(icm_err_to_api)?;

    // Launch a fresh headless ChatHub session keyed under `node_lock_key` so
    // `cleanup_superseded_execution`'s `chat_hub.kill_prefix(&nkey)` cancels it cleanly.
    let custom_agent = if task.meta.agent_config.mode == ManagedTaskAgentMode::Custom {
        Some(&task.meta.agent_config)
    } else {
        None
    };
    let runner_name = runner_override
        .filter(|s| !s.trim().is_empty())
        .or_else(|| custom_agent.and_then(|c| c.agent.clone()).filter(|s| !s.trim().is_empty()))
        .unwrap_or_else(|| ws.dev_execution.default_agent.agent.clone());
    let model = model_override
        .filter(|s| !s.trim().is_empty())
        .or_else(|| custom_agent.and_then(|c| c.model.clone()).filter(|s| !s.trim().is_empty()))
        .or_else(|| ws.dev_execution.default_agent.model.clone());
    let thinking_level = thinking_override
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            custom_agent
                .and_then(|c| c.thinking_level.clone())
                .filter(|s| !s.trim().is_empty())
        })
        .or_else(|| match &node.participant {
            engineer_icm::model::ParticipantSpec::Agent { thinking_level, .. }
            | engineer_icm::model::ParticipantSpec::HumanAgent { thinking_level, .. } => {
                thinking_level.clone()
            }
            _ => None,
        })
        .or_else(|| ws.dev_execution.default_agent.thinking_level.clone());
    let session_id = format!(
        "{}:{}:{}:exec-{next_exec_attempt}",
        run.id, node.id, task.meta.id
    );
    let item_dir = store
        .run_dir(&run.work_item_id, &run.id)
        .map_err(icm_err_to_api)?;

    let cfg = ChatLaunchConfig {
        workspace: workspace.to_owned(),
        cwd: wt_dir,
        runner: runner_name,
        session_id: session_id.clone(),
        item_id: run.work_item_id.clone(),
        stage: Some(node.id.clone()),
        item_dir,
        artifacts_dir: ws.artifacts_dir.clone(),
        extra_source_dirs: Vec::new(),
        mention_targets: vec![(repo_name, repo_path)],
        mention_issue_cache: Arc::clone(&state.mention_issues),
        seed_prompt: Some(prompt),
        system_instruction: if snapshot.instruction_constraints.is_empty() {
            None
        } else {
            Some(snapshot.instruction_constraints.join("\n"))
        },
        resume: false,
        model,
        thinking_level,
        sql_mcp_enabled: false,
        sql_mcp_internal: false,
        agent_session_id: None,
    };

    let (_chat, mut turn_rx) = launch_headless_chat_with_turns(
        cfg,
        Arc::clone(&state.chat_hub),
        ChatApprovalLevel::AutoEdits,
    );

    let chat_key = ChatHub::key(workspace, &run.work_item_id, &session_id);
    let ws_name = workspace.to_owned();
    let wi_id = run.work_item_id.clone();
    let run_id = run.id.clone();
    let node_id = node.id.clone();
    let task_id = task.meta.id.clone();
    let state_clone = Arc::clone(&state);

    tokio::spawn(async move {
        let outcome = loop {
            match turn_rx.recv().await {
                Ok((active, status)) => {
                    if !active {
                        break Some(status);
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break None,
            }
        };

        let _ = state_clone.chat_hub.get(&chat_key);
        finalize_task_execution_callback(
            &state_clone,
            &ws_name,
            &wi_id,
            &run_id,
            &node_id,
            node_attempt,
            &task_id,
            next_exec_attempt,
            outcome,
        )
        .await;
    });

    Ok(record)
}

#[allow(clippy::too_many_arguments)]
async fn finalize_task_execution_callback(
    state: &AppState,
    workspace: &str,
    work_item_id: &str,
    run_id: &str,
    _node_id: &str,
    expected_executor_attempt: u32,
    task_id: &str,
    expected_task_exec_attempt: u32,
    outcome: Option<String>,
) {
    let Ok(ws) = load_ws(state, workspace) else {
        return;
    };
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let lkey = run_lock_key(workspace, work_item_id, run_id);
    let lock = state.icm.run_lock(&lkey).await;
    let _inproc = lock.lock().await;
    let Ok(_file_lock) = store.acquire_run_lock(work_item_id, run_id, RUN_LOCK_TIMEOUT_MS) else {
        return;
    };
    let Ok(mut exec_state) = store.load_execution_state(work_item_id, run_id) else {
        return;
    };

    // Best-effort diff stats capture before updating the execution record.
    let computed_stats = (|| -> Option<(TaskDiffStats, Vec<String>)> {
        let task = store.load_managed_task(work_item_id, run_id, task_id).ok()?;
        let rec = exec_state.tasks.get(task_id)?;
        let repo_name = rec.repo.as_deref().or(task.meta.target_repo.as_deref())?;
        let (repo_path, _) = resolve_ws_target(&ws, repo_name).ok()?;
        let trunk_branch = exec_state
            .trunks
            .get(repo_name)
            .map(|t| t.trunk_branch.clone())
            .unwrap_or_else(|| run_trunk_branch(run_id));
        let task_branch = rec
            .branch
            .clone()
            .unwrap_or_else(|| task_branch_name(run_id, task_id));
        let wt_dir = rec
            .worktree_path
            .as_deref()
            .map(PathBuf::from)
            .unwrap_or_else(|| task_worktree_dir(&repo_path, run_id, task_id));
        let git_dir = if wt_dir.exists() && wt_dir.join(".git").exists() {
            wt_dir.as_path()
        } else {
            repo_path.as_path()
        };
        let summary = crate::icm::git::compute_task_diff(
            git_dir,
            &trunk_branch,
            &task_branch,
            &task.meta.target_paths,
            &[],
        )
        .ok()?;
        Some((
            TaskDiffStats {
                files_changed: summary.files_changed,
                additions: summary.additions,
                deletions: summary.deletions,
            },
            summary.scope_violations,
        ))
    })();

    let Some(rec) = exec_state.tasks.get_mut(task_id) else {
        return;
    };
    // Reject stale callbacks from earlier retries or superseded node attempts.
    if rec.task_exec_attempt != expected_task_exec_attempt
        || rec.executor_attempt != expected_executor_attempt
        || rec.status != TaskExecStatus::Running
    {
        return;
    }

    if let Some((stats, _)) = computed_stats {
        rec.diff_stats = Some(stats);
    }

    let now = Utc::now();
    match outcome.as_deref() {
        Some("killed") => {
            rec.status = TaskExecStatus::Interrupted;
            rec.last_error = Some("execution cancelled".to_owned());
        }
        Some(err) if err.starts_with("error:") => {
            rec.status = TaskExecStatus::Failed;
            rec.last_error = Some(err.trim_start_matches("error:").to_owned());
        }
        _ => {
            rec.status = TaskExecStatus::AwaitingReview;
            rec.last_error = None;
        }
    }
    rec.updated_at = Some(now);
    exec_state.active = exec_state
        .tasks
        .values()
        .any(|r| r.status == TaskExecStatus::Running);
    let _ = store.save_execution_state(work_item_id, run_id, &exec_state);
}

/// Starts the standalone execution runner loop for `target_node_id` (or all
/// currently `Running` `Execution`-profile nodes in the run when `None`).
///
/// Registers cancellation handles under `node_lock_key(workspace, work_item_id, run_id, node_id)`
/// so rewind/join cancellation in `cleanup_superseded_execution` stops loops immediately.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn start_execution_loop(
    state: Arc<AppState>,
    workspace: String,
    work_item_id: String,
    run_id: String,
    target_node_id: Option<String>,
    runner_override: Option<String>,
    model_override: Option<String>,
    thinking_override: Option<String>,
) -> Result<ExecutionControlResponse, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);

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
    let tasks = store
        .list_managed_tasks(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;
    let mut exec_state = store
        .load_execution_state(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;

    let nodes_to_run: Vec<NodeDef> = match target_node_id.as_deref() {
        Some(nid) => {
            let node = wf
                .node(nid)
                .ok_or_else(|| {
                    ApiError::not_found(format!("Node '{nid}' not found in workflow '{}'", wf.id))
                })?
                .clone();
            if node.profile != ExecutionProfile::Execution {
                return Err(icm_err_to_api(IcmError::InvalidTransition(format!(
                    "node '{nid}' has profile {:?}; expected Execution",
                    node.profile
                ))));
            }
            vec![node]
        }
        None => wf
            .nodes
            .iter()
            .filter(|n| {
                n.profile == ExecutionProfile::Execution
                    && run
                        .latest_execution(&n.id)
                        .is_some_and(|e| e.status == NodeExecStatus::Running)
            })
            .cloned()
            .collect(),
    };

    if nodes_to_run.is_empty() {
        return Err(icm_err_to_api(IcmError::InvalidTransition(
            "no running Execution-profile node found for this run".to_owned(),
        )));
    }

    let mut scheduled = Vec::new();
    for node in &nodes_to_run {
        let Some(latest) = run.latest_execution(&node.id) else {
            continue;
        };
        if latest.status != NodeExecStatus::Running {
            continue;
        }
        let policy = node.task_policy.managed_tasks.as_ref();
        let task_group = policy.and_then(|p| p.task_group.as_deref());
        let max_parallel = policy
            .map(|p| p.max_parallel_tasks.max(1))
            .unwrap_or(ws.dev_execution.max_parallel_tasks.max(1));

        let picked = select_eligible_tasks(
            &tasks,
            &exec_state,
            &node.id,
            task_group,
            run.epoch,
            max_parallel,
        );
        scheduled.extend(picked);

        let cancel_key = node_lock_key(&workspace, &work_item_id, &run_id, &node.id);
        let rx = state.icm.register_runner_cancel(&cancel_key).await;
        spawn_node_runner_loop(
            Arc::clone(&state),
            workspace.clone(),
            work_item_id.clone(),
            run_id.clone(),
            node.id.clone(),
            latest.attempt,
            cancel_key,
            rx,
            runner_override.clone(),
            model_override.clone(),
            thinking_override.clone(),
        );
    }

    exec_state.active = true;
    store
        .save_execution_state(&work_item_id, &run_id, &exec_state)
        .map_err(icm_err_to_api)?;

    Ok(ExecutionControlResponse {
        active: true,
        node_id: target_node_id,
        scheduled_tasks: scheduled,
        message: "Execution runner started".to_owned(),
    })
}

/// Stops active execution runner loop(s) and cancels running task chat sessions.
pub(crate) async fn stop_execution_loop(
    state: Arc<AppState>,
    workspace: String,
    work_item_id: String,
    run_id: String,
    target_node_id: Option<String>,
) -> Result<ExecutionControlResponse, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);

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
    let mut exec_state = store
        .load_execution_state(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;

    let now = Utc::now();
    match target_node_id.as_deref() {
        Some(nid) => {
            let nkey = node_lock_key(&workspace, &work_item_id, &run_id, nid);
            state.icm.cancel_runner(&nkey).await;
            state.chat_hub.kill_prefix(&format!("{nkey}:"));
            for rec in exec_state.tasks.values_mut() {
                if rec.status == TaskExecStatus::Running
                    && rec.executor_node_id.as_deref() == Some(nid)
                {
                    rec.status = TaskExecStatus::Interrupted;
                    rec.last_error = Some("execution stopped by user".to_owned());
                    rec.updated_at = Some(now);
                }
            }
        }
        None => {
            state.icm.cancel_runner(&lkey).await;
            for node in &wf.nodes {
                let nkey = node_lock_key(&workspace, &work_item_id, &run_id, &node.id);
                state.icm.cancel_runner(&nkey).await;
                state.chat_hub.kill_prefix(&format!("{nkey}:"));
            }
            for rec in exec_state.tasks.values_mut() {
                if rec.status == TaskExecStatus::Running {
                    rec.status = TaskExecStatus::Interrupted;
                    rec.last_error = Some("execution stopped by user".to_owned());
                    rec.updated_at = Some(now);
                }
            }
        }
    }

    exec_state.active = exec_state
        .tasks
        .values()
        .any(|r| r.status == TaskExecStatus::Running);
    store
        .save_execution_state(&work_item_id, &run_id, &exec_state)
        .map_err(icm_err_to_api)?;

    Ok(ExecutionControlResponse {
        active: exec_state.active,
        node_id: target_node_id,
        scheduled_tasks: Vec::new(),
        message: "Execution runner stopped".to_owned(),
    })
}

#[allow(clippy::too_many_arguments)]
fn spawn_node_runner_loop(
    state: Arc<AppState>,
    workspace: String,
    work_item_id: String,
    run_id: String,
    node_id: String,
    expected_node_attempt: u32,
    cancel_key: String,
    mut cancel_rx: watch::Receiver<bool>,
    runner_override: Option<String>,
    model_override: Option<String>,
    thinking_override: Option<String>,
) {
    tokio::spawn(async move {
        loop {
            if *cancel_rx.borrow() {
                break;
            }

            let keep_going = runner_loop_tick(
                Arc::clone(&state),
                &workspace,
                &work_item_id,
                &run_id,
                &node_id,
                expected_node_attempt,
                runner_override.as_deref(),
                model_override.as_deref(),
                thinking_override.as_deref(),
            )
            .await;

            if !keep_going {
                break;
            }

            tokio::select! {
                _ = cancel_rx.changed() => {
                    if *cancel_rx.borrow() {
                        break;
                    }
                }
                () = tokio::time::sleep(Duration::from_millis(RUNNER_POLL_INTERVAL_MS)) => {}
            }
        }
        state.icm.clear_runner_cancel(&cancel_key, &cancel_rx).await;
    });
}

#[allow(clippy::too_many_arguments)]
async fn runner_loop_tick(
    state: Arc<AppState>,
    workspace: &str,
    work_item_id: &str,
    run_id: &str,
    node_id: &str,
    expected_node_attempt: u32,
    runner_override: Option<&str>,
    model_override: Option<&str>,
    thinking_override: Option<&str>,
) -> bool {
    let Ok(ws) = load_ws(&state, workspace) else {
        return false;
    };
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let lkey = run_lock_key(workspace, work_item_id, run_id);
    let lock = state.icm.run_lock(&lkey).await;
    let _inproc = lock.lock().await;
    let Ok(_file_lock) = store.acquire_run_lock(work_item_id, run_id, RUN_LOCK_TIMEOUT_MS) else {
        return true;
    };

    let Ok(run) = store.load_run(work_item_id, run_id) else {
        return false;
    };
    let Some(latest) = run.latest_execution(node_id) else {
        return false;
    };
    if latest.attempt != expected_node_attempt || latest.status != NodeExecStatus::Running {
        return false;
    }

    let Ok(wf) = store.load_workflow_version(run.workflow_scope, &run.workflow_id, run.workflow_version) else {
        return false;
    };
    let Some(node) = wf.node(node_id) else {
        return false;
    };
    let Ok(mut tasks) = store.list_managed_tasks(work_item_id, run_id) else {
        return false;
    };
    let Ok(mut exec_state) = store.load_execution_state(work_item_id, run_id) else {
        return false;
    };

    let policy = node.task_policy.managed_tasks.as_ref();
    let task_group = policy.and_then(|p| p.task_group.as_deref());
    let max_parallel = policy
        .map(|p| p.max_parallel_tasks.max(1))
        .unwrap_or(ws.dev_execution.max_parallel_tasks.max(1));

    let eligible = select_eligible_tasks(
        &tasks,
        &exec_state,
        node_id,
        task_group,
        run.epoch,
        max_parallel,
    );

    let mut launched_any = false;
    for task_id in eligible {
        if let Some(task) = tasks.iter_mut().find(|t| t.meta.id == task_id) {
            if launch_task_execution(
                Arc::clone(&state),
                workspace,
                &ws,
                &store,
                &run,
                node,
                expected_node_attempt,
                task,
                &mut exec_state,
                runner_override.map(str::to_owned),
                model_override.map(str::to_owned),
                thinking_override.map(str::to_owned),
            )
            .is_ok()
            {
                launched_any = true;
            }
        }
    }

    let still_running = exec_state
        .tasks
        .values()
        .any(|r| r.status == TaskExecStatus::Running && r.executor_node_id.as_deref() == Some(node_id));

    if !launched_any && !still_running {
        exec_state.active = exec_state
            .tasks
            .values()
            .any(|r| r.status == TaskExecStatus::Running);
        let _ = store.save_execution_state(work_item_id, run_id, &exec_state);
        return false;
    }

    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use engineer_icm::model::{
        DriftPolicy, ManagedTaskMeta, ManagedTaskPriority, ResolvedTarget, TargetAccessMode,
    };
    use std::fs;
    use std::process::Command;
    use tempfile::TempDir;

    #[expect(clippy::too_many_arguments, reason = "test fixture builder for ManagedTask")]
    fn make_task(
        id: &str,
        status: ManagedTaskStatus,
        priority: ManagedTaskPriority,
        origin_epoch: u32,
        retained_in_epoch: Option<u32>,
        executor_node_id: Option<&str>,
        task_group: Option<&str>,
        depends_on: &[&str],
        target_repo: Option<&str>,
        target_paths: &[&str],
    ) -> ManagedTask {
        let now = Utc::now();
        ManagedTask {
            meta: ManagedTaskMeta {
                id: id.to_owned(),
                title: format!("Task {id}"),
                status,
                priority,
                severity: engineer_icm::model::ManagedTaskSeverity::Minor,
                order: None,
                auto_work: true,
                agent_config: engineer_icm::model::ManagedTaskAgentConfig::default(),
                origin_node_id: "plan".to_owned(),
                origin_attempt: 1,
                origin_epoch,
                executor_node_id: executor_node_id.map(str::to_owned),
                task_group: task_group.map(str::to_owned),
                target_repo: target_repo.map(str::to_owned),
                target_paths: target_paths.iter().map(|s| (*s).to_owned()).collect(),
                depends_on: depends_on.iter().map(|s| (*s).to_owned()).collect(),
                retained_in_epoch,
                scope_exceptions: Vec::new(),
                created_at: now,
                updated_at: now,
            },
            body: format!("Implement {id}."),
        }
    }

    fn make_snapshot(targets: Vec<ResolvedTarget>, hard_excluded: &[&str]) -> ContextSnapshot {
        ContextSnapshot {
            node_id: "backend_dev".to_owned(),
            attempt: 1,
            epoch: 1,
            fresh_session: true,
            session_isolation: EnforcementLevel::Enforced,
            drift_policy: DriftPolicy::WarnAndContinue,
            artifact_write_enforcement: EnforcementLevel::Enforced,
            reference_allowlist_enforcement: EnforcementLevel::Enforced,
            fs_isolation_enforcement: EnforcementLevel::Advisory,
            policy_keys: Vec::new(),
            mounted_files: Vec::new(),
            reference_files: Vec::new(),
            excluded_paths: vec!["target/**".to_owned()],
            hard_excluded_paths: hard_excluded.iter().map(|s| (*s).to_owned()).collect(),
            targets,
            instruction_constraints: vec!["Keep changes minimal".to_owned()],
            inputs: Vec::new(),
            resolved_at: Utc::now(),
        }
    }

    #[test]
    fn select_eligible_tasks_enforces_task_group_isolation_deps_epoch_and_parallel_cap() {
        let tasks = vec![
            make_task(
                "be-low",
                ManagedTaskStatus::Open,
                ManagedTaskPriority::Low,
                1,
                None,
                None,
                Some("backend"),
                &[],
                Some("api"),
                &["src/low.rs"],
            ),
            make_task(
                "be-crit",
                ManagedTaskStatus::Assigned,
                ManagedTaskPriority::Critical,
                1,
                None,
                None,
                Some("backend"),
                &[],
                Some("api"),
                &["src/crit.rs"],
            ),
            make_task(
                "be-dep-blocked",
                ManagedTaskStatus::Open,
                ManagedTaskPriority::Critical,
                2,
                None,
                None,
                Some("backend"),
                &["be-done"],
                Some("api"),
                &["src/dep.rs"],
            ),
            make_task(
                "be-dep-waiting",
                ManagedTaskStatus::Open,
                ManagedTaskPriority::Critical,
                2,
                None,
                None,
                Some("backend"),
                &["be-low"],
                Some("api"),
                &["src/wait.rs"],
            ),
            make_task(
                "be-reconcile",
                ManagedTaskStatus::ReconciliationRequired,
                ManagedTaskPriority::Critical,
                2,
                Some(2),
                None,
                Some("backend"),
                &[],
                Some("api"),
                &["src/rec.rs"],
            ),
            make_task(
                "be-stale-epoch",
                ManagedTaskStatus::Open,
                ManagedTaskPriority::Critical,
                1,
                None,
                None,
                Some("backend"),
                &[],
                Some("api"),
                &["src/old.rs"],
            ),
            make_task(
                "be-retained",
                ManagedTaskStatus::Open,
                ManagedTaskPriority::High,
                1,
                Some(2),
                None,
                Some("backend"),
                &[],
                Some("api"),
                &["src/ret.rs"],
            ),
            make_task(
                "be-done",
                ManagedTaskStatus::Done,
                ManagedTaskPriority::Medium,
                1,
                Some(2),
                None,
                Some("backend"),
                &[],
                Some("api"),
                &["src/done.rs"],
            ),
            make_task(
                "fe-1",
                ManagedTaskStatus::Open,
                ManagedTaskPriority::Critical,
                2,
                None,
                Some("frontend_dev"),
                Some("frontend"),
                &[],
                Some("web"),
                &["src/app.tsx"],
            ),
            make_task(
                "be-running",
                ManagedTaskStatus::Open,
                ManagedTaskPriority::Critical,
                2,
                None,
                Some("backend_dev"),
                Some("backend"),
                &[],
                Some("api"),
                &["src/run.rs"],
            ),
            make_task(
                "be-merged",
                ManagedTaskStatus::Open,
                ManagedTaskPriority::Critical,
                2,
                None,
                Some("backend_dev"),
                Some("backend"),
                &[],
                Some("api"),
                &["src/merged.rs"],
            ),
        ];

        let mut exec = RunExecutionState::default();
        exec.tasks.insert(
            "be-running".to_owned(),
            TaskExecRecord {
                task_id: "be-running".to_owned(),
                status: TaskExecStatus::Running,
                task_exec_attempt: 1,
                executor_attempt: 1,
                executor_node_id: Some("backend_dev".to_owned()),
                repo: Some("api".to_owned()),
                branch: None,
                worktree_path: None,
                dirty_worktree: false,
                existing_commits: Vec::new(),
                scope_violations: Vec::new(),
                diff_stats: None,
                last_error: None,
                updated_at: None,
            },
        );
        exec.tasks.insert(
            "be-merged".to_owned(),
            TaskExecRecord {
                task_id: "be-merged".to_owned(),
                status: TaskExecStatus::Merged,
                task_exec_attempt: 1,
                executor_attempt: 1,
                executor_node_id: Some("backend_dev".to_owned()),
                repo: Some("api".to_owned()),
                branch: None,
                worktree_path: None,
                dirty_worktree: false,
                existing_commits: Vec::new(),
                scope_violations: Vec::new(),
                diff_stats: None,
                last_error: None,
                updated_at: None,
            },
        );

        // Epoch 2, max_parallel = 3, with 1 already Running => capacity 2.
        let picked =
            select_eligible_tasks(&tasks, &exec, "backend_dev", Some("backend"), 2, 3);
        assert_eq!(picked, vec!["be-dep-blocked", "be-retained"]);

        // Frontend group only claims frontend tasks, never backend tasks.
        let fe_picked =
            select_eligible_tasks(&tasks, &exec, "frontend_dev", Some("frontend"), 2, 2);
        assert_eq!(fe_picked, vec!["fe-1"]);

        // max_parallel = 1 when 1 is already Running => capacity 0.
        let capped =
            select_eligible_tasks(&tasks, &exec, "backend_dev", Some("backend"), 2, 1);
        assert!(capped.is_empty());

        // Without task_group, matches executor_node_id strictly.
        let mut by_exec = tasks;
        by_exec.push(make_task(
            "be-direct",
            ManagedTaskStatus::Open,
            ManagedTaskPriority::Medium,
            2,
            None,
            Some("backend_dev"),
            None,
            &[],
            Some("api"),
            &["src/direct.rs"],
        ));
        let direct = select_eligible_tasks(&by_exec, &exec, "backend_dev", None, 2, 3);
        assert_eq!(direct, vec!["be-direct"]);
    }

    #[test]
    fn select_eligible_tasks_respects_auto_work_severity_and_order() {
        let mut t_manual = make_task(
            "t-manual",
            ManagedTaskStatus::Open,
            ManagedTaskPriority::Critical,
            1,
            None,
            Some("dev"),
            None,
            &[],
            Some("api"),
            &["src/a.rs"],
        );
        t_manual.meta.auto_work = false;

        let mut t_minor_ord1 = make_task(
            "t-minor-1",
            ManagedTaskStatus::Open,
            ManagedTaskPriority::High,
            1,
            None,
            Some("dev"),
            None,
            &[],
            Some("api"),
            &["src/b.rs"],
        );
        t_minor_ord1.meta.severity = engineer_icm::model::ManagedTaskSeverity::Minor;
        t_minor_ord1.meta.order = Some(1);

        let mut t_major_ord2 = make_task(
            "t-major-2",
            ManagedTaskStatus::Open,
            ManagedTaskPriority::High,
            1,
            None,
            Some("dev"),
            None,
            &[],
            Some("api"),
            &["src/c.rs"],
        );
        t_major_ord2.meta.severity = engineer_icm::model::ManagedTaskSeverity::Major;
        t_major_ord2.meta.order = Some(2);

        let mut t_minor_unord = make_task(
            "t-minor-unord",
            ManagedTaskStatus::Open,
            ManagedTaskPriority::High,
            1,
            None,
            Some("dev"),
            None,
            &[],
            Some("api"),
            &["src/d.rs"],
        );
        t_minor_unord.meta.severity = engineer_icm::model::ManagedTaskSeverity::Minor;
        t_minor_unord.meta.order = None;

        let mut t_minor_ord0 = t_minor_ord1.clone();
        t_minor_ord0.meta.id = "t-minor-0".to_owned();
        t_minor_ord0.meta.order = Some(0);

        let picked = select_eligible_tasks(
            &[t_manual, t_minor_unord, t_minor_ord1, t_major_ord2, t_minor_ord0],
            &RunExecutionState::default(),
            "dev",
            None,
            1,
            10,
        );
        assert_eq!(
            picked,
            vec!["t-major-2", "t-minor-0", "t-minor-1", "t-minor-unord"]
        );
    }

    #[test]
    fn build_task_prompt_validates_target_subset_and_scopes_prompt() {
        let targets = vec![ResolvedTarget {
            repo: "api".to_owned(),
            mode: TargetAccessMode::ReadWrite,
            allowed_paths: vec!["src/backend/**".to_owned()],
            excluded_paths: vec![".env".to_owned(), "secrets/**".to_owned()],
            clamped_by_profile: false,
            enforcement: EnforcementLevel::Advisory,
        }];
        let snapshot = make_snapshot(targets, &[".env", "secrets/**"]);

        let ok_task = make_task(
            "t-ok",
            ManagedTaskStatus::Open,
            ManagedTaskPriority::High,
            1,
            None,
            Some("backend_dev"),
            Some("backend"),
            &[],
            Some("api"),
            &["src/backend/mod.rs"],
        );
        let prompt = build_task_prompt(&ok_task, &snapshot, "icm/run-1/t-ok").expect("valid prompt");
        assert!(prompt.contains("src/backend/mod.rs"));
        assert!(prompt.contains("icm/run-1/t-ok"));
        assert!(prompt.contains(".env"));
        assert!(prompt.contains("Keep changes minimal"));

        let bad_scope = make_task(
            "t-bad",
            ManagedTaskStatus::Open,
            ManagedTaskPriority::High,
            1,
            None,
            Some("backend_dev"),
            Some("backend"),
            &[],
            Some("api"),
            &["src/frontend/app.tsx"],
        );
        assert!(matches!(
            build_task_prompt(&bad_scope, &snapshot, "icm/run-1/t-bad"),
            Err(IcmError::ScopeViolation(_))
        ));

        let bad_exclude = make_task(
            "t-env",
            ManagedTaskStatus::Open,
            ManagedTaskPriority::High,
            1,
            None,
            Some("backend_dev"),
            Some("backend"),
            &[],
            Some("api"),
            &[".env"],
        );
        assert!(matches!(
            build_task_prompt(&bad_exclude, &snapshot, "icm/run-1/t-env"),
            Err(IcmError::ScopeViolation(_))
        ));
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

    #[test]
    fn inspect_interrupted_task_worktree_populates_dirty_and_commits() {
        let tmp = TempDir::new().expect("tempdir");
        let repo = tmp.path().join("repo");
        fs::create_dir_all(&repo).expect("mkdir");
        git(&repo, &["init", "-b", "main"]);
        git(&repo, &["config", "user.name", "ICM Test"]);
        git(&repo, &["config", "user.email", "icm@example.com"]);
        fs::write(repo.join("README.md"), "init\n").expect("write");
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-m", "initial"]);

        let trunk = run_trunk_branch("run-1");
        let branch = task_branch_name("run-1", "t-1");
        let wt = task_worktree_dir(&repo, "run-1", "t-1");
        ensure_run_trunk(&repo, "main", &trunk).expect("trunk");
        create_task_worktree(&repo, &trunk, &branch, &wt).expect("worktree");

        fs::write(wt.join("part1.rs"), "pub fn a() {}\n").expect("write part1");
        git(&wt, &["add", "part1.rs"]);
        git(&wt, &["commit", "-m", "partial commit"]);
        fs::write(wt.join("wip.rs"), "pub fn wip() {}\n").expect("write wip");

        let mut rec = TaskExecRecord {
            task_id: "t-1".to_owned(),
            status: TaskExecStatus::Interrupted,
            task_exec_attempt: 1,
            executor_attempt: 1,
            executor_node_id: Some("backend_dev".to_owned()),
            repo: Some("api".to_owned()),
            branch: Some(branch),
            worktree_path: None,
            dirty_worktree: false,
            existing_commits: Vec::new(),
            scope_violations: Vec::new(),
            diff_stats: None,
            last_error: None,
            updated_at: None,
        };

        let insp = inspect_interrupted_task_worktree(&repo, "run-1", "t-1", &trunk, &mut rec)
            .expect("inspect");
        assert!(insp.exists);
        assert!(rec.dirty_worktree);
        assert_eq!(rec.existing_commits.len(), 1);
        assert!(rec.existing_commits[0].contains("partial commit"));
        assert_eq!(
            rec.worktree_path.as_deref(),
            Some(wt.to_string_lossy().as_ref())
        );
    }
}
