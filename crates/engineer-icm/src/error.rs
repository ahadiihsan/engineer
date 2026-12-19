use std::path::PathBuf;
use thiserror::Error;

/// Errors returned by `engineer-icm` domain, engine, context, and store operations.
#[derive(Debug, Error)]
pub enum IcmError {
    #[error("Invalid identifier: {0}")]
    InvalidId(String),

    #[error("Invalid path: {0}")]
    InvalidPath(String),

    #[error("Scope violation: {0}")]
    ScopeViolation(String),

    #[error("Not found: {0}")]
    NotFound(String),

    #[error("Validation failed: {0}")]
    ValidationFailed(String),

    #[error("Invalid transition: {0}")]
    InvalidTransition(String),

    #[error("Contract violation: {0}")]
    ContractViolation(String),

    #[error("Input blocked: {0}")]
    InputBlocked(String),

    #[error("Stale attempt for node '{node_id}': expected {expected}, current {current}")]
    StaleAttempt {
        node_id: String,
        expected: u32,
        current: u32,
    },

    #[error("Run lock busy: {0}")]
    LockBusy(String),

    #[error("I/O error at {path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },

    #[error("YAML parse/serialize error: {0}")]
    Yaml(#[from] serde_yaml::Error),

    #[error("JSON parse/serialize error: {0}")]
    Json(#[from] serde_json::Error),
}

impl IcmError {
    pub fn io(path: impl Into<PathBuf>, source: std::io::Error) -> Self {
        Self::Io {
            path: path.into(),
            source,
        }
    }
}

pub type Result<T> = std::result::Result<T, IcmError>;
