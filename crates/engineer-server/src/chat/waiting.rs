//! Which agents stand still until a person answers them.

use std::sync::atomic::Ordering;
use std::sync::Arc;

use tokio::sync::broadcast;

use super::{ChatHub, RunningChat};

const MISSED_SIGNALS_KEPT: usize = 32;

/// Says in which workspace an agent began or stopped waiting. No file changes then, so watching files
/// does not tell.
pub(super) struct WaitSignal(broadcast::Sender<String>);

impl Default for WaitSignal {
    fn default() -> Self {
        Self(broadcast::channel(MISSED_SIGNALS_KEPT).0)
    }
}

impl RunningChat {
    /// Whether the agent stands still until a person allows something or answers a question.
    pub(crate) async fn waits_for_person(&self) -> bool {
        self.alive.load(Ordering::SeqCst) && !self.state.lock().await.pending_approvals.is_empty()
    }

    pub(super) fn announce_wait(&self) {
        // Nobody may be looking.
        let _ = self.hub.waits.0.send(self.base_cfg.workspace.clone());
    }
}

impl ChatHub {
    pub(crate) fn subscribe_waits(&self) -> broadcast::Receiver<String> {
        self.waits.0.subscribe()
    }

    /// The sessions of a work item whose agent waits for a person.
    pub(crate) async fn waiting_sessions(&self, workspace: &str, item_id: &str) -> Vec<String> {
        let prefix = Self::key(workspace, item_id, "");
        let chats: Vec<Arc<RunningChat>> = crate::http::lock_unpoisoned(&self.sessions)
            .iter()
            .filter(|(key, _)| key.starts_with(&prefix))
            .map(|(_, chat)| Arc::clone(chat))
            .collect();
        let mut waiting = Vec::new();
        for chat in chats {
            if chat.waits_for_person().await {
                waiting.push(chat.session_id.clone());
            }
        }
        waiting
    }
}
