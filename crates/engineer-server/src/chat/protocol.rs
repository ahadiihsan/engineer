//! Structured chat wire protocol DTOs, events, and launch configuration.

use std::path::PathBuf;
use std::sync::Arc;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct EffortOption {
    pub value: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub label: String,
    #[serde(default, skip_serializing_if = "is_zero_i32")]
    pub order: i32,
}

fn is_zero_i32(v: &i32) -> bool {
    *v == 0
}

pub(crate) fn effort_rank(value: &str) -> i32 {
    match value.trim().to_ascii_lowercase().as_str() {
        "none" | "off" => 0,
        "minimal" => 1,
        "low" => 2,
        "medium" => 3,
        "high" => 4,
        "xhigh" | "extra-high" | "extra_high" => 5,
        "max" => 6,
        _ => 100,
    }
}

// Known tiers sort by rank, unknown tiers keep advertised order after them.
pub(crate) fn normalize_efforts(mut efforts: Vec<EffortOption>) -> Vec<EffortOption> {
    efforts.retain(|e| !e.value.trim().is_empty());
    efforts.sort_by_key(|e| effort_rank(&e.value));
    for (i, e) in efforts.iter_mut().enumerate() {
        e.order = i as i32 + 1;
    }
    efforts
}

/// Approval policy for Chat Mode tool calls.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ModelOption {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub efforts: Vec<EffortOption>,
}

impl ModelOption {
    pub fn new(id: String, name: String) -> Self {
        Self {
            id,
            name,
            efforts: Vec::new(),
        }
    }

    pub fn with_efforts(id: String, name: String, efforts: Vec<EffortOption>) -> Self {
        Self {
            id,
            name,
            efforts: normalize_efforts(efforts),
        }
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ChatApprovalLevel {
    #[default]
    Ask,
    AutoEdits,
    Auto,
}

impl ChatApprovalLevel {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ask => "ask",
            Self::AutoEdits => "auto_edits",
            Self::Auto => "auto",
        }
    }

    pub fn from_str_lossy(raw: &str) -> Self {
        match raw.trim() {
            "auto_edits" => Self::AutoEdits,
            "auto" => Self::Auto,
            _ => Self::Ask,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ChatAttachmentRef {
    pub id: String,
    pub filename: String,
    pub mime_type: String,
    pub is_image: bool,
    pub url: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct QueuedPrompt {
    pub id: String,
    pub text: String,
    pub attachments: Vec<ChatAttachmentRef>,
    pub order: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ChatBlock {
    Text {
        text: String,
    },
    Reasoning {
        text: String,
    },
    ToolCall {
        call_id: String,
        name: String,
        input: serde_json::Value,
    },
    ToolResult {
        call_id: String,
        name: String,
        output: String,
        is_error: bool,
        #[serde(default)]
        images: Vec<ChatAttachmentRef>,
    },
    Image {
        attachment: ChatAttachmentRef,
    },
    FileChanges {
        files_changed: u32,
        total_additions: u32,
        total_deletions: u32,
        files: Vec<crate::git_worktree::TurnFileChange>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub id: String,
    pub role: String,
    pub blocks: Vec<ChatBlock>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApprovalQuestionOption {
    pub label: String,
    #[serde(default)]
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApprovalQuestion {
    pub id: String,
    pub header: String,
    pub question: String,
    #[serde(default)]
    pub multi_select: bool,
    #[serde(default)]
    pub options: Vec<ApprovalQuestionOption>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PendingApproval {
    pub request_id: String,
    pub kind: String,
    pub tool_name: String,
    pub summary: String,
    pub input: serde_json::Value,
    #[serde(default)]
    pub questions: Vec<ApprovalQuestion>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ChatServerEvent {
    Snapshot {
        session_id: String,
        runner: String,
        branch: Option<String>,
        status: String,
        approval_level: ChatApprovalLevel,
        current_model: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        current_thinking_level: Option<String>,
        available_models: Vec<ModelOption>,
        messages: Vec<ChatMessage>,
        pending_approvals: Vec<PendingApproval>,
        #[serde(default)]
        queued_prompts: Vec<QueuedPrompt>,
        active_turn: bool,
        live_thinking: String,
        live_text: String,
    },
    #[allow(dead_code)]
    QueueUpdated {
        session_id: String,
        queued_prompts: Vec<QueuedPrompt>,
    },
    RunnerSwitched {
        from_runner: String,
        runner: String,
        message: ChatMessage,
    },
    ModelsUpdated {
        current_model: Option<String>,
        available_models: Vec<ModelOption>,
    },
    TitleUpdated {
        session_id: String,
        title: String,
    },
    UserMessage {
        message: ChatMessage,
    },
    AssistantDelta {
        kind: String,
        delta: String,
    },
    AssistantMessage {
        message: ChatMessage,
    },
    ToolCall {
        call_id: String,
        name: String,
        input: serde_json::Value,
    },
    ToolResult {
        call_id: String,
        name: String,
        output: String,
        is_error: bool,
        images: Vec<ChatAttachmentRef>,
    },
    ApprovalRequest {
        approval: PendingApproval,
    },
    ApprovalResolved {
        request_id: String,
        decision: String,
    },
    TurnState {
        active_turn: bool,
        status: String,
    },
    Error {
        message: String,
    },
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum ChatClientMsg {
    SendMessage {
        text: String,
        #[serde(default)]
        attachments: Vec<String>,
    },
    AnswerApproval {
        request_id: String,
        decision: String,
        #[serde(default)]
        answers: Option<serde_json::Value>,
    },
    SetApprovalLevel {
        level: ChatApprovalLevel,
    },
    SetModel {
        model: String,
    },
    SwitchRunner {
        runner: String,
        #[serde(default)]
        model: Option<String>,
    },
    SetThinkingLevel {
        #[serde(default)]
        level: Option<String>,
    },
    RemoveQueuedPrompt {
        id: String,
    },
    Interrupt,
}

#[derive(Debug, Clone)]
pub enum DriverCommand {
    SendPrompt {
        #[allow(dead_code)]
        id: String,
        text: String,
        wire_text: Option<String>,
        attachments: Vec<ChatAttachmentRef>,
    },
    RemoveQueuedPrompt {
        #[allow(dead_code)]
        id: String,
    },
    AnswerApproval {
        request_id: String,
        decision: String,
        answers: Option<serde_json::Value>,
    },
    SetModel {
        model: String,
    },
    SetThinkingLevel {
        level: Option<String>,
    },
    Interrupt,
    Shutdown,
}

#[derive(Clone)]
pub struct ChatLaunchConfig {
    pub workspace: String,
    pub cwd: PathBuf,
    pub runner: String,
    pub session_id: String,
    pub item_id: String,
    pub stage: Option<String>,
    pub item_dir: PathBuf,
    pub artifacts_dir: PathBuf,
    pub extra_source_dirs: Vec<PathBuf>,
    /// (target name, root) pairs used to expand `@file:`/`@dir:` mentions
    /// to absolute paths in the prompt sent to the runner.
    pub mention_targets: Vec<(String, PathBuf)>,
    /// Open issue lookups used to expand `@gh-issue:` mentions.
    pub mention_issue_cache: Arc<crate::github::IssueCache>,
    pub seed_prompt: Option<String>,
    /// Sent once with the user's first message, wrapped in `<system_instruction>`.
    pub system_instruction: Option<String>,
    pub resume: bool,
    pub model: Option<String>,
    pub thinking_level: Option<String>,
    pub sql_mcp_enabled: bool,
    pub sql_mcp_internal: bool,
    /// Upstream agent session/thread ID persisted from a previous run, used
    /// to resolve the agent's real title. Captured live by drivers on new runs.
    pub agent_session_id: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn queued(id: &str, text: &str, order: usize) -> QueuedPrompt {
        QueuedPrompt {
            id: id.to_string(),
            text: text.to_string(),
            attachments: vec![ChatAttachmentRef {
                id: "att-1".to_string(),
                filename: "shot.png".to_string(),
                mime_type: "image/png".to_string(),
                is_image: true,
                url: "/api/attachments/shot.png".to_string(),
                path: "/tmp/shot.png".to_string(),
            }],
            order,
        }
    }

    #[test]
    fn queue_updated_event_serializes_snake_case_tag_and_ordered_prompts() {
        let event = ChatServerEvent::QueueUpdated {
            session_id: "sess-1".to_string(),
            queued_prompts: vec![
                queued("prompt-2", "second", 1),
                queued("prompt-3", "third", 2),
            ],
        };
        let value: serde_json::Value = serde_json::to_value(&event).unwrap();
        assert_eq!(value["type"], "queue_updated");
        assert_eq!(value["session_id"], "sess-1");
        let prompts = value["queued_prompts"].as_array().unwrap();
        assert_eq!(prompts.len(), 2);
        assert_eq!(prompts[0]["id"], "prompt-2");
        assert_eq!(prompts[0]["text"], "second");
        assert_eq!(prompts[0]["order"], 1);
        assert_eq!(prompts[0]["attachments"][0]["id"], "att-1");
        assert_eq!(prompts[1]["id"], "prompt-3");
        assert_eq!(prompts[1]["order"], 2);
    }

    #[test]
    fn snapshot_event_serializes_queued_prompts() {
        let event = ChatServerEvent::Snapshot {
            session_id: "sess-1".to_string(),
            runner: "commandcode".to_string(),
            branch: None,
            status: "running".to_string(),
            approval_level: ChatApprovalLevel::Ask,
            current_model: None,
            current_thinking_level: None,
            available_models: Vec::new(),
            messages: Vec::new(),
            pending_approvals: Vec::new(),
            queued_prompts: vec![queued("prompt-1", "queued text", 1)],
            active_turn: true,
            live_thinking: String::new(),
            live_text: String::new(),
        };
        let value: serde_json::Value = serde_json::to_value(&event).unwrap();
        assert_eq!(value["type"], "snapshot");
        let prompts = value["queued_prompts"].as_array().unwrap();
        assert_eq!(prompts.len(), 1);
        assert_eq!(prompts[0]["id"], "prompt-1");
        assert_eq!(prompts[0]["text"], "queued text");
        assert_eq!(prompts[0]["order"], 1);
        // Empty queued_prompts still serializes as an array.
        let empty = ChatServerEvent::Snapshot {
            session_id: "sess-1".to_string(),
            runner: "commandcode".to_string(),
            branch: None,
            status: "idle".to_string(),
            approval_level: ChatApprovalLevel::Ask,
            current_model: None,
            current_thinking_level: None,
            available_models: Vec::new(),
            messages: Vec::new(),
            pending_approvals: Vec::new(),
            queued_prompts: Vec::new(),
            active_turn: false,
            live_thinking: String::new(),
            live_text: String::new(),
        };
        let value = serde_json::to_value(&empty).unwrap();
        assert_eq!(value["queued_prompts"], serde_json::json!([]));
    }

    #[test]
    fn remove_queued_prompt_client_msg_deserializes() {
        let parsed: ChatClientMsg =
            serde_json::from_str(r#"{"type":"remove_queued_prompt","id":"prompt-2"}"#).unwrap();
        match parsed {
            ChatClientMsg::RemoveQueuedPrompt { id } => assert_eq!(id, "prompt-2"),
            _ => panic!("expected RemoveQueuedPrompt"),
        }
    }
}
