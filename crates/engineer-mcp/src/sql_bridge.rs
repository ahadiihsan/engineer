use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::Stdio;

use engineer_core::config::{GlobalConfig, WorkspaceConfig};
use engineer_core::error::EngineerError;
use engineer_core::sql_mcp::{
    decrypt_secret, load_or_create_master_key, redact_connection_secrets, sql_mcp_command,
    DbCredentialRecord, DbCredentialView,
};
use engineer_core::state::{load_work_item, Stage};
use serde_json::{json, Value};

use crate::{resolve_ws, WorkItemScope};

pub fn sql_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "sql_list_databases",
            "description": "List configured encrypted database credentials bound to the current workspace/project (metadata only, passwords are never exposed).",
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true,
                "openWorldHint": false
            },
            "inputSchema": {
                "type": "object",
                "properties": {
                    "workspace": { "type": "string", "description": "Optional workspace/project name override." },
                    "environment": { "type": "string", "description": "Optional environment filter (e.g. development, staging, production, or custom)." },
                    "all": { "type": "boolean", "description": "List all configured credentials regardless of project binding." }
                }
            }
        }),
        json!({
            "name": "sql_detect_databases",
            "description": "Auto-detect available databases from running Docker containers and project config files via sql-mcp.",
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true,
                "openWorldHint": false
            },
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project_path": { "type": "string", "description": "Absolute path to the project root to scan." }
                }
            }
        }),
        json!({
            "name": "sql_get_tables",
            "description": "List all tables in a database via sql-mcp. Provide either `credential_id` (recommended) or `db_type` + `connection_string`.",
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true,
                "openWorldHint": false
            },
            "inputSchema": {
                "type": "object",
                "properties": {
                    "credential_id": { "type": "string", "description": "ID of a saved database credential from sql_list_databases." },
                    "db_type": { "type": "string", "enum": ["postgres", "mysql", "sqlite"] },
                    "connection_string": { "type": "string" },
                    "workspace": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "sql_get_columns",
            "description": "Get column definitions for a specific table via sql-mcp. Provide either `credential_id` or `db_type` + `connection_string`.",
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true,
                "openWorldHint": false
            },
            "inputSchema": {
                "type": "object",
                "required": ["table_name"],
                "properties": {
                    "table_name": { "type": "string" },
                    "credential_id": { "type": "string" },
                    "db_type": { "type": "string", "enum": ["postgres", "mysql", "sqlite"] },
                    "connection_string": { "type": "string" },
                    "workspace": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "sql_execute_query",
            "description": "Execute a SQL query against a database via sql-mcp. Provide either `credential_id` or `db_type` + `connection_string`. At the `triage` stage, only read-only queries are permitted.",
            "inputSchema": {
                "type": "object",
                "required": ["query"],
                "properties": {
                    "query": { "type": "string" },
                    "credential_id": { "type": "string" },
                    "db_type": { "type": "string", "enum": ["postgres", "mysql", "sqlite"] },
                    "connection_string": { "type": "string" },
                    "workspace": { "type": "string" },
                    "work_item_id": { "type": "string", "description": "Optional work item ID. Queries are read-only while this item, or the item of this session, is in triage." }
                }
            }
        }),
        json!({
            "name": "sql_prompt_story",
            "description": "Generate a technical storytelling prompt via sql-mcp.",
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true,
                "openWorldHint": false
            },
            "inputSchema": {
                "type": "object",
                "required": ["topic"],
                "properties": {
                    "topic": { "type": "string" },
                    "context": { "type": "string" }
                }
            }
        }),
    ]
}

pub fn handle_sql_tool(
    name: &str,
    args: &Value,
    global_config_path: &Path,
    cwd: &Path,
    scope: Option<WorkItemScope<'_>>,
) -> Result<Value, String> {
    if let Some(scope) = scope {
        scope.validate_workspace(args.get("workspace").and_then(|v| v.as_str()))?;
    }
    let global = GlobalConfig::load(global_config_path).map_err(|e| e.to_string())?;
    if !global.sql_mcp.enabled {
        return Err("SQL MCP is disabled in Engineer settings.".to_string());
    }
    if !global.sql_mcp.mcp_internal {
        return Err("SQL MCP internal mode is disabled in Engineer settings.".to_string());
    }

    match name {
        "sql_list_databases" => {
            handle_list_databases(&global, args, scope, global_config_path, cwd)
        }
        "sql_detect_databases" => invoke_sql_mcp(
            global_config_path,
            "detect_databases",
            args.clone(),
            global.sql_mcp.enable_write_operations,
        ),
        "sql_get_tables" => {
            let forwarded = resolve_connection_args(&global, args, scope, global_config_path, cwd)?;
            invoke_sql_mcp(
                global_config_path,
                "get_tables",
                forwarded,
                global.sql_mcp.enable_write_operations,
            )
        }
        "sql_get_columns" => {
            let table_name = args
                .get("table_name")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required string argument `table_name`".to_string())?;
            let mut forwarded =
                resolve_connection_args(&global, args, scope, global_config_path, cwd)?;
            forwarded["table_name"] = json!(table_name);
            invoke_sql_mcp(
                global_config_path,
                "get_columns",
                forwarded,
                global.sql_mcp.enable_write_operations,
            )
        }
        "sql_execute_query" => {
            let query = args
                .get("query")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required string argument `query`".to_string())?;
            let triage_read_only = is_triage_query(args, scope, global_config_path, cwd)?;
            if triage_read_only && !is_read_only_sql(query) {
                return Err(
                    "Stage `triage` is strictly read-only; mutating SQL statements are not allowed."
                        .to_string(),
                );
            }
            let mut forwarded =
                resolve_connection_args(&global, args, scope, global_config_path, cwd)?;
            forwarded["query"] = json!(query);
            let allow_write = global.sql_mcp.enable_write_operations && !triage_read_only;
            invoke_sql_mcp(global_config_path, "execute_query", forwarded, allow_write)
        }
        "sql_prompt_story" => invoke_sql_mcp(
            global_config_path,
            "prompt_story",
            args.clone(),
            global.sql_mcp.enable_write_operations,
        ),
        other => Err(format!("Unknown SQL MCP tool: {other}")),
    }
}

fn handle_list_databases(
    global: &GlobalConfig,
    args: &Value,
    scope: Option<WorkItemScope<'_>>,
    global_config_path: &Path,
    cwd: &Path,
) -> Result<Value, String> {
    let show_all = args.get("all").and_then(|v| v.as_bool()).unwrap_or(false);
    let env_filter = args.get("environment").and_then(|v| v.as_str());
    let resolved_ws = session_workspace(args, scope, global_config_path, cwd)
        .ok()
        .map(|w| w.id);

    let views: Vec<DbCredentialView> = global
        .sql_mcp
        .credentials
        .iter()
        .filter(|cred| {
            if let Some(env) = env_filter {
                if !cred.environment.eq_ignore_ascii_case(env) {
                    return false;
                }
            }
            if show_all {
                return true;
            }
            match &resolved_ws {
                Some(ws_id) => cred.projects.is_empty() || cred.projects.iter().any(|p| p == ws_id),
                None => true,
            }
        })
        .map(DbCredentialView::from)
        .collect();

    Ok(json!({
        "workspace": resolved_ws,
        "databases": views
    }))
}

fn resolve_connection_args(
    global: &GlobalConfig,
    args: &Value,
    scope: Option<WorkItemScope<'_>>,
    global_config_path: &Path,
    cwd: &Path,
) -> Result<Value, String> {
    if let Some(cred_id) = args.get("credential_id").and_then(|v| v.as_str()) {
        let cred = global
            .sql_mcp
            .credentials
            .iter()
            .find(|c| c.id == cred_id)
            .ok_or_else(|| format!("Database credential `{cred_id}` was not found"))?;

        if !cred.projects.is_empty() {
            let ws = session_workspace(args, scope, global_config_path, cwd)?;
            if !cred.projects.contains(&ws.id) {
                return Err(format!(
                    "Database credential `{}` is not bound to workspace `{}`",
                    cred.name, ws.id
                ));
            }
        }

        let conn_str = decrypt_connection_string(cred, global_config_path)?;
        return Ok(json!({
            "db_type": cred.db_type.as_str(),
            "connection_string": conn_str
        }));
    }

    let db_type = args
        .get("db_type")
        .and_then(|v| v.as_str())
        .ok_or_else(|| {
            "Provide either `credential_id` or `db_type` + `connection_string`".to_string()
        })?;
    let connection_string = args
        .get("connection_string")
        .and_then(|v| v.as_str())
        .ok_or_else(|| {
            "Provide either `credential_id` or `db_type` + `connection_string`".to_string()
        })?;

    Ok(json!({
        "db_type": db_type,
        "connection_string": connection_string
    }))
}

fn decrypt_connection_string(
    cred: &DbCredentialRecord,
    global_config_path: &Path,
) -> Result<String, String> {
    let password = if let Some(enc) = &cred.encrypted_password {
        let key = load_or_create_master_key(global_config_path).map_err(|e| e.to_string())?;
        Some(decrypt_secret(&key, enc).map_err(|e| e.to_string())?)
    } else {
        None
    };
    Ok(cred.build_connection_string(password.as_deref()))
}

fn spawn_sql_mcp(
    global_config_path: &Path,
    enable_write_operations: bool,
) -> Result<std::process::Child, String> {
    let mut cmd = sql_mcp_command(global_config_path).map_err(|e| e.to_string())?;

    if enable_write_operations {
        cmd.arg("--enable-write-operations");
    }

    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Failed to start @adetxt/sql-mcp: {e}"))
}

fn invoke_sql_mcp(
    global_config_path: &Path,
    tool_name: &str,
    arguments: Value,
    enable_write_operations: bool,
) -> Result<Value, String> {
    let mut child = spawn_sql_mcp(global_config_path, enable_write_operations)?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "Failed to open sql-mcp stdin".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to open sql-mcp stdout".to_string())?;

    let init_req = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": { "name": "engineer-mcp", "version": env!("CARGO_PKG_VERSION") }
        }
    });
    let init_notif = json!({
        "jsonrpc": "2.0",
        "method": "notifications/initialized"
    });
    let call_req = json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "tools/call",
        "params": {
            "name": tool_name,
            "arguments": arguments
        }
    });

    for msg in [&init_req, &init_notif, &call_req] {
        let line = serde_json::to_string(msg).map_err(|e| e.to_string())?;
        writeln!(stdin, "{line}").map_err(|e| format!("Failed writing to sql-mcp: {e}"))?;
    }
    stdin
        .flush()
        .map_err(|e| format!("Failed flushing sql-mcp stdin: {e}"))?;
    drop(stdin);

    let reader = BufReader::new(stdout);
    let mut tool_response: Option<Value> = None;
    for line in reader.lines() {
        let line = line.map_err(|e| format!("Failed reading sql-mcp output: {e}"))?;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
            if val.get("id").and_then(|v| v.as_i64()) == Some(2) {
                tool_response = Some(val);
                break;
            }
        }
    }

    let _ = child.kill();
    let _ = child.wait();

    let conn_str_for_redact = arguments
        .get("connection_string")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let resp =
        tool_response.ok_or_else(|| "sql-mcp exited without returning a response".to_string())?;
    if let Some(err) = resp.get("error") {
        return Err(redact_connection_secrets(
            &err.to_string(),
            &conn_str_for_redact,
            None,
        ));
    }
    let result = resp.get("result").cloned().unwrap_or(Value::Null);
    if result.get("isError").and_then(|v| v.as_bool()) == Some(true) {
        let msg = result
            .get("content")
            .and_then(|c| c.as_array())
            .and_then(|arr| arr.first())
            .and_then(|item| item.get("text"))
            .and_then(|t| t.as_str())
            .unwrap_or("sql-mcp tool error");
        return Err(redact_connection_secrets(msg, &conn_str_for_redact, None));
    }
    Ok(result)
}

/// The workspace the agent names, or else the one its session belongs to. The folder comes
/// last, because several workspaces can share a repository.
fn session_workspace(
    args: &Value,
    scope: Option<WorkItemScope<'_>>,
    global_config_path: &Path,
    cwd: &Path,
) -> Result<WorkspaceConfig, String> {
    let named = args.get("workspace").and_then(|v| v.as_str());
    let workspace = named.or(scope.and_then(|scope| scope.workspace));
    resolve_ws(workspace, global_config_path, cwd)
}

/// Whether the session's item, or the item the agent names, is in triage.
fn is_triage_query(
    args: &Value,
    scope: Option<WorkItemScope<'_>>,
    global_config_path: &Path,
    cwd: &Path,
) -> Result<bool, String> {
    let named = args.get("work_item_id").and_then(|v| v.as_str());
    let session = scope.map(|scope| scope.item);
    if named.is_none() && session.is_none() {
        return Ok(false);
    }
    let ws = session_workspace(args, scope, global_config_path, cwd)?;
    if let Some(id) = session {
        match load_work_item(&ws, id) {
            Ok(item) if item.readme.meta.stage == Stage::Triage => return Ok(true),
            // ICM items are not on the board and have no triage stage.
            Ok(_) | Err(EngineerError::WorkItemNotFound(_)) => {}
            Err(err) => return Err(err.to_string()),
        }
    }
    let Some(id) = named else {
        return Ok(false);
    };
    let item = load_work_item(&ws, id).map_err(|e| e.to_string())?;
    Ok(item.readme.meta.stage == Stage::Triage)
}

pub(crate) fn is_read_only_sql(query: &str) -> bool {
    // MySQL and MariaDB run what is inside these comments.
    if query.contains("/*!") || query.to_ascii_uppercase().contains("/*M!") {
        return false;
    }
    let mut s = query.trim();
    loop {
        if let Some(rest) = s.strip_prefix("--") {
            s = rest
                .split_once('\n')
                .map(|(_, after)| after)
                .unwrap_or("")
                .trim();
        } else if let Some(rest) = s.strip_prefix("/*") {
            let Some((_, after)) = rest.split_once("*/") else {
                return false;
            };
            s = after.trim();
        } else {
            break;
        }
    }
    if s.is_empty() {
        return false;
    }
    let without_trailing_semi = s.trim_end_matches(';').trim_end();
    if without_trailing_semi.contains(';') {
        return false;
    }
    let tokens: Vec<String> = without_trailing_semi
        .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
        .filter(|t| !t.is_empty())
        .map(|t| t.to_ascii_uppercase())
        .collect();
    let Some(first) = tokens.first().map(String::as_str) else {
        return false;
    };
    if !matches!(
        first,
        "SELECT" | "WITH" | "EXPLAIN" | "SHOW" | "DESCRIBE" | "DESC" | "PRAGMA"
    ) {
        return false;
    }
    if first == "PRAGMA" && without_trailing_semi.contains('=') {
        return false;
    }
    if first == "EXPLAIN" && tokens.iter().any(|t| t == "ANALYZE") {
        return false;
    }
    const MUTATING_KEYWORDS: &[&str] = &[
        "INSERT", "UPDATE", "DELETE", "MERGE", "DROP", "ALTER", "TRUNCATE", "CREATE", "REPLACE",
        "GRANT", "REVOKE", "COPY", "CALL", "DO", "EXEC", "EXECUTE", "VACUUM", "ATTACH", "DETACH",
        "INTO",
    ];
    !tokens
        .iter()
        .any(|t| MUTATING_KEYWORDS.contains(&t.as_str()))
}
