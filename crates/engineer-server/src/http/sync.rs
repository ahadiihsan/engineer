//! Concurrency and blocking-task helpers for `engineer-server`.

use std::sync::{Mutex, MutexGuard};

use super::error::ApiError;

/// Acquires a `std::sync::Mutex`, recovering the inner value if a previous holder
/// panicked rather than propagating a secondary panic across HTTP handlers.
pub(crate) fn lock_unpoisoned<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Runs a blocking closure on Tokio's blocking thread pool and maps join panics
/// into `ApiError::Internal`.
#[allow(dead_code)]
pub(crate) async fn run_blocking<F, T>(f: F) -> Result<T, ApiError>
where
    F: FnOnce() -> Result<T, ApiError> + Send + 'static,
    T: Send + 'static,
{
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|err| ApiError::internal(format!("Blocking task failed: {err}")))?
}
