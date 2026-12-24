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

use axum::extract::ws::{Message, WebSocket};
use axum::extract::{Path as AxumPath, Query, State, WebSocketUpgrade};
use axum::response::Response;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::Utc;
use engineer_core::config::{GlobalConfig, WorkspaceConfig};
use engineer_core::rag::ContextResourcesRegistry;
use engineer_icm::context::{resolve_context_snapshot, ResolveContextInput};
use engineer_icm::engine::runtime::{complete_node_with_trunks, start_run, CompleteNodeInput};
use engineer_icm::error::IcmError;
use engineer_icm::model::{
    AutomationCapability, ContextSnapshot, EnforcementLevel, ExecutionProfile, IcmWorkItem,
    NodeDef, NodeExecStatus, PolicyScope, WorkflowRun,
};
use engineer_icm::validate_slug;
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
    pub session_id: Option<String>,
    #[serde(default)]
    pub runner: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub thinking_level: Option<String>,
}

#[derive(Debug, Serialize)]
pub(crate) struct RunSessionSummaryDto {
    pub id: String,
    pub node_id: Option<String>,
    pub attempt: Option<u32>,
    pub task_id: Option<String>,
    pub runner: String,
    pub model: Option<String>,
    pub title: Option<String>,
    pub created_at: String,
    pub status: String,
    pub is_active: bool,
    pub archived: bool,
    pub empty: bool,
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
            "/api/icm/workspaces/{workspace}/runs/{run_id}/sessions",
            get(list_run_sessions_handler),
        )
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
        .route(
            "/api/icm/workspaces/{workspace}/intake/chat",
            get(ws_intake_chat),
        )
        .route(
            "/api/icm/workspaces/{workspace}/work-items/batch",
            post(batch_create_work_items),
        )
        .route(
            "/api/icm/workspaces/{workspace}/work-items/{work_item_id}",
            patch(update_work_item_handler),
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
    status: engineer_icm::model::NodeExecStatus,
    snapshot: &ContextSnapshot,
) -> String {
    use engineer_icm::model::{NodeExecStatus, ParticipantSpec};
    let is_human_only = matches!(node.participant, ParticipantSpec::Human { .. });
    let is_shielded = status.is_terminal() || status == NodeExecStatus::AwaitingApproval;

    let mut out = String::new();
    out.push_str(&format!(
        "You are operating on an ICM workflow node.\n\
         - Work Item ID: `{}`\n\
         - Run ID: `{}`\n\
         - Node ID: `{}` ({})\n\
         - Attempt: `{}` (Epoch `{}`)\n\
         - Current Status: `{:?}`\n\
         - Participant Mode: `{}`\n\
         - Execution Profile: `{:?}`\n\n",
        run.work_item_id,
        run.id,
        node.id,
        node.name,
        attempt,
        run.epoch,
        status,
        if is_human_only {
            "human (Q&A / advisory only — NO artifact write access)"
        } else if matches!(node.participant, ParticipantSpec::HumanAgent { .. }) {
            "human_agent (collaborative — both human and agent may write artifacts)"
        } else {
            "agent (agent owns artifact writing)"
        },
        node.profile
    ));

    if is_human_only {
        out.push_str(
            "## Q&A Only Mode (Strict)\n\
             This stage is owned by a **human**. You do NOT have permission to write artifacts or complete this node.\n\
             Help the human reason, answer questions about mounted context, review drafts pasted in chat, and propose text in your replies for the human to write themselves.\n\n",
        );
    }

    if is_shielded {
        out.push_str(&format!(
            "## Artifact Shield Notice\n\
             This attempt is currently `{status:?}` — its artifacts are **shielded and read-only**.\n\
             You may answer questions, explain decisions, and discuss potential changes, but do NOT attempt to overwrite artifacts.\n\
             If changes are needed, tell the human to change the node status first (send back / retry / reopen, or propose a rewind if a downstream stage has already started).\n\n"
        ));
    }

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

    if !matches!(node.participant, engineer_icm::model::ParticipantSpec::Human { .. })
        && !status.is_terminal()
        && status != engineer_icm::model::NodeExecStatus::AwaitingApproval
    {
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
    }

    out
}

fn parse_icm_session_meta(run_id: &str, session_id: &str) -> (Option<String>, Option<u32>, Option<String>) {
    let prefix = format!("{run_id}:");
    let Some(rest) = session_id.strip_prefix(&prefix) else {
        return (None, None, None);
    };
    let parts: Vec<&str> = rest.split(':').collect();
    if parts.len() >= 2 {
        let node_id = Some(parts[0].to_owned());
        if let Some(att_str) = parts[1].strip_prefix("attempt-") {
            return (node_id, att_str.parse::<u32>().ok(), None);
        }
        if parts.len() >= 3 && parts[2].starts_with("exec-") {
            return (node_id, None, Some(parts[1].to_owned()));
        }
        return (node_id, None, None);
    }
    (None, None, None)
}

async fn list_run_sessions_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, run_id)): AxumPath<(String, String)>,
    Query(q): Query<RunLookupQuery>,
) -> Result<Json<Vec<RunSessionSummaryDto>>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let work_item_id = resolve_work_item_id(&store, &run_id, q.work_item_id.as_deref())?;
    let item_dir = store.run_dir(&work_item_id, &run_id).map_err(icm_err_to_api)?;
    let records = engineer_core::sessions::list_sessions(&item_dir).unwrap_or_default();
    let out = records
        .into_iter()
        .map(|rec| {
            let (node_id, attempt, task_id) = parse_icm_session_meta(&run_id, &rec.id);
            let chat_key = ChatHub::key(&ws.id, &work_item_id, &rec.id);
            let is_active = state.chat_hub.get(&chat_key).is_some();
            RunSessionSummaryDto {
                id: rec.id,
                node_id,
                attempt,
                task_id,
                runner: rec.runner,
                model: rec.model,
                title: rec.title,
                created_at: rec.created_at,
                status: format!("{:?}", rec.status).to_lowercase(),
                is_active,
                archived: rec.archived,
                empty: rec.empty,
            }
        })
        .collect();
    Ok(Json(out))
}

/// Attaches to the running chat for `cfg`, starting it first when none is live.
///
/// The hub is checked again here because another socket may have started the
/// same session while this one was still upgrading.
async fn start_or_attach_chat(socket: WebSocket, cfg: ChatLaunchConfig, hub: Arc<ChatHub>) {
    let workspace = cfg.workspace.clone();
    let item_id = cfg.item_id.clone();
    let key = ChatHub::key(&workspace, &item_id, &cfg.session_id);
    let running = match hub.get(&key) {
        Some(running) => running,
        None => chat::start_chat(cfg, hub),
    };
    chat::attach_chat_socket(socket, running, workspace, item_id).await;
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

    let item_dir = store.run_dir(&work_item_id, &run_id).map_err(icm_err_to_api)?;
    let requested_sid = q
        .session_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let session_id = requested_sid
        .map(str::to_owned)
        .unwrap_or_else(|| format!("{run_id}:{node_id}:attempt-{}", q.attempt));
    let existing_session = engineer_core::sessions::get_session_record(&item_dir, &session_id);
    let should_resume = existing_session.is_some();

    if !should_resume {
        verify_latest_attempt(&run, &node_id, q.attempt)?;
    }

    let exec_status = run
        .executions
        .iter()
        .rfind(|e| e.node_id == node_id && e.attempt == q.attempt)
        .or_else(|| run.latest_execution(&node_id))
        .map(|e| e.status)
        .unwrap_or(engineer_icm::model::NodeExecStatus::Pending);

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
    let system_instruction = build_node_system_instruction(&run, node, q.attempt, exec_status, &snapshot);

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
        resume: should_resume,
        model,
        thinking_level,
        sql_mcp_enabled: false,
        sql_mcp_internal: false,
        agent_session_id: existing_session.and_then(|s| s.agent_session_id),
    };

    let hub = Arc::clone(&state.chat_hub);
    Ok(ws_upgrade.on_upgrade(move |socket| start_or_attach_chat(socket, cfg, hub)))
}

#[derive(Debug, Deserialize)]
struct IntakeChatQuery {
    #[serde(default)]
    session_id: Option<String>,
    #[serde(default)]
    runner: Option<String>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    thinking_level: Option<String>,
}

#[derive(Debug, Deserialize)]
struct BatchWorkItemInput {
    #[serde(default)]
    id: Option<String>,
    title: String,
    #[serde(default)]
    objective: String,
    #[serde(default)]
    work_type: Option<String>,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default = "default_true_bool")]
    start_run: bool,
}

fn default_true_bool() -> bool {
    true
}

#[derive(Debug, Deserialize)]
struct BatchCreateWorkItemsRequest {
    items: Vec<BatchWorkItemInput>,
}

fn resolve_applied_workflow(
    global: &GlobalConfig,
    ws: &WorkspaceConfig,
    store: &engineer_icm::IcmStore,
) -> Result<Option<(PolicyScope, String, String, u32)>, ApiError> {
    let Some(binding) = ws.icm_workflow.as_ref().or(global.icm_default_workflow.as_ref()) else {
        return Ok(None);
    };
    let scope = crate::icm::parse_scope(&binding.scope)?;
    let summaries = store.list_workflows().map_err(icm_err_to_api)?;
    let found = summaries
        .into_iter()
        .find(|s| s.scope == scope && s.id == binding.id);
    match found {
        Some(s) => match s.latest_version.filter(|&v| v > 0) {
            Some(ver) => Ok(Some((s.scope, s.id, s.name, ver))),
            None => Err(ApiError::bad_request(format!(
                "Applied workflow '{}' must be published before creating work items",
                s.name
            ))),
        },
        None => Err(ApiError::not_found(format!(
            "Applied workflow '{}:{}' not found",
            binding.scope, binding.id
        ))),
    }
}

async fn ws_intake_chat(
    ws_upgrade: WebSocketUpgrade,
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
    Query(q): Query<IntakeChatQuery>,
) -> Result<Response, ApiError> {
    let global = GlobalConfig::load(&state.global_config_path)
        .map_err(|e| ApiError::internal(e.to_string()))?;
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let applied = resolve_applied_workflow(&global, &ws, &store)?;

    let session_id = q
        .session_id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("icm-intake-{}-{}", ws.id, Utc::now().timestamp_millis()));
    let item_id = "__icm_intake__".to_owned();
    let chat_key = ChatHub::key(&ws.id, &item_id, &session_id);
    if let Some(running) = state.chat_hub.get(&chat_key) {
        let ws_name = ws.id.clone();
        return Ok(ws_upgrade.on_upgrade(move |socket| {
            chat::attach_chat_socket(socket, running, ws_name, item_id)
        }));
    }

    let mut wf_summary = String::from("No workflow is currently assigned to this workspace.");
    if let Some((scope, wf_id, wf_name, ver)) = applied {
        let mut stages = String::new();
        if let Ok(def) = store.load_workflow_version(scope, &wf_id, ver) {
            let names: Vec<String> = def
                .nodes
                .iter()
                .filter(|n| matches!(n.kind, engineer_icm::model::NodeKind::Task | engineer_icm::model::NodeKind::Approval))
                .map(|n| n.name.clone())
                .collect();
            if !names.is_empty() {
                stages = format!("\nWorkflow stages: {}", names.join(" → "));
            }
        }
        wf_summary = format!("Applied workflow for workspace `{}`: **{wf_name}** (`{wf_id}` v{ver}).{stages}", ws.id);
    }

    let system_instruction = format!(
        "You are an ICM intake assistant helping the user break down a request, idea, or PRD into atomic, well-scoped work items for workspace `{}`.\n\n\
         {wf_summary}\n\n\
         ## Rules\n\
         1. Ask brief, high-leverage clarifying questions only when scope is genuinely ambiguous.\n\
         2. Keep each work item small enough to represent one clear outcome.\n\
         3. Never invent file mutations — when ready to propose items, call **`icm_propose_work_items`** with `items: [{{ id?, title, objective, work_type, tags, start_run: true }}]` so the user can review, edit, and confirm creating them in the UI.\n\
         4. Every created work item is automatically bound to the workspace's applied workflow above; do not ask the user which workflow type to use.",
        ws.id
    );

    let runner = q
        .runner
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| ws.dev_execution.default_agent.agent.clone());
    let model = q
        .model
        .filter(|s| !s.trim().is_empty())
        .or_else(|| ws.dev_execution.default_agent.model.clone());
    let thinking_level = q
        .thinking_level
        .filter(|s| !s.trim().is_empty())
        .or_else(|| ws.dev_execution.default_agent.thinking_level.clone());

    let item_dir = ws.artifacts_dir.join("icm").join("intake-sessions");
    std::fs::create_dir_all(&item_dir).map_err(|e| ApiError::internal(e.to_string()))?;
    let cwd = ws
        .targets
        .first()
        .map(|t| t.path.clone())
        .unwrap_or_else(|| ws.artifacts_dir.clone());
    let mention_targets = ws
        .targets
        .iter()
        .map(|t| (t.name.clone(), t.path.clone()))
        .collect();

    let cfg = ChatLaunchConfig {
        workspace: ws.id.clone(),
        cwd,
        runner,
        session_id,
        item_id,
        stage: None,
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
    Ok(ws_upgrade.on_upgrade(move |socket| start_or_attach_chat(socket, cfg, hub)))
}

async fn batch_create_work_items(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
    Json(body): Json<BatchCreateWorkItemsRequest>,
) -> Result<Json<Value>, ApiError> {
    if body.items.is_empty() {
        return Err(ApiError::bad_request("`items` must contain at least one work item"));
    }
    let global = GlobalConfig::load(&state.global_config_path)
        .map_err(|e| ApiError::internal(e.to_string()))?;
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let applied = resolve_applied_workflow(&global, &ws, &store)?;

    let now = Utc::now();
    let mut created = Vec::with_capacity(body.items.len());
    for (idx, raw) in body.items.into_iter().enumerate() {
        let title = raw.title.trim().to_owned();
        if title.is_empty() {
            return Err(ApiError::bad_request(format!("items[{idx}].title is required")));
        }
        let item_id = match raw.id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(id) => {
                validate_slug(id).map_err(icm_err_to_api)?;
                id.to_owned()
            }
            None => format!("wi-{}-{}", now.timestamp_millis(), idx),
        };
        let work_type = raw
            .work_type
            .as_deref()
            .map(|s| s.trim().to_lowercase())
            .filter(|s| matches!(s.as_str(), "feature" | "issue" | "product"))
            .unwrap_or_else(|| "feature".to_owned());

        let mut item = IcmWorkItem {
            id: item_id.clone(),
            title,
            objective: raw.objective.trim().to_owned(),
            work_type,
            tags: raw.tags,
            metadata: BTreeMap::new(),
            active_run_id: None,
            created_at: now,
            updated_at: now,
        };
        store.save_work_item(&item).map_err(icm_err_to_api)?;

        let mut started_run_id = None;
        if raw.start_run {
            let Some((scope, ref wf_id, _, ver)) = applied else {
                return Err(ApiError::bad_request(format!(
                    "Workspace '{}' has no applied workflow to start a run",
                    ws.id
                )));
            };
            let wf = store
                .load_workflow_version(scope, wf_id, ver)
                .map_err(icm_err_to_api)?;
            let pinned_policies = store.resolve_pinned_policies(&wf).map_err(icm_err_to_api)?;
            let run_id = format!("run-{}-{idx}", now.timestamp_millis());
            let run = start_run(run_id.clone(), &mut item, &wf, pinned_policies, now)
                .map_err(icm_err_to_api)?;
            store.save_run(&run).map_err(icm_err_to_api)?;
            store.save_work_item(&item).map_err(icm_err_to_api)?;
            started_run_id = Some(run_id);
        }

        created.push(json!({
            "work_item": item,
            "run_id": started_run_id,
        }));
    }

    Ok(Json(json!({ "items": created })))
}

#[derive(Debug, Deserialize)]
struct UpdateWorkItemRequest {
    #[serde(default)]
    tags: Option<Vec<String>>,
}

fn normalize_icm_tags(raw: Vec<String>) -> Vec<String> {
    let mut seen = std::collections::BTreeSet::new();
    let mut out = Vec::new();
    for tag in raw {
        let clean = tag.trim().to_lowercase();
        if !clean.is_empty() && seen.insert(clean.clone()) {
            out.push(clean);
        }
    }
    out
}

async fn update_work_item_handler(
    State(state): State<Arc<AppState>>,
    AxumPath((workspace, work_item_id)): AxumPath<(String, String)>,
    Json(body): Json<UpdateWorkItemRequest>,
) -> Result<Json<IcmWorkItem>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);
    let mut item = store.load_work_item(&work_item_id).map_err(icm_err_to_api)?;
    if let Some(tags) = body.tags {
        item.tags = normalize_icm_tags(tags);
    }
    item.updated_at = Utc::now();
    store.save_work_item(&item).map_err(icm_err_to_api)?;
    Ok(Json(item))
}

async fn serve_persisted_session_snapshot(
    mut socket: WebSocket,
    runner: String,
    model: Option<String>,
    thinking_level: Option<String>,
    messages: Vec<crate::chat::ChatMessage>,
) {
    let snapshot = json!({
        "type": "snapshot",
        "messages": messages,
        "pending_approvals": [],
        "queued_prompts": [],
        "approval_level": "auto_edits",
        "runner": runner,
        "current_model": model,
        "current_thinking_level": thinking_level,
        "available_models": [],
        "active_turn": false,
        "live_thinking": "",
        "live_text": "",
    });
    if socket
        .send(Message::Text(snapshot.to_string().into()))
        .await
        .is_err()
    {
        return;
    }
    while let Some(Ok(msg)) = socket.recv().await {
        if matches!(msg, Message::Close(_)) {
            break;
        }
    }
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
    let record = exec_state.tasks.get(&task_id);
    let sid_opt = record.and_then(|rec| {
        rec.executor_node_id
            .as_deref()
            .map(|exec_node_id| format!("{run_id}:{exec_node_id}:{task_id}:exec-{}", rec.task_exec_attempt))
    });

    if let Some(ref sid) = sid_opt {
        let chat_key = ChatHub::key(&ws.id, &work_item_id, sid);
        if let Some(running) = state.chat_hub.get(&chat_key) {
            let ws_name = ws.id.clone();
            return Ok(ws_upgrade.on_upgrade(move |socket| {
                chat::attach_chat_socket(socket, running, ws_name, work_item_id)
            }));
        }
    }

    let item_dir = store.run_dir(&work_item_id, &run_id).map_err(icm_err_to_api)?;
    let persisted = sid_opt
        .as_deref()
        .and_then(|sid| engineer_core::sessions::get_session_record(&item_dir, sid))
        .or_else(|| {
            // Fall back to the latest saved session matching this task_id.
            engineer_core::sessions::list_sessions(&item_dir)
                .ok()
                .and_then(|list| {
                    list.into_iter().find(|rec| {
                        let (_, _, tid) = parse_icm_session_meta(&run_id, &rec.id);
                        tid.as_deref() == Some(task_id.as_str())
                    })
                })
        });
    let Some(sess_rec) = persisted else {
        return Err(ApiError::not_found(format!(
            "No live or saved session found for task `{task_id}`"
        )));
    };
    let task_opt = store.load_managed_task(&work_item_id, &run_id, &task_id).ok();
    let is_resumable = task_opt.as_ref().is_some_and(|t| {
        t.meta.status == engineer_icm::model::ManagedTaskStatus::InProgress
    }) && record.is_none_or(|r| r.status != engineer_icm::model::TaskExecStatus::Merged);

    if is_resumable {
        let task = task_opt.as_ref();
        let target_repo_name = record
            .and_then(|r| r.repo.as_deref())
            .or_else(|| task.and_then(|t| t.meta.target_repo.as_deref()));
        let matched_target = target_repo_name
            .and_then(|name| ws.targets.iter().find(|t| t.name == name))
            .or_else(|| ws.targets.first());
        let cwd = record
            .and_then(|r| r.worktree_path.as_deref())
            .map(PathBuf::from)
            .filter(|p| p.exists())
            .or_else(|| matched_target.map(|t| t.path.clone()))
            .unwrap_or_else(|| item_dir.clone());
        let mention_targets = ws
            .targets
            .iter()
            .map(|t| (t.name.clone(), t.path.clone()))
            .collect();
        let stage = record
            .and_then(|r| r.executor_node_id.clone())
            .or_else(|| task.and_then(|t| t.meta.executor_node_id.clone()));
        let cfg = ChatLaunchConfig {
            workspace: ws.id.clone(),
            cwd,
            runner: sess_rec.runner,
            session_id: sess_rec.id,
            item_id: work_item_id,
            stage,
            item_dir,
            artifacts_dir: ws.artifacts_dir.clone(),
            extra_source_dirs: Vec::new(),
            mention_targets,
            mention_issue_cache: Arc::clone(&state.mention_issues),
            seed_prompt: None,
            system_instruction: None,
            resume: true,
            model: sess_rec.model,
            thinking_level: sess_rec.thinking_level,
            sql_mcp_enabled: false,
            sql_mcp_internal: false,
            agent_session_id: sess_rec.agent_session_id,
        };
        let hub = Arc::clone(&state.chat_hub);
        return Ok(ws_upgrade.on_upgrade(move |socket| start_or_attach_chat(socket, cfg, hub)));
    }

    let messages = chat::load_persisted_chat_messages(&item_dir, &sess_rec.id);
    let runner = sess_rec.runner;
    let model = sess_rec.model;
    let thinking_level = sess_rec.thinking_level;
    Ok(ws_upgrade.on_upgrade(move |socket| {
        serve_persisted_session_snapshot(socket, runner, model, thinking_level, messages)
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
