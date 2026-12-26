//! HTTP service layer for custom ICM (Interpretable Context Methodology) workflows.
//!
//! This module is intentionally decoupled from the legacy board orchestrator and
//! work-item state machine: it MUST NOT import `crate::orchestrator` or
//! `engineer_core::state::{Stage, Gate, WorkItem, TicketMeta}`.

mod auto_finish;
mod chat_sessions;
mod check_runner;
#[cfg(test)]
mod check_runner_tests;
pub(crate) mod dto;
pub mod git;
pub(crate) mod handlers_batch;
pub(crate) mod handlers_definitions;
pub(crate) mod handlers_runs;
pub(crate) mod handlers_runtime_ext;
pub(crate) mod handlers_tasks;
pub mod runner;
#[cfg(test)]
mod session_list_tests;
mod settle;
mod step_prompt;
mod supervisor;
#[cfg(test)]
mod supervisor_tests;
mod task_recovery;
mod task_turns;
mod trunk_check;

pub(crate) use task_recovery::recover_interrupted_tasks;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::Router;
use engineer_core::config::WorkspaceConfig;
use engineer_icm::error::IcmError;
use engineer_icm::model::{EnforcementLevel, PolicyScope};
use engineer_icm::{IcmStore, Workplace};
use tokio::sync::Mutex;

use crate::http::ApiError;
use crate::icm::check_runner::CheckRunner;
use crate::icm::supervisor::{RunKey, Supervisor};
use crate::AppState;

/// What this process knows about ICM runs: who is changing one, and which agents work on it.
#[derive(Debug, Default)]
pub struct IcmService {
    run_locks: Mutex<HashMap<RunKey, Arc<Mutex<()>>>>,
    supervisor: Supervisor,
    pub(crate) checks: CheckRunner,
}

impl IcmService {
    /// Creates a new [`IcmService`] that knows of no run yet.
    pub fn new() -> Self {
        Self::default()
    }

    /// Returns (or initializes) the async mutex guarding mutations of a run.
    pub(crate) async fn run_lock(&self, key: &RunKey) -> Arc<Mutex<()>> {
        let mut locks = self.run_locks.lock().await;
        Arc::clone(
            locks
                .entry(key.clone())
                .or_insert_with(|| Arc::new(Mutex::new(()))),
        )
    }

    /// Computes the global ICM library directory beside `global_config_path`
    /// (`<config_dir>/icm`) so isolated tests never touch `~/.engineer/icm`.
    pub fn global_icm_root(&self, global_config_path: &Path) -> PathBuf {
        global_config_path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."))
            .join("icm")
    }

    /// Builds an [`IcmStore`] scoped to `global_config_path` and `ws.artifacts_dir`.
    pub fn store_for(&self, global_config_path: &Path, ws: &WorkspaceConfig) -> IcmStore {
        IcmStore::new(self.global_icm_root(global_config_path), &ws.artifacts_dir)
    }

    /// Builds an [`IcmStore`] exposing only the global ICM library (when no workspace is selected/registered).
    pub fn global_store(&self, global_config_path: &Path) -> IcmStore {
        let root = self.global_icm_root(global_config_path);
        IcmStore::new(&root, root.join(".global-only-no-workspace"))
    }
}

/// Maps an [`IcmError`] exhaustively to its HTTP [`ApiError`] status code.
pub fn icm_err_to_api(err: IcmError) -> ApiError {
    let msg = err.to_string();
    match err {
        IcmError::InvalidId(_) | IcmError::InvalidPath(_) | IcmError::ValidationFailed(_) => {
            ApiError::bad_request(msg)
        }
        IcmError::ScopeViolation(_) => ApiError::forbidden(msg),
        IcmError::NotFound(_) => ApiError::not_found(msg),
        IcmError::InvalidTransition(_)
        | IcmError::ContractViolation(_)
        | IcmError::InputBlocked(_)
        | IcmError::StaleAttempt { .. }
        | IcmError::LockBusy(_) => ApiError::conflict(msg),
        IcmError::Io { .. } | IcmError::Yaml(_) | IcmError::Json(_) => ApiError::internal(msg),
    }
}

/// Parses a URL path scope segment (`"global"` or `"workspace"`).
pub(crate) fn parse_scope(raw: &str) -> Result<PolicyScope, ApiError> {
    match raw {
        "global" => Ok(PolicyScope::Global),
        "workspace" => Ok(PolicyScope::Workspace),
        other => Err(ApiError::bad_request(format!(
            "Invalid ICM scope '{other}': expected 'global' or 'workspace'"
        ))),
    }
}

/// Where a workspace keeps its files. ecplane starts the sessions itself, so it can keep them apart.
pub(crate) fn workplace_of(ws: &WorkspaceConfig) -> Workplace {
    let targets = ws.targets.iter();
    Workplace {
        artifacts_dir: ws.artifacts_dir.clone(),
        repo_roots: targets.map(|t| (t.name.clone(), t.path.clone())).collect(),
        session_isolation: EnforcementLevel::Enforced,
    }
}

/// Builds the combined Axum router for all `/api/icm/*` endpoints.
pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .merge(handlers_batch::routes())
        .merge(handlers_definitions::routes())
        .merge(handlers_runs::routes())
        .merge(handlers_runtime_ext::routes())
        .merge(handlers_tasks::routes())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::StatusCode;
    use std::path::PathBuf;

    #[test]
    fn maps_icm_errors_exhaustively_to_http_statuses() {
        assert_eq!(
            icm_err_to_api(IcmError::InvalidId("bad".into())).status(),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            icm_err_to_api(IcmError::InvalidPath("bad".into())).status(),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            icm_err_to_api(IcmError::ValidationFailed("bad".into())).status(),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            icm_err_to_api(IcmError::ScopeViolation("escape".into())).status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            icm_err_to_api(IcmError::NotFound("missing".into())).status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            icm_err_to_api(IcmError::InvalidTransition("nope".into())).status(),
            StatusCode::CONFLICT
        );
        assert_eq!(
            icm_err_to_api(IcmError::ContractViolation("missing".into())).status(),
            StatusCode::CONFLICT
        );
        assert_eq!(
            icm_err_to_api(IcmError::InputBlocked("blocked".into())).status(),
            StatusCode::CONFLICT
        );
        assert_eq!(
            icm_err_to_api(IcmError::StaleAttempt {
                node_id: "n1".into(),
                expected: 1,
                current: 2,
            })
            .status(),
            StatusCode::CONFLICT
        );
        assert_eq!(
            icm_err_to_api(IcmError::LockBusy("busy".into())).status(),
            StatusCode::CONFLICT
        );
        assert_eq!(
            icm_err_to_api(IcmError::io(
                PathBuf::from("/tmp/icm"),
                std::io::Error::other("io fail"),
            ))
            .status(),
            StatusCode::INTERNAL_SERVER_ERROR
        );
    }

    #[test]
    fn global_icm_root_lives_beside_global_config_path() {
        let svc = IcmService::new();
        assert_eq!(
            svc.global_icm_root(Path::new("/tmp/isolated/config.yaml")),
            PathBuf::from("/tmp/isolated/icm")
        );
        assert_eq!(
            svc.global_icm_root(Path::new("config.yaml")),
            PathBuf::from("./icm")
        );
    }

    #[tokio::test]
    async fn a_run_has_one_lock_of_its_own() {
        let svc = IcmService::new();
        let first = svc.run_lock(&RunKey::new("ws", "wi-1", "run-1")).await;
        let same = svc.run_lock(&RunKey::new("ws", "wi-1", "run-1")).await;
        let other = svc.run_lock(&RunKey::new("ws", "wi-1", "run-2")).await;
        assert!(Arc::ptr_eq(&first, &same));
        assert!(!Arc::ptr_eq(&first, &other));
    }
}
