#![allow(dead_code)]

use std::collections::VecDeque;

use crate::chat::{ChatAttachmentRef, QueuedPrompt};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PendingPrompt {
    pub id: String,
    pub text: String,
    pub wire_text: Option<String>,
    pub attachments: Vec<ChatAttachmentRef>,
}

#[derive(Debug, Default)]
pub(crate) struct PromptQueue {
    items: VecDeque<PendingPrompt>,
}

impl PromptQueue {
    pub(crate) fn push(&mut self, prompt: PendingPrompt) {
        self.items.push_back(prompt);
    }

    pub(crate) fn pop_front(&mut self) -> Option<PendingPrompt> {
        self.items.pop_front()
    }

    pub(crate) fn remove(&mut self, id: &str) -> Option<PendingPrompt> {
        let idx = self.items.iter().position(|p| p.id == id)?;
        self.items.remove(idx)
    }

    pub(crate) fn clear(&mut self) {
        self.items.clear();
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    pub(crate) fn len(&self) -> usize {
        self.items.len()
    }

    pub(crate) fn snapshot(&self) -> Vec<QueuedPrompt> {
        self.items
            .iter()
            .enumerate()
            .map(|(idx, prompt)| QueuedPrompt {
                id: prompt.id.clone(),
                text: prompt.text.clone(),
                attachments: prompt.attachments.clone(),
                order: idx + 1,
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn attachment(id: &str) -> ChatAttachmentRef {
        ChatAttachmentRef {
            id: id.to_string(),
            filename: format!("{id}.txt"),
            mime_type: "text/plain".to_string(),
            is_image: false,
            url: format!("/attachments/{id}"),
            path: format!("/tmp/{id}.txt"),
        }
    }

    fn prompt(id: &str, text: &str) -> PendingPrompt {
        PendingPrompt {
            id: id.to_string(),
            text: text.to_string(),
            wire_text: Some(format!("wire-{text}")),
            attachments: vec![attachment(id)],
        }
    }

    #[test]
    fn push_and_pop_front_preserve_fifo_order() {
        let mut queue = PromptQueue::default();
        queue.push(prompt("prompt-1", "first"));
        queue.push(prompt("prompt-2", "second"));
        queue.push(prompt("prompt-3", "third"));
        assert_eq!(queue.len(), 3);
        assert!(!queue.is_empty());

        assert_eq!(queue.pop_front().unwrap().id, "prompt-1");
        assert_eq!(queue.pop_front().unwrap().id, "prompt-2");
        assert_eq!(queue.len(), 1);
        assert_eq!(queue.pop_front().unwrap().id, "prompt-3");
        assert!(queue.pop_front().is_none());
        assert!(queue.is_empty());
    }

    #[test]
    fn pop_front_returns_exactly_one_item() {
        let mut queue = PromptQueue::default();
        queue.push(prompt("prompt-1", "first"));
        queue.push(prompt("prompt-2", "second"));

        let popped = queue.pop_front().expect("expected an item");
        assert_eq!(popped.id, "prompt-1");
        assert_eq!(popped.text, "first");
        assert_eq!(popped.wire_text.as_deref(), Some("wire-first"));
        assert_eq!(queue.len(), 1);
        assert_eq!(queue.snapshot()[0].id, "prompt-2");
    }

    #[test]
    fn remove_matches_by_id_and_missing_id_is_noop() {
        let mut queue = PromptQueue::default();
        queue.push(prompt("prompt-1", "first"));
        queue.push(prompt("prompt-2", "second"));
        queue.push(prompt("prompt-3", "third"));

        let removed = queue.remove("prompt-2").expect("expected removal");
        assert_eq!(removed.id, "prompt-2");
        assert_eq!(removed.text, "second");
        let ids: Vec<String> = queue.snapshot().into_iter().map(|p| p.id).collect();
        assert_eq!(ids, vec!["prompt-1", "prompt-3"]);

        assert!(queue.remove("prompt-missing").is_none());
        assert_eq!(queue.len(), 2);
        let ids: Vec<String> = queue.snapshot().into_iter().map(|p| p.id).collect();
        assert_eq!(ids, vec!["prompt-1", "prompt-3"]);
    }

    #[test]
    fn clear_empties_the_queue() {
        let mut queue = PromptQueue::default();
        queue.push(prompt("prompt-1", "first"));
        queue.push(prompt("prompt-2", "second"));
        queue.clear();
        assert!(queue.is_empty());
        assert_eq!(queue.len(), 0);
        assert!(queue.snapshot().is_empty());
        assert!(queue.pop_front().is_none());
    }

    #[test]
    fn snapshot_assigns_one_based_order_and_omits_wire_text() {
        let mut queue = PromptQueue::default();
        let mut first = prompt("prompt-1", "first");
        first.attachments = vec![attachment("a1")];
        queue.push(first);
        let mut second = prompt("prompt-2", "second");
        second.attachments = Vec::new();
        queue.push(second);

        let snapshot = queue.snapshot();
        assert_eq!(
            snapshot,
            vec![
                QueuedPrompt {
                    id: "prompt-1".to_string(),
                    text: "first".to_string(),
                    attachments: vec![attachment("a1")],
                    order: 1,
                },
                QueuedPrompt {
                    id: "prompt-2".to_string(),
                    text: "second".to_string(),
                    attachments: Vec::new(),
                    order: 2,
                },
            ]
        );

        let json = serde_json::to_string(&snapshot).unwrap();
        assert!(!json.contains("wire_text"));
        assert!(!json.contains("wire-first"));
    }
}
