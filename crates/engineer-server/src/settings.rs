use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use chrono::Utc;
use engineer_core::config::{
    init_standalone_workspace, init_workspace, GitHubProject, GlobalConfig, TargetRepo,
    WorkspaceConfig,
};
use engineer_core::sql_mcp::{
    decrypt_secret, encrypt_secret, load_or_create_master_key, new_credential_id,
    redact_connection_secrets, DbCredentialRecord, DbCredentialView, DbType, SslMode,
};
use serde::{Deserialize, Serialize};

use crate::{github, github_project, load_ws, ApiError, AppState};

#[derive(Serialize)]
pub struct SqlMcpSettingsDto {
    pub enabled: bool,
    pub mcp_internal: bool,
    pub enable_write_operations: bool,
    pub credentials: Vec<DbCredentialView>,
}

#[derive(Serialize)]
pub struct GcloudSettingsDto {
    pub enabled: bool,
    pub read_only: bool,
}

#[derive(Serialize)]
pub struct AgentSettingDto {
    pub id: String,
    pub label: String,
    pub binary: String,
    pub available: bool,
    pub path: Option<String>,
    pub enabled: bool,
    pub default_model: Option<String>,
    pub default_thinking_level: Option<String>,
}

#[derive(Serialize)]
pub struct Settings {
    github_issue_listener: bool,
    github_error: Option<String>,
    sql_mcp: SqlMcpSettingsDto,
    gcloud: GcloudSettingsDto,
    agents: Vec<AgentSettingDto>,
}

#[derive(Deserialize)]
pub struct ListenerSetting {
    github_issue_listener: Option<bool>,
    sql_mcp_enabled: Option<bool>,
    sql_mcp_internal: Option<bool>,
    sql_mcp_enable_write_operations: Option<bool>,
    gcloud_enabled: Option<bool>,
    gcloud_read_only: Option<bool>,
    agents_enabled: Option<BTreeMap<String, bool>>,
    agents_default_models: Option<BTreeMap<String, Option<String>>>,
    agents_default_thinking_levels: Option<BTreeMap<String, Option<String>>>,
}

const KNOWN_AGENTS: &[(&str, &str, &str)] = &[
    ("codex", "Codex", "codex"),
    ("claude", "Claude", "claude"),
    ("agy", "Antigravity", "agy"),
    ("opencode", "OpenCode", "opencode"),
    ("deepseek", "DeepSeek", "deepseek"),
    ("commandcode", "Command Code", "command-code"),
];

fn is_executable_file(path: &std::path::Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn find_binary_in_dirs(binary: &str, dirs: impl IntoIterator<Item = PathBuf>) -> Option<String> {
    for dir in dirs {
        let candidate = dir.join(binary);
        if is_executable_file(&candidate) {
            return Some(candidate.to_string_lossy().into_owned());
        }
    }
    None
}

fn find_binary_in_path(binary: &str) -> Option<String> {
    let path_var = std::env::var_os("PATH")?;
    find_binary_in_dirs(binary, std::env::split_paths(&path_var))
}

pub(crate) fn build_agents_dto(global: &GlobalConfig) -> Vec<AgentSettingDto> {
    KNOWN_AGENTS
        .iter()
        .map(|(id, label, binary)| {
            let path = find_binary_in_path(binary);
            AgentSettingDto {
                id: (*id).to_string(),
                label: (*label).to_string(),
                binary: (*binary).to_string(),
                available: path.is_some(),
                path,
                enabled: global.agents.is_enabled(id),
                default_model: global.agents.default_model(id).map(str::to_string),
                default_thinking_level: global
                    .agents
                    .default_thinking_level(id)
                    .map(str::to_string),
            }
        })
        .collect()
}

fn build_sql_mcp_dto(global: &GlobalConfig) -> SqlMcpSettingsDto {
    SqlMcpSettingsDto {
        enabled: global.sql_mcp.enabled,
        mcp_internal: global.sql_mcp.mcp_internal,
        enable_write_operations: global.sql_mcp.enable_write_operations,
        credentials: global
            .sql_mcp
            .credentials
            .iter()
            .map(DbCredentialView::from)
            .collect(),
    }
}

pub async fn get_settings(State(state): State<Arc<AppState>>) -> Result<Json<Settings>, ApiError> {
    let global = GlobalConfig::load(&state.global_config_path)?;
    Ok(Json(Settings {
        github_issue_listener: global.github_issue_listener,
        github_error: if global.github_issue_listener {
            crate::http::lock_unpoisoned(&state.github_error).clone()
        } else {
            None
        },
        sql_mcp: build_sql_mcp_dto(&global),
        gcloud: GcloudSettingsDto {
            enabled: global.gcloud.enabled,
            read_only: global.gcloud.read_only,
        },
        agents: build_agents_dto(&global),
    }))
}

pub async fn put_settings(
    State(state): State<Arc<AppState>>,
    Json(body): Json<ListenerSetting>,
) -> Result<Json<Settings>, ApiError> {
    {
        let _guard = crate::http::lock_unpoisoned(&state.mutations);
        let mut global = GlobalConfig::load(&state.global_config_path)?;
        if let Some(v) = body.github_issue_listener {
            global.github_issue_listener = v;
            *crate::http::lock_unpoisoned(&state.github_error) = None;
            state.github_changed.notify_one();
        }
        if let Some(v) = body.sql_mcp_enabled {
            global.sql_mcp.enabled = v;
        }
        if let Some(v) = body.sql_mcp_internal {
            global.sql_mcp.mcp_internal = v;
        }
        if let Some(v) = body.sql_mcp_enable_write_operations {
            global.sql_mcp.enable_write_operations = v;
        }
        if let Some(v) = body.gcloud_enabled {
            global.gcloud.enabled = v;
        }
        if let Some(v) = body.gcloud_read_only {
            global.gcloud.read_only = v;
        }
        if let Some(map) = body.agents_enabled {
            for (id, enabled) in map {
                if KNOWN_AGENTS.iter().any(|(known, _, _)| *known == id) {
                    global.agents.set_enabled(&id, enabled);
                }
            }
        }
        if let Some(map) = body.agents_default_models {
            for (id, model) in map {
                if KNOWN_AGENTS.iter().any(|(known, _, _)| *known == id) {
                    global.agents.set_default_model(&id, model.as_deref());
                }
            }
        }
        if let Some(map) = body.agents_default_thinking_levels {
            for (id, level) in map {
                if KNOWN_AGENTS.iter().any(|(known, _, _)| *known == id) {
                    global
                        .agents
                        .set_default_thinking_level(&id, level.as_deref());
                }
            }
        }
        global.save(&state.global_config_path)?;
    }
    get_settings(State(state)).await
}

#[derive(Deserialize)]
pub struct AgentModelsQuery {
    #[serde(default)]
    pub refresh: bool,
}

pub async fn get_agent_models(
    State(state): State<Arc<AppState>>,
    axum::extract::Path(id): axum::extract::Path<String>,
    axum::extract::Query(q): axum::extract::Query<AgentModelsQuery>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if !q.refresh {
        let cache = state.model_cache.lock().await;
        if let Some(models) = cache.get(&id) {
            return Ok(Json(serde_json::json!({ "id": id, "models": models })));
        }
    }
    let models = crate::chat::probe_runner_models(&id)
        .await
        .unwrap_or_default();
    if !models.is_empty() {
        let mut cache = state.model_cache.lock().await;
        cache.insert(id.clone(), models.clone());
    }
    Ok(Json(serde_json::json!({ "id": id, "models": models })))
}

fn default_env() -> String {
    "development".to_string()
}

#[derive(Deserialize)]
pub struct CreateSqlCredentialBody {
    pub name: String,
    pub db_type: DbType,
    #[serde(default)]
    pub host: String,
    pub port: Option<u16>,
    pub database: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub ssl_mode: SslMode,
    #[serde(default = "default_env")]
    pub environment: String,
    #[serde(default)]
    pub projects: Vec<String>,
    pub extra_params: Option<String>,
    pub password: Option<String>,
}

#[derive(Deserialize)]
pub struct UpdateSqlCredentialBody {
    pub name: String,
    pub db_type: DbType,
    #[serde(default)]
    pub host: String,
    pub port: Option<u16>,
    pub database: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub ssl_mode: SslMode,
    #[serde(default = "default_env")]
    pub environment: String,
    #[serde(default)]
    pub projects: Vec<String>,
    pub extra_params: Option<String>,
    pub replace_password: Option<String>,
}

fn normalize_projects(projects: Vec<String>) -> Vec<String> {
    let mut out = Vec::new();
    for p in projects {
        let trimmed = p.trim();
        if !trimmed.is_empty() && !out.iter().any(|x| x == trimmed) {
            out.push(trimmed.to_string());
        }
    }
    out
}

fn validate_credential_fields(
    name: &str,
    db_type: DbType,
    host: &str,
    database: &str,
    environment: &str,
) -> Result<(), ApiError> {
    if name.trim().is_empty() {
        return Err(ApiError::bad_request(
            "Credential name is required.".to_string(),
        ));
    }
    if environment.trim().is_empty() {
        return Err(ApiError::bad_request(
            "Environment is required.".to_string(),
        ));
    }
    if database.trim().is_empty() {
        return Err(ApiError::bad_request(if db_type == DbType::Sqlite {
            "SQLite database file path is required.".to_string()
        } else {
            "Database name is required.".to_string()
        }));
    }
    if db_type != DbType::Sqlite && host.trim().is_empty() {
        return Err(ApiError::bad_request("Host is required.".to_string()));
    }
    Ok(())
}

pub async fn create_sql_credential(
    State(state): State<Arc<AppState>>,
    Json(body): Json<CreateSqlCredentialBody>,
) -> Result<(StatusCode, Json<SqlMcpSettingsDto>), ApiError> {
    validate_credential_fields(
        &body.name,
        body.db_type,
        &body.host,
        &body.database,
        &body.environment,
    )?;

    let _guard = crate::http::lock_unpoisoned(&state.mutations);
    let mut global = GlobalConfig::load(&state.global_config_path)?;
    let encrypted_password = match body.password {
        Some(pw) if !pw.is_empty() => {
            let key = load_or_create_master_key(&state.global_config_path)?;
            Some(encrypt_secret(&key, &pw)?)
        }
        _ => None,
    };

    let now = Utc::now();
    let record = DbCredentialRecord {
        id: new_credential_id(),
        name: body.name.trim().to_string(),
        db_type: body.db_type,
        host: body.host.trim().to_string(),
        port: body.port,
        database: body.database.trim().to_string(),
        username: body.username.trim().to_string(),
        ssl_mode: body.ssl_mode,
        environment: body.environment.trim().to_string(),
        projects: normalize_projects(body.projects),
        extra_params: body
            .extra_params
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        encrypted_password,
        created_at: now,
        updated_at: now,
    };
    global.sql_mcp.credentials.push(record);
    global.save(&state.global_config_path)?;
    Ok((StatusCode::CREATED, Json(build_sql_mcp_dto(&global))))
}

pub async fn update_sql_credential(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(body): Json<UpdateSqlCredentialBody>,
) -> Result<Json<SqlMcpSettingsDto>, ApiError> {
    validate_credential_fields(
        &body.name,
        body.db_type,
        &body.host,
        &body.database,
        &body.environment,
    )?;

    let _guard = crate::http::lock_unpoisoned(&state.mutations);
    let mut global = GlobalConfig::load(&state.global_config_path)?;
    let new_encrypted_password = match body.replace_password {
        Some(pw) if !pw.is_empty() => {
            let key = load_or_create_master_key(&state.global_config_path)?;
            Some(encrypt_secret(&key, &pw)?)
        }
        _ => None,
    };

    let record = global
        .sql_mcp
        .credentials
        .iter_mut()
        .find(|c| c.id == id)
        .ok_or_else(|| ApiError::not_found(format!("Credential `{id}` not found")))?;

    record.name = body.name.trim().to_string();
    record.db_type = body.db_type;
    record.host = body.host.trim().to_string();
    record.port = body.port;
    record.database = body.database.trim().to_string();
    record.username = body.username.trim().to_string();
    record.ssl_mode = body.ssl_mode;
    record.environment = body.environment.trim().to_string();
    record.projects = normalize_projects(body.projects);
    record.extra_params = body
        .extra_params
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if let Some(enc) = new_encrypted_password {
        record.encrypted_password = Some(enc);
    }
    record.updated_at = Utc::now();

    global.save(&state.global_config_path)?;
    Ok(Json(build_sql_mcp_dto(&global)))
}

pub async fn delete_sql_credential(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<SqlMcpSettingsDto>, ApiError> {
    let _guard = crate::http::lock_unpoisoned(&state.mutations);
    let mut global = GlobalConfig::load(&state.global_config_path)?;
    let before = global.sql_mcp.credentials.len();
    global.sql_mcp.credentials.retain(|c| c.id != id);
    if global.sql_mcp.credentials.len() == before {
        return Err(ApiError::not_found(format!("Credential `{id}` not found")));
    }
    global.save(&state.global_config_path)?;
    Ok(Json(build_sql_mcp_dto(&global)))
}

#[derive(Serialize)]
pub struct TestConnectionResult {
    pub ok: bool,
    pub message: String,
    pub latency_ms: u128,
}

pub async fn test_sql_credential(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<TestConnectionResult>, ApiError> {
    let global = GlobalConfig::load(&state.global_config_path)?;
    let cred = global
        .sql_mcp
        .credentials
        .iter()
        .find(|c| c.id == id)
        .cloned()
        .ok_or_else(|| ApiError::not_found(format!("Credential `{id}` not found")))?;

    let password = if let Some(enc) = &cred.encrypted_password {
        let key = load_or_create_master_key(&state.global_config_path)?;
        Some(decrypt_secret(&key, enc)?)
    } else {
        None
    };
    let db_type = cred.db_type.as_str().to_string();
    let connection_string = cred.build_connection_string(password.as_deref());
    let redact_dsn = connection_string.clone();

    let started = std::time::Instant::now();
    let outcome =
        tokio::task::spawn_blocking(move || run_sql_mcp_ping(&db_type, &connection_string))
            .await
            .map_err(|e| ApiError::internal(e.to_string()))?;
    let latency_ms = started.elapsed().as_millis();

    match outcome {
        Ok(()) => Ok(Json(TestConnectionResult {
            ok: true,
            message: "Connection succeeded".to_string(),
            latency_ms,
        })),
        Err(err) => Ok(Json(TestConnectionResult {
            ok: false,
            message: redact_connection_secrets(&err, &redact_dsn, password.as_deref()),
            latency_ms,
        })),
    }
}

fn run_sql_mcp_ping(db_type: &str, connection_string: &str) -> Result<(), String> {
    use std::io::{BufRead, BufReader, Write};
    use std::process::{Command, Stdio};

    let mut cmd = if let Ok(bin) = std::env::var("ENGINEER_SQL_MCP_BIN") {
        if bin.ends_with(".js") || bin.ends_with(".mjs") {
            let mut c = Command::new("node");
            c.arg(bin);
            c
        } else {
            Command::new(bin)
        }
    } else if Command::new("which")
        .arg("sql-mcp")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
    {
        Command::new("sql-mcp")
    } else {
        let mut c = Command::new("npx");
        c.arg("-y").arg("@adetxt/sql-mcp");
        c
    };

    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Failed to start @adetxt/sql-mcp: {e}"))?;

    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "Failed to open sql-mcp stdin".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to open sql-mcp stdout".to_string())?;

    let init_req = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": { "name": "engineer-server", "version": env!("CARGO_PKG_VERSION") }
        }
    });
    let init_notif = serde_json::json!({
        "jsonrpc": "2.0",
        "method": "notifications/initialized"
    });
    let call_req = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "tools/call",
        "params": {
            "name": "execute_query",
            "arguments": {
                "db_type": db_type,
                "connection_string": connection_string,
                "query": "SELECT 1"
            }
        }
    });

    for msg in [&init_req, &init_notif, &call_req] {
        let line = serde_json::to_string(msg).map_err(|e| e.to_string())?;
        writeln!(stdin, "{line}").map_err(|e| format!("Failed writing to sql-mcp: {e}"))?;
    }
    let _ = stdin.flush();
    drop(stdin);

    let reader = BufReader::new(stdout);
    let mut tool_response: Option<serde_json::Value> = None;
    for line in reader.lines() {
        let line = line.map_err(|e| format!("Failed reading sql-mcp output: {e}"))?;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) {
            if val.get("id").and_then(|v| v.as_i64()) == Some(2) {
                tool_response = Some(val);
                break;
            }
        }
    }

    let _ = child.kill();
    let _ = child.wait();

    let resp =
        tool_response.ok_or_else(|| "sql-mcp exited without returning a response".to_string())?;
    if let Some(err) = resp.get("error") {
        return Err(err.to_string());
    }
    let result = resp
        .get("result")
        .cloned()
        .unwrap_or(serde_json::Value::Null);
    if result.get("isError").and_then(|v| v.as_bool()) == Some(true) {
        let msg = result
            .get("content")
            .and_then(|c| c.as_array())
            .and_then(|arr| arr.first())
            .and_then(|item| item.get("text"))
            .and_then(|t| t.as_str())
            .unwrap_or("Connection failed");
        return Err(msg.to_string());
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct WorkspaceSettings {
    pub folders: Vec<PathBuf>,
    pub projects: Vec<String>,
    #[serde(default)]
    pub dev_execution: Option<engineer_core::config::DevExecutionConfig>,
}

pub async fn put_workspace_settings(
    State(state): State<Arc<AppState>>,
    Path(workspace): Path<String>,
    Json(body): Json<WorkspaceSettings>,
) -> Result<StatusCode, ApiError> {
    let current = load_ws(&state, &workspace)?;
    let mut next = current.clone();
    next.targets = resolve_folders(body.folders, &current.targets)?;
    let mut projects = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for input in body.projects {
        let (organization, number) = github_project::project_slug(&input).ok_or_else(|| {
            ApiError::bad_request( "Enter a GitHub organization Project URL, such as https://github.com/orgs/my-org/projects/12".to_string())
        })?;
        if !seen.insert((organization.clone(), number)) {
            return Err(ApiError::conflict(format!(
                "Project {organization}/projects/{number} is already listed"
            )));
        }
        if let Some(project) = current
            .github_projects
            .iter()
            .find(|project| project.organization == organization && project.number == number)
        {
            projects.push(project.clone());
        } else {
            let title = github_project::title(&organization, number)
                .await
                .map_err(|error| {
                    ApiError::bad_gateway(format!(
                        "GitHub Project {organization}/projects/{number}: {error}"
                    ))
                })?;
            projects.push(GitHubProject {
                organization,
                number,
                title,
                connected_at: Utc::now(),
            });
        }
    }
    next.github_projects = projects;
    next.github_repositories =
        github::derive_repositories(&next.targets, &current.github_repositories).await;
    if let Some(dev_exec) = body.dev_execution {
        next.dev_execution = dev_exec;
    }

    let _guard = crate::http::lock_unpoisoned(&state.mutations);
    let latest = load_ws(&state, &workspace)?;
    if latest.targets != current.targets || latest.github_projects != current.github_projects {
        return Err(ApiError::conflict(
            "Workspace settings changed. Reopen the workspace settings and try again.".to_string(),
        ));
    }
    next.delivery_sync = latest.delivery_sync.clone();
    for repository in &mut next.github_repositories {
        if let Some(existing) = latest
            .github_repositories
            .iter()
            .find(|existing| existing.name == repository.name)
        {
            repository.connected_at = existing.connected_at;
        }
    }
    if next != latest {
        next.save()?;
        state.github_changed.notify_one();
    }
    Ok(StatusCode::NO_CONTENT)
}

pub async fn delete_workspace(
    State(state): State<Arc<AppState>>,
    Path(workspace): Path<String>,
) -> Result<StatusCode, ApiError> {
    let _guard = crate::http::lock_unpoisoned(&state.mutations);
    let mut global = GlobalConfig::load(&state.global_config_path)?;
    if global.workspaces.remove(&workspace).is_none() {
        return Err(ApiError::not_found(format!(
            "Workspace `{workspace}` not found"
        )));
    }
    if global.active_workspace.as_deref() == Some(workspace.as_str()) {
        global.active_workspace = global.workspaces.keys().next().cloned();
    }
    // Delist the deleted workspace from all SQL credential project bindings.
    for cred in &mut global.sql_mcp.credentials {
        cred.projects.retain(|p| p != &workspace);
    }
    global.save(&state.global_config_path)?;
    state.github_changed.notify_one();
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
pub struct CreateWorkspaceBody {
    source: Option<WorkspaceSource>,
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub target_path: Option<PathBuf>,
    #[serde(default)]
    pub target_name: Option<String>,
    #[serde(default)]
    pub base_branch: Option<String>,
    #[serde(default)]
    pub verify_cmd: Option<String>,
    #[serde(default)]
    pub artifacts_dir: Option<PathBuf>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum WorkspaceSource {
    Github { repo: String },
}

fn github_remote(input: &str) -> Result<String, ApiError> {
    let input = input.trim().trim_end_matches('/');
    let ssh = input
        .strip_prefix("git@github.com:")
        .or_else(|| input.strip_prefix("ssh://git@github.com/"));
    let slug = ssh
        .or_else(|| input.strip_prefix("https://github.com/"))
        .or_else(|| input.strip_prefix("http://github.com/"))
        .unwrap_or(input);
    let slug = slug.strip_suffix(".git").unwrap_or(slug);
    if slug.split('/').count() != 2
        || slug.split('/').any(|s| {
            matches!(s, "" | "." | "..")
                || !s
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
        })
    {
        return Err(ApiError::bad_request(
            "Enter owner/repo or a GitHub HTTP, HTTPS or SSH URL without credentials.",
        ));
    }
    Ok(if ssh.is_some() {
        format!("git@github.com:{slug}.git")
    } else {
        format!("https://github.com/{slug}.git")
    })
}

// Use the same authentication for the access check and clone. Git tries its
// configured helpers first. The additional GitHub helper applies only here.
fn github_git() -> tokio::process::Command {
    let mut git = tokio::process::Command::new("git");
    git.kill_on_drop(true)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GH_PROMPT_DISABLED", "1")
        .env(
            "GIT_SSH_COMMAND",
            "ssh -o BatchMode=yes -o StrictHostKeyChecking=yes",
        )
        .args([
            "-c",
            "credential.https://github.com.helper=!gh auth git-credential",
        ]);
    git
}

#[derive(Deserialize)]
pub struct CheckRepository {
    repo: String,
}

pub async fn check_repository(
    Json(input): Json<CheckRepository>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let url = github_remote(&input.repo)?;
    let output = tokio::time::timeout(
        std::time::Duration::from_secs(20),
        github_git()
            .args(["ls-remote", "--symref", "--", &url, "HEAD"])
            .output(),
    )
    .await
    .map_err(|_| ApiError::bad_gateway("GitHub check timed out. Check your connection and retry."))?
    .map_err(|e| ApiError::internal(format!("Could not run Git. {e}")))?;
    if !output.status.success() {
        return Err(ApiError::bad_request(if url.starts_with("git@") {
            "Cannot access this repository. Check the URL, SSH key and GitHub host key, or use HTTPS with gh auth login."
        } else {
            "Cannot access this repository. Check the URL and network. For private repositories, sign in with gh auth login or configure Git credentials."
        }));
    }
    let refs = String::from_utf8_lossy(&output.stdout);
    let branch = refs.lines().find_map(|line| {
        line.strip_prefix("ref: refs/heads/")?
            .strip_suffix("\tHEAD")
    });
    let name = url
        .rsplit('/')
        .next()
        .unwrap()
        .strip_suffix(".git")
        .unwrap();
    Ok(Json(serde_json::json!({"name":name,"branch":branch})))
}

fn clone_destination(
    config: &std::path::Path,
    name: &str,
    requested: Option<PathBuf>,
) -> Result<PathBuf, ApiError> {
    let path = match requested {
        None => config
            .parent()
            .unwrap_or_else(|| std::path::Path::new("."))
            .join("repos")
            .join(name),
        Some(path) if path.starts_with("~") => dirs::home_dir()
            .ok_or_else(|| ApiError::bad_request("Cannot resolve home directory"))?
            .join(path.strip_prefix("~").unwrap()),
        Some(path) if path.is_absolute() => path,
        Some(_) => {
            return Err(ApiError::bad_request(
                "Enter an absolute project path or a path starting with ~/.",
            ))
        }
    };
    if path.file_name().is_none()
        || path
            .components()
            .any(|part| part == std::path::Component::ParentDir)
    {
        return Err(ApiError::bad_request(
            "Choose a project folder without parent directory references.",
        ));
    }
    Ok(path)
}

pub async fn workspace_job(
    State(state): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, ApiError> {
    crate::http::lock_unpoisoned(&state.workspace_jobs)
        .get(&id)
        .cloned()
        .map(Json)
        .ok_or_else(|| ApiError::not_found("Workspace job expired"))
}

pub async fn create_workspace(
    State(state): State<Arc<AppState>>,
    Json(mut body): Json<CreateWorkspaceBody>,
) -> Result<Json<serde_json::Value>, ApiError> {
    use crate::http::lock_unpoisoned;
    use serde_json::json;
    let Some(WorkspaceSource::Github { repo }) = body.source.take() else {
        return register_workspace(&state, body);
    };
    let name = body.id.as_deref().unwrap_or_default().trim();
    if matches!(name, "" | "." | "..") || name.contains(['/', '\\']) {
        return Err(ApiError::bad_request("Supply a valid workspace name."));
    }
    if GlobalConfig::load(&state.global_config_path)?
        .workspaces
        .contains_key(name)
    {
        return Err(ApiError::conflict("Workspace name already registered"));
    }
    let url = github_remote(&repo)?;
    let dir = clone_destination(&state.global_config_path, name, body.target_path.take())?;
    std::fs::create_dir_all(dir.parent().unwrap())
        .map_err(|e| ApiError::conflict(format!("Cannot create project parent directory. {e}")))?;
    let created = match std::fs::create_dir(&dir) {
        Ok(()) => true,
        Err(e)
            if e.kind() == std::io::ErrorKind::AlreadyExists
                && !dir.is_symlink()
                && std::fs::read_dir(&dir).is_ok_and(|mut entries| entries.next().is_none()) =>
        {
            false
        }
        Err(e) => {
            return Err(ApiError::conflict(format!(
                "Choose an empty or new project directory. {} ({e})",
                dir.display()
            )))
        }
    };
    let id = chrono::Utc::now().timestamp_micros();
    {
        let mut jobs = lock_unpoisoned(&state.workspace_jobs);
        jobs.retain(|k, _| *k > id - 86_400_000_000);
        jobs.insert(id, json!({"progress":"Cloning from GitHub…"}));
    }
    tokio::spawn(async move {
        let clone = github_git()
            .current_dir(&dir)
            .args(["clone", "--", &url, "."])
            .output()
            .await;
        let result = if clone.is_ok_and(|out| out.status.success()) {
            lock_unpoisoned(&state.workspace_jobs)
                .insert(id, json!({"progress":"Registering workspace…"}));
            let app = Arc::clone(&state);
            tokio::task::spawn_blocking(move || {
                if body.base_branch.is_none() {
                    body.base_branch = crate::http::workspace::detect_git_branch(&dir);
                }
                body.target_path = Some(dir);
                register_workspace(&app, body)
            })
            .await
            .unwrap_or_else(|e| Err(ApiError::internal(e.to_string())))
        } else {
            if created {
                let _ = std::fs::remove_dir(&dir);
            }
            Err(ApiError::conflict(
                "Clone failed. Check repository access, your network and the destination folder.",
            ))
        };
        lock_unpoisoned(&state.workspace_jobs).insert(
            id,
            match result {
                Ok(Json(v)) => v,
                Err(e) => json!({"error":e.to_string()}),
            },
        );
    });
    Ok(Json(json!({"job_id":id})))
}

fn register_workspace(
    state: &AppState,
    body: CreateWorkspaceBody,
) -> Result<Json<serde_json::Value>, ApiError> {
    let _guard = crate::http::lock_unpoisoned(&state.mutations);
    let canonical_target = match body.target_path.filter(|p| !p.as_os_str().is_empty()) {
        Some(path) => {
            let resolved = path
                .canonicalize()
                .ok()
                .filter(|p| p.is_dir())
                .ok_or_else(|| {
                    ApiError::bad_request(format!("Folder does not exist: {}", path.display()))
                })?;
            Some(resolved)
        }
        None => None,
    };

    let derived_id = canonical_target
        .as_ref()
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let ws_id = body
        .id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(derived_id)
        .ok_or_else(|| {
            ApiError::bad_request("Enter a workspace name or pick a folder".to_string())
        })?
        .to_string();
    if ws_id.contains(['/', '\\']) || ws_id == "." || ws_id == ".." {
        return Err(ApiError::bad_request(
            "Workspace name cannot contain path separators".to_string(),
        ));
    }

    let global = GlobalConfig::load(&state.global_config_path)?;
    if global.workspaces.contains_key(&ws_id) {
        return Err(ApiError::conflict(format!(
            "Workspace `{ws_id}` is already registered"
        )));
    }

    let default_artifacts = state
        .global_config_path
        .parent()
        .unwrap_or_else(|| std::path::Path::new("."))
        .join("workspaces")
        .join(&ws_id);
    let artifacts_dir = body
        .artifacts_dir
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(default_artifacts);

    let ws: WorkspaceConfig = if let Some(target_dir) = canonical_target {
        let target_name = body
            .target_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&ws_id);
        let base_branch = body
            .base_branch
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("main");
        let verify_cmd = body
            .verify_cmd
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        init_workspace(
            &ws_id,
            &artifacts_dir,
            target_name,
            &target_dir,
            base_branch,
            verify_cmd,
            &state.global_config_path,
        )?
    } else {
        init_standalone_workspace(&ws_id, &artifacts_dir, &state.global_config_path)?
    };
    state.github_changed.notify_one();
    Ok(Json(serde_json::json!({
        "id": ws.id,
        "is_repo":ws.targets.first().is_some_and(|t|crate::git_worktree::is_repo(&t.path)),
        "artifacts_dir": ws.artifacts_dir,
    })))
}

fn resolve_folders(
    paths: Vec<PathBuf>,
    existing: &[TargetRepo],
) -> Result<Vec<TargetRepo>, ApiError> {
    let mut names: std::collections::HashSet<_> = existing
        .iter()
        .map(|target| target.name.to_ascii_lowercase())
        .collect();
    let mut seen = std::collections::HashSet::new();
    let mut targets = Vec::new();
    for path in paths {
        let target = if let Some(target) = existing.iter().find(|target| target.path == path) {
            target.clone()
        } else {
            let path = path
                .is_absolute()
                .then(|| path.canonicalize().ok())
                .flatten()
                .filter(|path| path.is_dir())
                .ok_or_else(|| {
                    ApiError::bad_request(format!("Folder unavailable: {}", path.display()))
                })?;
            if let Some(target) = existing.iter().find(|target| target.path == path) {
                target.clone()
            } else {
                let label = path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .unwrap_or("folder");
                let mut name = label.to_string();
                let mut suffix = 2;
                while !names.insert(name.to_ascii_lowercase()) {
                    name = format!("{label}-{suffix}");
                    suffix += 1;
                }
                let base_branch = default_branch(&path);
                TargetRepo {
                    name,
                    path,
                    base_branch,
                    verify_cmd: None,
                }
            }
        };
        if !seen.insert(
            target
                .path
                .canonicalize()
                .unwrap_or_else(|_| target.path.clone()),
        ) {
            return Err(ApiError::conflict(
                "This folder is already registered".to_string(),
            ));
        }
        targets.push(target);
    }
    Ok(targets)
}

fn default_branch(path: &std::path::Path) -> String {
    std::process::Command::new("git")
        .arg("-C")
        .arg(path)
        .args([
            "symbolic-ref",
            "--quiet",
            "--short",
            "refs/remotes/origin/HEAD",
        ])
        .output()
        .ok()
        .filter(|output| output.status.success())
        .and_then(|output| String::from_utf8(output.stdout).ok())
        .and_then(|branch| branch.trim().strip_prefix("origin/").map(str::to_string))
        .filter(|branch| !branch.is_empty())
        .unwrap_or_else(|| "main".to_string())
}

pub async fn pick_folder_global(
    Json(_request): Json<serde_json::Value>,
) -> Result<Json<Option<PathBuf>>, ApiError> {
    Ok(Json(pick_folder_dialog().await?))
}

pub async fn pick_folder(
    State(state): State<Arc<AppState>>,
    Path(workspace): Path<String>,
    Json(_request): Json<serde_json::Value>,
) -> Result<Json<Option<PathBuf>>, ApiError> {
    load_ws(&state, &workspace)?;
    Ok(Json(pick_folder_dialog().await?))
}

async fn pick_folder_dialog() -> Result<Option<PathBuf>, ApiError> {
    let (program, args): (&str, &[&str]) = if cfg!(target_os = "macos") {
        (
            "osascript",
            &[
                "-e",
                r#"try
    set selectedFolder to choose folder with prompt "Add source folder"
    return POSIX path of selectedFolder
on error number -128
    return ""
end try"#,
            ],
        )
    } else if cfg!(target_os = "linux") {
        (
            "zenity",
            &[
                "--file-selection",
                "--directory",
                "--title=Add source folder",
            ],
        )
    } else {
        return Err(ApiError::with_status(
            StatusCode::NOT_IMPLEMENTED,
            "A native folder picker is not available on this platform".to_string(),
        ));
    };
    let output = tokio::process::Command::new(program)
        .args(args)
        .kill_on_drop(true)
        .output()
        .await
        .map_err(|err| {
            ApiError::service_unavailable(format!("Could not open the folder picker: {err}"))
        })?;
    if cfg!(target_os = "linux") && output.status.code() == Some(1) {
        return Ok(None);
    }
    if !output.status.success() {
        return Err(ApiError::service_unavailable(format!(
            "Could not open the folder picker: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        )));
    }
    let selection = String::from_utf8(output.stdout).map_err(|_| {
        ApiError::bad_request("The selected folder path is not valid UTF-8".to_string())
    })?;
    let selection = selection.trim_end_matches(['\r', '\n']);
    if selection.is_empty() {
        return Ok(None);
    }
    let folder = PathBuf::from(selection)
        .canonicalize()
        .ok()
        .filter(|path| path.is_dir())
        .ok_or_else(|| ApiError::bad_request("The selected folder is unavailable".to_string()))?;
    Ok(Some(folder))
}

#[derive(Debug, Default, Deserialize)]
pub struct OpenFolderBody {
    #[serde(default)]
    pub subpath: Option<String>,
}

pub(crate) fn resolve_workspace_open_target(
    artifacts_dir: &std::path::Path,
    subpath: Option<&str>,
) -> Result<PathBuf, ApiError> {
    let base = artifacts_dir
        .canonicalize()
        .map_err(|err| ApiError::not_found(format!("Workspace folder is not available: {err}")))?;
    let Some(raw_sub) = subpath.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(base);
    };
    let rel = std::path::Path::new(raw_sub);
    if rel.is_absolute()
        || rel
            .components()
            .any(|c| !matches!(c, std::path::Component::Normal(_)))
    {
        return Err(ApiError::bad_request(
            "Invalid workspace subfolder path".to_string(),
        ));
    }
    let joined = base.join(rel);
    let canon = joined.canonicalize().map_err(|_| {
        ApiError::not_found(format!("Folder `{raw_sub}` does not exist in workspace"))
    })?;
    if !canon.starts_with(&base) || !canon.is_dir() {
        return Err(ApiError::bad_request(
            "Target path is not a valid workspace folder".to_string(),
        ));
    }
    Ok(canon)
}

pub async fn open_workspace_folder(
    State(state): State<Arc<AppState>>,
    Path(workspace): Path<String>,
    body: Option<Json<OpenFolderBody>>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let ws = load_ws(&state, &workspace)?;
    let subpath = body.and_then(|Json(b)| b.subpath);
    let target = resolve_workspace_open_target(&ws.artifacts_dir, subpath.as_deref())?;

    #[cfg(target_os = "macos")]
    {
        let output = tokio::process::Command::new("open")
            .arg(&target)
            .output()
            .await
            .map_err(|err| {
                ApiError::service_unavailable(format!("Could not open Finder: {err}"))
            })?;
        if !output.status.success() {
            return Err(ApiError::service_unavailable(format!(
                "Could not open Finder: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            )));
        }
    }

    #[cfg(target_os = "linux")]
    {
        let output = tokio::process::Command::new("xdg-open")
            .arg(&target)
            .output()
            .await
            .map_err(|err| {
                ApiError::service_unavailable(format!("Could not open file manager: {err}"))
            })?;
        if !output.status.success() {
            return Err(ApiError::service_unavailable(format!(
                "Could not open file manager: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            )));
        }
    }

    #[cfg(target_os = "windows")]
    {
        tokio::process::Command::new("explorer")
            .arg(&target)
            .spawn()
            .map_err(|err| {
                ApiError::service_unavailable(format!("Could not open Explorer: {err}"))
            })?;
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        return Err(ApiError::with_status(
            StatusCode::NOT_IMPLEMENTED,
            "Opening the file explorer is not supported on this platform".to_string(),
        ));
    }

    Ok(Json(serde_json::json!({ "path": target })))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GcloudStatusDto {
    pub installed: bool,
    pub authenticated: bool,
    pub active_account: Option<String>,
    pub needs_reauth: bool,
    pub has_adc: bool,
    pub error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GcloudAuthEntry {
    account: String,
    #[serde(default)]
    status: String,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GcloudLoginMode {
    Login,
    ApplicationDefault,
}

#[derive(Debug, Deserialize)]
pub struct GcloudLoginBody {
    pub mode: GcloudLoginMode,
}

#[derive(Debug, Serialize)]
pub struct GcloudLoginResponse {
    pub ok: bool,
    pub message: Option<String>,
    pub status: GcloudStatusDto,
}

fn adc_credentials_exist() -> bool {
    if let Ok(dir) = std::env::var("CLOUDSDK_CONFIG") {
        let p = PathBuf::from(dir).join("application_default_credentials.json");
        if p.is_file() {
            return true;
        }
    }
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .map(|h| {
            h.join(".config")
                .join("gcloud")
                .join("application_default_credentials.json")
                .is_file()
        })
        .unwrap_or(false)
}

fn parse_active_gcloud_account(stdout: &str) -> Result<Option<String>, String> {
    let entries: Vec<GcloudAuthEntry> = serde_json::from_str(stdout)
        .map_err(|err| format!("Could not parse `gcloud auth list` output: {err}"))?;
    Ok(entries
        .into_iter()
        .find(|e| e.status.eq_ignore_ascii_case("ACTIVE"))
        .map(|e| e.account))
}

async fn check_gcloud_status() -> GcloudStatusDto {
    let has_adc = adc_credentials_exist();
    let list_fut = tokio::process::Command::new("gcloud")
        .args(["auth", "list", "--format=json"])
        .kill_on_drop(true)
        .output();

    let list_output = match tokio::time::timeout(std::time::Duration::from_secs(15), list_fut).await
    {
        Ok(Ok(out)) => out,
        Ok(Err(err)) if err.kind() == std::io::ErrorKind::NotFound => {
            return GcloudStatusDto {
                installed: false,
                authenticated: false,
                active_account: None,
                needs_reauth: false,
                has_adc,
                error: Some(
                    "`gcloud` CLI was not found in PATH. Install Google Cloud SDK or disable GCloud CLI."
                        .to_string(),
                ),
            };
        }
        Ok(Err(err)) => {
            return GcloudStatusDto {
                installed: true,
                authenticated: false,
                active_account: None,
                needs_reauth: false,
                has_adc,
                error: Some(format!("Failed to run `gcloud auth list`: {err}")),
            };
        }
        Err(_) => {
            return GcloudStatusDto {
                installed: true,
                authenticated: false,
                active_account: None,
                needs_reauth: false,
                has_adc,
                error: Some("Timed out checking `gcloud auth list`.".to_string()),
            };
        }
    };

    if !list_output.status.success() {
        let stderr = String::from_utf8_lossy(&list_output.stderr)
            .trim()
            .to_string();
        return GcloudStatusDto {
            installed: true,
            authenticated: false,
            active_account: None,
            needs_reauth: false,
            has_adc,
            error: Some(if stderr.is_empty() {
                "`gcloud auth list` failed.".to_string()
            } else {
                stderr
            }),
        };
    }

    let stdout = String::from_utf8_lossy(&list_output.stdout);
    let active_account = match parse_active_gcloud_account(&stdout) {
        Ok(Some(acc)) => acc,
        Ok(None) => {
            return GcloudStatusDto {
                installed: true,
                authenticated: false,
                active_account: None,
                needs_reauth: false,
                has_adc,
                error: Some("No active gcloud account found. Sign in to continue.".to_string()),
            };
        }
        Err(err) => {
            return GcloudStatusDto {
                installed: true,
                authenticated: false,
                active_account: None,
                needs_reauth: false,
                has_adc,
                error: Some(err),
            };
        }
    };

    // Verify that the active account's token is valid and does not require reauth.
    let token_fut = tokio::process::Command::new("gcloud")
        .args(["auth", "print-access-token", "--quiet"])
        .kill_on_drop(true)
        .output();

    match tokio::time::timeout(std::time::Duration::from_secs(15), token_fut).await {
        Ok(Ok(out)) if out.status.success() => GcloudStatusDto {
            installed: true,
            authenticated: true,
            active_account: Some(active_account),
            needs_reauth: false,
            has_adc,
            error: None,
        },
        Ok(Ok(out)) => {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            GcloudStatusDto {
                installed: true,
                authenticated: false,
                active_account: Some(active_account),
                needs_reauth: true,
                has_adc,
                error: Some(if stderr.is_empty() {
                    "GCloud credentials need re-authentication.".to_string()
                } else {
                    stderr
                }),
            }
        }
        Ok(Err(err)) => GcloudStatusDto {
            installed: true,
            authenticated: false,
            active_account: Some(active_account),
            needs_reauth: true,
            has_adc,
            error: Some(format!("Failed to verify gcloud token: {err}")),
        },
        Err(_) => GcloudStatusDto {
            installed: true,
            authenticated: false,
            active_account: Some(active_account),
            needs_reauth: true,
            has_adc,
            error: Some("Timed out verifying gcloud access token.".to_string()),
        },
    }
}

pub async fn get_gcloud_status() -> Json<GcloudStatusDto> {
    Json(check_gcloud_status().await)
}

pub async fn post_gcloud_login(
    Json(body): Json<GcloudLoginBody>,
) -> Result<Json<GcloudLoginResponse>, ApiError> {
    let args: &[&str] = match body.mode {
        GcloudLoginMode::Login => &["auth", "login"],
        GcloudLoginMode::ApplicationDefault => &["auth", "application-default", "login"],
    };

    let fut = tokio::process::Command::new("gcloud")
        .args(args)
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true)
        .output();

    let (ok, message) = match tokio::time::timeout(std::time::Duration::from_secs(120), fut).await {
        Ok(Ok(out)) if out.status.success() => (true, None),
        Ok(Ok(out)) => {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let detail = if !stderr.is_empty() {
                stderr
            } else if !stdout.is_empty() {
                stdout
            } else {
                format!(
                    "`gcloud {}` exited with status {}",
                    args.join(" "),
                    out.status
                )
            };
            (false, Some(detail))
        }
        Ok(Err(err)) if err.kind() == std::io::ErrorKind::NotFound => (
            false,
            Some("`gcloud` CLI was not found in PATH.".to_string()),
        ),
        Ok(Err(err)) => (false, Some(format!("Failed to launch `gcloud`: {err}"))),
        Err(_) => (
            false,
            Some("Timed out waiting for browser authentication to complete.".to_string()),
        ),
    };

    let status = check_gcloud_status().await;
    Ok(Json(GcloudLoginResponse {
        ok: ok && status.authenticated,
        message: if ok && !status.authenticated {
            status.error.clone().or(message)
        } else {
            message
        },
        status,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use engineer_core::sql_mcp::{decrypt_secret, load_or_create_master_key};
    use std::collections::HashSet;
    use std::sync::Mutex;
    use tempfile::TempDir;

    fn test_state(global_config_path: PathBuf) -> Arc<AppState> {
        let chat_hub = Arc::new(crate::chat::ChatHub::default());
        let orchestrator = Arc::new(crate::orchestrator::Orchestrator::new(
            global_config_path.clone(),
            Arc::clone(&chat_hub),
        ));
        Arc::new(AppState {
            global_config_path,
            hub: Arc::new(crate::pty::SessionHub::default()),
            terminal_hub: Arc::new(crate::pty::TerminalHub::default()),
            chat_hub,
            orchestrator,
            model_cache: tokio::sync::Mutex::default(),
            verification_runs: Arc::new(Mutex::new(HashSet::new())),
            workspace_jobs: Default::default(),
            mutations: Mutex::new(()),
            github_error: Mutex::new(None),
            github_changed: tokio::sync::Notify::new(),
            github_cursors: tokio::sync::Mutex::new(Default::default()),
            mention_issues: Arc::new(crate::github::IssueCache::default()),
            limits_cache: tokio::sync::Mutex::new(None),
            rag_sync_in_flight: Mutex::new(HashSet::new()),
            embedding_runtime: Arc::new(crate::embeddings::EmbeddingRuntime::default()),
        })
    }

    #[test]
    fn github_sources_are_restricted_to_repositories() {
        assert_eq!(
            github_remote("owner/repo").unwrap(),
            "https://github.com/owner/repo.git"
        );
        assert_eq!(
            github_remote("git@github.com:owner/repo.git").unwrap(),
            "git@github.com:owner/repo.git"
        );
        for bad in [
            "../repo",
            "https://other.test/o/r",
            "https://token@github.com/o/r",
            "file:///tmp/r",
            "o/r?x=y",
        ] {
            assert!(github_remote(bad).is_err())
        }
    }

    #[test]
    fn clone_paths_and_source_modes() {
        let tmp = TempDir::new().unwrap();
        let config = tmp.path().join("config.yaml");
        assert_eq!(
            clone_destination(&config, "demo", None).unwrap(),
            tmp.path().join("repos/demo")
        );
        let custom = tmp.path().join("projects/custom");
        assert_eq!(
            clone_destination(&config, "demo", Some(custom.clone())).unwrap(),
            custom
        );
        assert!(clone_destination(&config, "demo", Some("../outside".into())).is_err());
        assert!(serde_json::from_str::<WorkspaceSource>(r#"{"kind":"new"}"#).is_err());
        assert_eq!(
            github_remote("http://github.com/org/demo.git").unwrap(),
            "https://github.com/org/demo.git"
        );
        assert_eq!(
            github_remote("ssh://git@github.com/org/demo.git").unwrap(),
            "git@github.com:org/demo.git"
        );
    }

    #[tokio::test]
    async fn sql_mcp_settings_and_credential_lifecycle_encrypts_and_replaces_password() {
        let tmp = TempDir::new().unwrap();
        let cfg_path = tmp.path().join("config.yaml");
        let state = test_state(cfg_path.clone());

        // Toggle SQL MCP enabled & internal flag
        let updated = put_settings(
            State(Arc::clone(&state)),
            Json(ListenerSetting {
                github_issue_listener: None,
                sql_mcp_enabled: Some(true),
                sql_mcp_internal: Some(false),
                sql_mcp_enable_write_operations: Some(true),
                gcloud_enabled: None,
                gcloud_read_only: None,
                agents_enabled: None,
                agents_default_models: None,
                agents_default_thinking_levels: None,
            }),
        )
        .await
        .unwrap();
        assert!(updated.0.sql_mcp.enabled);
        assert!(!updated.0.sql_mcp.mcp_internal);
        assert!(updated.0.sql_mcp.enable_write_operations);

        // Create encrypted credential bound to projects
        let (_, created) = create_sql_credential(
            State(Arc::clone(&state)),
            Json(CreateSqlCredentialBody {
                name: "Primary DB".to_string(),
                db_type: DbType::Postgres,
                host: "db.local".to_string(),
                port: Some(5432),
                database: "app".to_string(),
                username: "app_user".to_string(),
                ssl_mode: SslMode::Require,
                environment: "staging".to_string(),
                projects: vec!["acme".to_string(), "engineer".to_string()],
                extra_params: Some("connect_timeout=10".to_string()),
                password: Some("initial-secret".to_string()),
            }),
        )
        .await
        .unwrap();

        assert_eq!(created.0.credentials.len(), 1);
        let cred_id = created.0.credentials[0].id.clone();
        assert!(created.0.credentials[0].has_password);
        assert_eq!(created.0.credentials[0].environment, "staging");
        assert_eq!(created.0.credentials[0].projects, vec!["acme", "engineer"]);

        // Edit metadata without replacing password -> keeps existing encrypted password (with custom environment)
        let edited = update_sql_credential(
            State(Arc::clone(&state)),
            Path(cred_id.clone()),
            Json(UpdateSqlCredentialBody {
                name: "Primary DB Updated".to_string(),
                db_type: DbType::Postgres,
                host: "db2.local".to_string(),
                port: Some(5433),
                database: "app_v2".to_string(),
                username: "app_admin".to_string(),
                ssl_mode: SslMode::VerifyFull,
                environment: "qa-sandbox".to_string(),
                projects: vec!["acme".to_string()],
                extra_params: None,
                replace_password: None,
            }),
        )
        .await
        .unwrap();
        assert_eq!(edited.0.credentials[0].host, "db2.local");
        assert_eq!(edited.0.credentials[0].port, Some(5433));
        assert_eq!(edited.0.credentials[0].username, "app_admin");
        assert_eq!(edited.0.credentials[0].ssl_mode, SslMode::VerifyFull);
        assert_eq!(edited.0.credentials[0].environment, "qa-sandbox");
        assert!(edited.0.credentials[0].has_password);

        let global = GlobalConfig::load(&cfg_path).unwrap();
        let key = load_or_create_master_key(&cfg_path).unwrap();
        let stored = global.sql_mcp.credentials[0]
            .encrypted_password
            .as_ref()
            .unwrap();
        assert_eq!(decrypt_secret(&key, stored).unwrap(), "initial-secret");

        // Replace password
        let _ = update_sql_credential(
            State(Arc::clone(&state)),
            Path(cred_id.clone()),
            Json(UpdateSqlCredentialBody {
                name: "Primary DB Updated".to_string(),
                db_type: DbType::Postgres,
                host: "db2.local".to_string(),
                port: Some(5433),
                database: "app_v2".to_string(),
                username: "app_admin".to_string(),
                ssl_mode: SslMode::VerifyFull,
                environment: "qa-sandbox".to_string(),
                projects: vec!["acme".to_string()],
                extra_params: None,
                replace_password: Some("rotated-secret".to_string()),
            }),
        )
        .await
        .unwrap();

        let global2 = GlobalConfig::load(&cfg_path).unwrap();
        let stored2 = global2.sql_mcp.credentials[0]
            .encrypted_password
            .as_ref()
            .unwrap();
        assert_eq!(decrypt_secret(&key, stored2).unwrap(), "rotated-secret");

        // Delete credential
        let after_delete = delete_sql_credential(State(state), Path(cred_id))
            .await
            .unwrap();
        assert!(after_delete.0.credentials.is_empty());
    }

    #[tokio::test]
    async fn gcloud_settings_toggle_and_read_only_persist() {
        let tmp = TempDir::new().unwrap();
        let cfg_path = tmp.path().join("config.yaml");
        let state = test_state(cfg_path.clone());

        let initial = get_settings(State(Arc::clone(&state))).await.unwrap();
        assert!(!initial.0.gcloud.enabled);
        assert!(initial.0.gcloud.read_only);

        let updated = put_settings(
            State(Arc::clone(&state)),
            Json(ListenerSetting {
                github_issue_listener: None,
                sql_mcp_enabled: None,
                sql_mcp_internal: None,
                sql_mcp_enable_write_operations: None,
                gcloud_enabled: Some(true),
                gcloud_read_only: Some(false),
                agents_enabled: None,
                agents_default_models: None,
                agents_default_thinking_levels: None,
            }),
        )
        .await
        .unwrap();
        assert!(updated.0.gcloud.enabled);
        assert!(!updated.0.gcloud.read_only);

        let reloaded = get_settings(State(state)).await.unwrap();
        assert!(reloaded.0.gcloud.enabled);
        assert!(!reloaded.0.gcloud.read_only);
    }

    #[test]
    fn parse_gcloud_auth_list_finds_active_account() {
        let json = r#"[
            {"account": "sa@example.iam.gserviceaccount.com", "status": ""},
            {"account": "user@example.com", "status": "ACTIVE"}
        ]"#;
        assert_eq!(
            parse_active_gcloud_account(json).unwrap(),
            Some("user@example.com".to_string())
        );
        assert_eq!(parse_active_gcloud_account("[]").unwrap(), None);
    }

    #[tokio::test]
    async fn agent_binary_detection_and_toggle_persist() {
        let tmp = TempDir::new().unwrap();
        let bin_dir = tmp.path().join("bin");
        std::fs::create_dir_all(&bin_dir).unwrap();
        let fake_bin = bin_dir.join("opencode");
        std::fs::write(&fake_bin, "#!/bin/sh\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut perms = std::fs::metadata(&fake_bin).unwrap().permissions();
            perms.set_mode(0o755);
            std::fs::set_permissions(&fake_bin, perms).unwrap();
        }
        assert_eq!(
            find_binary_in_dirs("opencode", [bin_dir.clone()]),
            Some(fake_bin.to_string_lossy().into_owned())
        );
        assert_eq!(find_binary_in_dirs("deepseek", [bin_dir]), None);

        let cfg_path = tmp.path().join("config.yaml");
        let state = test_state(cfg_path);
        let initial = get_settings(State(Arc::clone(&state))).await.unwrap();
        assert_eq!(initial.0.agents.len(), KNOWN_AGENTS.len());
        assert!(initial.0.agents.iter().all(|a| a.enabled));

        let mut map = BTreeMap::new();
        map.insert("deepseek".to_string(), false);
        map.insert("unknown-agent".to_string(), false);
        let updated = put_settings(
            State(Arc::clone(&state)),
            Json(ListenerSetting {
                github_issue_listener: None,
                sql_mcp_enabled: None,
                sql_mcp_internal: None,
                sql_mcp_enable_write_operations: None,
                gcloud_enabled: None,
                gcloud_read_only: None,
                agents_enabled: Some(map),
                agents_default_models: None,
                agents_default_thinking_levels: None,
            }),
        )
        .await
        .unwrap();

        let ds = updated
            .0
            .agents
            .iter()
            .find(|a| a.id == "deepseek")
            .unwrap();
        assert!(!ds.enabled);
        let oc = updated
            .0
            .agents
            .iter()
            .find(|a| a.id == "opencode")
            .unwrap();
        assert!(oc.enabled);
    }
}
