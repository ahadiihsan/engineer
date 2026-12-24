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
use serde::{Deserialize, Serialize};

use crate::{github, github_project, load_ws, ApiError, AppState};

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
    gcloud: GcloudSettingsDto,
    agents: Vec<AgentSettingDto>,
}

#[derive(Deserialize)]
pub struct ListenerSetting {
    github_issue_listener: Option<bool>,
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

pub async fn get_settings(State(state): State<Arc<AppState>>) -> Result<Json<Settings>, ApiError> {
    let global = GlobalConfig::load(&state.global_config_path)?;
    Ok(Json(Settings {
        github_issue_listener: global.github_issue_listener,
        github_error: if global.github_issue_listener {
            crate::http::lock_unpoisoned(&state.github_error).clone()
        } else {
            None
        },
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
    global.save(&state.global_config_path)?;
    state.github_changed.notify_one();
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
pub struct CreateWorkspaceBody {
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

pub async fn create_workspace(
    State(state): State<Arc<AppState>>,
    Json(body): Json<CreateWorkspaceBody>,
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
