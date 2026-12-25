//! Ends a running check together with this process. A check command has a process group of its
//! own, so nobody else would stop it, and its copy of the code would stay behind.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::OnceLock;
use std::time::Duration;

/// How long to wait for a check to stop and remove its copy of the code.
const STOP_LIMIT: Duration = Duration::from_secs(10);
const POLL_INTERVAL: Duration = Duration::from_millis(50);

static WAS_ASKED_TO_END: AtomicBool = AtomicBool::new(false);
static RUNNING_CHECKS: AtomicUsize = AtomicUsize::new(0);
static CLIENT: OnceLock<u32> = OnceLock::new();

/// Counts a check for as long as it lives.
pub(crate) struct Check(());

impl Check {
    pub(crate) fn begin() -> Self {
        RUNNING_CHECKS.fetch_add(1, Ordering::SeqCst);
        Self(())
    }
}

impl Drop for Check {
    fn drop(&mut self) {
        RUNNING_CHECKS.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Whether this process was asked to end, or whoever started it is gone.
pub(crate) fn is_ending() -> bool {
    let is_client_gone = CLIENT.get().is_some_and(|client| *client != parent_id());
    WAS_ASKED_TO_END.load(Ordering::SeqCst) || is_client_gone
}

/// Lets a running check stop before a signal ends this process.
pub(crate) fn watch() {
    CLIENT.get_or_init(parent_id);
    tokio::spawn(async {
        end_signal().await;
        WAS_ASKED_TO_END.store(true, Ordering::SeqCst);
        let checks_ended = async {
            while RUNNING_CHECKS.load(Ordering::SeqCst) > 0 {
                tokio::time::sleep(POLL_INTERVAL).await;
            }
        };
        let _ = tokio::time::timeout(STOP_LIMIT, checks_ended).await;
        std::process::exit(1);
    });
}

#[cfg(unix)]
fn parent_id() -> u32 {
    std::os::unix::process::parent_id()
}

#[cfg(not(unix))]
fn parent_id() -> u32 {
    0
}

#[cfg(unix)]
async fn end_signal() {
    use tokio::signal::unix::{signal, SignalKind};
    let received = |kind| async move {
        match signal(kind) {
            Ok(mut signal) => {
                signal.recv().await;
            }
            Err(_) => std::future::pending().await,
        }
    };
    tokio::select! {
        () = received(SignalKind::interrupt()) => {},
        () = received(SignalKind::terminate()) => {},
        () = received(SignalKind::hangup()) => {},
    }
}

#[cfg(not(unix))]
async fn end_signal() {
    if tokio::signal::ctrl_c().await.is_err() {
        std::future::pending::<()>().await;
    }
}
