//! Stdio JSON-RPC 2.0 MCP server for IDE and CLI coding agents (`engineer-mcp`).
//!
//! Tool dispatch is partitioned by capability (`workflow` tools in this module,
//! `context_resources` for workspace RAG/files, and `sql_bridge` for SQL MCP)
//! so external/built-in tool providers can be registered cleanly.

use std::path::{Path, PathBuf};

use engineer_core::citations::{CodeCitationSource, CODE_CITATION_PROMPT};
use engineer_core::config::{resolve_workspace, GlobalConfig, WorkspaceConfig};
use engineer_core::domain::paths::{
    is_protected_control_plane_path, sanitize_relative_path as core_sanitize_relative_path,
};
use engineer_core::execution::{load_execution_state, save_execution_state, ExecState};
use engineer_core::manifest::build_context_manifest;
use engineer_core::rewind::request_rewind;
use engineer_core::state::{
    advance_work_item, append_revision_log, load_work_item, request_human_approval,
    scan_work_items, sync_brief_additional_notes, transition_ticket, Stage, TicketStatus,
    EVIDENCE_DIR,
};
use engineer_core::verify::run_layer1_verify;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

mod context_resources;
mod ending;
mod icm;
mod icm_verification;
mod sql_bridge;

#[derive(Debug, Deserialize)]
struct JsonRpcRequest {
    #[allow(dead_code)]
    jsonrpc: Option<String>,
    id: Option<Value>,
    method: String,
    #[serde(default)]
    params: Value,
}

#[derive(Debug, Serialize)]
pub struct JsonRpcResponse {
    jsonrpc: &'static str,
    id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<JsonRpcError>,
}

#[derive(Debug, Serialize)]
pub struct JsonRpcError {
    code: i64,
    message: String,
}

/// Runs the MCP server over stdio (newline-delimited JSON-RPC 2.0).
pub async fn serve_stdio(global_config_path: PathBuf, cwd: PathBuf) -> std::io::Result<()> {
    ending::watch();
    let stdin = tokio::io::stdin();
    let mut stdout = tokio::io::stdout();
    let mut lines = BufReader::new(stdin).lines();

    while let Some(line) = lines.next_line().await? {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(resp) = handle_line(trimmed, &global_config_path, &cwd) {
            let mut out = serde_json::to_string(&resp).unwrap_or_default();
            out.push('\n');
            stdout.write_all(out.as_bytes()).await?;
            stdout.flush().await?;
        }
    }
    Ok(())
}

/// Processes a single JSON-RPC request line, returning `None` for notifications.
pub fn handle_line(raw: &str, global_config_path: &Path, cwd: &Path) -> Option<JsonRpcResponse> {
    let item = std::env::var("ENGINEER_ITEM").ok();
    let workspace = std::env::var("ENGINEER_WORKSPACE").ok();
    let scope = item
        .as_deref()
        .filter(|item| !item.is_empty() && *item != "__workspace__")
        .map(|item| WorkItemScope {
            item,
            workspace: workspace.as_deref(),
        });
    handle_line_in_scope(raw, global_config_path, cwd, scope)
}

#[derive(Clone, Copy)]
struct WorkItemScope<'a> {
    item: &'a str,
    workspace: Option<&'a str>,
}

fn handle_line_in_scope(
    raw: &str,
    global_config_path: &Path,
    cwd: &Path,
    scope: Option<WorkItemScope<'_>>,
) -> Option<JsonRpcResponse> {
    let req: JsonRpcRequest = match serde_json::from_str(raw) {
        Ok(r) => r,
        Err(e) => {
            return Some(JsonRpcResponse {
                jsonrpc: "2.0",
                id: Value::Null,
                result: None,
                error: Some(JsonRpcError {
                    code: -32700,
                    message: format!("Parse error: {e}"),
                }),
            });
        }
    };

    // Notifications have no `id` and expect no response.
    let id = req.id?;

    let result = match req.method.as_str() {
        "initialize" => Ok(json!({
            "protocolVersion": "2024-11-05",
            "capabilities": { "tools": {} },
            "serverInfo": {
                "name": "engineer-mcp",
                "version": env!("CARGO_PKG_VERSION")
            }
        })),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": tool_definitions(global_config_path) })),
        "tools/call" => {
            let name = req
                .params
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let args = req
                .params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            Ok(call_tool(name, &args, global_config_path, cwd, scope))
        }
        other => Err(JsonRpcError {
            code: -32601,
            message: format!("Method not found: {other}"),
        }),
    };

    match result {
        Ok(val) => Some(JsonRpcResponse {
            jsonrpc: "2.0",
            id,
            result: Some(val),
            error: None,
        }),
        Err(err) => Some(JsonRpcResponse {
            jsonrpc: "2.0",
            id,
            result: None,
            error: Some(err),
        }),
    }
}

fn tool_definitions(global_config_path: &Path) -> Value {
    let mut tools = json!([
        {
            "name": "list_work_items",
            "description": "List all active work items (stage, gate, title) in the resolved workspace.",
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true,
                "openWorldHint": false
            },
            "inputSchema": {
                "type": "object",
                "properties": {
                    "workspace": { "type": "string", "description": "Optional workspace name override." }
                }
            }
        },
        {
            "name": "get_stage_context",
            "description": "Mount the bounded ICM context manifest (mounted files, excluded contexts, target repos, and stage prompt) for a work item.",
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true,
                "openWorldHint": false
            },
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": {
                    "id": { "type": "string", "description": "Work item ID (e.g. FEAT-204)." },
                    "workspace": { "type": "string" }
                }
            }
        },
        {
            "name": "submit_stage_artifact",
            "description": "Write a stage artifact (e.g. brief.md, spec.md, design.md, tickets/ticket-01.md) and optionally advance or request human approval. Returns a session_boundary reminder.",
            "inputSchema": {
                "type": "object",
                "required": ["id", "file", "content"],
                "properties": {
                    "id": { "type": "string" },
                    "file": { "type": "string", "description": "Relative artifact path inside the work item folder." },
                    "content": { "type": "string" },
                    "await_approval": { "type": "boolean", "description": "Set gate to awaiting_approval (Needs Human) after writing. Cannot be combined with advance=true." },
                    "advance": { "type": "boolean", "description": "Advance to the next stage after writing." },
                    "workspace": { "type": "string" }
                }
            }
        },
        {
            "name": "request_human_approval",
            "description": "Pause the current stage and set gate to awaiting_approval (Needs Human) when human sign-off, confirmation, or input is required.",
            "inputSchema": {
                "type": "object",
                "required": ["id", "reason"],
                "properties": {
                    "id": { "type": "string", "description": "Work item ID (e.g. FEAT-204)." },
                    "reason": { "type": "string", "description": "What the human needs to review, confirm, or approve." },
                    "workspace": { "type": "string" }
                }
            }
        },
        {
            "name": "request_rewind",
            "description": "Halt the current stage, write rewind-request.md, and set gate to rewind_required.",
            "inputSchema": {
                "type": "object",
                "required": ["id", "target_stage", "reason"],
                "properties": {
                    "id": { "type": "string" },
                    "target_stage": { "type": "string", "enum": ["triage", "brief", "spec", "design", "tickets"] },
                    "reason": { "type": "string" },
                    "workspace": { "type": "string" }
                }
            }
        },
        {
            "name": "run_verification",
            "description": "Run Layer 1 verify_cmd for every repository this item has work in and write verification-report.md. Merged work is checked in a clean checkout of the item branch. Delivery needs a `passed` outcome for the latest work; `no_command` means nothing was run, so say that instead of reporting a pass.",
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": {
                    "id": { "type": "string" },
                    "workspace": { "type": "string" }
                }
            }
        },
        {
            "name": "advance_stage",
            "description": "Advance a work item to its next stage after checking required artifacts and gates.",
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": {
                    "id": { "type": "string" },
                    "workspace": { "type": "string" }
                }
            }
        },
        {
            "name": "fail_ticket_verification",
            "description": "Mark a ticket as failing verification and send it back to in_progress for re-implementation.",
            "inputSchema": {
                "type": "object",
                "required": ["id", "ticket", "reason"],
                "properties": {
                    "id": { "type": "string" },
                    "ticket": { "type": "string", "description": "Ticket ID or filename (e.g. ISSUE-002-01 or ISSUE-002-01.md)" },
                    "reason": { "type": "string", "description": "Verification failure details and what needs to be fixed" },
                    "workspace": { "type": "string" }
                }
            }
        },
        {
            "name": "propose_work_items",
            "description": "Propose one or more atomic work items for human review and confirmation before creating them on disk. Never writes files itself.",
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true,
                "openWorldHint": false
            },
            "inputSchema": {
                "type": "object",
                "required": ["items"],
                "properties": {
                    "workspace": { "type": "string" },
                    "source_summary": { "type": "string", "description": "Optional short summary of the source PRD or request (e.g. PINT-075)" },
                    "items": {
                        "type": "array",
                        "minItems": 1,
                        "items": {
                            "type": "object",
                            "required": ["id", "kind", "title", "description"],
                            "properties": {
                                "id": { "type": "string" },
                                "kind": { "type": "string", "enum": ["FEATURE", "ISSUE"] },
                                "title": { "type": "string" },
                                "description": { "type": "string" },
                                "tags": { "type": "array", "items": { "type": "string" } },
                                "depends_on": { "type": "array", "items": { "type": "string" } },
                                "suggested_mode": { "type": "string", "enum": ["draft", "brief"] }
                            }
                        }
                    }
                }
            }
        }
    ]);

    if is_workspace_session() {
        if let Some(arr) = tools.as_array_mut() {
            arr.push(json!({
                "name": "propose_branch_switch",
                "description": "Propose switching the workspace's active git branch or linked worktree. Only allowed in workspace chat sessions, never in work-item sessions. Never mutates git itself — always displays an interactive confirmation card in chat so the user can accept or decline.",
                "annotations": {
                    "readOnlyHint": true,
                    "destructiveHint": false,
                    "idempotentHint": true,
                    "openWorldHint": false
                },
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "workspace": { "type": "string" },
                        "branch": { "type": "string", "description": "Target git branch name to check out or create" },
                        "worktree_path": { "type": "string", "description": "Optional path to an existing linked git worktree" },
                        "create": { "type": "boolean", "description": "Whether to create the branch if it does not exist" },
                        "reason": { "type": "string", "description": "Short explanation shown to the user explaining why the branch/worktree switch is requested" }
                    }
                }
            }));
        }
    }

    if let Some(arr) = tools.as_array_mut() {
        arr.extend(context_resources::tool_definitions());
        arr.push(json!({
            "name": "cite_code",
            "description": CODE_CITATION_PROMPT,
            "annotations": { "readOnlyHint": true, "openWorldHint": false },
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Absolute path of the inspected file, including its worktree when applicable." },
                    "start_line": { "type": "integer", "minimum": 1 },
                    "end_line": { "type": "integer", "minimum": 1 },
                    "symbol": { "type": "string", "description": "Function, type, or other symbol at the cited location." },
                    "excerpt": { "type": "string", "description": "Short excerpt of the code you inspected." }
                }
            }
        }));
        arr.extend(icm::tool_definitions());
    }

    if let Ok(global) = GlobalConfig::load(global_config_path) {
        if global.sql_mcp.enabled && global.sql_mcp.mcp_internal {
            if let Some(arr) = tools.as_array_mut() {
                arr.extend(sql_bridge::sql_tool_definitions());
            }
        }
    }

    tools
}

fn call_tool(
    name: &str,
    args: &Value,
    global_config_path: &Path,
    cwd: &Path,
    scope: Option<WorkItemScope<'_>>,
) -> Value {
    if let Some(res) = icm::try_call_tool(name, args, global_config_path, cwd, scope) {
        return res;
    }
    let ws_override = args.get("workspace").and_then(|v| v.as_str());
    let scope_check = scope.map_or(Ok(()), |scope| scope.validate(name, args, ws_override));
    let result = scope_check.and_then(|()| match name {
        "list_work_items" => handle_list(ws_override, global_config_path, cwd),
        "get_stage_context" => handle_get_context(args, ws_override, global_config_path, cwd),
        "submit_stage_artifact" => {
            handle_submit_artifact(args, ws_override, global_config_path, cwd)
        }
        "request_human_approval" => {
            handle_request_human_approval(args, ws_override, global_config_path, cwd)
        }
        "request_rewind" => handle_request_rewind(args, ws_override, global_config_path, cwd),
        "run_verification" => handle_run_verification(args, ws_override, global_config_path, cwd),
        "advance_stage" => handle_advance(args, ws_override, global_config_path, cwd),
        "fail_ticket_verification" => {
            handle_fail_ticket_verification(args, ws_override, global_config_path, cwd)
        }
        "propose_work_items" => handle_propose_work_items(args),
        "propose_branch_switch" => handle_propose_branch_switch(args, is_workspace_session()),
        "cite_code" => handle_cite_code(args, cwd),
        "list_context_resources"
        | "add_context_resource"
        | "remove_context_resource"
        | "search_context_resources" => resolve_ws(ws_override, global_config_path, cwd)
            .and_then(|ws| context_resources::handle_tool(name, args, &ws, global_config_path)),
        sql_name if sql_name.starts_with("sql_") => {
            sql_bridge::handle_sql_tool(sql_name, args, global_config_path, cwd, scope)
        }
        unknown => Err(format!("Unknown tool: {unknown}")),
    });

    match result {
        Ok(payload) => json!({
            "content": [{ "type": "text", "text": serde_json::to_string_pretty(&payload).unwrap_or_default() }],
            "isError": false
        }),
        Err(err) => json!({
            "content": [{ "type": "text", "text": err }],
            "isError": true
        }),
    }
}

impl WorkItemScope<'_> {
    fn validate(self, name: &str, args: &Value, ws_override: Option<&str>) -> Result<(), String> {
        if !matches!(
            name,
            "get_stage_context"
                | "submit_stage_artifact"
                | "request_human_approval"
                | "request_rewind"
                | "run_verification"
                | "advance_stage"
                | "fail_ticket_verification"
        ) {
            return Ok(());
        }
        self.validate_item(req_str(args, "id")?)?;
        self.validate_workspace(ws_override)
    }

    fn validate_item(self, id: &str) -> Result<(), String> {
        if id == self.item {
            return Ok(());
        }
        Err(format!(
            "This session belongs to work item `{}`. Open a session for `{id}` to use its workflow tools.",
            self.item
        ))
    }

    fn validate_workspace(self, ws_override: Option<&str>) -> Result<(), String> {
        match ws_override {
            Some(workspace) if self.workspace != Some(workspace) => Err(format!(
                "This work-item session cannot override its workspace with `{workspace}`."
            )),
            _ => Ok(()),
        }
    }
}

fn handle_cite_code(args: &Value, cwd: &Path) -> Result<Value, String> {
    let mut source: CodeCitationSource = serde_json::from_value(args.clone())
        .map_err(|err| format!("Invalid code source: {err}"))?;
    source.path = source
        .path
        .as_deref()
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .map(|path| cwd.join(path).to_string_lossy().into_owned());
    if source.path.is_none()
        && !source
            .symbol
            .as_deref()
            .is_some_and(|symbol| !symbol.trim().is_empty())
        && !source
            .excerpt
            .as_deref()
            .is_some_and(|excerpt| !excerpt.trim().is_empty())
    {
        return Err("Provide a code path, symbol, or excerpt.".to_string());
    }
    let id = rand::random::<u64>();
    Ok(json!({ "citation_marker": format!("[cite:{id:016x}]"), "code_source": source }))
}

fn resolve_ws(
    ws_override: Option<&str>,
    global_config_path: &Path,
    cwd: &Path,
) -> Result<WorkspaceConfig, String> {
    let env_ws = std::env::var("ENGINEER_WORKSPACE")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let effective = ws_override.or(env_ws.as_deref());
    resolve_workspace(effective, cwd, global_config_path).map_err(|e| e.to_string())
}

fn handle_list(
    ws_override: Option<&str>,
    global_config_path: &Path,
    cwd: &Path,
) -> Result<Value, String> {
    let ws = resolve_ws(ws_override, global_config_path, cwd)?;
    let scan = scan_work_items(&ws).map_err(|e| e.to_string())?;
    let list: Vec<Value> = scan
        .items
        .into_iter()
        .map(|i| {
            json!({
                "id": i.readme.meta.id,
                "title": i.readme.meta.title,
                "type": i.readme.meta.work_type,
                "stage": i.readme.meta.stage,
                "gate": i.readme.meta.gate,
                "active_ticket": i.readme.meta.active_ticket
            })
        })
        .collect();
    Ok(json!({ "workspace": ws.id, "items": list, "unreadable": scan.unreadable }))
}

fn handle_get_context(
    args: &Value,
    ws_override: Option<&str>,
    global_config_path: &Path,
    cwd: &Path,
) -> Result<Value, String> {
    let id = req_str(args, "id")?;
    let ws = resolve_ws(ws_override, global_config_path, cwd)?;
    let item = load_work_item(&ws, id).map_err(|e| e.to_string())?;
    let mut manifest = build_context_manifest(&ws, &item).map_err(|e| e.to_string())?;
    let global = engineer_core::config::GlobalConfig::load(global_config_path).unwrap_or_default();
    let mut gcloud_cfg = global.gcloud.clone();
    if manifest.stage == Stage::Triage {
        gcloud_cfg.read_only = true;
    }
    engineer_core::config::apply_gcloud_prompt_rule(&mut manifest.prompt, &gcloud_cfg);
    let ctx_ready = engineer_core::embeddings::embedding_setup_state(&global.embeddings).ready;
    engineer_core::config::apply_workspace_context_resources_prompt_rule_with_embeddings(
        &mut manifest.prompt,
        &ws,
        ctx_ready,
    );
    Ok(json!({
        "manifest": manifest,
        "session_boundary": {
            "rule": "Operate strictly within mounted_files, reference_files (read on demand), and targets. Do not pull excluded_contexts into this session."
        }
    }))
}

fn handle_submit_artifact(
    args: &Value,
    ws_override: Option<&str>,
    global_config_path: &Path,
    cwd: &Path,
) -> Result<Value, String> {
    let id = req_str(args, "id")?;
    let file = req_str(args, "file")?;
    let content = req_str(args, "content")?;
    let await_approval = args
        .get("await_approval")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let advance = args
        .get("advance")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    if await_approval && advance {
        return Err("Cannot set both `await_approval: true` and `advance: true`".to_string());
    }

    let rel = sanitize_relative_path(file)?;
    if is_protected_control_plane_path(&rel) {
        return Err(format!(
            "Cannot overwrite protected control-plane file `{file}` via submit_stage_artifact"
        ));
    }
    let ws = resolve_ws(ws_override, global_config_path, cwd)?;
    let mut item = load_work_item(&ws, id).map_err(|e| e.to_string())?;

    let dest = item.dir.join(&rel);
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    engineer_core::config::write_document(&dest, content.as_bytes()).map_err(|e| e.to_string())?;

    if rel == Path::new("brief.md") || rel.starts_with(EVIDENCE_DIR) {
        sync_brief_additional_notes(&item).map_err(|e| e.to_string())?;
    }

    if await_approval {
        request_human_approval(
            &mut item,
            Some(&format!("Submitted `{file}` for human approval.")),
        )
        .map_err(|e| e.to_string())?;
    }

    let mut next_stage = None;
    if advance {
        let s = advance_work_item(&ws, &mut item).map_err(|e| e.to_string())?;
        next_stage = Some(s);
    }

    let instruction = if next_stage.is_some() {
        format!("Stage transitioned. Start a FRESH agent session and call get_stage_context(id=\"{id}\") before continuing.")
    } else if await_approval {
        "Artifact saved and gate set to awaiting_approval (Needs Human). Exit or pause and wait for human sign-off.".to_string()
    } else {
        "Artifact saved. Keep context bounded to current stage.".to_string()
    };

    Ok(json!({
        "id": id,
        "saved": file,
        "stage": item.readme.meta.stage,
        "gate": item.readme.meta.gate,
        "session_boundary": {
            "start_new_session": next_stage.is_some() || await_approval,
            "next_stage": next_stage,
            "instruction": instruction
        }
    }))
}

fn handle_request_human_approval(
    args: &Value,
    ws_override: Option<&str>,
    global_config_path: &Path,
    cwd: &Path,
) -> Result<Value, String> {
    let id = req_str(args, "id")?;
    let reason = req_str(args, "reason")?;

    let ws = resolve_ws(ws_override, global_config_path, cwd)?;
    let mut item = load_work_item(&ws, id).map_err(|e| e.to_string())?;
    request_human_approval(&mut item, Some(reason)).map_err(|e| e.to_string())?;

    Ok(json!({
        "id": id,
        "stage": item.readme.meta.stage,
        "gate": "awaiting_approval",
        "reason": reason,
        "session_boundary": {
            "start_new_session": true,
            "instruction": "Execution paused for human approval (Needs Human). Exit or pause and wait for human sign-off."
        }
    }))
}

fn handle_request_rewind(
    args: &Value,
    ws_override: Option<&str>,
    global_config_path: &Path,
    cwd: &Path,
) -> Result<Value, String> {
    let id = req_str(args, "id")?;
    let target_str = req_str(args, "target_stage")?;
    let reason = req_str(args, "reason")?;

    let target = match target_str {
        "triage" => Stage::Triage,
        "brief" => Stage::Brief,
        "spec" => Stage::Spec,
        "design" => Stage::Design,
        "tickets" => Stage::Tickets,
        other => return Err(format!("Invalid rewind target stage: {other}")),
    };

    let ws = resolve_ws(ws_override, global_config_path, cwd)?;
    let mut item = load_work_item(&ws, id).map_err(|e| e.to_string())?;
    request_rewind(&mut item, target, reason).map_err(|e| e.to_string())?;

    Ok(json!({
        "id": id,
        "gate": "rewind_required",
        "rewind_target": target,
        "session_boundary": {
            "start_new_session": true,
            "instruction": "Execution halted for human rewind approval. Exit this session."
        }
    }))
}

fn handle_run_verification(
    args: &Value,
    ws_override: Option<&str>,
    global_config_path: &Path,
    cwd: &Path,
) -> Result<Value, String> {
    let id = req_str(args, "id")?;
    let ws = resolve_ws(ws_override, global_config_path, cwd)?;
    let item = load_work_item(&ws, id).map_err(|e| e.to_string())?;
    let report = run_layer1_verify(&ws, &item).map_err(|e| e.to_string())?;
    Ok(json!({ "report": report }))
}

fn is_workspace_session() -> bool {
    matches!(
        std::env::var("ENGINEER_ITEM").ok().as_deref(),
        Some("__workspace__")
    )
}

fn handle_propose_branch_switch(args: &Value, workspace_session: bool) -> Result<Value, String> {
    if !workspace_session {
        return Err(
            "propose_branch_switch is only allowed in workspace chat sessions, not in work-item sessions."
                .to_string(),
        );
    }
    let branch = args
        .get("branch")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let worktree_path = args
        .get("worktree_path")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if branch.is_none() && worktree_path.is_none() {
        return Err("Provide either `branch` or `worktree_path` to propose a switch.".to_string());
    }
    let create = args
        .get("create")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let reason = args
        .get("reason")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    Ok(json!({
        "kind": "propose_branch_switch",
        "status": "awaiting_user_confirmation",
        "branch": branch,
        "worktree_path": worktree_path,
        "create": create,
        "reason": reason,
        "message": "An interactive confirmation card has been shown in chat. Wait for the user to accept or decline before assuming the branch or worktree changed."
    }))
}

fn handle_propose_work_items(args: &Value) -> Result<Value, String> {
    let raw_items = args
        .get("items")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "Missing required `items` array".to_string())?;
    if raw_items.is_empty() {
        return Err("`items` must contain at least one proposed work item".to_string());
    }
    let mut normalized_items = Vec::with_capacity(raw_items.len());
    for (idx, item) in raw_items.iter().enumerate() {
        let id = item
            .get("id")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| format!("items[{idx}].id is required"))?;
        let kind = item
            .get("kind")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_uppercase())
            .filter(|s| s == "FEATURE" || s == "ISSUE")
            .ok_or_else(|| format!("items[{idx}].kind must be FEATURE or ISSUE"))?;
        let title = item
            .get("title")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| format!("items[{idx}].title is required"))?;
        let description = item
            .get("description")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| format!("items[{idx}].description is required"))?;
        let raw_tags: Vec<String> = item
            .get("tags")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|t| t.as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_default();
        let tags = engineer_core::state::normalize_tags(&raw_tags);
        let depends_on: Vec<String> = item
            .get("depends_on")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|t| t.as_str().map(|s| s.trim().to_string()))
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default();
        let suggested_mode = item
            .get("suggested_mode")
            .and_then(|v| v.as_str())
            .filter(|s| *s == "draft" || *s == "brief")
            .unwrap_or("draft");

        normalized_items.push(json!({
            "id": id,
            "kind": kind,
            "title": title,
            "description": description,
            "tags": tags,
            "depends_on": depends_on,
            "suggested_mode": suggested_mode,
        }));
    }

    Ok(json!({
        "status": "awaiting_human_confirmation",
        "source_summary": args.get("source_summary").and_then(|v| v.as_str()),
        "items": normalized_items,
        "message": "Proposed work items ready for human review. Wait for the user to confirm before assuming they exist on disk.",
    }))
}

fn handle_fail_ticket_verification(
    args: &Value,
    ws_override: Option<&str>,
    global_config_path: &Path,
    cwd: &Path,
) -> Result<Value, String> {
    let id = req_str(args, "id")?;
    let ticket = req_str(args, "ticket")?;
    let reason = req_str(args, "reason")?;

    let ws = resolve_ws(ws_override, global_config_path, cwd)?;
    let mut item = load_work_item(&ws, id).map_err(|e| e.to_string())?;
    let (file, doc) = item
        .load_tickets()
        .map_err(|e| e.to_string())?
        .into_iter()
        .find(|(f, d)| d.meta.id == ticket || f == ticket)
        .ok_or_else(|| format!("Ticket `{ticket}` not found in `{id}`"))?;

    transition_ticket(&mut item, &file, TicketStatus::InProgress).map_err(|e| e.to_string())?;
    append_revision_log(
        &mut item.readme.body,
        &format!("[ticket:{file} verification_failed]"),
        reason,
    );
    item.save_readme().map_err(|e| e.to_string())?;

    let mut st = load_execution_state(&item.dir).map_err(|e| e.to_string())?;
    let entry = st.tickets.entry(doc.meta.id.clone()).or_default();
    entry.exec_state = ExecState::Failed;
    entry.last_error = Some(reason.to_string());
    save_execution_state(&item.dir, &st).map_err(|e| e.to_string())?;

    Ok(json!({
        "id": id,
        "ticket": doc.meta.id,
        "file": file,
        "status": "in_progress",
        "exec_state": "failed",
        "reason": reason,
    }))
}

fn handle_advance(
    args: &Value,
    ws_override: Option<&str>,
    global_config_path: &Path,
    cwd: &Path,
) -> Result<Value, String> {
    let id = req_str(args, "id")?;
    let ws = resolve_ws(ws_override, global_config_path, cwd)?;
    let mut item = load_work_item(&ws, id).map_err(|e| e.to_string())?;
    let next = advance_work_item(&ws, &mut item).map_err(|e| e.to_string())?;
    Ok(json!({
        "id": id,
        "stage": next,
        "session_boundary": {
            "start_new_session": true,
            "next_stage": next,
            "instruction": format!("Advanced to `{next}`. Start a FRESH agent session and call get_stage_context(id=\"{id}\").")
        }
    }))
}

fn req_str<'a>(args: &'a Value, key: &str) -> Result<&'a str, String> {
    args.get(key)
        .and_then(|v| v.as_str())
        .ok_or_else(|| format!("Missing required string argument `{key}`"))
}

fn sanitize_relative_path(raw: &str) -> Result<PathBuf, String> {
    core_sanitize_relative_path(raw).map_err(|_| "Invalid relative artifact path".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use engineer_core::config::init_workspace;
    use engineer_core::state::{create_work_item, WorkType};
    use tempfile::TempDir;

    #[test]
    fn code_citation_tool_returns_an_explicit_marker_and_source() {
        let cwd = Path::new("/repo");
        let response = call_tool(
            "cite_code",
            &json!({"path":"src/lib.rs","start_line":7,"end_line":10,"symbol":"run","excerpt":"fn run() {}"}),
            Path::new("config.toml"),
            cwd,
            None,
        );
        assert_eq!(response["isError"], false);
        let payload: Value =
            serde_json::from_str(response["content"][0]["text"].as_str().unwrap()).unwrap();
        let marker = payload["citation_marker"].as_str().unwrap();
        assert!(marker.starts_with("[cite:") && marker.ends_with(']'));
        assert_eq!(
            payload["code_source"]["path"],
            cwd.join("src/lib.rs").to_string_lossy().as_ref()
        );
        assert_eq!(payload["code_source"]["start_line"], 7);
        assert_eq!(payload["code_source"]["end_line"], 10);
        assert_eq!(payload["code_source"]["symbol"], "run");
        assert_eq!(payload["code_source"]["excerpt"], "fn run() {}");

        let result = handle_cite_code(&json!({"symbol":"unlocated"}), cwd).unwrap();
        assert!(result["code_source"]["path"].is_null());
    }

    #[test]
    fn mcp_initialize_tools_list_and_context_roundtrip() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        let ws =
            init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg).unwrap();
        create_work_item(&ws, "FEAT-7", "MCP test", WorkType::Feature).unwrap();

        let init_resp = handle_line(
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}"#,
            &global_cfg,
            &repo,
        )
        .unwrap();
        assert!(init_resp.error.is_none());

        let list_resp = handle_line(
            r#"{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}"#,
            &global_cfg,
            &repo,
        )
        .unwrap();
        let result = list_resp.result.unwrap();
        let tools = result["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 27);
        assert!(tools.iter().any(|tool| tool["name"] == "cite_code"));

        let ctx_resp = handle_line(
            r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_stage_context","arguments":{"id":"FEAT-7"}}}"#,
            &global_cfg,
            &repo,
        )
        .unwrap();
        let text = ctx_resp.result.unwrap()["content"][0]["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(text.contains("FEAT-7"));
        assert!(text.contains("session_boundary"));
    }

    #[test]
    fn sql_mcp_tools_respect_enabled_and_internal_flags_and_project_binding() {
        use chrono::Utc;
        use engineer_core::sql_mcp::{
            encrypt_secret, load_or_create_master_key, DbCredentialRecord, DbType, SslMode,
        };

        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg).unwrap();

        let key = load_or_create_master_key(&global_cfg).unwrap();
        let enc = encrypt_secret(&key, "supersecret").unwrap();

        let mut global = GlobalConfig::load(&global_cfg).unwrap();
        global.sql_mcp.enabled = true;
        global.sql_mcp.mcp_internal = true;
        global.sql_mcp.credentials.push(DbCredentialRecord {
            id: "db_demo".to_string(),
            name: "Demo DB".to_string(),
            db_type: DbType::Postgres,
            host: "localhost".to_string(),
            port: Some(5432),
            database: "demo_dev".to_string(),
            username: "postgres".to_string(),
            ssl_mode: SslMode::Prefer,
            environment: "development".to_string(),
            projects: vec!["demo".to_string()],
            extra_params: None,
            encrypted_password: Some(enc.clone()),
            created_at: Utc::now(),
            updated_at: Utc::now(),
        });
        global.sql_mcp.credentials.push(DbCredentialRecord {
            id: "db_other".to_string(),
            name: "Other Project DB".to_string(),
            db_type: DbType::Postgres,
            host: "localhost".to_string(),
            port: Some(5432),
            database: "other_prod".to_string(),
            username: "postgres".to_string(),
            ssl_mode: SslMode::Require,
            environment: "production".to_string(),
            projects: vec!["other".to_string()],
            extra_params: None,
            encrypted_password: Some(enc),
            created_at: Utc::now(),
            updated_at: Utc::now(),
        });
        global.save(&global_cfg).unwrap();

        // Expose the six SQL tools when the internal bridge is enabled.
        let list_resp = handle_line(
            r#"{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}"#,
            &global_cfg,
            &repo,
        )
        .unwrap();
        let tools = list_resp.result.unwrap()["tools"].as_array().unwrap().len();
        assert_eq!(tools, 33);

        // sql_list_databases filters to "demo" workspace and hides password
        let db_resp = handle_line(
            r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"sql_list_databases","arguments":{}}}"#,
            &global_cfg,
            &repo,
        )
        .unwrap();
        let text = db_resp.result.unwrap()["content"][0]["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(text.contains("db_demo"));
        assert!(!text.contains("db_other"));
        assert!(!text.contains("supersecret"));

        // Disabling the internal bridge leaves only the built-in tools.
        global.sql_mcp.mcp_internal = false;
        global.save(&global_cfg).unwrap();
        let list_resp2 = handle_line(
            r#"{"jsonrpc":"2.0","id":3,"method":"tools/list","params":{}}"#,
            &global_cfg,
            &repo,
        )
        .unwrap();
        let tools2 = list_resp2.result.unwrap()["tools"]
            .as_array()
            .unwrap()
            .len();
        assert_eq!(tools2, 27);
    }

    #[test]
    fn triage_evidence_auto_lists_in_brief_and_enforces_read_only() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        let ws =
            init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg).unwrap();
        let item = create_work_item(&ws, "BUG-10", "DB timeout", WorkType::Issue).unwrap();

        let mut global = GlobalConfig::load(&global_cfg).unwrap();
        global.gcloud.enabled = true;
        global.gcloud.read_only = false;
        global.sql_mcp.enabled = true;
        global.sql_mcp.mcp_internal = true;
        global.sql_mcp.enable_write_operations = true;
        global.save(&global_cfg).unwrap();

        // Triage stage always enforces GCloud read-only rule even if gcloud.read_only is false.
        let ctx_resp = handle_line(
            r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_stage_context","arguments":{"id":"BUG-10"}}}"#,
            &global_cfg,
            &repo,
        )
        .unwrap();
        let ctx_text = ctx_resp.result.unwrap()["content"][0]["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(ctx_text.contains("GCloud CLI Read-Only Rule:"));

        // Submit evidence before brief.md, then brief.md, then another evidence file.
        for (id, file, content) in [
            (2, "evidence/01-logs.md", "# Logs\n\nError at 10:00Z"),
            (
                3,
                "evidence/02-timeline.md",
                "# Timeline\n\n- 10:00Z timeout",
            ),
            (
                4,
                "brief.md",
                "# Brief\n\n## Hypothesis\nPool exhaustion.\n",
            ),
            (5, "evidence/03-db-orders.md", "# DB Snapshot\n\n10 rows"),
        ] {
            let req = json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": "tools/call",
                "params": {
                    "name": "submit_stage_artifact",
                    "arguments": {
                        "id": "BUG-10",
                        "file": file,
                        "content": content
                    }
                }
            })
            .to_string();
            let resp = handle_line(&req, &global_cfg, &repo).unwrap();
            assert_eq!(resp.result.unwrap()["isError"], false);
        }

        let brief = std::fs::read_to_string(item.dir.join("brief.md")).unwrap();
        assert!(brief.contains("## Additional Notes"));
        assert!(brief.contains("- [evidence/01-logs.md](evidence/01-logs.md)"));
        assert!(brief.contains("- [evidence/02-timeline.md](evidence/02-timeline.md)"));
        assert!(brief.contains("- [evidence/03-db-orders.md](evidence/03-db-orders.md)"));

        // Mutating SQL is rejected at triage stage even when enable_write_operations is true.
        let sql_resp = handle_line(
            r#"{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"sql_execute_query","arguments":{"work_item_id":"BUG-10","db_type":"sqlite","connection_string":":memory:","query":"DELETE FROM orders"}}}"#,
            &global_cfg,
            &repo,
        )
        .unwrap();
        let sql_result = sql_resp.result.unwrap();
        assert_eq!(sql_result["isError"], true);
        assert!(sql_result["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("strictly read-only"));
    }

    /// A session for `BUG-10` (triage), next to `FEAT-1` and a second workspace.
    fn database_setup() -> (TempDir, std::path::PathBuf, std::path::PathBuf) {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        for name in ["demo", "other"] {
            let artifacts = tmp.path().join(name);
            let ws =
                init_workspace(name, &artifacts, "app", &repo, "main", None, &global_cfg).unwrap();
            create_work_item(&ws, "BUG-10", "DB timeout", WorkType::Issue).unwrap();
            create_work_item(&ws, "FEAT-1", "Feature", WorkType::Feature).unwrap();
        }
        let mut global = GlobalConfig::load(&global_cfg).unwrap();
        global.sql_mcp.enabled = true;
        global.sql_mcp.mcp_internal = true;
        global.sql_mcp.enable_write_operations = true;
        global.save(&global_cfg).unwrap();
        (tmp, global_cfg, repo)
    }

    fn database_error(
        (_, global_cfg, repo): &(TempDir, std::path::PathBuf, std::path::PathBuf),
        scope: Option<WorkItemScope<'_>>,
        args: Value,
    ) -> String {
        let req = json!({
            "jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": { "name": "sql_execute_query", "arguments": args }
        });
        let result = handle_line_in_scope(&req.to_string(), global_cfg, repo, scope)
            .unwrap()
            .result
            .unwrap();
        assert_eq!(result["isError"], true);
        result["content"][0]["text"].as_str().unwrap().to_string()
    }

    #[test]
    fn a_triage_session_cannot_change_data_whatever_the_agent_says() {
        let setup = database_setup();
        let scope = |item| {
            Some(WorkItemScope {
                item,
                workspace: Some("demo"),
            })
        };
        // The unknown credential stops every query that gets past the rule.
        let delete =
            json!({ "workspace": "demo", "credential_id": "none", "query": "DELETE FROM orders" });
        let claims_other_item = json!({
            "workspace": "demo", "credential_id": "none", "query": "DELETE FROM orders",
            "work_item_id": "FEAT-1"
        });
        let read = json!({ "workspace": "demo", "credential_id": "none", "query": "SELECT 1" });
        for args in [&delete, &claims_other_item] {
            let err = database_error(&setup, scope("BUG-10"), args.clone());
            assert!(err.contains("strictly read-only"), "{err}");
        }
        for (item, args) in [
            ("BUG-10", &read),
            ("FEAT-1", &delete),
            ("icm-item", &delete),
        ] {
            let err = database_error(&setup, scope(item), args.clone());
            assert!(err.contains("`none` was not found"), "{item}: {err}");
        }

        // Only `other` has this item, and nothing in the request says so.
        let ws = resolve_workspace(Some("other"), &setup.2, &setup.1).unwrap();
        create_work_item(&ws, "BUG-11", "Only here", WorkType::Issue).unwrap();
        let other = Some(WorkItemScope {
            item: "BUG-11",
            workspace: Some("other"),
        });
        let unnamed = json!({ "credential_id": "none", "query": "DELETE FROM orders" });
        let err = database_error(&setup, other, unnamed);
        assert!(err.contains("strictly read-only"), "{err}");

        let readme = setup.0.path().join("demo/active-work/FEAT-1/README.md");
        std::fs::write(readme, "damaged").unwrap();
        let err = database_error(&setup, scope("FEAT-1"), delete);
        assert!(!err.contains("was not found"), "{err}");
    }

    #[test]
    fn a_session_uses_only_the_databases_of_its_workspace() {
        let setup = database_setup();
        let mut global = GlobalConfig::load(&setup.1).unwrap();
        global.sql_mcp.credentials = vec![serde_json::from_value(json!({
            "id": "db_1", "name": "orders", "db_type": "sqlite", "database": "orders.db",
            "environment": "development", "projects": ["other"],
            "created_at": "2026-01-01T00:00:00Z", "updated_at": "2026-01-01T00:00:00Z"
        }))
        .unwrap()];
        global.save(&setup.1).unwrap();
        let scope = Some(WorkItemScope {
            item: "FEAT-1",
            workspace: Some("demo"),
        });
        let query = |workspace: &str| json!({ "workspace": workspace, "credential_id": "db_1", "query": "SELECT 1" });
        let err = database_error(&setup, scope, query("other"));
        assert!(err.contains("cannot override its workspace"), "{err}");
        for scope in [scope, None] {
            let err = database_error(&setup, scope, query("demo"));
            assert!(err.contains("is not bound to workspace"), "{err}");
        }
        // Both workspaces use the same repository, so the folder alone cannot tell.
        let mut global = GlobalConfig::load(&setup.1).unwrap();
        global.sql_mcp.credentials[0].projects = vec!["demo".into()];
        global.save(&setup.1).unwrap();
        let other = Some(WorkItemScope {
            item: "FEAT-1",
            workspace: Some("other"),
        });
        let unnamed = json!({ "credential_id": "db_1", "query": "SELECT 1" });
        let err = database_error(&setup, other, unnamed);
        assert!(err.contains("is not bound to workspace `other`"), "{err}");
        let list = json!({
            "jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": { "name": "sql_list_databases", "arguments": {} }
        });
        let result = handle_line_in_scope(&list.to_string(), &setup.1, &setup.2, other)
            .unwrap()
            .result
            .unwrap();
        let text = result["content"][0]["text"].as_str().unwrap();
        assert!(text.contains(r#""workspace": "other""#), "{text}");
        assert!(!text.contains("db_1"), "{text}");
        let err = database_error(&setup, None, query("made-up"));
        assert!(err.contains("made-up"), "{err}");
    }

    #[test]
    fn read_only_queries_cannot_hide_a_write() {
        for query in [
            "SELECT * FROM orders",
            "-- note\nSELECT 1;",
            "/* note */ WITH a AS (SELECT 1) SELECT * FROM a",
        ] {
            assert!(sql_bridge::is_read_only_sql(query), "{query}");
        }
        for query in [
            "SELECT * INTO copy FROM orders",
            "SELECT 1 INTO OUTFILE '/tmp/x'",
            "/*!INSERT INTO orders*/ SELECT 1",
            "/*M!INSERT INTO orders*/ SELECT 1",
            "SELECT 1 /*!50000 INTO OUTFILE '/tmp/x' */",
        ] {
            assert!(!sql_bridge::is_read_only_sql(query), "{query}");
        }
    }

    #[test]
    fn work_item_session_rejects_cross_item_and_cross_workspace_submissions() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        let ws = init_workspace(
            "demo",
            &tmp.path().join("artifacts"),
            "app",
            &repo,
            "main",
            None,
            &global_cfg,
        )
        .unwrap();
        let current = create_work_item(&ws, "FEAT-9", "Current item", WorkType::Feature).unwrap();
        let other = create_work_item(&ws, "FEAT-10", "Other item", WorkType::Feature).unwrap();
        let other_design = other.dir.join("design.md");
        std::fs::write(&other_design, "Existing design").unwrap();
        let other_readme = other.dir.join("README.md");
        let original_readme = std::fs::read(&other_readme).unwrap();
        let scope = Some(WorkItemScope {
            item: "FEAT-9",
            workspace: Some("demo"),
        });
        let submit = |id: &str, workspace: &str| {
            let req = json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": "submit_stage_artifact",
                    "arguments": {
                        "id": id,
                        "workspace": workspace,
                        "file": "design.md",
                        "content": "Current design",
                        "await_approval": true
                    }
                }
            });
            handle_line_in_scope(&req.to_string(), &global_cfg, &repo, scope)
                .unwrap()
                .result
                .unwrap()
        };

        let rejected_item = submit("FEAT-10", "demo");
        assert_eq!(rejected_item["isError"], true);
        assert!(rejected_item["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("FEAT-9"));
        assert_eq!(
            std::fs::read_to_string(other_design).unwrap(),
            "Existing design"
        );
        assert_eq!(std::fs::read(other_readme).unwrap(), original_readme);

        let rejected_workspace = submit("FEAT-9", "another-workspace");
        assert_eq!(rejected_workspace["isError"], true);
        assert!(rejected_workspace["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("cannot override its workspace"));
        assert!(!current.dir.join("design.md").exists());

        let accepted = submit("FEAT-9", "demo");
        assert_eq!(accepted["isError"], false);
        let payload: Value =
            serde_json::from_str(accepted["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(payload["id"], "FEAT-9");
        assert_eq!(payload["gate"], "awaiting_approval");
        assert_eq!(
            std::fs::read_to_string(current.dir.join("design.md")).unwrap(),
            "Current design"
        );
    }

    #[test]
    fn request_human_approval_and_submit_await_approval_set_gate() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        let ws =
            init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg).unwrap();
        create_work_item(&ws, "FEAT-8", "Needs human test", WorkType::Feature).unwrap();

        // 1. Standalone request_human_approval sets gate = awaiting_approval.
        let req = r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"request_human_approval","arguments":{"id":"FEAT-8","reason":"Need human to confirm scope"}}}"#;
        let resp = handle_line(req, &global_cfg, &repo).unwrap();
        let res = resp.result.unwrap();
        assert_eq!(res["isError"], false);
        let payload: Value =
            serde_json::from_str(res["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(payload["gate"], "awaiting_approval");
        assert_eq!(payload["session_boundary"]["start_new_session"], true);

        let loaded = load_work_item(&ws, "FEAT-8").unwrap();
        assert_eq!(
            loaded.readme.meta.gate,
            engineer_core::state::Gate::AwaitingApproval
        );
        assert!(loaded.readme.body.contains("Need human to confirm scope"));

        // 2. submit_stage_artifact with await_approval=true and advance=true is rejected.
        let bad_req = r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"submit_stage_artifact","arguments":{"id":"FEAT-8","file":"brief.md","content":"hello","await_approval":true,"advance":true}}}"#;
        let bad_resp = handle_line(bad_req, &global_cfg, &repo).unwrap();
        assert_eq!(bad_resp.result.unwrap()["isError"], true);

        // 3. submit_stage_artifact with await_approval=true syncs artifact index and sets gate.
        let ok_req = r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"submit_stage_artifact","arguments":{"id":"FEAT-8","file":"brief.md","content":"hello","await_approval":true}}}"#;
        let ok_resp = handle_line(ok_req, &global_cfg, &repo).unwrap();
        let ok_res = ok_resp.result.unwrap();
        assert_eq!(ok_res["isError"], false);
        let loaded = load_work_item(&ws, "FEAT-8").unwrap();
        assert!(loaded
            .readme
            .body
            .contains("`brief.md` — Awaiting approval"));
    }

    #[test]
    fn an_agent_cannot_deliver_work_that_was_not_verified() {
        let tmp = TempDir::new().unwrap();
        let config = tmp.path().join("config.yaml");
        let ws = init_workspace(
            "demo",
            &tmp.path().join("artifacts"),
            "app",
            tmp.path(),
            "main",
            Some("true".to_string()),
            &config,
        )
        .unwrap();
        let mut item = create_work_item(&ws, "FEAT-1", "Checked", WorkType::Feature).unwrap();
        item.readme.meta.stage = Stage::Verification;
        item.save_readme().unwrap();
        let args = json!({ "id": "FEAT-1" });
        let advance = || handle_advance(&args, Some("demo"), &config, tmp.path());

        let err = advance().unwrap_err();
        assert!(err.contains("`app` has not been verified"), "{err}");
        let submit = json!({
            "id": "FEAT-1", "file": "verification-report.md",
            "content": "PASSED", "advance": true,
        });
        assert!(handle_submit_artifact(&submit, Some("demo"), &config, tmp.path()).is_err());

        let result = handle_run_verification(&args, Some("demo"), &config, tmp.path()).unwrap();
        assert_eq!(result["report"]["outcome"], "passed");
        assert_eq!(advance().unwrap()["stage"], "delivery");
    }

    #[test]
    fn submit_artifact_rejects_control_plane_paths_without_writing() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        let ws =
            init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg).unwrap();
        let item = create_work_item(&ws, "FEAT-8", "Protected paths", WorkType::Feature).unwrap();
        let original = std::fs::read_to_string(item.dir.join("README.md")).unwrap();

        for file in [
            "README.md",
            "readme.md",
            "execution_state.yaml",
            "rewind-request.md",
            "sessions/session.chat.jsonl",
            "attachments/image.png",
        ] {
            let args = json!({ "id": "FEAT-8", "file": file, "content": "overwritten" });
            let err = handle_submit_artifact(&args, None, &global_cfg, &repo).unwrap_err();
            assert!(err.contains("protected control-plane file"), "{err}");
        }
        assert_eq!(
            std::fs::read_to_string(item.dir.join("README.md")).unwrap(),
            original
        );
        assert!(!item.dir.join("sessions").exists());
        assert!(!item.dir.join("attachments").exists());
    }

    #[test]
    fn fail_ticket_verification_tool_moves_ticket_to_in_progress_and_records_error() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        let ws =
            init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg).unwrap();
        let mut item = create_work_item(&ws, "ISSUE-2", "Verify failure", WorkType::Issue).unwrap();
        std::fs::create_dir_all(item.dir.join("tickets")).unwrap();
        std::fs::write(
            item.dir.join("tickets/ISSUE-2-01.md"),
            "---\nid: ISSUE-2-01\nparent: ISSUE-2\nstatus: verification\ntarget_repo: app\n---\n\n# ISSUE-2-01: Validate\n",
        )
        .unwrap();

        let req = r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"fail_ticket_verification","arguments":{"id":"ISSUE-2","ticket":"ISSUE-2-01","reason":"409 Conflict missing on stale If-Match"}}}"#;
        let resp = handle_line(req, &global_cfg, &repo).unwrap();
        assert!(resp.result.is_some());
        assert_eq!(resp.result.unwrap()["isError"], json!(false));

        item = load_work_item(&ws, "ISSUE-2").unwrap();
        let tickets = item.load_tickets().unwrap();
        assert_eq!(tickets[0].1.meta.status, TicketStatus::InProgress);

        let st = load_execution_state(&item.dir).unwrap();
        assert_eq!(st.tickets["ISSUE-2-01"].exec_state, ExecState::Failed);
        assert_eq!(
            st.tickets["ISSUE-2-01"].last_error.as_deref(),
            Some("409 Conflict missing on stale If-Match")
        );
    }

    #[test]
    fn propose_branch_switch_only_allowed_in_workspace_sessions() {
        let args = json!({ "branch": "squarev2", "reason": "Move to Square payment branch" });
        let err = handle_propose_branch_switch(&args, false).unwrap_err();
        assert!(err.contains("only allowed in workspace chat sessions"));

        let ok = handle_propose_branch_switch(&args, true).unwrap();
        assert_eq!(ok["kind"], "propose_branch_switch");
        assert_eq!(ok["status"], "awaiting_user_confirmation");
        assert_eq!(ok["branch"], "squarev2");

        let missing = handle_propose_branch_switch(&json!({}), true).unwrap_err();
        assert!(missing.contains("branch"));
    }

    #[test]
    fn search_context_resources_requires_embedding_model() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg).unwrap();

        let resp = handle_line(
            r#"{"jsonrpc":"2.0","id":41,"method":"tools/call","params":{"name":"search_context_resources","arguments":{"workspace":"demo","query":"hello"}}}"#,
            &global_cfg,
            &repo,
        )
        .unwrap();
        let payload = resp.result.unwrap();
        assert_eq!(payload["isError"], true);
        let text = payload["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("Settings > Embeddings"), "{text}");
    }
}
