//! HTTP service layer for custom ICM (Interpretable Context Methodology) workflows.
//!
//! This module is intentionally decoupled from the legacy board orchestrator and
//! work-item state machine: it MUST NOT import `crate::orchestrator` or
//! `engineer_core::state::{Stage, Gate, WorkItem, TicketMeta}`.

mod chat_sessions;
pub(crate) mod dto;
pub mod git;
pub(crate) mod handlers_batch;
pub(crate) mod handlers_definitions;
pub(crate) mod handlers_runs;
pub(crate) mod handlers_runtime_ext;
pub(crate) mod handlers_tasks;
pub mod runner;
mod task_recovery;
mod task_turns;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::Router;
use chrono::Utc;
use engineer_core::config::WorkspaceConfig;
use engineer_icm::error::IcmError;
use engineer_icm::model::{EnforcementLevel, PolicyScope, TaskExecStatus};
use engineer_icm::{IcmStore, Workplace};
use tokio::sync::{watch, Mutex};

use crate::http::ApiError;
use crate::AppState;

/// Per-process coordination service for ICM runs, locks, cancellation handles,
/// store resolution, and startup crash recovery.
#[derive(Debug, Default)]
pub struct IcmService {
    run_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    runner_cancels: Mutex<HashMap<String, watch::Sender<bool>>>,
}

impl IcmService {
    /// Creates a new [`IcmService`] instance with empty lock and cancellation maps.
    pub fn new() -> Self {
        Self::default()
    }

    /// Returns (or initializes) the async mutex guarding mutations for `run_key`.
    pub async fn run_lock(&self, run_key: &str) -> Arc<Mutex<()>> {
        let mut locks = self.run_locks.lock().await;
        Arc::clone(
            locks
                .entry(run_key.to_owned())
                .or_insert_with(|| Arc::new(Mutex::new(()))),
        )
    }

    /// Registers a cancellation channel for an active standalone runner keyed by `run_key`.
    ///
    /// If a previous sender existed for `run_key`, it is signalled before being replaced.
    pub async fn register_runner_cancel(
        &self,
        run_key: impl Into<String>,
    ) -> watch::Receiver<bool> {
        let key = run_key.into();
        let (tx, rx) = watch::channel(false);
        let mut cancels = self.runner_cancels.lock().await;
        if let Some(prev) = cancels.insert(key, tx) {
            let _ = prev.send(true);
        }
        rx
    }

    /// Signals cancellation to the active runner for `run_key`, if any, and removes its handle.
    pub async fn cancel_runner(&self, run_key: &str) -> bool {
        let mut cancels = self.runner_cancels.lock().await;
        if let Some(tx) = cancels.remove(run_key) {
            let _ = tx.send(true);
            true
        } else {
            false
        }
    }

    /// Removes a runner cancellation handle only when it still matches `rx`,
    /// preventing an exiting loop from deleting a newer replacement loop's handle.
    pub async fn clear_runner_cancel(&self, run_key: &str, rx: &watch::Receiver<bool>) {
        let mut cancels = self.runner_cancels.lock().await;
        if cancels
            .get(run_key)
            .is_some_and(|tx| rx.same_channel(&tx.subscribe()))
        {
            cancels.remove(run_key);
        }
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

    /// Scans every run's `execution_state.yaml` across `workspaces` and transitions
    /// any `TaskExecStatus::Running` record to `TaskExecStatus::Interrupted`, marking
    /// `active = false` and persisting atomically.
    pub fn recover_interrupted_tasks(
        &self,
        global_config_path: &Path,
        workspaces: &[WorkspaceConfig],
    ) {
        for ws in workspaces {
            let store = self.store_for(global_config_path, ws);
            let Ok(work_items) = store.list_work_items() else {
                continue;
            };
            for item in work_items {
                let Ok(runs) = store.list_runs(&item.id) else {
                    continue;
                };
                for run in runs {
                    let Ok(mut exec_state) = store.load_execution_state(&item.id, &run.id) else {
                        continue;
                    };
                    let mut changed = false;
                    let now = Utc::now();
                    for record in exec_state.tasks.values_mut() {
                        if record.status == TaskExecStatus::Running {
                            record.status = TaskExecStatus::Interrupted;
                            record.last_error =
                                Some("ecplane stopped while the agent was working.".to_owned());
                            record.updated_at = Some(now);
                            changed = true;
                        }
                    }
                    if exec_state.active {
                        exec_state.active = false;
                        changed = true;
                    }
                    if changed {
                        let _ = store.save_execution_state(&item.id, &run.id, &exec_state);
                    }
                }
            }
        }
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
    async fn run_lock_reuses_mutex_per_key_and_runner_cancel_signals() {
        let svc = IcmService::new();
        let l1 = svc.run_lock("ws:wi-1:run-1").await;
        let l2 = svc.run_lock("ws:wi-1:run-1").await;
        let l3 = svc.run_lock("ws:wi-1:run-2").await;
        assert!(Arc::ptr_eq(&l1, &l2));
        assert!(!Arc::ptr_eq(&l1, &l3));

        let rx1 = svc.register_runner_cancel("ws:wi-1:run-1").await;
        assert!(!*rx1.borrow());
        // Re-registering signals the superseded handle.
        let rx2 = svc.register_runner_cancel("ws:wi-1:run-1").await;
        assert!(*rx1.borrow());
        assert!(!*rx2.borrow());
        assert!(svc.cancel_runner("ws:wi-1:run-1").await);
        assert!(*rx2.borrow());
        assert!(!svc.cancel_runner("ws:wi-1:run-1").await);

        let rx3 = svc.register_runner_cancel("ws:wi-1:run-2").await;
        let rx4 = svc.register_runner_cancel("ws:wi-1:run-2").await;
        // Clearing with superseded rx3 must NOT remove replacement rx4.
        svc.clear_runner_cancel("ws:wi-1:run-2", &rx3).await;
        assert!(!*rx4.borrow());
        // Replacement handle must still be registered and cancellable.
        assert!(svc.cancel_runner("ws:wi-1:run-2").await);
        assert!(*rx4.borrow());
        assert!(!svc.cancel_runner("ws:wi-1:run-2").await);

        let rx5 = svc.register_runner_cancel("ws:wi-1:run-3").await;
        svc.clear_runner_cancel("ws:wi-1:run-3", &rx5).await;
        assert!(!svc.cancel_runner("ws:wi-1:run-3").await);
    }
}
