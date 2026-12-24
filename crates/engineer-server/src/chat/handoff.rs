use std::collections::HashMap;
use std::path::Path;

use super::{ChatBlock, ChatMessage};

/// Default character budget for inline conversation history sent during agent handoff.
pub const DEFAULT_HANDOFF_MAX_CHARS: usize = 24_000;

/// Built handoff payload for the first message sent to a newly switched agent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HandoffBundle {
    pub preamble: String,
    pub full_transcript: String,
    pub truncated: bool,
}

/// Human-readable display label for a Chat Mode runner ID.
pub fn runner_display_name(runner: &str) -> &'static str {
    match runner {
        "claude" => "Claude",
        "codex" => "Codex",
        "agy" => "Antigravity",
        "opencode" => "OpenCode",
        "commandcode" => "Command Code",
        _ => "Agent",
    }
}

/// Parses a human-readable runner label back to its canonical runner ID.
fn runner_id_from_label(label: &str) -> Option<String> {
    let lower = label.trim().to_ascii_lowercase();
    match lower.as_str() {
        "claude" => Some("claude".to_string()),
        "codex" => Some("codex".to_string()),
        "antigravity" | "agy" => Some("agy".to_string()),
        "opencode" => Some("opencode".to_string()),
        "command code" | "commandcode" => Some("commandcode".to_string()),
        _ => None,
    }
}

/// Builds the persisted divider text shown when switching agents in-place.
pub fn switch_divider_text(from_runner: &str, to_runner: &str) -> String {
    format!(
        "Switched from {} to {}",
        runner_display_name(from_runner),
        runner_display_name(to_runner)
    )
}

/// If the trailing message in persisted history is a switch divider (meaning the user
/// switched agents and hasn't sent a message to the new runner yet), returns the previous
/// runner ID so cold resume triggers a fresh handoff instead of `--continue`.
pub fn should_handoff_on_cold_resume(messages: &[ChatMessage]) -> Option<String> {
    let last = messages.iter().rev().find(|m| {
        m.blocks.iter().any(|b| match b {
            ChatBlock::Text { text, .. } => !text.trim().is_empty(),
            _ => true,
        })
    })?;
    if last.role != "system" {
        return None;
    }
    let text = last.blocks.iter().find_map(|b| match b {
        ChatBlock::Text { text, .. } => Some(text.trim()),
        _ => None,
    })?;
    let rest = text.strip_prefix("Switched from ")?;
    let (from_label, _to_label) = rest.split_once(" to ")?;
    runner_id_from_label(from_label).or_else(|| Some(from_label.trim().to_string()))
}

fn summarize_tool_input(input: &serde_json::Value) -> String {
    let Some(obj) = input.as_object() else {
        return String::new();
    };
    let candidate = [
        "command",
        "CommandLine",
        "file_path",
        "path",
        "Path",
        "TargetFile",
        "DirectoryPath",
        "pattern",
        "query",
        "Query",
        "url",
        "title",
    ]
    .iter()
    .find_map(|k| obj.get(*k).and_then(|v| v.as_str()))
    .unwrap_or("");
    let trimmed = candidate.trim().replace('\n', " ");
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.chars().count() > 80 {
        let truncated: String = trimmed.chars().take(77).collect();
        format!("{truncated}...")
    } else {
        trimmed
    }
}

fn render_message(msg: &ChatMessage) -> Option<String> {
    match msg.role.as_str() {
        "system" => {
            let text = msg
                .blocks
                .iter()
                .filter_map(|b| match b {
                    ChatBlock::Text { text, .. } => {
                        let t = text.trim();
                        (!t.is_empty()).then_some(t)
                    }
                    _ => None,
                })
                .collect::<Vec<_>>()
                .join("\n");
            (!text.is_empty()).then(|| format!("--- {text} ---"))
        }
        "user" => {
            let mut parts = Vec::new();
            for block in &msg.blocks {
                match block {
                    ChatBlock::Text { text, .. } => {
                        let t = text.trim();
                        if !t.is_empty() {
                            parts.push(t.to_string());
                        }
                    }
                    ChatBlock::Image { attachment } => {
                        parts.push(format!("[Attachment: {}]", attachment.filename));
                    }
                    _ => {}
                }
            }
            (!parts.is_empty()).then(|| format!("### User\n{}", parts.join("\n")))
        }
        "assistant" => {
            let mut results_by_id: HashMap<&str, bool> = HashMap::new();
            for block in &msg.blocks {
                if let ChatBlock::ToolResult {
                    call_id, is_error, ..
                } = block
                {
                    results_by_id.insert(call_id.as_str(), *is_error);
                }
            }
            let mut parts = Vec::new();
            for block in &msg.blocks {
                match block {
                    ChatBlock::Text { text, .. } | ChatBlock::Questions { text, .. } => {
                        let t = text.trim();
                        if !t.is_empty() {
                            parts.push(t.to_string());
                        }
                    }
                    ChatBlock::Reasoning { .. } => {
                        // Skip internal reasoning blocks to save handoff tokens.
                    }
                    ChatBlock::ToolCall {
                        call_id,
                        name,
                        input,
                    } => {
                        let arg = summarize_tool_input(input);
                        let status = match results_by_id.get(call_id.as_str()) {
                            Some(true) => "failed",
                            Some(false) => "ok",
                            None => "pending",
                        };
                        if arg.is_empty() {
                            parts.push(format!("- [Tool: {name} -> {status}]"));
                        } else {
                            parts.push(format!("- [Tool: {name} `{arg}` -> {status}]"));
                        }
                    }
                    ChatBlock::ToolResult { .. }
                    | ChatBlock::Image { .. }
                    | ChatBlock::Activity { .. }
                    | ChatBlock::PromptDelivery { .. }
                    | ChatBlock::FileChanges { .. } => {}
                }
            }
            (!parts.is_empty()).then(|| format!("### Assistant\n{}", parts.join("\n")))
        }
        _ => None,
    }
}

/// Renders the entire conversation into a compact Markdown transcript.
#[cfg(test)]
pub fn format_handoff_transcript(messages: &[ChatMessage]) -> String {
    messages
        .iter()
        .filter_map(render_message)
        .collect::<Vec<_>>()
        .join("\n\n")
}

/// Builds a bounded handoff preamble for the incoming agent.
/// Keeps the newest messages intact when over `max_chars`, and references `overflow_path`
/// when older history was trimmed.
pub fn build_handoff_preamble(
    messages: &[ChatMessage],
    from_runner: Option<&str>,
    to_runner: &str,
    max_chars: usize,
    overflow_path: Option<&Path>,
) -> HandoffBundle {
    let rendered: Vec<String> = messages.iter().filter_map(render_message).collect();
    let full_transcript = rendered.join("\n\n");
    let from_label = from_runner
        .map(runner_display_name)
        .unwrap_or("another agent");
    let to_label = runner_display_name(to_runner);

    let header = if from_runner == Some(to_runner) {
        format!(
            "## Session Handoff\n\
            You ({to_label}) are continuing an earlier conversation from a saved transcript. \
            Continue seamlessly from the context below and respond directly to the user's message at the end."
        )
    } else {
        format!(
            "## Session Handoff\n\
            You ({to_label}) are taking over an existing conversation previously handled by {from_label}. \
            Continue seamlessly from the context below and respond directly to the user's message at the end."
        )
    };

    if rendered.is_empty() {
        return HandoffBundle {
            preamble: header,
            full_transcript,
            truncated: false,
        };
    }

    let (body, truncated) = if full_transcript.len() <= max_chars {
        (full_transcript.clone(), false)
    } else {
        let mut selected_rev = Vec::new();
        let mut total = 0usize;
        for chunk in rendered.iter().rev() {
            let extra = if selected_rev.is_empty() {
                chunk.len()
            } else {
                chunk.len() + 2
            };
            if !selected_rev.is_empty() && total + extra > max_chars {
                break;
            }
            if selected_rev.is_empty() && chunk.len() > max_chars {
                let tail: String = chunk
                    .chars()
                    .rev()
                    .take(max_chars)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect();
                selected_rev.push(format!("...[earlier content truncated]\n{tail}"));
                break;
            }
            total += extra;
            selected_rev.push(chunk.clone());
        }
        selected_rev.reverse();
        (selected_rev.join("\n\n"), true)
    };

    let truncation_note = if truncated {
        match overflow_path {
            Some(path) => format!(
                "\n\n*Earlier turns were trimmed to fit the inline context budget. \
                The full transcript is saved at `{}` if you need to inspect it.*",
                path.display()
            ),
            None => {
                "\n\n*Earlier turns were trimmed to fit the inline context budget.*".to_string()
            }
        }
    } else {
        String::new()
    };

    let preamble = format!("{header}{truncation_note}\n\n### Prior Conversation\n{body}");

    HandoffBundle {
        preamble,
        full_transcript,
        truncated,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::ChatAttachmentRef;
    use serde_json::json;

    fn text_msg(id: &str, role: &str, text: &str) -> ChatMessage {
        ChatMessage {
            id: id.to_string(),
            role: role.to_string(),
            blocks: vec![ChatBlock::Text {
                text: text.to_string(),
                citations: Vec::new(),
            }],
            created_at: "2026-12-14 12:00:00".to_string(),
        }
    }

    #[test]
    fn formats_empty_history_cleanly() {
        let bundle = build_handoff_preamble(&[], Some("claude"), "codex", 1000, None);
        assert!(!bundle.truncated);
        assert!(bundle.full_transcript.is_empty());
        assert!(bundle.preamble.contains("Codex"));
        assert!(bundle.preamble.contains("Claude"));
    }

    #[test]
    fn same_runner_handoff_reads_as_continuing_a_saved_transcript() {
        let bundle = build_handoff_preamble(&[], Some("claude"), "claude", 1000, None);
        assert!(bundle
            .preamble
            .contains("continuing an earlier conversation"));
        assert!(!bundle.preamble.contains("taking over"));
    }

    #[test]
    fn skips_reasoning_and_summarizes_tools_compactly() {
        let messages = vec![
            ChatMessage {
                id: "u1".to_string(),
                role: "user".to_string(),
                blocks: vec![
                    ChatBlock::Text {
                        text: "Check lib.rs".to_string(),
                        citations: Vec::new(),
                    },
                    ChatBlock::Image {
                        attachment: ChatAttachmentRef {
                            id: "img1".to_string(),
                            filename: "shot.png".to_string(),
                            mime_type: "image/png".to_string(),
                            is_image: true,
                            url: "/img".to_string(),
                            path: "/tmp/shot.png".to_string(),
                        },
                    },
                ],
                created_at: "t1".to_string(),
            },
            ChatMessage {
                id: "a1".to_string(),
                role: "assistant".to_string(),
                blocks: vec![
                    ChatBlock::Reasoning {
                        text: "SECRET INTERNAL CHAIN OF THOUGHT".to_string(),
                    },
                    ChatBlock::ToolCall {
                        call_id: "c1".to_string(),
                        name: "read_file".to_string(),
                        input: json!({ "path": "src/lib.rs" }),
                    },
                    ChatBlock::ToolResult {
                        call_id: "c1".to_string(),
                        name: "read_file".to_string(),
                        output: "HUGE FILE CONTENT".repeat(200),
                        is_error: false,
                        images: Vec::new(),
                    },
                    ChatBlock::ToolCall {
                        call_id: "c2".to_string(),
                        name: "run_command".to_string(),
                        input: json!({ "command": "cargo test" }),
                    },
                    ChatBlock::ToolResult {
                        call_id: "c2".to_string(),
                        name: "run_command".to_string(),
                        output: "assertion failed".to_string(),
                        is_error: true,
                        images: Vec::new(),
                    },
                    ChatBlock::Text {
                        text: "Found a failing test.".to_string(),
                        citations: Vec::new(),
                    },
                ],
                created_at: "t2".to_string(),
            },
            text_msg("s1", "system", &switch_divider_text("claude", "codex")),
        ];

        let tx = format_handoff_transcript(&messages);
        assert!(tx.contains("Check lib.rs"));
        assert!(tx.contains("[Attachment: shot.png]"));
        assert!(!tx.contains("SECRET INTERNAL CHAIN OF THOUGHT"));
        assert!(!tx.contains("HUGE FILE CONTENT"));
        assert!(tx.contains("[Tool: read_file `src/lib.rs` -> ok]"));
        assert!(tx.contains("[Tool: run_command `cargo test` -> failed]"));
        assert!(tx.contains("Found a failing test."));
        assert!(tx.contains("--- Switched from Claude to Codex ---"));
    }

    #[test]
    fn truncates_oldest_messages_and_includes_overflow_path() {
        let messages = vec![
            text_msg("1", "user", &"a".repeat(200)),
            text_msg("2", "assistant", &"b".repeat(200)),
            text_msg("3", "user", "FINAL IMPORTANT QUESTION"),
        ];
        let overflow = Path::new("/tmp/sessions/sess-001.handoff.md");
        let bundle =
            build_handoff_preamble(&messages, Some("claude"), "opencode", 260, Some(overflow));
        assert!(bundle.truncated);
        assert!(bundle.preamble.contains("FINAL IMPORTANT QUESTION"));
        assert!(bundle
            .preamble
            .contains("/tmp/sessions/sess-001.handoff.md"));
        assert!(!bundle.preamble.contains(&"a".repeat(200)));
        assert!(bundle.full_transcript.contains(&"a".repeat(200)));
    }

    #[test]
    fn detects_cold_resume_handoff_only_on_trailing_switch_divider() {
        let switched = vec![
            text_msg("u1", "user", "hello"),
            text_msg("s1", "system", &switch_divider_text("claude", "codex")),
        ];
        assert_eq!(
            should_handoff_on_cold_resume(&switched),
            Some("claude".to_string())
        );

        let continued = vec![
            text_msg("u1", "user", "hello"),
            text_msg("s1", "system", &switch_divider_text("claude", "codex")),
            text_msg("u2", "user", "keep going"),
        ];
        assert_eq!(should_handoff_on_cold_resume(&continued), None);

        assert_eq!(should_handoff_on_cold_resume(&[]), None);
    }
}
