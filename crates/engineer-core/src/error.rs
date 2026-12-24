use std::path::PathBuf;
use thiserror::Error;

/// Errors returned by `engineer-core` operations.
#[derive(Debug, Error)]
pub enum EngineerError {
    #[error("I/O error at {path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },

    #[error("YAML parse/serialize error: {0}")]
    Yaml(#[from] serde_yaml::Error),

    #[error("Invalid YAML frontmatter in {path}: {reason}")]
    Frontmatter { path: PathBuf, reason: String },

    #[error("Workspace '{0}' not found in registry")]
    WorkspaceNotFound(String),

    #[error("No active workspace found (run `engineer init` or pass `--workspace`)")]
    NoActiveWorkspace,

    #[error("Work item '{0}' not found")]
    WorkItemNotFound(String),

    #[error("Work item '{0}' already exists")]
    WorkItemAlreadyExists(String),

    #[error("Target repo '{0}' not found in workspace")]
    TargetNotFound(String),

    #[error("Session '{0}' not found")]
    SessionNotFound(String),

    #[error("Session '{0}' must be archived and stopped before it can be deleted")]
    SessionNotDeletable(String),

    #[error("Invalid state transition: {0}")]
    InvalidTransition(String),

    #[error("{0}")]
    NotVerified(String),

    #[error("Missing required artifact for stage '{stage}': {artifact}")]
    MissingArtifact { stage: String, artifact: String },

    #[error("Command execution failed ({cmd}): {reason}")]
    CommandFailed { cmd: String, reason: String },
}

pub type Result<T> = std::result::Result<T, EngineerError>;
