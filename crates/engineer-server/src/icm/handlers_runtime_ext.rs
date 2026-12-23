//! Extended runtime endpoints for ICM:
//! - Workspace catalog (targets, agents, context resources) for UI pickers.
//! - Interactive `ChatHub` WebSocket sessions for `Agent` / `HumanAgent` cognitive nodes.
//! - Live `ChatHub` WebSocket attachment for running `ManagedTask` coding sessions.
//! - Safe `Automation` capability executor (`VerifyTarget` & `AllowedCommand`).
//!
//! Intentionally decoupled from legacy `crate::orchestrator` and `Stage`/`Gate`.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;

use axum::extract::{Path as AxumPath, Query, State, WebSocketUpgrade};
use axum::response::Response;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::Utc;
use engineer_core::config::{GlobalConfig, WorkspaceConfig};
use engineer_core::rag::ContextResourcesRegistry;
use engineer_icm::context::{resolve_context_snapshot, ResolveContextInput};
use engineer_icm::engine::runtime::{complete_node_with_trunks, CompleteNodeInput};
use engineer_icm::error::IcmError;
use engineer_icm::model::{
    AutomationCapability, ContextSnapshot, EnforcementLevel, ExecutionProfile, NodeDef,
    NodeExecStatus, WorkflowRun,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::chat::{self, ChatHub, ChatLaunchConfig};
use crate::http::ApiError;
use crate::icm::dto::{RunDetailDto, RunLookupQuery};
use crate::icm::handlers_runs::{
    build_run_detail, compute_artifact_digests, load_pinned_policies_for_node,
    resolve_work_item_id, run_lock_key, verify_latest_attempt, RUN_LOCK_TIMEOUT_MS,
};
use crate::icm::{icm_err_to_api, repo_roots_for};
use crate::{load_ws, AppState};

const SAFE_AUTOMATION_BINARIES: &[&str] = &[
    "cargo", "npm", "npx", "pnpm", "yarn", "pytest", "python3", "go", "make",
];

#[derive(Debug, Clone, Serialize)]
pub(crate) struct CatalogTargetDto {
    pub name: String,
    pub path: String,
    pub base_branch: String,
    pub has_verify_cmd: bool,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct CatalogAgentDto {
    pub id: String,
    pub label: String,
    pub enabled: bool,
    pub default_model: Option<String>,
    pub default_thinking_level: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct CatalogResourceDto {
    pub id: String,
    pub name: String,
    pub path: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct WorkspaceCatalogDto {
    pub workspace: String,
    pub default_runner: String,
    pub default_model: Option<String>,
    pub targets: Vec<CatalogTargetDto>,
    pub agents: Vec<CatalogAgentDto>,
    pub context_resources: Vec<CatalogResourceDto>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct NodeChatQuery {
    #[serde(default)]
    pub work_item_id: Option<String>,
    pub attempt: u32,
    #[serde(default)]
    pub runner: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub thinking_level: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct RunAutomationRequest {
    pub expected_attempt: u32,
    #[serde(default)]
    pub actor_id: Option<String>,
    #[serde(default)]
    pub actor_role: Option<String>,
}

#[derive(Debug, Serialize)]
pub(crate) struct RunAutomationResponse {
    pub exit_code: i32,
    pub succeeded: bool,
    pub artifact_path: String,
    pub output_preview: String,
    pub run: RunDetailDto,
}

pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/icm/workspaces/{workspace}/catalog", get(get_catalog))
        .route(
            "/api/icm/workspaces/{workspace}/runs/{run_id}/nodes/{node_id}/chat",
            get(ws_node_chat),
        )
        .route(
            "/api/icm/workspaces/{workspace}/runs/{run_id}/tasks/{task_id}/chat",
            get(ws_task_chat),
        )
        .route(
            "/api/icm/workspaces/{workspace}/runs/{run_id}/nodes/{node_id}/run-automation",
            post(run_automation_handler),
        )
}

async fn get_catalog(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
) -> Result<Json<WorkspaceCatalogDto>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let global = GlobalConfig::load(&state.global_config_path).unwrap_or_default();

    let targets = ws
        .targets
        .iter()
        .map(|t| CatalogTargetDto {
            name: t.name.clone(),
            path: t.path.display().to_string(),
            base_branch: t.base_branch.clone(),
            has_verify_cmd: t
                .verify_cmd
                .as_deref()
                .is_some_and(|cmd| !cmd.trim().is_empty()),
        })
        .collect();

    let agents = [
        ("claude", "Claude Code"),
        ("codex", "Codex"),
        ("gemini", "Gemini CLI"),
        ("opencode", "OpenCode"),
    ]
    .into_iter()
    .map(|(id, label)| CatalogAgentDto {
        id: id.to_owned(),
        label: label.to_owned(),
        enabled: global.agents.is_enabled(id),
        default_model: global.agents.default_models.get(id).cloned(),
        default_thinking_level: global.agents.default_thinking_levels.get(id).cloned(),
    })
    .collect();

    let context_resources = ContextResourcesRegistry::load(&ws)
        .map(|reg| {
            reg.entries
                .into_iter()
                .map(|r| CatalogResourceDto {
                    id: r.id,
                    name: r.display_name,
                    path: r.path.display().to_string(),
                    status: format!("{:?}", r.status).to_lowercase(),
                })
                .collect()
        })
        .unwrap_or_default();

    Ok(Json(WorkspaceCatalogDto {
        workspace: ws.id,
        default_runner: ws.dev_execution.default_agent.agent,
        default_model: ws.dev_execution.default_agent.model,
        targets,
        agents,
        context_resources,
    }))
}

fn build_node_system_instruction(
    run: &WorkflowRun,
    node: &NodeDef,
    attempt: u32,
    snapshot: &ContextSnapshot,
) -> String {
    let mut out = String::new();
    out.push_str(&format!(
        "You are operating on an ICM workflow node.\n\
         - Work Item ID: `{}`\n\
         - Run ID: `{}`\n\
         - Node ID: `{}` ({})\n\
         - Attempt: `{}` (Epoch `{}`)\n\
         - Execution Profile: `{:?}`\n\n",
        run.work_item_id, run.id, node.id, node.name, attempt, run.epoch, node.profile
    ));

    if !node.instructions.trim().is_empty() {
        out.push_str("## Node Instructions\n");
        out.push_str(node.instructions.trim());
        out.push_str("\n\n");
    }

    if !node.instruction_constraints.is_empty() {
        out.push_str("## Behavioral Constraints\n");
        for c in &node.instruction_constraints {
            out.push_str(&format!("- {c}\n"));
        }
        out.push('\n');
    }

    if !snapshot.mounted_files.is_empty() {
        out.push_str("## Mounted Context Files (Read Directly)\n");
        for f in &snapshot.mounted_files {
            out.push_str(&format!("- {} ({})\n", f.logical_source, f.resolved_path));
        }
        out.push('\n');
    }

    if !snapshot.reference_files.is_empty() {
        out.push_str("## On-Demand Reference Files (Use `icm_read_reference` when needed)\n");
        for f in &snapshot.reference_files {
            out.push_str(&format!("- {}\n", f.logical_source));
        }
        out.push('\n');
    }

    if !snapshot.hard_excluded_paths.is_empty() {
        out.push_str("## Hard-Excluded Patterns (Do NOT access)\n");
        for p in &snapshot.hard_excluded_paths {
            out.push_str(&format!("- `{p}`\n"));
        }
        out.push('\n');
    }

    if !node.outputs.is_empty() {
        out.push_str("## Required Output Artifacts\n");
        for o in &node.outputs {
            let req = if o.required { "required" } else { "optional" };
            out.push_str(&format!("- `{}` ({req}): {}\n", o.path, o.description));
        }
        out.push('\n');
    }

    out.push_str(&format!(
        "## ICM MCP Tools for This Attempt\n\
         - Submit artifacts with `icm_submit_artifact(work_item_id=\"{}\", run_id=\"{}\", node_id=\"{}\", expected_attempt={}, path=..., content=...)`\n\
         - Need a human decision? Call `icm_request_human_input(work_item_id=\"{}\", run_id=\"{}\", node_id=\"{}\", expected_attempt={}, question=...)`\n\
         - Complete this node with `icm_complete_node(work_item_id=\"{}\", run_id=\"{}\", node_id=\"{}\", expected_attempt={}, outcome=..., summary=...)`\n",
        run.work_item_id,
        run.id,
        node.id,
        attempt,
        run.work_item_id,
        run.id,
        node.id,
        attempt,
        run.work_item_id,
        run.id,
        node.id,
        attempt,
    ));

    out
}

async fn ws_node_chat(
    ws_upgrade: WebSocketUpgrade,
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id, node_id)): AxumPath<(String, String, String)>,
    Query(q): Query<NodeChatQuery>,
) -> Result<Response, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, q.work_item_id.as_deref())?;
    let run = store.load_run(&work_item_id, &run_id).map_err(icm_err_to_api)?;
    let wf = store
        .load_workflow_version(run.workflow_scope, &run.workflow_id, run.workflow_version)
        .map_err(icm_err_to_api)?;
    let node = wf
        .node(&node_id)
        .ok_or_else(|| ApiError::not_found(format!("Node `{node_id}` not found in workflow")))?;

    verify_latest_attempt(&run, &node_id, q.attempt)?;

    let session_id = format!("{run_id}:{node_id}:attempt-{}", q.attempt);
    let chat_key = ChatHub::key(&ws.id, &work_item_id, &session_id);
    if let Some(running) = state.chat_hub.get(&chat_key) {
        let ws_name = ws.id.clone();
        return Ok(ws_upgrade.on_upgrade(move |socket| {
            chat::attach_chat_socket(socket, running, ws_name, work_item_id)
        }));
    }

    let snapshot = match store.load_context_snapshot(&work_item_id, &run_id, &node_id, q.attempt) {
        Ok(snap) => snap,
        Err(_) => {
            let policies = load_pinned_policies_for_node(&store, &run, node).map_err(icm_err_to_api)?;
            let run_dir = store.run_dir(&work_item_id, &run_id).map_err(icm_err_to_api)?;
            let wi_dir = store.work_item_dir(&work_item_id).map_err(icm_err_to_api)?;
            let repo_roots = repo_roots_for(&ws);
            resolve_context_snapshot(ResolveContextInput {
                artifacts_dir: &ws.artifacts_dir,
                work_item_dir: &wi_dir,
                run_dir: &run_dir,
                run: &run,
                node,
                attempt: q.attempt,
                epoch: run.epoch,
                policies: &policies,
                repo_roots: &repo_roots,
                session_isolation: EnforcementLevel::Enforced,
                now: Utc::now(),
            })
            .map_err(icm_err_to_api)?
        }
    };

    let runner = q
        .runner
        .filter(|s| !s.trim().is_empty())
        .or_else(|| match &node.participant {
            engineer_icm::model::ParticipantSpec::Agent { runner, .. }
            | engineer_icm::model::ParticipantSpec::HumanAgent { runner, .. }
                if !runner.trim().is_empty() =>
            {
                Some(runner.clone())
            }
            _ => None,
        })
        .unwrap_or_else(|| ws.dev_execution.default_agent.agent.clone());

    let model = q
        .model
        .filter(|s| !s.trim().is_empty())
        .or_else(|| match &node.participant {
            engineer_icm::model::ParticipantSpec::Agent { model, .. }
            | engineer_icm::model::ParticipantSpec::HumanAgent { model, .. } => model.clone(),
            _ => None,
        })
        .or_else(|| ws.dev_execution.default_agent.model.clone());

    let thinking_level = q
        .thinking_level
        .filter(|s| !s.trim().is_empty())
        .or_else(|| match &node.participant {
            engineer_icm::model::ParticipantSpec::Agent { thinking_level, .. }
            | engineer_icm::model::ParticipantSpec::HumanAgent { thinking_level, .. } => {
                thinking_level.clone()
            }
            _ => None,
        })
        .or_else(|| ws.dev_execution.default_agent.thinking_level.clone());

    let item_dir = store.run_dir(&work_item_id, &run_id).map_err(icm_err_to_api)?;
    let cwd = ws
        .targets
        .first()
        .map(|t| t.path.clone())
        .unwrap_or_else(|| item_dir.clone());
    let mention_targets = ws
        .targets
        .iter()
        .map(|t| (t.name.clone(), t.path.clone()))
        .collect();
    let system_instruction = build_node_system_instruction(&run, node, q.attempt, &snapshot);

    let cfg = ChatLaunchConfig {
        workspace: ws.id.clone(),
        cwd,
        runner,
        session_id,
        item_id: work_item_id,
        stage: Some(node.id.clone()),
        item_dir,
        artifacts_dir: ws.artifacts_dir.clone(),
        extra_source_dirs: Vec::new(),
        mention_targets,
        mention_issue_cache: Arc::clone(&state.mention_issues),
        seed_prompt: None,
        system_instruction: Some(system_instruction),
        resume: false,
        model,
        thinking_level,
        sql_mcp_enabled: false,
        sql_mcp_internal: false,
        agent_session_id: None,
    };

    let hub = Arc::clone(&state.chat_hub);
    Ok(ws_upgrade.on_upgrade(move |socket| chat::handle_chat_socket(socket, cfg, hub)))
}

async fn ws_task_chat(
    ws_upgrade: WebSocketUpgrade,
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id, task_id)): AxumPath<(String, String, String)>,
    Query(q): Query<RunLookupQuery>,
) -> Result<Response, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, q.work_item_id.as_deref())?;
    let exec_state = store
        .load_execution_state(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;
    let record = exec_state
        .tasks
        .get(&task_id)
        .ok_or_else(|| ApiError::not_found(format!("No execution record for task `{task_id}`")))?;
    let exec_node_id = record
        .executor_node_id
        .as_deref()
        .ok_or_else(|| ApiError::not_found(format!("Task `{task_id}` has no executor node")))?;
    let sid = format!(
        "{run_id}:{exec_node_id}:{task_id}:exec-{}",
        record.task_exec_attempt
    );
    let chat_key = ChatHub::key(&ws.id, &work_item_id, &sid);
    let running = state.chat_hub.get(&chat_key).ok_or_else(|| {
        ApiError::not_found(format!(
            "Live chat session `{sid}` for task `{task_id}` is not currently running"
        ))
    })?;
    let ws_name = ws.id.clone();
    Ok(ws_upgrade.on_upgrade(move |socket| {
        chat::attach_chat_socket(socket, running, ws_name, work_item_id)
    }))
}

fn execute_automation_capability(
    ws: &WorkspaceConfig,
    run_dir: &Path,
    cap: &AutomationCapability,
) -> Result<(i32, String, String), ApiError> {
    match cap {
        AutomationCapability::VerifyTarget { repo } => {
            let target = ws
                .targets
                .iter()
                .find(|t| t.name == *repo)
                .ok_or_else(|| ApiError::bad_request(format!("Target repository `{repo}` not found")))?;
            let cmd = target
                .verify_cmd
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    ApiError::bad_request(format!(
                        "Target repository `{repo}` has no `verify_cmd` configured in workspace settings"
                    ))
                })?;
            let output = Command::new("sh")
                .arg("-c")
                .arg(cmd)
                .current_dir(&target.path)
                .output()
                .map_err(|err| ApiError::internal(format!("Failed to execute verify_cmd: {err}")))?;
            let code = output.status.code().unwrap_or(-1);
            let combined = format!(
                "# Automation Evidence: VerifyTarget (`{repo}`)\n\n\
                 - Command: `{cmd}`\n\
                 - Exit code: `{code}`\n\n\
                 ## Stdout\n```\n{}\n```\n\n\
                 ## Stderr\n```\n{}\n```\n",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            );
            Ok((code, cmd.to_owned(), combined))
        }
        AutomationCapability::AllowedCommand { command_id, args } => {
            let bin = command_id.trim();
            if !SAFE_AUTOMATION_BINARIES.contains(&bin) {
                return Err(ApiError::forbidden(format!(
                    "Automation command `{bin}` is not in the safe allowlist ({})",
                    SAFE_AUTOMATION_BINARIES.join(", ")
                )));
            }
            let cwd: PathBuf = ws
                .targets
                .first()
                .map(|t| t.path.clone())
                .unwrap_or_else(|| run_dir.to_path_buf());
            let output = Command::new(bin)
                .args(args)
                .current_dir(&cwd)
                .output()
                .map_err(|err| ApiError::internal(format!("Failed to run `{bin}`: {err}")))?;
            let code = output.status.code().unwrap_or(-1);
            let cmd_display = if args.is_empty() {
                bin.to_owned()
            } else {
                format!("{bin} {}", args.join(" "))
            };
            let combined = format!(
                "# Automation Evidence: AllowedCommand\n\n\
                 - Command: `{cmd_display}`\n\
                 - Working directory: `{}`\n\
                 - Exit code: `{code}`\n\n\
                 ## Stdout\n```\n{}\n```\n\n\
                 ## Stderr\n```\n{}\n```\n",
                cwd.display(),
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            );
            Ok((code, cmd_display, combined))
        }
    }
}

async fn run_automation_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id, node_id)): AxumPath<(String, String, String)>,
    Query(q): Query<RunLookupQuery>,
    Json(body): Json<RunAutomationRequest>,
) -> Result<Json<RunAutomationResponse>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, q.work_item_id.as_deref())?;

    let lock = state
        .icm
        .run_lock(&run_lock_key(&ws.id, &work_item_id, &run_id))
        .await;
    let _in_proc = lock.lock().await;
    let _file_lock = store
        .acquire_run_lock(&work_item_id, &run_id, RUN_LOCK_TIMEOUT_MS)
        .map_err(icm_err_to_api)?;

    let mut run = store.load_run(&work_item_id, &run_id).map_err(icm_err_to_api)?;
    let wf = store
        .load_workflow_version(run.workflow_scope, &run.workflow_id, run.workflow_version)
        .map_err(icm_err_to_api)?;
    let node = wf
        .node(&node_id)
        .ok_or_else(|| ApiError::not_found(format!("Node `{node_id}` not found")))?;

    if node.profile != ExecutionProfile::Automation {
        return Err(ApiError::conflict(format!(
            "Node `{node_id}` has profile `{:?}`, expected `automation`",
            node.profile
        )));
    }
    let cap = node.automation.as_ref().ok_or_else(|| {
        ApiError::bad_request(format!(
            "Node `{node_id}` has no automation capability configured"
        ))
    })?;

    let exec_idx = verify_latest_attempt(&run, &node_id, body.expected_attempt)?;
    if run.executions[exec_idx].status != NodeExecStatus::Running {
        return Err(icm_err_to_api(IcmError::InvalidTransition(format!(
            "Node `{node_id}` must be `running` before executing automation (found `{:?}`)",
            run.executions[exec_idx].status
        ))));
    }

    let run_dir = store.run_dir(&work_item_id, &run_id).map_err(icm_err_to_api)?;
    let (exit_code, cmd_display, evidence) = execute_automation_capability(&ws, &run_dir, cap)?;
    let succeeded = exit_code == 0;

    let artifact_path = node
        .outputs
        .first()
        .map(|o| o.path.clone())
        .unwrap_or_else(|| "automation-output.md".to_owned());
    store
        .write_artifact(
            &work_item_id,
            &run_id,
            &node_id,
            body.expected_attempt,
            &artifact_path,
            evidence.as_bytes(),
        )
        .map_err(icm_err_to_api)?;

    let work_item = store.load_work_item(&work_item_id).map_err(icm_err_to_api)?;
    let tasks = store
        .list_managed_tasks(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;
    let exec_state = store
        .load_execution_state(&work_item_id, &run_id)
        .map_err(icm_err_to_api)?;
    let digests = compute_artifact_digests(
        &store,
        &work_item_id,
        &run_id,
        &node_id,
        body.expected_attempt,
    )
    .map_err(icm_err_to_api)?;

    let mut data: BTreeMap<String, Value> = BTreeMap::new();
    data.insert("exit_code".to_owned(), json!(exit_code));
    data.insert("succeeded".to_owned(), json!(succeeded));
    data.insert("command".to_owned(), json!(cmd_display));

    let input = CompleteNodeInput {
        outcome: if succeeded { "pass" } else { "fail" }.to_owned(),
        data,
        actor_id: body.actor_id,
        actor_role: body.actor_role,
        summary: format!("Automation `{cmd_display}` exited with code {exit_code}."),
    };

    complete_node_with_trunks(
        &mut run,
        &wf,
        &work_item,
        &tasks,
        Some(&exec_state.trunks),
        &node_id,
        body.expected_attempt,
        input,
        &digests,
        Utc::now(),
    )
    .map_err(icm_err_to_api)?;

    if let Some(res) = run
        .latest_execution(&node_id)
        .and_then(|exec| exec.result.as_ref())
    {
        store
            .save_node_result(&work_item_id, &run_id, &node_id, body.expected_attempt, res)
            .map_err(icm_err_to_api)?;
    }
    store.save_run(&run).map_err(icm_err_to_api)?;

    let detail = build_run_detail(&store, &run, &work_item, &wf)?;
    let output_preview = evidence.chars().take(1200).collect();

    Ok(Json(RunAutomationResponse {
        exit_code,
        succeeded,
        artifact_path,
        output_preview,
        run: detail,
    }))
}
