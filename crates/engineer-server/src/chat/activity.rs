//! Provider-independent activity snapshots. Tool calls retain their existing
//! attachment and citation pipeline. Progress uses the same call ID.
use super::{now_timestamp, ChatBlock, ChatEmitter, ChatMessage, ChatRole, ChatServerEvent};
use serde::{Deserialize, Serialize};

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ActivityKind {
    Turn,
    Notice,
    Review,
    Agents,
    Plan,
    Diff,
    Progress,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
pub struct ActivityRow {
    pub id: String,
    pub title: String,
    pub status: String,
    pub detail: String,
    pub started_at: Option<i64>,
    pub completed_at: Option<i64>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Activity {
    pub kind: ActivityKind,
    pub title: String,
    pub status: String,
    pub detail: String,
    pub rows: Vec<ActivityRow>,
    pub revision: u64,
}

impl Activity {
    pub fn new(kind: ActivityKind, title: &str, status: &str, detail: &str) -> Self {
        Self {
            kind,
            title: title.into(),
            status: status.into(),
            detail: bounded(detail),
            rows: vec![],
            revision: 0,
        }
    }
}

pub fn bounded(text: &str) -> String {
    const MAX: usize = 32 * 1024;
    if text.len() <= MAX {
        return text.to_owned();
    }
    let mut start = text.len() - MAX;
    while !text.is_char_boundary(start) {
        start += 1;
    }
    format!("… earlier output omitted\n{}", &text[start..])
}

pub(super) fn replay(records: impl Iterator<Item = ChatMessage>) -> Vec<ChatMessage> {
    let mut messages: Vec<ChatMessage> = vec![];
    let mut positions = std::collections::HashMap::<String, usize>::new();
    for message in records {
        if let [ChatBlock::Activity { activity }] = message.blocks.as_slice() {
            if let Some(&pos) = positions.get(&message.id) {
                if let [ChatBlock::Activity { activity: old }] = messages[pos].blocks.as_slice() {
                    if old.revision < activity.revision {
                        messages[pos] = message;
                    }
                }
                continue;
            }
            positions.insert(message.id.clone(), messages.len());
        } else if matches!(message.blocks.as_slice(), [ChatBlock::ToolCall { .. }]) {
            if let Some(&pos) = positions.get(&message.id) {
                messages[pos] = message;
                continue;
            }
            positions.insert(message.id.clone(), messages.len());
        }
        messages.push(message);
    }
    messages
}

impl ChatEmitter {
    pub(crate) async fn activity(&self, key: &str, mut next: Activity, persist: bool) {
        let mut state = self.running.state.lock().await;
        let id = format!("activity-{key}");
        let previous = state.messages.iter_mut().rev().find(|m| m.id == id);
        if let Some(old) = previous.as_deref() {
            if let [ChatBlock::Activity { activity }] = old.blocks.as_slice() {
                next.revision = activity.revision;
                if *activity == next && !persist {
                    return;
                }
            }
        }
        next.revision += 1;
        let message = ChatMessage {
            id,
            role: ChatRole::Assistant,
            created_at: previous
                .as_deref()
                .map(|m| m.created_at.clone())
                .unwrap_or_else(now_timestamp),
            blocks: vec![ChatBlock::Activity { activity: next }],
        };
        if let Some(old) = previous {
            *old = message.clone();
        } else {
            state.messages.push(message.clone());
        }
        if persist {
            self.persist_message(&message);
        }
        self.running
            .publish(&state, &ChatServerEvent::ActivityUpdated { message });
    }
}
