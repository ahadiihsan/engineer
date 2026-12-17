//! Unified workspace resolution context shared by server, MCP, and CLI.

use std::path::Path;

use crate::config::{resolve_workspace, GlobalConfig, WorkspaceConfig};
use crate::error::{EngineerError, Result};

/// Loaded global and workspace configuration pair.
#[derive(Debug, Clone)]
pub struct WorkspaceContext {
    pub global: GlobalConfig,
    pub workspace: WorkspaceConfig,
}

impl WorkspaceContext {
    /// Loads a named workspace from `global_config_path`.
    pub fn load_by_name(global_config_path: &Path, name: &str) -> Result<Self> {
        let global = GlobalConfig::load(global_config_path)?;
        let dir = global
            .workspaces
            .get(name)
            .ok_or_else(|| EngineerError::WorkspaceNotFound(name.to_string()))?;
        let workspace = WorkspaceConfig::load_from_dir(dir)?;
        Ok(Self { global, workspace })
    }

    /// Resolves a workspace by explicit override, `cwd`, or active default.
    pub fn resolve(global_config_path: &Path, explicit: Option<&str>, cwd: &Path) -> Result<Self> {
        let global = GlobalConfig::load(global_config_path)?;
        let workspace = resolve_workspace(explicit, global_config_path, cwd)?;
        Ok(Self { global, workspace })
    }
}
