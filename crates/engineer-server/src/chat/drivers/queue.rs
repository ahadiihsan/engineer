#![allow(dead_code)]

use std::collections::VecDeque;

use crate::chat::{ChatAttachmentRef, PromptMode, QueuedPrompt};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PendingPrompt {
    pub id: String,
    pub text: String,
    pub wire_text: Option<String>,
    pub attachments: Vec<ChatAttachmentRef>,
    pub mode: Option<PromptMode>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum IntakeDecision {
    DispatchImmediately,
    EnqueueStarting,
    EnqueueActiveTurn,
}

pub(crate) fn decide_intake(session_ready: bool, turn_active: bool) -> IntakeDecision {
    if session_ready && !turn_active {
        IntakeDecision::DispatchImmediately
    } else if !session_ready {
        IntakeDecision::EnqueueStarting
    } else {
        IntakeDecision::EnqueueActiveTurn
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum StartupDispatch {
    Seed,
    Queued,
    Idle,
}

pub(crate) fn decide_startup_dispatch(
    seed_prompt_present: bool,
    queue_is_empty: bool,
) -> StartupDispatch {
    if seed_prompt_present {
        StartupDispatch::Seed
    } else if !queue_is_empty {
        StartupDispatch::Queued
    } else {
        StartupDispatch::Idle
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BoundaryDecision {
    NotABoundary,
    FinishAndIdle,
    FinishAndDispatchNext,
}

pub(crate) fn decide_turn_boundary(
    response_id: Option<u64>,
    active_prompt_req_id: Option<u64>,
    queue_is_empty: bool,
) -> BoundaryDecision {
    match (response_id, active_prompt_req_id) {
        (Some(response_id), Some(active_id)) if response_id == active_id => {
            if queue_is_empty {
                BoundaryDecision::FinishAndIdle
            } else {
                BoundaryDecision::FinishAndDispatchNext
            }
        }
        _ => BoundaryDecision::NotABoundary,
    }
}

pub(crate) fn should_cancel_at_step(
    steering_pending: bool,
    turn_active: bool,
    cancel_sent: bool,
) -> bool {
    steering_pending && turn_active && !cancel_sent
}

#[derive(Debug, Default)]
pub(crate) struct PromptQueue {
    items: VecDeque<PendingPrompt>,
}

impl PromptQueue {
    pub(crate) fn push(&mut self, prompt: PendingPrompt) {
        if prompt.mode == Some(PromptMode::Steer) {
            let index = self
                .items
                .iter()
                .position(|item| item.mode != Some(PromptMode::Steer))
                .unwrap_or(self.items.len());
            self.items.insert(index, prompt);
        } else {
            self.items.push_back(prompt);
        }
    }

    pub(crate) fn should_steer_next(&self) -> bool {
        // Older clients omitted the delivery mode and used implicit steering.
        self.items
            .front()
            .is_some_and(|prompt| prompt.mode != Some(PromptMode::Queue))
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
                mode: prompt.mode,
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
            mode: None,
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
                    mode: None,
                },
                QueuedPrompt {
                    id: "prompt-2".to_string(),
                    text: "second".to_string(),
                    attachments: Vec::new(),
                    order: 2,
                    mode: None,
                },
            ]
        );

        let json = serde_json::to_string(&snapshot).unwrap();
        assert!(!json.contains("wire_text"));
        assert!(!json.contains("wire-first"));
    }

    #[test]
    fn intake_decision_dispatches_only_when_ready_and_idle() {
        assert_eq!(
            decide_intake(true, false),
            IntakeDecision::DispatchImmediately
        );
        assert_eq!(decide_intake(true, true), IntakeDecision::EnqueueActiveTurn);
        assert_eq!(decide_intake(false, false), IntakeDecision::EnqueueStarting);
        assert_eq!(decide_intake(false, true), IntakeDecision::EnqueueStarting);
    }

    #[test]
    fn startup_dispatch_prefers_seed_then_one_queued_then_idle() {
        assert_eq!(decide_startup_dispatch(true, true), StartupDispatch::Seed);
        assert_eq!(decide_startup_dispatch(true, false), StartupDispatch::Seed);
        assert_eq!(
            decide_startup_dispatch(false, false),
            StartupDispatch::Queued
        );
        assert_eq!(decide_startup_dispatch(false, true), StartupDispatch::Idle);
    }

    #[test]
    fn step_cancel_requires_queue_active_turn_and_no_prior_cancel() {
        assert!(should_cancel_at_step(true, true, false));
        assert!(!should_cancel_at_step(false, true, false));
        assert!(!should_cancel_at_step(true, false, false));
        assert!(!should_cancel_at_step(true, true, true));
    }

    #[test]
    fn boundary_decision_matches_active_req_id_and_queue_state() {
        assert_eq!(
            decide_turn_boundary(Some(7), Some(7), true),
            BoundaryDecision::FinishAndIdle
        );
        assert_eq!(
            decide_turn_boundary(Some(7), Some(7), false),
            BoundaryDecision::FinishAndDispatchNext
        );
        assert_eq!(
            decide_turn_boundary(Some(6), Some(7), false),
            BoundaryDecision::NotABoundary
        );
        assert_eq!(
            decide_turn_boundary(Some(7), None, false),
            BoundaryDecision::NotABoundary
        );
        assert_eq!(
            decide_turn_boundary(None, Some(7), false),
            BoundaryDecision::NotABoundary
        );
    }
}
