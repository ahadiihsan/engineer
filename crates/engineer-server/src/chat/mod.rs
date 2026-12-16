mod acp;
pub mod agent_title;
mod claude;
mod codex;
pub mod handoff;

use std::collections::HashMap;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};

use axum::extract::ws::{Message, WebSocket};
use engineer_core::sessions::{
    detect_attachment_mime, get_session_record, mark_session_closed, resolve_attachment_path,
    safe_session_chat_path, session_chat_path, session_handoff_path, update_session_agent_id,
    update_session_approval_level, update_session_model, update_session_runner,
    update_session_thinking_level, update_session_title_agent,
};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tokio::sync::{broadcast, mpsc, Mutex};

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
        active_turn: bool,
        live_thinking: String,
        live_text: String,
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
enum ChatClientMsg {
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
    Interrupt,
}

#[derive(Debug, Clone)]
pub enum DriverCommand {
    SendPrompt {
        text: String,
        wire_text: Option<String>,
        attachments: Vec<ChatAttachmentRef>,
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

struct ActiveDriver {
    generation: u64,
    cmd_tx: mpsc::UnboundedSender<DriverCommand>,
}

struct ChatRuntimeState {
    runner: String,
    pending_handoff: bool,
    handoff_from: Option<String>,
    messages: Vec<ChatMessage>,
    pending_approvals: Vec<PendingApproval>,
    approval_level: ChatApprovalLevel,
    current_model: Option<String>,
    current_thinking_level: Option<String>,
    available_models: Vec<ModelOption>,
    active_turn: bool,
    live_thinking: String,
    live_text: String,
    status: String,
    agent_session_id: Option<String>,
    title_sync_started: bool,
    turn_diff_baseline: Option<Vec<crate::git_worktree::TurnFileSnapshot>>,
}

pub struct RunningChat {
    pub session_id: String,
    pub item_dir: PathBuf,
    base_cfg: ChatLaunchConfig,
    hub: Arc<ChatHub>,
    key: String,
    driver: StdMutex<Option<ActiveDriver>>,
    pending_system_instruction: StdMutex<Option<String>>,
    session_instruction: Option<String>,
    generation: AtomicU64,
    tx: broadcast::Sender<String>,
    turn_tx: broadcast::Sender<(bool, String)>,
    state: Mutex<ChatRuntimeState>,
    alive: AtomicBool,
    disk_writes: StdMutex<()>,
    chat_path: PathBuf,
}

impl RunningChat {
    pub async fn active_turn(&self) -> bool {
        let state = self.state.lock().await;
        self.alive.load(Ordering::SeqCst) && state.active_turn
    }

    fn write_if_alive(&self, write: impl FnOnce()) {
        let _guard = crate::http::lock_unpoisoned(&self.disk_writes);
        if self.alive.load(Ordering::SeqCst) {
            write();
        }
    }

    pub fn subscribe_turns(&self) -> broadcast::Receiver<(bool, String)> {
        self.turn_tx.subscribe()
    }

    fn send_driver_cmd(&self, cmd: DriverCommand) -> bool {
        let tx = self
            .driver
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|d| d.cmd_tx.clone()));
        tx.map(|t| t.send(cmd).is_ok()).unwrap_or(false)
    }

    fn take_system_instruction(&self) -> Option<String> {
        self.pending_system_instruction
            .lock()
            .ok()
            .and_then(|mut pending| pending.take())
    }

    fn restore_system_instruction(&self, instruction: Option<String>) {
        let Some(instruction) = instruction else {
            return;
        };
        if let Ok(mut pending) = self.pending_system_instruction.lock() {
            if pending.is_none() {
                *pending = Some(instruction);
            }
        }
    }

    fn spawn_driver(
        self: &Arc<Self>,
        cfg: ChatLaunchConfig,
        generation: u64,
    ) -> mpsc::UnboundedSender<DriverCommand> {
        let (cmd_tx, cmd_rx) = mpsc::unbounded_channel::<DriverCommand>();
        if let Ok(mut guard) = self.driver.lock() {
            *guard = Some(ActiveDriver {
                generation,
                cmd_tx: cmd_tx.clone(),
            });
        }
        let emitter = ChatEmitter {
            running: Arc::clone(self),
        };
        let running_clone = Arc::clone(self);
        let hub_clone = Arc::clone(&self.hub);
        let key = self.key.clone();
        let item_dir = cfg.item_dir.clone();
        let session_id = cfg.session_id.clone();

        tokio::spawn(async move {
            let runner = cfg.runner.clone();
            let res = match runner.as_str() {
                "claude" => claude::run_claude_driver(cfg, emitter.clone(), cmd_rx).await,
                "codex" => codex::run_codex_driver(cfg, emitter.clone(), cmd_rx).await,
                "agy" | "opencode" | "commandcode" => {
                    acp::run_acp_driver(cfg, emitter.clone(), cmd_rx).await
                }
                other => Err(format!("Runner `{other}` does not support Chat Mode")),
            };
            // If a newer driver generation was started (via switch_runner), exit silently
            // without marking the session closed or removing it from ChatHub.
            if running_clone.generation.load(Ordering::SeqCst) != generation {
                return;
            }
            if let Ok(mut guard) = running_clone.driver.lock() {
                if guard.as_ref().is_some_and(|d| d.generation == generation) {
                    *guard = None;
                }
            }
            match res {
                Err(err) => {
                    emitter.push_error(err.clone()).await;
                    emitter
                        .set_turn_active(false, &format!("error:{err}"))
                        .await;
                }
                Ok(()) => {
                    emitter.set_turn_active(false, "closed").await;
                }
            }
            hub_clone.finish(&key, &running_clone, &item_dir, &session_id);
        });

        cmd_tx
    }

    fn spawn_model_probe(self: &Arc<Self>, runner: String, generation: u64) {
        let running = Arc::clone(self);
        tokio::spawn(async move {
            let Ok(models) = probe_runner_models(&runner).await else {
                return;
            };
            if running.generation.load(Ordering::SeqCst) != generation {
                return;
            }
            let emitter = ChatEmitter { running };
            emitter.set_models(None, models).await;
        });
    }

    /// Switches the active runner in-place without closing the session or WebSocket.
    /// Shuts down the current driver, persists the new runner + system divider, probes
    /// the new runner's models, and defers spawning until the next user message.
    pub async fn switch_runner(
        self: &Arc<Self>,
        new_runner: String,
        model: Option<String>,
    ) -> Result<(), String> {
        if !supports_chat_mode(&new_runner) {
            let msg = format!("Runner `{new_runner}` does not support Chat Mode");
            let emitter = ChatEmitter {
                running: Arc::clone(self),
            };
            emitter.push_error(msg.clone()).await;
            return Err(msg);
        }

        let (from_runner, divider_msg, new_gen, current_model) = {
            let mut st = self.state.lock().await;
            if st.runner == new_runner {
                return Ok(());
            }
            let new_gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
            let prev_driver = self.driver.lock().ok().and_then(|mut g| g.take());
            if let Some(driver) = prev_driver {
                let _ = driver.cmd_tx.send(DriverCommand::Shutdown);
            }

            let from_runner = std::mem::replace(&mut st.runner, new_runner.clone());
            if !st.pending_handoff {
                st.handoff_from = Some(from_runner.clone());
            }
            st.pending_handoff = true;
            st.current_model = model;
            st.available_models.clear();
            st.pending_approvals.clear();
            st.active_turn = false;
            st.live_thinking.clear();
            st.live_text.clear();

            let divider_msg = ChatMessage {
                id: format!("switch-{}", chrono::Local::now().timestamp_millis()),
                role: "system".to_string(),
                blocks: vec![ChatBlock::Text {
                    text: handoff::switch_divider_text(&from_runner, &new_runner),
                }],
                created_at: now_timestamp(),
            };
            st.messages.push(divider_msg.clone());
            (from_runner, divider_msg, new_gen, st.current_model.clone())
        };

        let _ = update_session_runner(&self.item_dir, &self.session_id, &new_runner);
        let _ = update_session_model(&self.item_dir, &self.session_id, current_model.as_deref());
        let emitter = ChatEmitter {
            running: Arc::clone(self),
        };
        emitter.persist_message(&divider_msg);
        emitter.broadcast(&ChatServerEvent::RunnerSwitched {
            from_runner,
            runner: new_runner.clone(),
            message: divider_msg,
        });
        emitter.broadcast(&ChatServerEvent::ModelsUpdated {
            current_model,
            available_models: Vec::new(),
        });

        self.spawn_model_probe(new_runner, new_gen);
        Ok(())
    }

    pub async fn send_user_prompt(
        self: &Arc<Self>,
        text: String,
        attachments: Vec<ChatAttachmentRef>,
    ) -> bool {
        let existing_tx = self
            .driver
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|d| d.cmd_tx.clone()));
        if let Some(tx) = existing_tx {
            let instruction = self.take_system_instruction();
            let wire_text = expand_wire_text(
                &text,
                &self.base_cfg.mention_targets,
                &self.base_cfg.mention_issue_cache,
                None,
            )
            .await;
            let wire_text = prepend_system_instruction(wire_text, &text, instruction.clone());
            let sent = tx
                .send(DriverCommand::SendPrompt {
                    text,
                    wire_text,
                    attachments,
                })
                .is_ok();
            if !sent {
                self.restore_system_instruction(instruction);
            }
            return sent;
        }

        // Lazy spawn after an in-place runner switch (or cold resume onto a switched session).
        let (runner, model, thinking_level, pending_handoff, handoff_from, messages_snapshot) = {
            let mut st = self.state.lock().await;
            let pending = st.pending_handoff;
            let from = st.handoff_from.take();
            st.pending_handoff = false;
            st.active_turn = true;
            st.status = "starting".to_string();
            (
                st.runner.clone(),
                st.current_model.clone(),
                st.current_thinking_level.clone(),
                pending,
                from,
                st.messages.clone(),
            )
        };

        let instruction = self.take_system_instruction();
        let wire_text = if pending_handoff {
            let overflow_path = session_handoff_path(&self.item_dir, &self.session_id);
            let bundle = handoff::build_handoff_preamble(
                &messages_snapshot,
                handoff_from.as_deref(),
                &runner,
                handoff::DEFAULT_HANDOFF_MAX_CHARS,
                Some(&overflow_path),
            );
            if bundle.truncated {
                self.write_if_alive(|| {
                    let _ = std::fs::write(&overflow_path, &bundle.full_transcript);
                });
            }
            let preamble = format!("{}\n\n## User Message\n", bundle.preamble);
            expand_wire_text(
                &text,
                &self.base_cfg.mention_targets,
                &self.base_cfg.mention_issue_cache,
                Some(preamble),
            )
            .await
        } else {
            expand_wire_text(
                &text,
                &self.base_cfg.mention_targets,
                &self.base_cfg.mention_issue_cache,
                None,
            )
            .await
        };
        let instruction = instruction.or_else(|| {
            if pending_handoff {
                self.session_instruction.clone()
            } else {
                None
            }
        });
        let wire_text = prepend_system_instruction(wire_text, &text, instruction.clone());

        let new_gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let mut cfg = self.base_cfg.clone();
        cfg.runner = runner;
        cfg.resume = false;
        cfg.seed_prompt = None;
        cfg.system_instruction = None;
        cfg.model = model;
        cfg.thinking_level = thinking_level;
        let cmd_tx = self.spawn_driver(cfg, new_gen);
        let sent = cmd_tx
            .send(DriverCommand::SendPrompt {
                text,
                wire_text,
                attachments,
            })
            .is_ok();
        if !sent {
            self.restore_system_instruction(instruction);
            if pending_handoff {
                let mut st = self.state.lock().await;
                st.pending_handoff = true;
                st.handoff_from = handoff_from;
                st.active_turn = false;
            }
        }
        sent
    }

    /// Updates the selected model immediately in session state (even when the driver
    /// is deferred after `switch_runner`) and forwards `SetModel` to the active driver.
    pub async fn set_model(&self, model: String) {
        let (cur, avail) = {
            let mut st = self.state.lock().await;
            st.current_model = Some(model.clone());
            (st.current_model.clone(), st.available_models.clone())
        };
        let _ = update_session_model(&self.item_dir, &self.session_id, Some(&model));
        let evt = ChatServerEvent::ModelsUpdated {
            current_model: cur,
            available_models: avail,
        };
        if let Ok(json) = serde_json::to_string(&evt) {
            let _ = self.tx.send(json);
        }
        self.send_driver_cmd(DriverCommand::SetModel { model });
    }

    pub async fn set_thinking_level(&self, level: Option<String>) {
        let cleaned = sanitize_thinking_level(level.as_deref());
        {
            let mut st = self.state.lock().await;
            st.current_thinking_level = cleaned.clone();
        }
        let _ = update_session_thinking_level(&self.item_dir, &self.session_id, cleaned.as_deref());
        self.send_driver_cmd(DriverCommand::SetThinkingLevel { level: cleaned });
    }

    pub async fn send_prompt(&self, text: impl Into<String>) -> bool {
        let text = text.into();
        let wire_text = expand_wire_text(
            &text,
            &self.base_cfg.mention_targets,
            &self.base_cfg.mention_issue_cache,
            None,
        )
        .await;
        self.send_driver_cmd(DriverCommand::SendPrompt {
            text,
            wire_text,
            attachments: Vec::new(),
        })
    }
}

/// Builds the `wire_text` sent to a driver: `@file:`/`@dir:` mentions in
/// `text` expanded to absolute paths and `@gh-issue:` mentions expanded to
/// readable issue references. Returns `None` when nothing changed (and there
/// is no preamble), so drivers fall back to the raw text.
async fn expand_wire_text(
    text: &str,
    targets: &[(String, PathBuf)],
    issue_cache: &crate::github::IssueCache,
    preamble: Option<String>,
) -> Option<String> {
    let expanded = crate::mentions::expand_all_mentions(text, targets, issue_cache).await;
    match (preamble, expanded == text) {
        (Some(prefix), true) => Some(format!("{prefix}{text}")),
        (Some(prefix), false) => Some(format!("{prefix}{expanded}")),
        (None, true) => None,
        (None, false) => Some(expanded),
    }
}

fn wrap_system_instruction(instruction: &str, body: &str) -> String {
    format!(
        "<system_instruction>\n{}\n</system_instruction>\n{}",
        instruction.trim(),
        body
    )
}

fn prepend_system_instruction(
    wire_text: Option<String>,
    raw_text: &str,
    instruction: Option<String>,
) -> Option<String> {
    let instruction = instruction.filter(|value| !value.trim().is_empty())?;
    let body = wire_text.as_deref().unwrap_or(raw_text);
    Some(wrap_system_instruction(&instruction, body))
}

#[derive(Default)]
pub struct ChatHub {
    sessions: StdMutex<HashMap<String, Arc<RunningChat>>>,
}

impl ChatHub {
    pub fn key(workspace: &str, item_id: &str, session_id: &str) -> String {
        format!("{workspace}:{item_id}:{session_id}")
    }

    pub fn get(&self, key: &str) -> Option<Arc<RunningChat>> {
        let guard = self.sessions.lock().ok()?;
        guard
            .get(key)
            .filter(|s| s.alive.load(Ordering::SeqCst))
            .cloned()
    }

    pub fn is_alive(&self, key: &str) -> bool {
        self.get(key).is_some()
    }

    pub fn insert(&self, key: String, chat: Arc<RunningChat>) {
        if let Ok(mut guard) = self.sessions.lock() {
            guard.insert(key, chat);
        }
    }

    fn finish(&self, key: &str, chat: &Arc<RunningChat>, item_dir: &Path, session_id: &str) {
        let mut sessions = crate::http::lock_unpoisoned(&self.sessions);
        if sessions
            .get(key)
            .is_some_and(|current| Arc::ptr_eq(current, chat))
        {
            let _disk_guard = crate::http::lock_unpoisoned(&chat.disk_writes);
            chat.alive.store(false, Ordering::SeqCst);
            let _ = mark_session_closed(item_dir, session_id);
            sessions.remove(key);
        }
    }

    pub fn kill(&self, key: &str, item_dir: &Path, session_id: &str) -> bool {
        let entry = if let Ok(mut guard) = self.sessions.lock() {
            guard.remove(key)
        } else {
            None
        };
        let _ = mark_session_closed(item_dir, session_id);
        if let Some(running) = entry {
            {
                let _guard = crate::http::lock_unpoisoned(&running.disk_writes);
                running.alive.store(false, Ordering::SeqCst);
            }
            let _ = running.turn_tx.send((false, "killed".to_string()));
            running.send_driver_cmd(DriverCommand::Shutdown);
            return true;
        }
        false
    }
}

/// Removes ANSI escape sequences (colors, cursor movement) from CLI output so they
/// render as plain text in chat.
fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\u{1b}' {
            out.push(c);
            continue;
        }
        if chars.next_if_eq(&'[').is_some() {
            // CSI: parameter/intermediate bytes, then one final byte in 0x40..=0x7E.
            for n in chars.by_ref() {
                if ('\u{40}'..='\u{7e}').contains(&n) {
                    break;
                }
            }
        }
    }
    out
}

/// Forwards error lines from a runner's stderr into the chat as system messages.
fn forward_stderr_errors(
    stderr: tokio::process::ChildStderr,
    emitter: ChatEmitter,
    runner: String,
) {
    use tokio::io::{AsyncBufReadExt, BufReader};
    tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let clean = strip_ansi(&line);
            let trimmed = clean.trim();
            if !trimmed.is_empty() && trimmed.to_ascii_lowercase().contains("error") {
                emitter
                    .push_error(format!("[{runner} stderr] {trimmed}"))
                    .await;
            }
        }
    });
}

/// Returns true if the given runner has a structured Chat Mode driver.
pub fn supports_chat_mode(runner: &str) -> bool {
    matches!(
        runner,
        "claude" | "codex" | "agy" | "opencode" | "commandcode"
    )
}

/// Reads persisted chat messages from `<item_dir>/sessions/<sid>.chat.jsonl`.
pub fn load_persisted_chat_messages(item_dir: &Path, session_id: &str) -> Vec<ChatMessage> {
    let Ok(path) = safe_session_chat_path(item_dir, session_id) else {
        return Vec::new();
    };
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return Vec::new();
    };
    raw.lines()
        .filter_map(|line| {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                return None;
            }
            serde_json::from_str::<ChatMessage>(trimmed).ok()
        })
        .collect()
}

#[derive(Clone)]
pub(crate) struct ChatEmitter {
    running: Arc<RunningChat>,
}

impl ChatEmitter {
    fn persist_message(&self, msg: &ChatMessage) {
        self.running.write_if_alive(|| {
            if let Ok(mut file) = OpenOptions::new()
                .create(true)
                .append(true)
                .open(&self.running.chat_path)
            {
                if let Ok(line) = serde_json::to_string(msg) {
                    let _ = writeln!(file, "{line}");
                    let _ = file.flush();
                }
            }
        });
    }

    fn broadcast(&self, event: &ChatServerEvent) {
        if let Ok(json) = serde_json::to_string(event) {
            let _ = self.running.tx.send(json);
        }
    }

    pub async fn push_user_message(&self, msg: ChatMessage) {
        let targets = self.running.base_cfg.mention_targets.clone();
        let baseline = if targets.is_empty() {
            None
        } else {
            tokio::task::spawn_blocking(move || {
                crate::git_worktree::snapshot_targets_diff(&targets)
            })
            .await
            .ok()
        };
        {
            let mut st = self.running.state.lock().await;
            st.messages.push(msg.clone());
            st.active_turn = true;
            st.live_thinking.clear();
            st.live_text.clear();
            st.turn_diff_baseline = baseline;
        }
        self.persist_message(&msg);
        self.broadcast(&ChatServerEvent::UserMessage { message: msg });
        self.broadcast(&ChatServerEvent::TurnState {
            active_turn: true,
            status: "running".to_string(),
        });
    }

    pub async fn push_delta(&self, kind: &str, delta: &str) {
        if delta.is_empty() {
            return;
        }
        {
            let mut st = self.running.state.lock().await;
            st.active_turn = true;
            if kind == "reasoning" {
                st.live_thinking.push_str(delta);
            } else {
                st.live_text.push_str(delta);
            }
        }
        self.broadcast(&ChatServerEvent::AssistantDelta {
            kind: kind.to_string(),
            delta: delta.to_string(),
        });
    }

    pub async fn push_assistant_message(&self, msg: ChatMessage) {
        {
            let mut st = self.running.state.lock().await;
            st.messages.push(msg.clone());
            st.live_thinking.clear();
            st.live_text.clear();
        }
        self.persist_message(&msg);
        self.broadcast(&ChatServerEvent::AssistantMessage { message: msg });
    }

    pub async fn flush_assistant_buffers(
        &self,
        buffered_thinking: &mut String,
        buffered_text: &mut String,
    ) {
        if buffered_thinking.trim().is_empty() && buffered_text.trim().is_empty() {
            buffered_thinking.clear();
            buffered_text.clear();
            return;
        }
        let thinking = std::mem::take(buffered_thinking);
        let text = std::mem::take(buffered_text);
        let mut blocks = Vec::new();
        if !thinking.trim().is_empty() {
            blocks.push(ChatBlock::Reasoning { text: thinking });
        }
        if !text.trim().is_empty() {
            blocks.push(ChatBlock::Text { text });
        }
        self.push_assistant_message(ChatMessage {
            id: format!("asst-{}", chrono::Local::now().timestamp_millis()),
            role: "assistant".to_string(),
            blocks,
            created_at: now_timestamp(),
        })
        .await;
    }

    pub async fn push_tool_call(&self, call_id: String, name: String, input: serde_json::Value) {
        let msg = ChatMessage {
            id: format!("tool-{call_id}"),
            role: "assistant".to_string(),
            blocks: vec![ChatBlock::ToolCall {
                call_id: call_id.clone(),
                name: name.clone(),
                input: input.clone(),
            }],
            created_at: now_timestamp(),
        };
        {
            let mut st = self.running.state.lock().await;
            st.messages.push(msg.clone());
        }
        self.persist_message(&msg);
        self.broadcast(&ChatServerEvent::ToolCall {
            call_id,
            name,
            input,
        });
    }

    pub async fn push_tool_result(
        &self,
        call_id: String,
        name: String,
        output: String,
        is_error: bool,
        images: Vec<ChatAttachmentRef>,
    ) {
        let msg = ChatMessage {
            id: format!("toolres-{call_id}"),
            role: "assistant".to_string(),
            blocks: vec![ChatBlock::ToolResult {
                call_id: call_id.clone(),
                name: name.clone(),
                output: output.clone(),
                is_error,
                images: images.clone(),
            }],
            created_at: now_timestamp(),
        };
        {
            let mut st = self.running.state.lock().await;
            st.messages.push(msg.clone());
        }
        self.persist_message(&msg);
        self.broadcast(&ChatServerEvent::ToolResult {
            call_id,
            name,
            output,
            is_error,
            images,
        });
    }

    pub async fn push_approval_request(&self, approval: PendingApproval) {
        {
            let mut st = self.running.state.lock().await;
            st.pending_approvals.push(approval.clone());
        }
        self.broadcast(&ChatServerEvent::ApprovalRequest { approval });
    }

    pub async fn resolve_approval(&self, request_id: &str, decision: &str) {
        {
            let mut st = self.running.state.lock().await;
            st.pending_approvals.retain(|p| p.request_id != request_id);
        }
        self.broadcast(&ChatServerEvent::ApprovalResolved {
            request_id: request_id.to_string(),
            decision: decision.to_string(),
        });
    }

    pub async fn set_turn_active(&self, active_turn: bool, status: &str) {
        let baseline = if !active_turn {
            let mut st = self.running.state.lock().await;
            st.turn_diff_baseline.take()
        } else {
            None
        };
        if let Some(before) = baseline {
            let targets = self.running.base_cfg.mention_targets.clone();
            if !targets.is_empty() {
                if let Ok(after) = tokio::task::spawn_blocking(move || {
                    crate::git_worktree::snapshot_targets_diff(&targets)
                })
                .await
                {
                    let changed = crate::git_worktree::diff_turn_snapshots(&before, &after);
                    if !changed.is_empty() {
                        let total_additions: u32 = changed.iter().map(|f| f.additions).sum();
                        let total_deletions: u32 = changed.iter().map(|f| f.deletions).sum();
                        let files_changed = changed.len() as u32;
                        let changes_msg = ChatMessage {
                            id: format!("changes-{}", chrono::Local::now().timestamp_millis()),
                            role: "assistant".to_string(),
                            blocks: vec![ChatBlock::FileChanges {
                                files_changed,
                                total_additions,
                                total_deletions,
                                files: changed,
                            }],
                            created_at: now_timestamp(),
                        };
                        self.push_assistant_message(changes_msg).await;
                    }
                }
            }
        }
        {
            let mut st = self.running.state.lock().await;
            st.active_turn = active_turn;
            st.status = status.to_string();
            if !active_turn {
                st.live_thinking.clear();
                st.live_text.clear();
            }
        }
        self.broadcast(&ChatServerEvent::TurnState {
            active_turn,
            status: status.to_string(),
        });
        let _ = self.running.turn_tx.send((active_turn, status.to_string()));
        if !active_turn {
            // A finished turn is when agents typically finalize their title.
            self.spawn_title_sync();
        }
    }

    pub async fn push_error(&self, message: impl Into<String>) {
        let message = message.into();
        let msg = ChatMessage {
            id: format!("err-{}", chrono::Local::now().timestamp_millis()),
            role: "system".to_string(),
            blocks: vec![ChatBlock::Text {
                text: message.clone(),
            }],
            created_at: now_timestamp(),
        };
        {
            let mut st = self.running.state.lock().await;
            st.messages.push(msg.clone());
        }
        self.persist_message(&msg);
        self.broadcast(&ChatServerEvent::Error { message });
    }

    pub async fn approval_level(&self) -> ChatApprovalLevel {
        self.running.state.lock().await.approval_level
    }

    pub async fn set_models(
        &self,
        current_model: Option<String>,
        available_models: Vec<ModelOption>,
    ) {
        let (cur, avail) = {
            let mut st = self.running.state.lock().await;
            if let Some(m) = current_model {
                st.current_model = Some(m);
            }
            if !available_models.is_empty() {
                st.available_models = available_models;
            }
            (st.current_model.clone(), st.available_models.clone())
        };
        self.broadcast(&ChatServerEvent::ModelsUpdated {
            current_model: cur,
            available_models: avail,
        });
    }

    /// Persists the upstream agent session/thread ID once a driver reports it,
    /// then kicks off background resolution of the agent's real title.
    pub async fn set_agent_session_id(&self, agent_id: impl Into<String>) {
        let agent_id = agent_id.into();
        let agent_id = agent_id.trim();
        if agent_id.is_empty() {
            return;
        }
        let should_start = {
            let mut st = self.running.state.lock().await;
            st.agent_session_id = Some(agent_id.to_string());
            if st.title_sync_started {
                false
            } else {
                st.title_sync_started = true;
                true
            }
        };
        let _ = update_session_agent_id(&self.running.item_dir, &self.running.session_id, agent_id);
        if should_start {
            self.spawn_title_sync();
        }
    }

    /// Starts (once) the background poll that resolves the agent's real title
    /// from its local store and pushes it to the session record + clients.
    /// Safe to call repeatedly; subsequent calls are no-ops while a poll runs.
    pub fn spawn_title_sync(&self) {
        let running = Arc::clone(&self.running);
        tokio::spawn(async move {
            // Agents generate titles asynchronously (often after the first
            // turn); poll for a bounded window, then stop.
            for _ in 0..12 {
                let (runner, agent_id, cwd) = {
                    let st = running.state.lock().await;
                    (
                        st.runner.clone(),
                        st.agent_session_id.clone(),
                        running.base_cfg.cwd.clone(),
                    )
                };
                let Some(agent_id) = agent_id else {
                    return;
                };
                if let Some(title) = agent_title::lookup_agent_title(&runner, &agent_id, &cwd) {
                    let _ =
                        update_session_title_agent(&running.item_dir, &running.session_id, &title);
                    let evt = ChatServerEvent::TitleUpdated {
                        session_id: running.session_id.clone(),
                        title,
                    };
                    if let Ok(json) = serde_json::to_string(&evt) {
                        let _ = running.tx.send(json);
                    }
                    return;
                }
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            }
        });
    }

    pub async fn set_current_model(&self, current_model: Option<String>) {
        let (cur, avail) = {
            let mut st = self.running.state.lock().await;
            st.current_model = current_model;
            (st.current_model.clone(), st.available_models.clone())
        };
        self.broadcast(&ChatServerEvent::ModelsUpdated {
            current_model: cur,
            available_models: avail,
        });
    }

    pub async fn record_usage(&self, usage: crate::usage::StoredSessionUsage) {
        let current_model = self.running.state.lock().await.current_model.clone();
        let mut delta = usage;
        if delta.model.is_none() {
            delta.model = current_model;
        }
        let chat_name = self
            .running
            .chat_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("");
        let session_id = chat_name.trim_end_matches(".chat.jsonl");
        if let Some(item_dir) = self.running.chat_path.parent().and_then(|p| p.parent()) {
            if !session_id.is_empty() {
                self.running.write_if_alive(|| {
                    crate::usage::record_session_usage(item_dir, session_id, delta);
                });
            }
        }
    }
}

pub(crate) fn now_timestamp() -> String {
    chrono::Local::now().format("%H:%M:%S").to_string()
}

pub(crate) fn sanitize_thinking_level(level: Option<&str>) -> Option<String> {
    level
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

pub(crate) fn apply_common_env(cmd: &mut tokio::process::Command, cfg: &ChatLaunchConfig) {
    cmd.current_dir(&cfg.cwd);
    cmd.env("ENGINEER_WORKSPACE", &cfg.workspace);
    cmd.env("ENGINEER_ARTIFACTS_DIR", &cfg.artifacts_dir);
    cmd.env("ENGINEER_ITEM", &cfg.item_id);
    if let Some(stage) = &cfg.stage {
        cmd.env("ENGINEER_STAGE", stage);
    } else {
        cmd.env_remove("ENGINEER_STAGE");
    }
    cmd.env("ENGINEER_SESSION_ID", &cfg.session_id);
    if let Some(level) = &cfg.thinking_level {
        cmd.env("ENGINEER_THINKING_LEVEL", level);
    } else {
        cmd.env_remove("ENGINEER_THINKING_LEVEL");
    }
    cmd.env(
        "ENGINEER_SQL_MCP_ENABLED",
        if cfg.sql_mcp_enabled { "1" } else { "0" },
    );
    cmd.env(
        "ENGINEER_SQL_MCP_INTERNAL",
        if cfg.sql_mcp_internal { "1" } else { "0" },
    );
}

pub(crate) fn should_auto_approve(level: ChatApprovalLevel, tool_name: &str) -> bool {
    match level {
        ChatApprovalLevel::Auto => true,
        ChatApprovalLevel::AutoEdits => {
            let lower = tool_name.trim().to_ascii_lowercase();
            matches!(
                lower.as_str(),
                "read"
                    | "read_file"
                    | "view_file"
                    | "view_file_outline"
                    | "view_code_item"
                    | "edit"
                    | "edit_file"
                    | "multiedit"
                    | "notebookedit"
                    | "replace_file_content"
                    | "multi_replace_file_content"
                    | "write"
                    | "write_file"
                    | "write_to_file"
                    | "grep"
                    | "grep_search"
                    | "glob"
                    | "ls"
                    | "list_dir"
                    | "find_by_name"
            )
        }
        ChatApprovalLevel::Ask => false,
    }
}

/// Launches a structured Chat Mode session in the background without an attached WebSocket.
pub fn launch_headless_chat(
    cfg: ChatLaunchConfig,
    hub: Arc<ChatHub>,
    approval_level: ChatApprovalLevel,
) -> Arc<RunningChat> {
    launch_headless_chat_with_turns(cfg, hub, approval_level).0
}

/// Launches a headless Chat Mode session and returns a `turn_tx` receiver subscribed *before*
/// spawning the driver task so callers never miss an immediate failure or fast completion.
pub fn launch_headless_chat_with_turns(
    mut cfg: ChatLaunchConfig,
    hub: Arc<ChatHub>,
    approval_level: ChatApprovalLevel,
) -> (Arc<RunningChat>, broadcast::Receiver<(bool, String)>) {
    let chat_path = session_chat_path(&cfg.item_dir, &cfg.session_id);
    let (tx, _rx) = broadcast::channel::<String>(256);
    let (turn_tx, _turn_rx) = broadcast::channel::<(bool, String)>(32);
    let key = ChatHub::key(&cfg.workspace, &cfg.item_id, &cfg.session_id);

    let initial_messages = if cfg.resume {
        load_persisted_chat_messages(&cfg.item_dir, &cfg.session_id)
    } else {
        Vec::new()
    };

    let system_instruction = cfg.system_instruction.take();
    let pending_system_instruction = if cfg.resume && !initial_messages.is_empty() {
        None
    } else {
        system_instruction.clone()
    };

    let cold_handoff_from = if cfg.resume {
        handoff::should_handoff_on_cold_resume(&initial_messages)
    } else {
        None
    };
    let start_deferred = cold_handoff_from.is_some();

    let mut base_cfg = cfg.clone();
    base_cfg.seed_prompt = None;
    base_cfg.system_instruction = None;
    base_cfg.resume = false;

    let running = Arc::new(RunningChat {
        session_id: cfg.session_id.clone(),
        item_dir: cfg.item_dir.clone(),
        base_cfg,
        hub: Arc::clone(&hub),
        key: key.clone(),
        driver: StdMutex::new(None),
        pending_system_instruction: StdMutex::new(pending_system_instruction),
        session_instruction: system_instruction,
        generation: AtomicU64::new(1),
        tx,
        turn_tx,
        state: Mutex::new(ChatRuntimeState {
            runner: cfg.runner.clone(),
            pending_handoff: start_deferred,
            handoff_from: cold_handoff_from,
            messages: initial_messages,
            pending_approvals: Vec::new(),
            approval_level,
            current_model: cfg.model.clone(),
            current_thinking_level: sanitize_thinking_level(cfg.thinking_level.as_deref()),
            available_models: Vec::new(),
            active_turn: !start_deferred && cfg.seed_prompt.is_some(),
            live_thinking: String::new(),
            live_text: String::new(),
            status: "running".to_string(),
            agent_session_id: cfg.agent_session_id.clone(),
            title_sync_started: false,
            turn_diff_baseline: None,
        }),
        alive: AtomicBool::new(true),
        disk_writes: StdMutex::new(()),
        chat_path,
    });

    let turn_rx = running.subscribe_turns();
    hub.insert(key, Arc::clone(&running));

    if start_deferred {
        // Session was switched before restart and hasn't sent a message to the new runner yet.
        // Probe models now and defer spawning until the user's next message.
        running.spawn_model_probe(cfg.runner.clone(), 1);
    } else {
        running.spawn_driver(cfg, 1);
    }

    (running, turn_rx)
}

/// Starts a new structured Chat Mode session and connects the WebSocket.
pub async fn handle_chat_socket(socket: WebSocket, cfg: ChatLaunchConfig, hub: Arc<ChatHub>) {
    let workspace = cfg.workspace.clone();
    let item_id = cfg.item_id.clone();
    let running = start_chat(cfg, hub);
    attach_chat_socket(socket, running, workspace, item_id).await;
}

pub(crate) fn start_chat(mut cfg: ChatLaunchConfig, hub: Arc<ChatHub>) -> Arc<RunningChat> {
    let mut approval_level = ChatApprovalLevel::Ask;
    if cfg.resume {
        if let Some(rec) = get_session_record(&cfg.item_dir, &cfg.session_id) {
            if cfg.model.is_none() {
                cfg.model = rec.model;
            }
            if cfg.thinking_level.is_none() {
                cfg.thinking_level = rec.thinking_level;
            }
            if let Some(level) = rec.approval_level.as_deref() {
                approval_level = ChatApprovalLevel::from_str_lossy(level);
            }
        }
    } else if let Some(m) = cfg.model.as_deref() {
        let _ = update_session_model(&cfg.item_dir, &cfg.session_id, Some(m));
    }
    if let Some(level) = sanitize_thinking_level(cfg.thinking_level.as_deref()) {
        cfg.thinking_level = Some(level);
        let _ = update_session_thinking_level(
            &cfg.item_dir,
            &cfg.session_id,
            cfg.thinking_level.as_deref(),
        );
    }
    launch_headless_chat(cfg, hub, approval_level)
}

/// Attaches a WebSocket to an existing `RunningChat` session.
pub async fn attach_chat_socket(
    socket: WebSocket,
    running: Arc<RunningChat>,
    workspace: String,
    item_id: String,
) {
    let (mut ws_tx, mut ws_rx) = socket.split();
    let mut rx = running.tx.subscribe();

    let cwd = running.base_cfg.cwd.clone();
    let branch = tokio::task::spawn_blocking(move || crate::detect_git_branch(&cwd))
        .await
        .ok()
        .flatten();
    let snapshot = {
        let st = running.state.lock().await;
        ChatServerEvent::Snapshot {
            session_id: running.session_id.clone(),
            runner: st.runner.clone(),
            branch,
            status: st.status.clone(),
            approval_level: st.approval_level,
            current_model: st.current_model.clone(),
            current_thinking_level: st.current_thinking_level.clone(),
            available_models: st.available_models.clone(),
            messages: st.messages.clone(),
            pending_approvals: st.pending_approvals.clone(),
            active_turn: st.active_turn,
            live_thinking: st.live_thinking.clone(),
            live_text: st.live_text.clone(),
        }
    };
    if let Ok(json) = serde_json::to_string(&snapshot) {
        if ws_tx.send(Message::Text(json.into())).await.is_err() {
            return;
        }
    }

    let send_task = tokio::spawn(async move {
        loop {
            match rx.recv().await {
                Ok(json) => {
                    if ws_tx.send(Message::Text(json.into())).await.is_err() {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    });

    let running_recv = Arc::clone(&running);
    let recv_task = tokio::spawn(async move {
        while let Some(Ok(msg)) = ws_rx.next().await {
            let Message::Text(txt) = msg else {
                continue;
            };
            let Ok(parsed) = serde_json::from_str::<ChatClientMsg>(&txt) else {
                continue;
            };
            match parsed {
                ChatClientMsg::SendMessage { text, attachments } => {
                    let mut resolved = Vec::new();
                    for filename in attachments {
                        if let Ok(path) = resolve_attachment_path(&running_recv.item_dir, &filename)
                        {
                            let bytes_head = std::fs::read(&path).unwrap_or_default();
                            let (mime, is_image) = detect_attachment_mime(&filename, &bytes_head);
                            let url = format!(
                                "/api/work-items/{}/attachments/{}?workspace={}",
                                urlencoded(&item_id),
                                urlencoded(&filename),
                                urlencoded(&workspace)
                            );
                            resolved.push(ChatAttachmentRef {
                                id: filename.clone(),
                                filename,
                                mime_type: mime.to_string(),
                                is_image,
                                url,
                                path: path.to_string_lossy().into_owned(),
                            });
                        }
                    }
                    running_recv.send_user_prompt(text, resolved).await;
                }
                ChatClientMsg::AnswerApproval {
                    request_id,
                    decision,
                    answers,
                } => {
                    running_recv.send_driver_cmd(DriverCommand::AnswerApproval {
                        request_id,
                        decision,
                        answers,
                    });
                }
                ChatClientMsg::SetApprovalLevel { level } => {
                    {
                        let mut st = running_recv.state.lock().await;
                        st.approval_level = level;
                    }
                    let _ = update_session_approval_level(
                        &running_recv.item_dir,
                        &running_recv.session_id,
                        level.as_str(),
                    );
                }
                ChatClientMsg::SetModel { model } => {
                    running_recv.set_model(model).await;
                }
                ChatClientMsg::SwitchRunner { runner, model } => {
                    let _ = running_recv.switch_runner(runner, model).await;
                }
                ChatClientMsg::SetThinkingLevel { level } => {
                    running_recv.set_thinking_level(level).await;
                }
                ChatClientMsg::Interrupt => {
                    running_recv.send_driver_cmd(DriverCommand::Interrupt);
                }
            }
        }
    });

    let mut send_task = send_task;
    let mut recv_task = recv_task;
    tokio::select! {
        _ = &mut send_task => { recv_task.abort(); },
        _ = &mut recv_task => { send_task.abort(); },
    }
}

fn urlencoded(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

/// Lists configured OpenCode models via `opencode models`.
pub async fn list_opencode_models() -> Vec<ModelOption> {
    let Ok(output) = tokio::process::Command::new("opencode")
        .arg("models")
        .output()
        .await
    else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && line.contains('/'))
        .map(|line| ModelOption::new(line.to_string(), line.to_string()))
        .collect()
}

/// Probes a chat-capable runner (`claude`, `codex`, `agy`, `opencode`, `commandcode`) for its available models.
pub async fn probe_runner_models(runner: &str) -> Result<Vec<ModelOption>, String> {
    if !supports_chat_mode(runner) {
        return Ok(Vec::new());
    }
    if runner == "opencode" {
        let models =
            tokio::time::timeout(std::time::Duration::from_secs(8), list_opencode_models())
                .await
                .unwrap_or_default();
        if !models.is_empty() {
            return Ok(models);
        }
    }
    tokio::time::timeout(
        std::time::Duration::from_secs(8),
        probe_runner_models_inner(runner),
    )
    .await
    .map_err(|_| format!("Timed out probing models for `{runner}`"))?
}

async fn probe_runner_models_inner(runner: &str) -> Result<Vec<ModelOption>, String> {
    use std::process::Stdio;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::process::Command;

    let cwd = std::env::temp_dir();
    let mut cmd = match runner {
        "claude" => {
            let mut c = Command::new("claude");
            c.args([
                "--output-format",
                "stream-json",
                "--input-format",
                "stream-json",
                "--permission-prompt-tool=stdio",
                "--verbose",
            ]);
            c
        }
        "codex" => {
            let mut c = Command::new("codex");
            c.args(["app-server", "--stdio"]);
            c
        }
        "agy" => {
            let mut c = Command::new("agy");
            c.args(["acp", "--stdio"]);
            c
        }
        "opencode" => {
            let mut c = Command::new("opencode");
            c.arg("acp");
            c
        }
        "commandcode" => {
            let mut c = Command::new("command-code");
            c.arg("acp");
            c
        }
        other => return Err(format!("Unsupported runner `{other}`")),
    };
    cmd.current_dir(&cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn `{runner}`: {e}"))?;
    let mut stdin = child.stdin.take().ok_or("Missing stdin")?;
    let stdout = child.stdout.take().ok_or("Missing stdout")?;
    let mut lines = BufReader::new(stdout).lines();

    async fn send_probe_line(
        stdin: &mut tokio::process::ChildStdin,
        val: serde_json::Value,
    ) -> Result<(), String> {
        let s = serde_json::to_string(&val).map_err(|e| e.to_string())?;
        stdin
            .write_all(s.as_bytes())
            .await
            .map_err(|e| e.to_string())?;
        stdin.write_all(b"\n").await.map_err(|e| e.to_string())?;
        stdin.flush().await.map_err(|e| e.to_string())
    }

    match runner {
        "claude" => {
            let _ = stdin
                .write_all(
                    b"{\"type\":\"control_request\",\"request_id\":\"probe-1\",\"request\":{\"subtype\":\"initialize\"}}\n",
                )
                .await;
            let _ = stdin.flush().await;
            while let Ok(Some(line)) = lines.next_line().await {
                let Ok(val) = serde_json::from_str::<serde_json::Value>(line.trim()) else {
                    continue;
                };
                if val.get("type").and_then(|v| v.as_str()) == Some("control_response")
                    && val.pointer("/response/request_id").and_then(|v| v.as_str())
                        == Some("probe-1")
                {
                    let payload = val.pointer("/response/response").unwrap_or(&val);
                    let models = payload
                        .get("models")
                        .and_then(|v| v.as_array())
                        .map(|arr| claude::parse_claude_models(arr))
                        .unwrap_or_default();
                    let _ = child.kill().await;
                    return Ok(models);
                }
            }
        }
        "codex" => {
            let init = serde_json::json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": { "clientInfo": { "name": "engineer", "version": "0.1.0" } }
            });
            let _ = send_probe_line(&mut stdin, init).await;
            while let Ok(Some(line)) = lines.next_line().await {
                let Ok(val) = serde_json::from_str::<serde_json::Value>(line.trim()) else {
                    continue;
                };
                if val.get("id").and_then(|v| v.as_u64()) == Some(1) {
                    let inited = serde_json::json!({ "jsonrpc": "2.0", "method": "initialized", "params": {} });
                    let _ = stdin.write_all(format!("{inited}\n").as_bytes()).await;
                    let list = serde_json::json!({ "jsonrpc": "2.0", "id": 2, "method": "model/list", "params": { "limit": 50 } });
                    let _ = stdin.write_all(format!("{list}\n").as_bytes()).await;
                    let _ = stdin.flush().await;
                } else if val.get("id").and_then(|v| v.as_u64()) == Some(2) {
                    let models = val
                        .pointer("/result/data")
                        .or_else(|| val.pointer("/result/models"))
                        .and_then(|v| v.as_array())
                        .map(|arr| codex::parse_codex_models(arr).0)
                        .unwrap_or_default();
                    let _ = child.kill().await;
                    return Ok(models);
                }
            }
        }
        "agy" | "opencode" | "commandcode" => {
            let init = serde_json::json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": 1,
                    "clientCapabilities": {},
                    "clientInfo": { "name": "engineer", "version": "0.1.0" }
                }
            });
            let _ = send_probe_line(&mut stdin, init).await;
            while let Ok(Some(line)) = lines.next_line().await {
                let Ok(val) = serde_json::from_str::<serde_json::Value>(line.trim()) else {
                    continue;
                };
                if val.get("id").and_then(|v| v.as_u64()) == Some(1) {
                    let new_sess = serde_json::json!({
                        "jsonrpc": "2.0",
                        "id": 2,
                        "method": "session/new",
                        "params": { "cwd": cwd, "mcpServers": [] }
                    });
                    let _ = stdin.write_all(format!("{new_sess}\n").as_bytes()).await;
                    let _ = stdin.flush().await;
                } else if val.get("id").and_then(|v| v.as_u64()) == Some(2) {
                    let models = val
                        .get("result")
                        .and_then(acp::extract_acp_models)
                        .map(|(_, models)| models)
                        .unwrap_or_default();
                    let _ = child.kill().await;
                    return Ok(models);
                }
            }
        }
        _ => {}
    }

    let _ = child.kill().await;
    Ok(Vec::new())
}

#[cfg(test)]
mod tests {
    use super::*;
    use engineer_core::sessions::{create_session_with_mode, list_sessions, SessionMode};
    use tempfile::TempDir;

    fn test_running_chat(item_dir: &Path, session_id: &str, runner: &str) -> Arc<RunningChat> {
        let hub = Arc::new(ChatHub::default());
        let key = ChatHub::key("ws", "item", session_id);
        let cfg = ChatLaunchConfig {
            workspace: "ws".to_string(),
            cwd: item_dir.to_path_buf(),
            runner: runner.to_string(),
            session_id: session_id.to_string(),
            item_id: "item".to_string(),
            stage: None,
            item_dir: item_dir.to_path_buf(),
            artifacts_dir: item_dir.to_path_buf(),
            extra_source_dirs: Vec::new(),
            mention_targets: Vec::new(),
            mention_issue_cache: Arc::new(crate::github::IssueCache::default()),
            seed_prompt: None,
            system_instruction: None,
            resume: false,
            model: None,
            thinking_level: None,
            sql_mcp_enabled: false,
            sql_mcp_internal: false,
            agent_session_id: None,
        };
        let (tx, _rx) = broadcast::channel::<String>(32);
        let (turn_tx, _turn_rx) = broadcast::channel::<(bool, String)>(8);
        let running = Arc::new(RunningChat {
            session_id: session_id.to_string(),
            item_dir: item_dir.to_path_buf(),
            base_cfg: cfg,
            hub: Arc::clone(&hub),
            key: key.clone(),
            driver: StdMutex::new(None),
            pending_system_instruction: StdMutex::new(None),
            session_instruction: None,
            generation: AtomicU64::new(1),
            tx,
            turn_tx,
            state: Mutex::new(ChatRuntimeState {
                runner: runner.to_string(),
                pending_handoff: false,
                handoff_from: None,
                messages: Vec::new(),
                pending_approvals: Vec::new(),
                approval_level: ChatApprovalLevel::Ask,
                current_model: Some("old-model".to_string()),
                current_thinking_level: None,
                available_models: vec![ModelOption::new(
                    "old-model".to_string(),
                    "Old".to_string(),
                )],
                active_turn: true,
                live_thinking: "thinking".to_string(),
                live_text: "draft".to_string(),
                status: "running".to_string(),
                agent_session_id: None,
                title_sync_started: false,
                turn_diff_baseline: None,
            }),
            alive: AtomicBool::new(true),
            disk_writes: StdMutex::new(()),
            chat_path: session_chat_path(item_dir, session_id),
        });
        hub.insert(key, Arc::clone(&running));
        running
    }

    #[tokio::test]
    async fn switch_runner_persists_divider_and_preserves_original_handoff_from_on_double_switch() {
        let tmp = TempDir::new().unwrap();
        let rec =
            create_session_with_mode(tmp.path(), None, None, "claude", SessionMode::Chat).unwrap();
        let running = test_running_chat(tmp.path(), &rec.id, "claude");

        running
            .switch_runner("codex".to_string(), None)
            .await
            .unwrap();
        running
            .switch_runner("opencode".to_string(), None)
            .await
            .unwrap();

        let st = running.state.lock().await;
        assert_eq!(st.runner, "opencode");
        assert!(st.pending_handoff);
        assert_eq!(st.handoff_from.as_deref(), Some("claude"));
        assert!(!st.active_turn);
        assert!(st.live_thinking.is_empty());
        assert!(st.live_text.is_empty());
        assert!(st.available_models.is_empty());
        assert_eq!(st.messages.len(), 2);
        assert_eq!(st.messages[0].role, "system");
        assert_eq!(st.messages[1].role, "system");
        drop(st);

        let sessions = list_sessions(tmp.path()).unwrap();
        assert_eq!(sessions[0].runner, "opencode");
        assert!(running.hub.is_alive(&running.key));
    }

    #[tokio::test]
    async fn set_model_persists_when_driver_is_deferred() {
        let tmp = TempDir::new().unwrap();
        let rec =
            create_session_with_mode(tmp.path(), None, None, "claude", SessionMode::Chat).unwrap();
        let running = test_running_chat(tmp.path(), &rec.id, "claude");
        running
            .switch_runner("codex".to_string(), None)
            .await
            .unwrap();
        running.set_model("o3".to_string()).await;

        let st = running.state.lock().await;
        assert_eq!(st.current_model.as_deref(), Some("o3"));
        drop(st);
        let rec = get_session_record(tmp.path(), &rec.id).unwrap();
        assert_eq!(rec.model.as_deref(), Some("o3"));
    }

    #[tokio::test]
    async fn switch_runner_rejects_unsupported_runner() {
        let tmp = TempDir::new().unwrap();
        let rec =
            create_session_with_mode(tmp.path(), None, None, "claude", SessionMode::Chat).unwrap();
        let running = test_running_chat(tmp.path(), &rec.id, "claude");
        let res = running
            .switch_runner("unknown-agent".to_string(), None)
            .await;
        assert!(res.is_err());
        let st = running.state.lock().await;
        assert_eq!(st.runner, "claude");
        assert!(!st.pending_handoff);
    }

    #[test]
    fn wrap_system_instruction_formats_tags_and_trims() {
        assert_eq!(
            wrap_system_instruction("  rule one\nrule two  ", "hello"),
            "<system_instruction>\nrule one\nrule two\n</system_instruction>\nhello"
        );
    }

    #[tokio::test]
    async fn prepend_system_instruction_wraps_expanded_wire_text() {
        let issue_cache = crate::github::IssueCache::default();
        let wire =
            expand_wire_text("hello", &[], &issue_cache, Some("PREAMBLE\n\n".to_string())).await;
        let wrapped = prepend_system_instruction(wire, "hello", Some("RULES".to_string()));
        assert_eq!(
            wrapped.as_deref(),
            Some("<system_instruction>\nRULES\n</system_instruction>\nPREAMBLE\n\nhello")
        );
        assert_eq!(
            prepend_system_instruction(None, "hello", Some("   ".to_string())),
            None
        );
    }

    #[tokio::test]
    async fn send_user_prompt_prepends_system_instruction_only_on_first_message() {
        let tmp = TempDir::new().unwrap();
        let rec =
            create_session_with_mode(tmp.path(), None, None, "claude", SessionMode::Chat).unwrap();
        let running = test_running_chat(tmp.path(), &rec.id, "claude");
        *running.pending_system_instruction.lock().unwrap() =
            Some("Workspace Context Resources:\n- use tools".to_string());
        let (cmd_tx, mut cmd_rx) = mpsc::unbounded_channel();
        *running.driver.lock().unwrap() = Some(ActiveDriver {
            generation: 1,
            cmd_tx,
        });

        assert!(
            running
                .send_user_prompt("first question".to_string(), Vec::new())
                .await
        );
        match cmd_rx.recv().await.unwrap() {
            DriverCommand::SendPrompt {
                text, wire_text, ..
            } => {
                assert_eq!(text, "first question");
                assert_eq!(
                    wire_text.as_deref(),
                    Some(
                        "<system_instruction>\nWorkspace Context Resources:\n- use tools\n</system_instruction>\nfirst question"
                    )
                );
            }
            _ => panic!("expected SendPrompt"),
        }

        assert!(
            running
                .send_user_prompt("second question".to_string(), Vec::new())
                .await
        );
        match cmd_rx.recv().await.unwrap() {
            DriverCommand::SendPrompt {
                text, wire_text, ..
            } => {
                assert_eq!(text, "second question");
                assert_eq!(wire_text, None);
            }
            _ => panic!("expected SendPrompt"),
        }
    }

    #[test]
    fn strip_ansi_removes_color_codes() {
        let raw = "\u{1b}[2m2026-12-14T06:38:58Z\u{1b}[0m \u{1b}[31mERROR\u{1b}[0m \u{1b}[2mcodex_app_server\u{1b}[0m\u{1b}[2m:\u{1b}[0m boom";
        assert_eq!(
            strip_ansi(raw),
            "2026-12-14T06:38:58Z ERROR codex_app_server: boom"
        );
    }

    #[test]
    fn strip_ansi_leaves_plain_text_untouched() {
        assert_eq!(strip_ansi("plain [2m text"), "plain [2m text");
        assert_eq!(strip_ansi("héllo ✓"), "héllo ✓");
    }

    #[test]
    fn sanitize_thinking_level_trims_and_rejects_empty() {
        assert_eq!(
            sanitize_thinking_level(Some(" high ")).as_deref(),
            Some("high")
        );
        assert_eq!(
            sanitize_thinking_level(Some("ultra")).as_deref(),
            Some("ultra")
        );
        assert_eq!(sanitize_thinking_level(Some("   ")), None);
        assert_eq!(sanitize_thinking_level(Some("")), None);
        assert_eq!(sanitize_thinking_level(None), None);
    }

    #[test]
    fn normalize_efforts_orders_known_tiers_and_keeps_unknown_last() {
        let efforts = normalize_efforts(vec![
            EffortOption {
                value: "max".into(),
                label: String::new(),
                order: 0,
            },
            EffortOption {
                value: "low".into(),
                label: String::new(),
                order: 0,
            },
            EffortOption {
                value: "ultra".into(),
                label: String::new(),
                order: 0,
            },
            EffortOption {
                value: "medium".into(),
                label: String::new(),
                order: 0,
            },
            EffortOption {
                value: "  ".into(),
                label: String::new(),
                order: 0,
            },
        ]);
        let values: Vec<&str> = efforts.iter().map(|e| e.value.as_str()).collect();
        assert_eq!(values, vec!["low", "medium", "max", "ultra"]);
        assert_eq!(efforts[0].order, 1);
        assert_eq!(efforts[3].order, 4);
    }

    #[test]
    fn set_thinking_level_client_msg_deserializes() {
        // Regression: this message was silently dropped before the variant existed.
        let parsed: ChatClientMsg =
            serde_json::from_str(r#"{"type":"set_thinking_level","level":"ultra"}"#).unwrap();
        match parsed {
            ChatClientMsg::SetThinkingLevel { level } => {
                assert_eq!(level.as_deref(), Some("ultra"));
            }
            _ => panic!("expected SetThinkingLevel"),
        }
        let parsed: ChatClientMsg =
            serde_json::from_str(r#"{"type":"set_thinking_level","level":null}"#).unwrap();
        match parsed {
            ChatClientMsg::SetThinkingLevel { level } => assert_eq!(level, None),
            _ => panic!("expected SetThinkingLevel"),
        }
    }

    #[tokio::test]
    async fn set_thinking_level_persists_when_driver_is_deferred() {
        let tmp = TempDir::new().unwrap();
        let rec =
            create_session_with_mode(tmp.path(), None, None, "claude", SessionMode::Chat).unwrap();
        let running = test_running_chat(tmp.path(), &rec.id, "claude");
        running
            .switch_runner("codex".to_string(), None)
            .await
            .unwrap();
        running
            .set_thinking_level(Some(" ultra ".to_string()))
            .await;

        let st = running.state.lock().await;
        assert_eq!(st.current_thinking_level.as_deref(), Some("ultra"));
        drop(st);
        let rec = get_session_record(tmp.path(), &rec.id).unwrap();
        assert_eq!(rec.thinking_level.as_deref(), Some("ultra"));

        running.set_thinking_level(Some("  ".to_string())).await;
        let rec = get_session_record(tmp.path(), &rec.id).unwrap();
        assert_eq!(rec.thinking_level, None);
    }

    #[tokio::test]
    async fn flush_assistant_buffers_emits_reasoning_and_text_then_clears() {
        let tmp = TempDir::new().unwrap();
        let rec =
            create_session_with_mode(tmp.path(), None, None, "commandcode", SessionMode::Chat)
                .unwrap();
        let running = test_running_chat(tmp.path(), &rec.id, "commandcode");
        let emitter = ChatEmitter {
            running: Arc::clone(&running),
        };
        let mut thinking = "first thought".to_string();
        let mut text = "first answer".to_string();

        emitter
            .flush_assistant_buffers(&mut thinking, &mut text)
            .await;
        assert!(thinking.is_empty());
        assert!(text.is_empty());
        {
            let st = running.state.lock().await;
            assert_eq!(st.messages.len(), 1);
            match &st.messages[0].blocks[..] {
                [ChatBlock::Reasoning { text: thought }, ChatBlock::Text { text: answer }] => {
                    assert_eq!(thought, "first thought");
                    assert_eq!(answer, "first answer");
                }
                other => panic!("unexpected blocks: {other:?}"),
            }
        }

        emitter
            .flush_assistant_buffers(&mut thinking, &mut text)
            .await;
        {
            let st = running.state.lock().await;
            assert_eq!(st.messages.len(), 1);
        }

        let mut next_thinking = String::new();
        let mut next_text = "second answer".to_string();
        emitter
            .flush_assistant_buffers(&mut next_thinking, &mut next_text)
            .await;
        {
            let st = running.state.lock().await;
            assert_eq!(st.messages.len(), 2);
            match &st.messages[1].blocks[..] {
                [ChatBlock::Text { text: answer }] => assert_eq!(answer, "second answer"),
                other => panic!("unexpected blocks: {other:?}"),
            }
        }
    }
}
