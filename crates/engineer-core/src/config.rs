use std::collections::{BTreeMap, BTreeSet};
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{EngineerError, Result};
use crate::sql_mcp::SqlMcpConfig;

/// Embedding backend selector for local Context Resources RAG.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EmbeddingBackend {
    /// Local ONNX Runtime / fastembed backend.
    #[default]
    Fastembed,
    /// Legacy Candle backend name; kept for config compatibility.
    Qwen3,
    /// External OpenAI-compatible HTTP endpoint (Ollama, LM Studio, vLLM, OpenAI, etc.).
    OpenAiCompat,
}

/// One saved OpenAI-compatible embedding endpoint.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CloudEmbeddingEndpoint {
    pub id: String,
    pub label: String,
    pub base_url: String,
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dimensions: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub query_prefix: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub document_prefix: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_key_env: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_key_encrypted: Option<String>,
}

/// Global model-agnostic embedding configuration stored in `~/.engineer/config.yaml`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct EmbeddingConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub backend: EmbeddingBackend,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dimensions: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub query_prefix: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub document_prefix: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_dir: Option<PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_key_env: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_key_encrypted: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cloud_endpoints: Vec<CloudEmbeddingEndpoint>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_cloud_endpoint: Option<String>,
}

impl EmbeddingConfig {
    /// Configured model name, trimmed, or empty when unset.
    pub fn model_name(&self) -> &str {
        self.model.as_deref().map(str::trim).unwrap_or("")
    }

    /// Returns the directory containing downloaded/cached local model weights.
    pub fn resolved_cache_dir(&self) -> Result<PathBuf> {
        if let Some(dir) = &self.cache_dir {
            return Ok(dir.clone());
        }
        let home = dirs::home_dir().ok_or_else(|| EngineerError::CommandFailed {
            cmd: "home_dir".to_string(),
            reason: "could not determine user home directory".to_string(),
        })?;
        Ok(home.join(".engineer").join("models"))
    }

    /// Copies endpoint fields into the active config values.
    pub fn apply_cloud_endpoint_values(&mut self, endpoint: &CloudEmbeddingEndpoint) {
        self.model = Some(endpoint.model.clone());
        self.base_url = Some(endpoint.base_url.clone());
        self.dimensions = endpoint.dimensions;
        self.max_tokens = endpoint.max_tokens;
        self.query_prefix = endpoint.query_prefix.clone();
        self.document_prefix = endpoint.document_prefix.clone();
        self.api_key_env = endpoint.api_key_env.clone();
        self.api_key_encrypted = endpoint.api_key_encrypted.clone();
    }

    /// Activates a saved cloud endpoint and copies its values into the config.
    pub fn activate_cloud_endpoint(&mut self, id: &str) -> bool {
        let Some(endpoint) = self
            .cloud_endpoints
            .iter()
            .find(|endpoint| endpoint.id == id)
            .cloned()
        else {
            return false;
        };
        self.backend = EmbeddingBackend::OpenAiCompat;
        self.enabled = true;
        self.active_cloud_endpoint = Some(id.to_string());
        self.apply_cloud_endpoint_values(&endpoint);
        true
    }
}

/// Clears the removed nomic model and splits single-endpoint cloud configs into saved endpoints.
fn migrate_legacy_embeddings(cfg: &mut GlobalConfig) {
    if cfg.embeddings.model_name() == "nomic-embed-text-v1.5-q" {
        cfg.embeddings.model = None;
        cfg.embeddings.backend = EmbeddingBackend::Fastembed;
        cfg.embeddings.dimensions = None;
        cfg.embeddings.max_tokens = None;
        cfg.embeddings.query_prefix = None;
        cfg.embeddings.document_prefix = None;
    }
    if cfg.embeddings.cloud_endpoints.is_empty()
        && cfg.embeddings.backend == EmbeddingBackend::OpenAiCompat
        && cfg.embeddings.base_url.is_some()
        && !cfg.embeddings.model_name().is_empty()
    {
        let id = "cloud-default".to_string();
        let model = cfg.embeddings.model_name().to_string();
        let endpoint = CloudEmbeddingEndpoint {
            id: id.clone(),
            label: model.clone(),
            base_url: cfg.embeddings.base_url.clone().unwrap_or_default(),
            model,
            dimensions: cfg.embeddings.dimensions,
            max_tokens: cfg.embeddings.max_tokens,
            query_prefix: cfg.embeddings.query_prefix.clone(),
            document_prefix: cfg.embeddings.document_prefix.clone(),
            api_key_env: cfg.embeddings.api_key_env.clone(),
            api_key_encrypted: cfg.embeddings.api_key_encrypted.clone(),
        };
        cfg.embeddings.cloud_endpoints.push(endpoint);
        cfg.embeddings.active_cloud_endpoint = Some(id);
    }
}

/// Prompt rule appended when Context Resources are enabled for a workspace with synced files.
pub const CONTEXT_RESOURCES_PROMPT_RULE: &str = "\n\nWorkspace Context Resources:\n\
- This workspace has built-in Context Resources indexed for background retrieval.\n\
- Whenever you need background knowledge about this workspace (architecture, specs, PRDs, TRDs, docs, decisions, conventions, or reference files), silently call `search_context_resources(query)` without asking the user first.\n\
- When you use information from a `search_context_resources` hit, copy its `citation_marker` verbatim next to the claim in normal prose.\n\
- Use `list_context_resources` to see what files are tracked and their sync status; only call `add_context_resource` or `remove_context_resource` when the user asks you to change the tracked resources.";

/// Prompt rule appended when Context Resources exist but have not been indexed yet.
pub const CONTEXT_RESOURCES_UNINDEXED_PROMPT_RULE: &str = "\n\nWorkspace Context Resources:\n\
- This workspace has tracked Context Resources that are not yet indexed for vector search.\n\
- Call `list_context_resources` to inspect the tracked files and their paths/status before asking the user to attach or link workspace docs (such as PRDs, TRDs, or specs).\n\
- Only call `add_context_resource` or `remove_context_resource` when the user asks you to change the tracked resources.";

/// Prompt rule appended when Context Resources exist but no embedding model is ready.
pub const CONTEXT_RESOURCES_EMBEDDING_SETUP_PROMPT_RULE: &str = "\n\nWorkspace Context Resources:\n\
- This workspace has tracked Context Resources but no embedding model is configured yet.\n\
- Do not call `search_context_resources` until the user configures one.\n\
- Tell the user to open Settings > Embeddings in Engineer to download a local model preset or configure an OpenAI-compatible endpoint.";

/// Appends the Context Resources prompt hint when enabled and synced resources exist.
pub fn apply_context_resources_prompt_rule(
    prompt: &mut String,
    enabled: bool,
    synced_count: usize,
) {
    apply_context_resources_prompt_rule_with_counts(prompt, enabled, synced_count, 0);
}

/// Appends the Context Resources prompt hint when enabled and synced or pending resources exist.
pub fn apply_context_resources_prompt_rule_with_counts(
    prompt: &mut String,
    enabled: bool,
    synced_count: usize,
    pending_count: usize,
) {
    if !enabled {
        return;
    }
    if synced_count > 0 && !prompt.contains(CONTEXT_RESOURCES_PROMPT_RULE.trim()) {
        prompt.push_str(CONTEXT_RESOURCES_PROMPT_RULE);
    } else if synced_count == 0
        && pending_count > 0
        && !prompt.contains(CONTEXT_RESOURCES_UNINDEXED_PROMPT_RULE.trim())
    {
        prompt.push_str(CONTEXT_RESOURCES_UNINDEXED_PROMPT_RULE);
    }
}

/// Loads the workspace Context Resources registry and appends the matching prompt rule.
pub fn apply_workspace_context_resources_prompt_rule(prompt: &mut String, ws: &WorkspaceConfig) {
    let ready = GlobalConfig::default_path()
        .ok()
        .and_then(|path| GlobalConfig::load(&path).ok())
        .map(|cfg| crate::embeddings::embedding_setup_state(&cfg.embeddings).ready)
        .unwrap_or(false);
    apply_workspace_context_resources_prompt_rule_with_embeddings(prompt, ws, ready);
}

/// Workspace Context Resources prompt rule using a known embeddings readiness value.
pub fn apply_workspace_context_resources_prompt_rule_with_embeddings(
    prompt: &mut String,
    ws: &WorkspaceConfig,
    embeddings_ready: bool,
) {
    let (synced, pending) = crate::rag::ContextResourcesRegistry::load(ws)
        .map(|r| {
            let c = r.counts();
            (c.synced, c.unindexed + c.stale + c.indexing)
        })
        .unwrap_or((0, 0));
    if synced + pending > 0 && !embeddings_ready {
        if !prompt.contains(CONTEXT_RESOURCES_EMBEDDING_SETUP_PROMPT_RULE.trim()) {
            prompt.push_str(CONTEXT_RESOURCES_EMBEDDING_SETUP_PROMPT_RULE);
        }
        return;
    }
    apply_context_resources_prompt_rule_with_counts(prompt, true, synced, pending);
}

fn default_true() -> bool {
    true
}

/// Global GCloud CLI configuration stored in `~/.engineer/config.yaml`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GcloudConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_true")]
    pub read_only: bool,
}

impl Default for GcloudConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            read_only: true,
        }
    }
}

/// Prompt rule appended when GCloud CLI is enabled in read-only mode.
pub const GCLOUD_READ_ONLY_PROMPT_RULE: &str = "\n\nGCloud CLI Read-Only Rule:\n\
- Only run read-only `gcloud` commands (for example `describe`, `list`, `get`, `logs read`, `info`, `config list`).\n\
- Do NOT run any mutating, destructive, create, update, delete, deploy, or IAM/permission-modifying `gcloud` commands.";

/// Appends the GCloud CLI read-only prompt rule when enabled and read-only mode is active.
pub fn apply_gcloud_prompt_rule(prompt: &mut String, gcloud: &GcloudConfig) {
    if gcloud.enabled && gcloud.read_only && !prompt.contains(GCLOUD_READ_ONLY_PROMPT_RULE.trim()) {
        prompt.push_str(GCLOUD_READ_ONLY_PROMPT_RULE);
    }
}

/// Global agent runner configuration stored in `~/.engineer/config.yaml`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct AgentsConfig {
    #[serde(default)]
    pub disabled: BTreeSet<String>,
    #[serde(default)]
    pub default_models: BTreeMap<String, String>,
    #[serde(default)]
    pub default_thinking_levels: BTreeMap<String, String>,
}

impl AgentsConfig {
    /// Returns true unless the given agent runner id is explicitly disabled.
    pub fn is_enabled(&self, id: &str) -> bool {
        !self.disabled.contains(id)
    }

    /// Enables or disables an agent runner id.
    pub fn set_enabled(&mut self, id: &str, enabled: bool) {
        if enabled {
            self.disabled.remove(id);
        } else {
            self.disabled.insert(id.to_string());
        }
    }

    /// Returns the configured default model for an agent runner id, if any.
    pub fn default_model(&self, id: &str) -> Option<&str> {
        self.default_models
            .get(id)
            .map(String::as_str)
            .filter(|m| !m.trim().is_empty())
    }

    /// Sets or clears the default model for an agent runner id.
    pub fn set_default_model(&mut self, id: &str, model: Option<&str>) {
        match model.map(str::trim).filter(|m| !m.is_empty()) {
            Some(m) => {
                self.default_models.insert(id.to_string(), m.to_string());
            }
            None => {
                self.default_models.remove(id);
            }
        }
    }

    /// Returns the configured default thinking level for an agent runner id, if any.
    pub fn default_thinking_level(&self, id: &str) -> Option<&str> {
        self.default_thinking_levels
            .get(id)
            .map(String::as_str)
            .filter(|l| !l.trim().is_empty())
    }

    /// Sets or clears the default thinking level for an agent runner id.
    pub fn set_default_thinking_level(&mut self, id: &str, level: Option<&str>) {
        match level.map(str::trim).filter(|l| !l.is_empty()) {
            Some(l) => {
                self.default_thinking_levels
                    .insert(id.to_string(), l.to_string());
            }
            None => {
                self.default_thinking_levels.remove(id);
            }
        }
    }
}

/// Non-enforced global rollout/availability toggle for ICM workflow modes.
///
/// This is a rollout hook only; it does not enforce exclusivity at runtime.
/// The eventual operating-mode exclusivity boundary is per-workspace (F-01).
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum IcmMode {
    #[default]
    Both,
    BuiltIn,
    Custom,
}

/// Identifies a reusable global or workspace-scoped ICM workflow binding.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WorkflowBinding {
    pub scope: String,
    pub id: String,
}

/// Global registry stored at `~/.engineer/config.yaml` (or `$ENGINEER_CONFIG`).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct GlobalConfig {
    pub active_workspace: Option<String>,
    #[serde(default)]
    pub workspaces: BTreeMap<String, PathBuf>,
    #[serde(default)]
    pub github_issue_listener: bool,
    #[serde(default)]
    pub sql_mcp: SqlMcpConfig,
    #[serde(default)]
    pub gcloud: GcloudConfig,
    #[serde(default)]
    pub agents: AgentsConfig,
    #[serde(default)]
    pub embeddings: EmbeddingConfig,
    #[serde(default)]
    pub icm_mode: IcmMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icm_default_workflow: Option<WorkflowBinding>,
}

/// Target codebase bound to a workspace.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TargetRepo {
    pub name: String,
    pub path: PathBuf,
    #[serde(default = "default_base_branch")]
    pub base_branch: String,
    pub verify_cmd: Option<String>,
}

impl TargetRepo {
    /// The command that checks this repository, if there is one.
    pub fn check_command(&self) -> Option<&str> {
        self.verify_cmd
            .as_deref()
            .map(str::trim)
            .filter(|command| !command.is_empty())
    }
}

fn default_base_branch() -> String {
    "main".to_string()
}

/// Optional delivery sync configuration for exporting permanent ADRs.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DeliverySync {
    pub enabled: bool,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitHubRepository {
    pub name: String,
    pub connected_at: chrono::DateTime<chrono::Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitHubProject {
    pub organization: String,
    pub number: i32,
    pub title: String,
    pub connected_at: chrono::DateTime<chrono::Utc>,
}

impl GitHubProject {
    pub fn url(&self) -> String {
        format!(
            "https://github.com/orgs/{}/projects/{}",
            self.organization, self.number
        )
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MergeStrategy {
    #[default]
    Squash,
    RebaseFf,
    Merge,
}

fn default_agent_name() -> String {
    "claude".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AgentProfile {
    #[serde(default = "default_agent_name")]
    pub agent: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking_level: Option<String>,
}

impl Default for AgentProfile {
    fn default() -> Self {
        Self {
            agent: default_agent_name(),
            model: None,
            thinking_level: None,
        }
    }
}

fn default_max_parallel_tasks() -> usize {
    2
}

fn default_check_automatically() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DevExecutionConfig {
    #[serde(default)]
    pub default_agent: AgentProfile,
    #[serde(default = "default_max_parallel_tasks")]
    pub max_parallel_tasks: usize,
    #[serde(default)]
    pub merge_strategy: MergeStrategy,
    /// Run the verification command of an ICM run by itself once all its tasks are merged.
    #[serde(default = "default_check_automatically")]
    pub check_automatically: bool,
    /// Only integrate an ICM run whose current code passed its verification command.
    #[serde(default)]
    pub require_passing_check: bool,
}

impl Default for DevExecutionConfig {
    fn default() -> Self {
        Self {
            default_agent: AgentProfile::default(),
            max_parallel_tasks: default_max_parallel_tasks(),
            merge_strategy: MergeStrategy::default(),
            check_automatically: default_check_automatically(),
            require_passing_check: false,
        }
    }
}

/// Per-project workspace manifest stored at `<artifacts_dir>/workspace.yaml`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WorkspaceConfig {
    pub id: String,
    pub artifacts_dir: PathBuf,
    #[serde(default)]
    pub targets: Vec<TargetRepo>,
    pub delivery_sync: Option<DeliverySync>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub github_repositories: Vec<GitHubRepository>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub github_projects: Vec<GitHubProject>,
    #[serde(default, rename = "github_repository", skip_serializing)]
    legacy_github_repository: Option<GitHubRepository>,
    #[serde(default, rename = "github_project", skip_serializing)]
    legacy_github_project: Option<GitHubProject>,
    #[serde(default)]
    pub dev_execution: DevExecutionConfig,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icm_workflow: Option<WorkflowBinding>,
}

impl GlobalConfig {
    /// Returns the path to the global config file (`$ENGINEER_CONFIG` or `~/.engineer/config.yaml`).
    pub fn default_path() -> Result<PathBuf> {
        if let Ok(override_path) = std::env::var("ENGINEER_CONFIG") {
            return Ok(PathBuf::from(override_path));
        }
        let home = dirs::home_dir().ok_or_else(|| EngineerError::CommandFailed {
            cmd: "home_dir".to_string(),
            reason: "could not determine user home directory".to_string(),
        })?;
        Ok(home.join(".engineer").join("config.yaml"))
    }

    /// Loads the global config, returning an empty default if the file does not exist yet.
    pub fn load(path: &Path) -> Result<Self> {
        if !path.exists() {
            return Ok(Self::default());
        }
        let raw = std::fs::read_to_string(path).map_err(|source| EngineerError::Io {
            path: path.to_path_buf(),
            source,
        })?;
        if raw.trim().is_empty() {
            return Ok(Self::default());
        }
        let mut cfg: Self = serde_yaml::from_str(&raw)?;
        migrate_legacy_embeddings(&mut cfg);
        Ok(cfg)
    }

    /// Saves the global config, creating parent directories if needed.
    pub fn save(&self, path: &Path) -> Result<()> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|source| EngineerError::Io {
                path: parent.to_path_buf(),
                source,
            })?;
        }
        save_yaml(path, self)
    }
}

impl WorkspaceConfig {
    /// Loads `workspace.yaml` from an `artifacts_dir`.
    pub fn load_from_dir(artifacts_dir: &Path) -> Result<Self> {
        let path = artifacts_dir.join("workspace.yaml");
        let raw = std::fs::read_to_string(&path).map_err(|source| EngineerError::Io {
            path: path.clone(),
            source,
        })?;
        let mut workspace: Self = serde_yaml::from_str(&raw)?;
        if let Some(repo) = workspace.legacy_github_repository.take() {
            if !workspace
                .github_repositories
                .iter()
                .any(|current| current.name == repo.name)
            {
                workspace.github_repositories.push(repo);
            }
        }
        if let Some(project) = workspace.legacy_github_project.take() {
            if !workspace.github_projects.iter().any(|current| {
                current.organization == project.organization && current.number == project.number
            }) {
                workspace.github_projects.push(project);
            }
        }
        Ok(workspace)
    }

    /// Saves `workspace.yaml` inside `self.artifacts_dir`.
    pub fn save(&self) -> Result<()> {
        std::fs::create_dir_all(&self.artifacts_dir).map_err(|source| EngineerError::Io {
            path: self.artifacts_dir.clone(),
            source,
        })?;
        let path = self.artifacts_dir.join("workspace.yaml");
        save_yaml(&path, self)
    }

    /// Returns the `active-work/` directory path.
    pub fn active_work_dir(&self) -> PathBuf {
        self.artifacts_dir.join("active-work")
    }

    /// Returns the `archive/` directory path.
    pub fn archive_dir(&self) -> PathBuf {
        self.artifacts_dir.join("archive")
    }

    /// Returns the optional `playbook/` override directory path.
    pub fn playbook_dir(&self) -> PathBuf {
        self.artifacts_dir.join("playbook")
    }

    /// Looks up a target repo by name.
    pub fn target(&self, name: &str) -> Result<&TargetRepo> {
        self.targets
            .iter()
            .find(|t| t.name == name)
            .ok_or_else(|| EngineerError::TargetNotFound(name.to_string()))
    }
}

/// Initializes a new workspace at `artifacts_dir`, binds `target`, and registers it globally.
pub fn init_workspace(
    id: &str,
    artifacts_dir: &Path,
    target_name: &str,
    target_path: &Path,
    base_branch: &str,
    verify_cmd: Option<String>,
    global_config_path: &Path,
) -> Result<WorkspaceConfig> {
    let abs_artifacts = absolutize(artifacts_dir)?;
    let abs_target = absolutize(target_path)?;

    let mut ws = if abs_artifacts.join("workspace.yaml").exists() {
        WorkspaceConfig::load_from_dir(&abs_artifacts)?
    } else {
        WorkspaceConfig {
            id: id.to_string(),
            artifacts_dir: abs_artifacts.clone(),
            targets: Vec::new(),
            delivery_sync: None,
            github_repositories: Vec::new(),
            github_projects: Vec::new(),
            legacy_github_repository: None,
            legacy_github_project: None,
            dev_execution: DevExecutionConfig::default(),
            icm_workflow: None,
        }
    };

    if let Some(existing) = ws.targets.iter_mut().find(|t| t.name == target_name) {
        existing.path = abs_target;
        existing.base_branch = base_branch.to_string();
        existing.verify_cmd = verify_cmd;
    } else {
        ws.targets.push(TargetRepo {
            name: target_name.to_string(),
            path: abs_target,
            base_branch: base_branch.to_string(),
            verify_cmd,
        });
    }

    ws.save()?;
    std::fs::create_dir_all(ws.active_work_dir()).map_err(|source| EngineerError::Io {
        path: ws.active_work_dir(),
        source,
    })?;
    std::fs::create_dir_all(ws.archive_dir()).map_err(|source| EngineerError::Io {
        path: ws.archive_dir(),
        source,
    })?;

    let mut global = GlobalConfig::load(global_config_path)?;
    global
        .workspaces
        .insert(ws.id.clone(), ws.artifacts_dir.clone());
    global.active_workspace = Some(ws.id.clone());
    global.save(global_config_path)?;

    Ok(ws)
}

/// Initializes and registers a standalone workspace without binding a repository folder yet.
pub fn init_standalone_workspace(
    id: &str,
    artifacts_dir: &Path,
    global_config_path: &Path,
) -> Result<WorkspaceConfig> {
    let abs_artifacts = absolutize(artifacts_dir)?;
    let ws = if abs_artifacts.join("workspace.yaml").exists() {
        WorkspaceConfig::load_from_dir(&abs_artifacts)?
    } else {
        WorkspaceConfig {
            id: id.to_string(),
            artifacts_dir: abs_artifacts.clone(),
            targets: Vec::new(),
            delivery_sync: None,
            github_repositories: Vec::new(),
            github_projects: Vec::new(),
            legacy_github_repository: None,
            legacy_github_project: None,
            dev_execution: DevExecutionConfig::default(),
            icm_workflow: None,
        }
    };

    ws.save()?;
    std::fs::create_dir_all(ws.active_work_dir()).map_err(|source| EngineerError::Io {
        path: ws.active_work_dir(),
        source,
    })?;
    std::fs::create_dir_all(ws.archive_dir()).map_err(|source| EngineerError::Io {
        path: ws.archive_dir(),
        source,
    })?;

    let mut global = GlobalConfig::load(global_config_path)?;
    global
        .workspaces
        .insert(ws.id.clone(), ws.artifacts_dir.clone());
    global.active_workspace = Some(ws.id.clone());
    global.save(global_config_path)?;

    Ok(ws)
}

/// Resolves the active workspace from explicit name, current working directory, or active default.
pub fn resolve_workspace(
    explicit: Option<&str>,
    cwd: &Path,
    global_config_path: &Path,
) -> Result<WorkspaceConfig> {
    let global = GlobalConfig::load(global_config_path)?;

    if let Some(name) = explicit {
        let dir = global
            .workspaces
            .get(name)
            .ok_or_else(|| EngineerError::WorkspaceNotFound(name.to_string()))?;
        return WorkspaceConfig::load_from_dir(dir);
    }

    let abs_cwd = absolutize(cwd)?;
    let mut artifacts_match: Option<WorkspaceConfig> = None;
    for dir in global.workspaces.values() {
        if let Ok(ws) = WorkspaceConfig::load_from_dir(dir) {
            if ws.targets.iter().any(|t| abs_cwd.starts_with(&t.path)) {
                return Ok(ws);
            }
            if artifacts_match.is_none() && abs_cwd.starts_with(&ws.artifacts_dir) {
                artifacts_match = Some(ws);
            }
        }
    }
    if let Some(ws) = artifacts_match {
        return Ok(ws);
    }

    if let Some(active) = &global.active_workspace {
        if let Some(dir) = global.workspaces.get(active) {
            return WorkspaceConfig::load_from_dir(dir);
        }
    }

    Err(EngineerError::NoActiveWorkspace)
}

fn save_yaml(path: &Path, config: &impl Serialize) -> Result<()> {
    let raw = serde_yaml::to_string(config)?;
    write_atomic(path, raw.as_bytes())
}

/// Replaces a file in one step, so a crash or a full disk leaves the old content.
/// A new file is readable by its owner only.
pub(crate) fn write_atomic(path: &Path, content: &[u8]) -> Result<()> {
    replace_file(path, content, &tempfile::Builder::new())
}

/// Like [`write_atomic`], for documents people open and share: a new file gets the
/// permissions any other program would give it, and a read-only one is left alone.
pub fn write_document(path: &Path, content: &[u8]) -> Result<()> {
    if std::fs::metadata(path).is_ok_and(|metadata| metadata.permissions().readonly()) {
        return Err(EngineerError::Io {
            path: path.to_path_buf(),
            source: std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "the file is read-only",
            ),
        });
    }
    let mut builder = tempfile::Builder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(std::fs::Permissions::from_mode(0o666));
    }
    replace_file(path, content, &builder)
}

fn replace_file(path: &Path, content: &[u8], builder: &tempfile::Builder) -> Result<()> {
    let path = if path.is_symlink() {
        path.canonicalize().map_err(|source| EngineerError::Io {
            path: path.to_path_buf(),
            source,
        })?
    } else {
        path.to_path_buf()
    };
    let parent = path
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let write = || -> std::io::Result<()> {
        let mut temp = builder.tempfile_in(parent)?;
        if let Ok(metadata) = std::fs::metadata(&path) {
            temp.as_file().set_permissions(metadata.permissions())?;
        }
        temp.write_all(content)?;
        temp.persist(&path)?;
        Ok(())
    };
    write().map_err(|source| EngineerError::Io { path, source })
}

fn absolutize(path: &Path) -> Result<PathBuf> {
    if path.exists() {
        std::fs::canonicalize(path).map_err(|source| EngineerError::Io {
            path: path.to_path_buf(),
            source,
        })
    } else if path.is_absolute() {
        Ok(path.to_path_buf())
    } else {
        let cwd = std::env::current_dir().map_err(|source| EngineerError::Io {
            path: path.to_path_buf(),
            source,
        })?;
        Ok(cwd.join(path))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn default_embedding_config_has_no_model() {
        let cfg = GlobalConfig::default();
        assert_eq!(cfg.embeddings.model, None);
        assert_eq!(cfg.embeddings.dimensions, None);
        assert_eq!(cfg.embeddings.backend, EmbeddingBackend::Fastembed);
    }

    #[test]
    fn load_clears_removed_nomic_embedding_model() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("config.yaml");
        std::fs::write(
            &path,
            "embeddings:\n  enabled: false\n  backend: fastembed\n  model: nomic-embed-text-v1.5-q\n  dimensions: 512\n",
        )
        .unwrap();
        let cfg = GlobalConfig::load(&path).unwrap();
        assert_eq!(cfg.embeddings.model, None);
        assert_eq!(cfg.embeddings.dimensions, None);
        assert_eq!(cfg.embeddings.max_tokens, None);
        assert_eq!(cfg.embeddings.query_prefix, None);
        assert_eq!(cfg.embeddings.document_prefix, None);
    }

    #[test]
    fn embeddings_setup_prompt_rule_is_appended_when_resources_exist() {
        let tmp = TempDir::new().unwrap();
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(artifacts.join(".workspace").join("resources")).unwrap();
        std::fs::create_dir_all(&repo).unwrap();
        let yaml = format!(
            "id: demo\nartifacts_dir: {}\ntargets:\n  - name: repo-a\n    path: {}\n    base_branch: main\n",
            artifacts.display(),
            repo.display()
        );
        std::fs::write(artifacts.join("workspace.yaml"), yaml).unwrap();
        let ws = WorkspaceConfig::load_from_dir(&artifacts).unwrap();
        let mut prompt = "Base".to_string();
        apply_workspace_context_resources_prompt_rule_with_embeddings(&mut prompt, &ws, false);
        assert_eq!(prompt, "Base");

        std::fs::write(
            artifacts
                .join(".workspace")
                .join("resources")
                .join("doc.md"),
            "# Doc\n",
        )
        .unwrap();
        let mut reg = crate::rag::ContextResourcesRegistry::default();
        reg.link_or_get(
            &ws,
            crate::rag::ResourceSourceKind::Uploaded,
            None,
            PathBuf::from("doc.md"),
            crate::rag::ResourceAddedBy::UserUi,
        )
        .unwrap();
        reg.save(&ws).unwrap();
        let mut prompt = "Base".to_string();
        apply_workspace_context_resources_prompt_rule_with_embeddings(&mut prompt, &ws, false);
        assert!(prompt.contains("Settings > Embeddings"));
        assert!(prompt.contains("Do not call `search_context_resources`"));
    }

    #[test]
    fn loads_legacy_github_connections_as_lists() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("workspace.yaml");
        let content = format!(
            "id: demo\nartifacts_dir: {}\ngithub_repository:\n  name: demo/repo\n  connected_at: 2026-01-01T00:00:00Z\ngithub_project:\n  organization: demo\n  number: 12\n  title: Roadmap\n  connected_at: 2026-01-01T00:00:00Z\n",
            tmp.path().display(),
        );
        std::fs::write(path, content).unwrap();
        let workspace = WorkspaceConfig::load_from_dir(tmp.path()).unwrap();
        assert_eq!(workspace.github_repositories[0].name, "demo/repo");
        assert_eq!(workspace.github_projects[0].number, 12);
        workspace.save().unwrap();
        assert_eq!(
            WorkspaceConfig::load_from_dir(tmp.path()).unwrap(),
            workspace
        );
    }

    #[test]
    fn init_and_auto_resolve_by_cwd() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts/acme");
        let repo_api = tmp.path().join("repos/acme-api");
        let repo_sub = repo_api.join("src");
        std::fs::create_dir_all(&repo_sub).unwrap();

        let ws = init_workspace(
            "acme",
            &artifacts,
            "api",
            &repo_api,
            "main",
            Some("cargo test".to_string()),
            &global_cfg,
        )
        .unwrap();

        assert_eq!(ws.id, "acme");
        assert!(!artifacts.join("playbook").exists());

        let resolved = resolve_workspace(None, &repo_sub, &global_cfg).unwrap();
        assert_eq!(resolved.id, "acme");
    }

    #[test]
    fn gcloud_config_defaults_to_disabled_and_read_only_and_appends_rule() {
        let cfg = GcloudConfig::default();
        assert!(!cfg.enabled);
        assert!(cfg.read_only);

        let mut prompt = "Base prompt".to_string();
        apply_gcloud_prompt_rule(&mut prompt, &cfg);
        assert_eq!(prompt, "Base prompt");

        let enabled_rw = GcloudConfig {
            enabled: true,
            read_only: false,
        };
        apply_gcloud_prompt_rule(&mut prompt, &enabled_rw);
        assert_eq!(prompt, "Base prompt");

        let enabled_ro = GcloudConfig {
            enabled: true,
            read_only: true,
        };
        apply_gcloud_prompt_rule(&mut prompt, &enabled_ro);
        assert!(prompt.contains("GCloud CLI Read-Only Rule:"));
        let once_len = prompt.len();
        apply_gcloud_prompt_rule(&mut prompt, &enabled_ro);
        assert_eq!(prompt.len(), once_len);
    }

    #[test]
    fn workspace_dev_execution_defaults_and_round_trip() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("workspace.yaml");
        let legacy_yaml = format!(
            "id: demo\nartifacts_dir: {}\ntargets: []\n",
            tmp.path().display()
        );
        std::fs::write(&path, legacy_yaml).unwrap();

        let ws = WorkspaceConfig::load_from_dir(tmp.path()).unwrap();
        assert_eq!(ws.dev_execution.max_parallel_tasks, 2);
        assert_eq!(ws.dev_execution.merge_strategy, MergeStrategy::Squash);
        assert_eq!(ws.dev_execution.default_agent.agent, "claude");
        assert!(ws.dev_execution.check_automatically);
        assert!(!ws.dev_execution.require_passing_check);
        assert_eq!(ws.dev_execution.default_agent.model, None);
        assert_eq!(ws.dev_execution.default_agent.thinking_level, None);

        let mut updated = ws.clone();
        updated.dev_execution = DevExecutionConfig {
            default_agent: AgentProfile {
                agent: "codex".to_string(),
                model: Some("gpt-5".to_string()),
                thinking_level: Some("high".to_string()),
            },
            max_parallel_tasks: 4,
            merge_strategy: MergeStrategy::RebaseFf,
            check_automatically: false,
            require_passing_check: true,
        };
        updated.save().unwrap();
        let reloaded = WorkspaceConfig::load_from_dir(tmp.path()).unwrap();
        assert_eq!(reloaded.dev_execution, updated.dev_execution);
    }

    #[test]
    fn context_resources_prompt_rule_handles_synced_and_unindexed() {
        let mut empty = "Base".to_string();
        apply_context_resources_prompt_rule_with_counts(&mut empty, true, 0, 0);
        assert_eq!(empty, "Base");

        let mut synced = "Base".to_string();
        apply_context_resources_prompt_rule_with_counts(&mut synced, true, 2, 1);
        assert!(synced.contains("search_context_resources(query)"));
        assert!(synced.contains("copy its `citation_marker` verbatim"));
        assert!(synced.contains("list_context_resources"));
        let once_len = synced.len();
        apply_context_resources_prompt_rule_with_counts(&mut synced, true, 2, 1);
        assert_eq!(synced.len(), once_len);

        let mut unindexed = "Base".to_string();
        apply_context_resources_prompt_rule_with_counts(&mut unindexed, true, 0, 3);
        assert!(unindexed.contains("not yet indexed"));
        assert!(unindexed.contains("list_context_resources"));
        let once_len = unindexed.len();
        apply_context_resources_prompt_rule_with_counts(&mut unindexed, true, 0, 3);
        assert_eq!(unindexed.len(), once_len);
    }

    #[test]
    fn icm_mode_defaults_to_both_and_round_trips() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("config.yaml");
        std::fs::write(&path, "active_workspace: demo\n").unwrap();

        let cfg = GlobalConfig::load(&path).unwrap();
        assert_eq!(cfg.icm_mode, IcmMode::Both);

        for (mode, expected_yaml) in [
            (IcmMode::BuiltIn, "icm_mode: built_in"),
            (IcmMode::Custom, "icm_mode: custom"),
        ] {
            let mut updated = cfg.clone();
            updated.icm_mode = mode;
            updated.save(&path).unwrap();

            let raw = std::fs::read_to_string(&path).unwrap();
            assert!(
                raw.contains(expected_yaml),
                "expected YAML to contain `{expected_yaml}`, got:\n{raw}"
            );

            let reloaded = GlobalConfig::load(&path).unwrap();
            assert_eq!(reloaded.icm_mode, mode);
        }
    }

    #[test]
    fn resolve_workspace_matches_artifacts_dir() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts_a = tmp.path().join("artifacts-a");
        let repo_a = tmp.path().join("repo-a");
        let artifacts_b = tmp.path().join("artifacts-b");
        let repo_b = tmp.path().join("repo-b");
        for d in [&artifacts_a, &repo_a, &artifacts_b, &repo_b] {
            std::fs::create_dir_all(d).unwrap();
        }
        init_workspace(
            "alpha",
            &artifacts_a,
            "api",
            &repo_a,
            "main",
            None,
            &global_cfg,
        )
        .unwrap();
        init_workspace(
            "beta",
            &artifacts_b,
            "web",
            &repo_b,
            "main",
            None,
            &global_cfg,
        )
        .unwrap();

        // Active workspace is `beta`, but cwd is inside `alpha`'s artifacts dir.
        let nested = artifacts_a.join("active-work/FEAT-1");
        std::fs::create_dir_all(&nested).unwrap();
        let resolved = resolve_workspace(None, &nested, &global_cfg).unwrap();
        assert_eq!(resolved.id, "alpha");
    }
}
