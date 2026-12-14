mod acp;
mod claude;
mod codex;

use std::collections::HashMap;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex};

use axum::extract::ws::{Message, WebSocket};
use engineer_core::sessions::{
    detect_attachment_mime, mark_session_closed, resolve_attachment_path, safe_session_chat_path,
    session_chat_path,
};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tokio::sync::{broadcast, mpsc, Mutex};

/// Approval policy for Chat Mode tool calls.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ModelOption {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ChatApprovalLevel {
    #[default]
    Ask,
    AutoEdits,
    Auto,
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
    Text { text: String },
    Reasoning { text: String },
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
    Image { attachment: ChatAttachmentRef },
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
        status: String,
        approval_level: ChatApprovalLevel,
        current_model: Option<String>,
        available_models: Vec<ModelOption>,
        messages: Vec<ChatMessage>,
        pending_approvals: Vec<PendingApproval>,
        active_turn: bool,
        live_thinking: String,
        live_text: String,
    },
    ModelsUpdated {
        current_model: Option<String>,
        available_models: Vec<ModelOption>,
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
    Interrupt,
}

#[derive(Debug, Clone)]
pub enum DriverCommand {
    SendPrompt {
        text: String,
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
    Interrupt,
    Shutdown,
}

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
    pub seed_prompt: Option<String>,
    pub resume: bool,
    pub model: Option<String>,
    pub thinking_level: Option<String>,
    pub sql_mcp_enabled: bool,
    pub sql_mcp_internal: bool,
}

struct ChatRuntimeState {
    messages: Vec<ChatMessage>,
    pending_approvals: Vec<PendingApproval>,
    approval_level: ChatApprovalLevel,
    current_model: Option<String>,
    available_models: Vec<ModelOption>,
    active_turn: bool,
    live_thinking: String,
    live_text: String,
    status: String,
}

pub struct RunningChat {
    pub session_id: String,
    pub item_dir: PathBuf,
    cmd_tx: mpsc::UnboundedSender<DriverCommand>,
    tx: broadcast::Sender<String>,
    turn_tx: broadcast::Sender<(bool, String)>,
    state: Mutex<ChatRuntimeState>,
    alive: AtomicBool,
    chat_path: PathBuf,
}

impl RunningChat {
    pub fn subscribe_turns(&self) -> broadcast::Receiver<(bool, String)> {
        self.turn_tx.subscribe()
    }

    pub fn send_prompt(&self, text: impl Into<String>) -> bool {
        self.cmd_tx
            .send(DriverCommand::SendPrompt {
                text: text.into(),
                attachments: Vec::new(),
            })
            .is_ok()
    }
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

    pub fn remove(&self, key: &str) {
        if let Ok(mut guard) = self.sessions.lock() {
            guard.remove(key);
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
            running.alive.store(false, Ordering::SeqCst);
            let _ = running.turn_tx.send((false, "killed".to_string()));
            let _ = running.cmd_tx.send(DriverCommand::Shutdown);
            return true;
        }
        false
    }
}

/// Returns true if the given runner has a structured Chat Mode driver.
pub fn supports_chat_mode(runner: &str) -> bool {
    matches!(runner, "claude" | "codex" | "agy" | "opencode")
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
    }

    fn broadcast(&self, event: &ChatServerEvent) {
        if let Ok(json) = serde_json::to_string(event) {
            let _ = self.running.tx.send(json);
        }
    }

    pub async fn push_user_message(&self, msg: ChatMessage) {
        {
            let mut st = self.running.state.lock().await;
            st.messages.push(msg.clone());
            st.active_turn = true;
            st.live_thinking.clear();
            st.live_text.clear();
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
                crate::usage::record_session_usage(item_dir, session_id, delta);
            }
        }
    }
}

pub(crate) fn now_timestamp() -> String {
    chrono::Local::now().format("%H:%M:%S").to_string()
}

pub(crate) fn apply_common_env(cmd: &mut tokio::process::Command, cfg: &ChatLaunchConfig) {
    cmd.current_dir(&cfg.cwd);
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
    cfg: ChatLaunchConfig,
    hub: Arc<ChatHub>,
    approval_level: ChatApprovalLevel,
) -> (Arc<RunningChat>, broadcast::Receiver<(bool, String)>) {
    let chat_path = session_chat_path(&cfg.item_dir, &cfg.session_id);
    let (tx, _rx) = broadcast::channel::<String>(256);
    let (turn_tx, _turn_rx) = broadcast::channel::<(bool, String)>(32);
    let (cmd_tx, cmd_rx) = mpsc::unbounded_channel::<DriverCommand>();
    let key = ChatHub::key(&cfg.workspace, &cfg.item_id, &cfg.session_id);

    let initial_messages = if cfg.resume {
        load_persisted_chat_messages(&cfg.item_dir, &cfg.session_id)
    } else {
        Vec::new()
    };

    let running = Arc::new(RunningChat {
        session_id: cfg.session_id.clone(),
        item_dir: cfg.item_dir.clone(),
        cmd_tx,
        tx,
        turn_tx,
        state: Mutex::new(ChatRuntimeState {
            messages: initial_messages,
            pending_approvals: Vec::new(),
            approval_level,
            current_model: cfg.model.clone(),
            available_models: Vec::new(),
            active_turn: cfg.seed_prompt.is_some(),
            live_thinking: String::new(),
            live_text: String::new(),
            status: "running".to_string(),
        }),
        alive: AtomicBool::new(true),
        chat_path,
    });

    let turn_rx = running.subscribe_turns();
    hub.insert(key.clone(), Arc::clone(&running));

    let emitter = ChatEmitter {
        running: Arc::clone(&running),
    };
    let hub_clone = Arc::clone(&hub);
    let running_clone = Arc::clone(&running);
    let item_dir = cfg.item_dir.clone();
    let session_id = cfg.session_id.clone();

    tokio::spawn(async move {
        let runner = cfg.runner.clone();
        let res = match runner.as_str() {
            "claude" => claude::run_claude_driver(cfg, emitter.clone(), cmd_rx).await,
            "codex" => codex::run_codex_driver(cfg, emitter.clone(), cmd_rx).await,
            "agy" | "opencode" => acp::run_acp_driver(cfg, emitter.clone(), cmd_rx).await,
            other => Err(format!("Runner `{other}` does not support Chat Mode")),
        };
        match res {
            Err(err) => {
                emitter.push_error(err.clone()).await;
                emitter.set_turn_active(false, &format!("error:{err}")).await;
            }
            Ok(()) => {
                emitter.set_turn_active(false, "closed").await;
            }
        }
        running_clone.alive.store(false, Ordering::SeqCst);
        let _ = mark_session_closed(&item_dir, &session_id);
        hub_clone.remove(&key);
    });

    (running, turn_rx)
}

/// Starts a new structured Chat Mode session and connects the WebSocket.
pub async fn handle_chat_socket(socket: WebSocket, cfg: ChatLaunchConfig, hub: Arc<ChatHub>) {
    let workspace = cfg.workspace.clone();
    let item_id = cfg.item_id.clone();
    let running = launch_headless_chat(cfg, hub, ChatApprovalLevel::Ask);
    attach_chat_socket(socket, running, workspace, item_id).await;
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

    let snapshot = {
        let st = running.state.lock().await;
        ChatServerEvent::Snapshot {
            session_id: running.session_id.clone(),
            status: st.status.clone(),
            approval_level: st.approval_level,
            current_model: st.current_model.clone(),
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
                        if let Ok(path) = resolve_attachment_path(&running_recv.item_dir, &filename) {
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
                    let _ = running_recv.cmd_tx.send(DriverCommand::SendPrompt {
                        text,
                        attachments: resolved,
                    });
                }
                ChatClientMsg::AnswerApproval {
                    request_id,
                    decision,
                    answers,
                } => {
                    let _ = running_recv.cmd_tx.send(DriverCommand::AnswerApproval {
                        request_id,
                        decision,
                        answers,
                    });
                }
                ChatClientMsg::SetApprovalLevel { level } => {
                    let mut st = running_recv.state.lock().await;
                    st.approval_level = level;
                }
                ChatClientMsg::SetModel { model } => {
                    let _ = running_recv
                        .cmd_tx
                        .send(DriverCommand::SetModel { model });
                }
                ChatClientMsg::Interrupt => {
                    let _ = running_recv.cmd_tx.send(DriverCommand::Interrupt);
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
        .map(|line| ModelOption {
            id: line.to_string(),
            name: line.to_string(),
        })
        .collect()
}

/// Probes a chat-capable runner (`claude`, `codex`, `agy`, `opencode`) for its available models.
pub async fn probe_runner_models(runner: &str) -> Result<Vec<ModelOption>, String> {
    if !supports_chat_mode(runner) {
        return Ok(Vec::new());
    }
    if runner == "opencode" {
        let models = tokio::time::timeout(
            std::time::Duration::from_secs(8),
            list_opencode_models(),
        )
        .await
        .unwrap_or_default();
        if !models.is_empty() {
            return Ok(models);
        }
    }
    tokio::time::timeout(std::time::Duration::from_secs(8), probe_runner_models_inner(runner))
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
        stdin.write_all(s.as_bytes()).await.map_err(|e| e.to_string())?;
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
                    && val.pointer("/response/request_id").and_then(|v| v.as_str()) == Some("probe-1")
                {
                    let payload = val.pointer("/response/response").unwrap_or(&val);
                    let models = payload
                        .get("models")
                        .and_then(|v| v.as_array())
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|m| {
                                    let id = m
                                        .get("value")
                                        .or_else(|| m.get("id"))
                                        .or_else(|| m.get("model"))
                                        .and_then(|v| v.as_str())?
                                        .to_string();
                                    let name = m
                                        .get("displayName")
                                        .or_else(|| m.get("name"))
                                        .and_then(|v| v.as_str())
                                        .unwrap_or(&id)
                                        .to_string();
                                    Some(ModelOption { id, name })
                                })
                                .collect()
                        })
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
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|m| {
                                    let id = m
                                        .get("model")
                                        .or_else(|| m.get("id"))
                                        .and_then(|v| v.as_str())?
                                        .to_string();
                                    let name = m
                                        .get("displayName")
                                        .or_else(|| m.get("name"))
                                        .and_then(|v| v.as_str())
                                        .unwrap_or(&id)
                                        .to_string();
                                    Some(ModelOption { id, name })
                                })
                                .collect()
                        })
                        .unwrap_or_default();
                    let _ = child.kill().await;
                    return Ok(models);
                }
            }
        }
        "agy" | "opencode" => {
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
                        .pointer("/result/models/availableModels")
                        .and_then(|v| v.as_array())
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|m| {
                                    let id = m
                                        .get("modelId")
                                        .or_else(|| m.get("id"))
                                        .and_then(|v| v.as_str())?
                                        .to_string();
                                    let name = m
                                        .get("name")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or(&id)
                                        .to_string();
                                    Some(ModelOption { id, name })
                                })
                                .collect()
                        })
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
