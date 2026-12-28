//! Structured chat session hub, WebSocket attachment, and driver orchestration.

pub mod activity;
mod agent_defaults;
pub mod agent_title;
mod auto_approval;
pub mod citations;
mod drivers;
pub mod handoff;
mod lookups;
mod models;
mod protocol;
#[cfg(test)]
mod protocol_types;
mod transport;
mod waiting;

pub use models::{list_opencode_models, probe_runner_models};
pub use protocol::*;

use std::collections::{BTreeMap, HashMap};
use std::fs::OpenOptions;
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};

pub(crate) use auto_approval::{should_auto_approve, should_auto_approve_acp, AgentFolders};
use axum::extract::ws::{Message, WebSocket};
use engineer_core::sessions::{
    detect_attachment_mime, get_session_record, mark_session_closed, resolve_attachment_path,
    safe_session_chat_path, session_chat_path, session_handoff_path, update_session_agent_id,
    update_session_approval_level, update_session_model, update_session_runner,
    update_session_thinking_level, update_session_title_agent,
};
use futures_util::{SinkExt, StreamExt};
pub(crate) use lookups::Lookups;
use tokio::sync::{broadcast, mpsc, Mutex};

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
    queued_prompts: Vec<QueuedPrompt>,
    approval_level: ChatApprovalLevel,
    current_model: Option<String>,
    current_thinking_level: Option<String>,
    available_models: Vec<ModelOption>,
    active_turn: bool,
    live_thinking: String,
    live_text: String,
    live_citations: Vec<ChatCitation>,
    status: String,
    agent_session_id: Option<String>,
    title_sync_started: bool,
    turn_diff_baseline: Option<Vec<crate::git_worktree::TurnFileSnapshot>>,
}

/// A message that would be lost if the agent stopped now.
#[derive(Debug, Clone)]
struct WaitingPrompt {
    id: String,
    text: String,
    attachments: Vec<String>,
}

impl WaitingPrompt {
    fn new(id: String, text: &str, attachments: &[ChatAttachmentRef]) -> Self {
        Self {
            id,
            text: text.to_string(),
            attachments: attachments.iter().map(|a| a.filename.clone()).collect(),
        }
    }

    fn is_shown_by(&self, message: &ChatMessage) -> bool {
        let text = message.blocks.iter().find_map(|block| match block {
            ChatBlock::Text { text, .. } => Some(text.trim()),
            _ => None,
        });
        text.unwrap_or_default() == self.text.trim()
    }

    fn unsent_notice(&self) -> String {
        let mut notice = "This message was not sent. Please send it again.".to_string();
        if !self.text.trim().is_empty() {
            notice.push_str(&format!("\n\n{}", self.text));
        }
        if !self.attachments.is_empty() {
            notice.push_str(&format!("\n\nAttached: {}", self.attachments.join(", ")));
        }
        notice
    }
}

pub struct RunningChat {
    pub session_id: String,
    pub item_dir: PathBuf,
    base_cfg: ChatLaunchConfig,
    hub: Arc<ChatHub>,
    key: String,
    driver: StdMutex<Option<ActiveDriver>>,
    driver_lifecycle: Mutex<()>,
    sending: Mutex<()>,
    /// Sent to the agent, but not taken by it yet.
    waiting: StdMutex<Vec<WaitingPrompt>>,
    pending_system_instruction: StdMutex<Option<String>>,
    session_instruction: Option<String>,
    generation: AtomicU64,
    prompt_seq: AtomicU64,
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

    // Publish snapshot-backed events under the same lock used to subscribe.
    // Each update then reaches a subscriber through the snapshot or the receiver.
    fn publish(
        &self,
        _state: &tokio::sync::MutexGuard<'_, ChatRuntimeState>,
        event: &ChatServerEvent,
    ) {
        if let Ok(json) = serde_json::to_string(event) {
            let _ = self.tx.send(json);
        }
    }

    async fn subscribe_snapshot(
        &self,
        branch: Option<String>,
    ) -> (ChatServerEvent, broadcast::Receiver<String>) {
        let st = self.state.lock().await;
        let rx = self.tx.subscribe();
        let snapshot = ChatServerEvent::Snapshot {
            session_id: self.session_id.clone(),
            runner: st.runner.clone(),
            branch,
            status: st.status.clone(),
            approval_level: st.approval_level,
            current_model: st.current_model.clone(),
            current_thinking_level: st.current_thinking_level.clone(),
            available_models: st.available_models.clone(),
            messages: st.messages.clone(),
            pending_approvals: st.pending_approvals.clone(),
            queued_prompts: st.queued_prompts.clone(),
            active_turn: st.active_turn,
            live_thinking: st.live_thinking.clone(),
            live_text: st.live_text.clone(),
            live_citations: st.live_citations.clone(),
        };
        (snapshot, rx)
    }

    fn send_driver_cmd(&self, cmd: DriverCommand) -> bool {
        let tx = self
            .driver
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|d| d.cmd_tx.clone()));
        tx.map(|t| t.send(cmd).is_ok()).unwrap_or(false)
    }

    fn waiting(&self) -> std::sync::MutexGuard<'_, Vec<WaitingPrompt>> {
        crate::http::lock_unpoisoned(&self.waiting)
    }

    /// Hands a prompt to the agent and remembers it until the agent takes it.
    fn send_tracked(&self, prompt: DriverCommand, waiting: WaitingPrompt) -> bool {
        let id = waiting.id.clone();
        self.waiting().push(waiting);
        let sent = self.send_driver_cmd(prompt);
        if !sent {
            self.waiting().retain(|prompt| prompt.id != id);
        }
        sent
    }

    /// Shows the messages the agent never took, so they are not lost.
    async fn report_unsent(self: &Arc<Self>) {
        let unsent = std::mem::take(&mut *self.waiting());
        let emitter = ChatEmitter {
            running: Arc::clone(self),
        };
        for prompt in unsent {
            emitter.push_error(prompt.unsent_notice()).await;
        }
    }

    /// Prompts the user takes back need no report.
    async fn forget_queued(&self, only: Option<&str>) {
        let queued: Vec<String> = match only {
            Some(id) => vec![id.to_string()],
            None => {
                let state = self.state.lock().await;
                state.queued_prompts.iter().map(|p| p.id.clone()).collect()
            }
        };
        self.waiting().retain(|prompt| !queued.contains(&prompt.id));
    }

    fn next_prompt_id(&self) -> String {
        let seq = self.prompt_seq.fetch_add(1, Ordering::SeqCst) + 1;
        format!("prompt-{seq}")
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

    async fn clear_queue_on_driver_exit(self: &Arc<Self>, generation: u64) -> bool {
        let mut state = self.state.lock().await;
        if self.generation.load(Ordering::SeqCst) != generation {
            return false;
        }
        state.queued_prompts.clear();
        self.publish(
            &state,
            &ChatServerEvent::QueueUpdated {
                session_id: self.session_id.clone(),
                queued_prompts: Vec::new(),
            },
        );
        true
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
            let res = match drivers::driver_for_runner(&runner) {
                Some(driver) => driver.run(cfg, emitter.clone(), cmd_rx).await,
                None => Err(format!("Runner `{runner}` does not support Chat Mode")),
            };
            let _lifecycle = running_clone.driver_lifecycle.lock().await;
            // If a newer driver generation was started (via switch_runner), exit silently
            // without clearing the newer queue, marking the session closed, or removing it
            // from ChatHub.
            if !running_clone.clear_queue_on_driver_exit(generation).await {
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
            running_clone.report_unsent().await;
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
    /// Without a `model`, the new runner starts with its defaults from Settings.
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
        let defaults = self.hub.agent_defaults(&new_runner);

        let _lifecycle = self.driver_lifecycle.lock().await;
        if !self.alive.load(Ordering::SeqCst) {
            return Err("Chat session is closed".to_string());
        }

        let new_gen = {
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
            st.current_model = model.or(defaults.model);
            st.current_thinking_level = defaults.thinking_level;
            st.available_models.clear();
            st.pending_approvals.clear();
            self.announce_wait();
            st.queued_prompts.clear();
            if std::mem::replace(&mut st.active_turn, false) {
                let _ = self.turn_tx.send((false, "interrupted".to_string()));
            }
            st.live_thinking.clear();
            st.live_text.clear();
            st.live_citations.clear();

            let divider_msg = ChatMessage {
                id: format!("switch-{}", chrono::Local::now().timestamp_millis()),
                role: ChatRole::System,
                blocks: vec![ChatBlock::Text {
                    text: handoff::switch_divider_text(&from_runner, &new_runner),
                    citations: Vec::new(),
                }],
                created_at: now_timestamp(),
            };
            st.messages.push(divider_msg.clone());
            let _ = update_session_runner(&self.item_dir, &self.session_id, &new_runner);
            let _ = update_session_model(
                &self.item_dir,
                &self.session_id,
                st.current_model.as_deref(),
            );
            let _ = update_session_thinking_level(
                &self.item_dir,
                &self.session_id,
                st.current_thinking_level.as_deref(),
            );
            let emitter = ChatEmitter {
                running: Arc::clone(self),
            };
            self.publish(
                &st,
                &ChatServerEvent::QueueUpdated {
                    session_id: self.session_id.clone(),
                    queued_prompts: Vec::new(),
                },
            );
            emitter.persist_message(&divider_msg);
            self.publish(
                &st,
                &ChatServerEvent::RunnerSwitched {
                    from_runner,
                    runner: new_runner.clone(),
                    current_thinking_level: st.current_thinking_level.clone(),
                    message: divider_msg,
                },
            );
            self.publish(
                &st,
                &ChatServerEvent::ModelsUpdated {
                    current_model: st.current_model.clone(),
                    available_models: Vec::new(),
                },
            );
            new_gen
        };

        self.report_unsent().await;
        self.spawn_model_probe(new_runner, new_gen);
        Ok(())
    }

    pub async fn send_user_prompt(
        self: &Arc<Self>,
        text: String,
        attachments: Vec<ChatAttachmentRef>,
    ) -> bool {
        self.send_user_prompt_with_mode(text, attachments, None)
            .await
    }

    /// Sends the user's message. A message that cannot be sent is shown in the chat, so it is
    /// not lost.
    async fn send_or_report(
        self: &Arc<Self>,
        text: String,
        attachments: Vec<ChatAttachmentRef>,
        mode: Option<PromptMode>,
    ) {
        let notice = WaitingPrompt::new(String::new(), &text, &attachments).unsent_notice();
        if self
            .send_user_prompt_with_mode(text, attachments, mode)
            .await
        {
            return;
        }
        let emitter = ChatEmitter {
            running: Arc::clone(self),
        };
        emitter.push_error(notice).await;
    }

    async fn send_user_prompt_with_mode(
        self: &Arc<Self>,
        text: String,
        attachments: Vec<ChatAttachmentRef>,
        mode: Option<PromptMode>,
    ) -> bool {
        // One at a time: the first prompt may have to start the agent for the next ones.
        let _sending = self.sending.lock().await;
        let has_agent = self.driver.lock().is_ok_and(|driver| driver.is_some());
        if has_agent {
            let instruction = self.take_system_instruction();
            let wire_text = expand_wire_text(
                &text,
                &self.base_cfg.mention_targets,
                &self.base_cfg.mention_issue_cache,
                None,
            )
            .await;
            let wire_text = self.prepare_turn_prompt(wire_text, &text, instruction.as_deref());
            let id = self.next_prompt_id();
            let waiting = WaitingPrompt::new(id.clone(), &text, &attachments);
            let sent = self.send_tracked(
                DriverCommand::SendPrompt {
                    id,
                    text,
                    wire_text,
                    attachments,
                    mode,
                },
                waiting,
            );
            if !sent {
                self.restore_system_instruction(instruction);
            }
            return sent;
        }

        // Lazy spawn after an in-place runner switch (or cold resume onto a switched session).
        let (
            runner,
            model,
            thinking_level,
            pending_handoff,
            handoff_from,
            messages_snapshot,
            generation,
        ) = {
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
                self.generation.load(Ordering::SeqCst),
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
        let wire_text = self.prepare_turn_prompt(wire_text, &text, instruction.as_deref());

        let _lifecycle = self.driver_lifecycle.lock().await;
        if !self.alive.load(Ordering::SeqCst)
            || self.generation.load(Ordering::SeqCst) != generation
        {
            self.restore_system_instruction(instruction);
            return false;
        }
        let new_gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let mut cfg = self.base_cfg.clone();
        cfg.runner = runner;
        cfg.resume = false;
        cfg.seed_prompt = None;
        cfg.system_instruction = None;
        cfg.model = model;
        cfg.thinking_level = thinking_level;
        self.spawn_driver(cfg, new_gen);
        let id = self.next_prompt_id();
        let waiting = WaitingPrompt::new(id.clone(), &text, &attachments);
        let sent = self.send_tracked(
            DriverCommand::SendPrompt {
                id,
                text,
                wire_text,
                attachments,
                mode,
            },
            waiting,
        );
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
        {
            let mut st = self.state.lock().await;
            st.current_model = Some(model.clone());
            let _ = update_session_model(&self.item_dir, &self.session_id, Some(&model));
            self.publish(
                &st,
                &ChatServerEvent::ModelsUpdated {
                    current_model: st.current_model.clone(),
                    available_models: st.available_models.clone(),
                },
            );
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

    fn prepare_turn_prompt(
        &self,
        wire_text: Option<String>,
        text: &str,
        instruction: Option<&str>,
    ) -> Option<String> {
        let cfg = &self.base_cfg;
        let mut instruction = instruction.unwrap_or_default().trim().to_owned();
        if cfg.item_id != "__workspace__" {
            if !instruction.is_empty() {
                instruction.push_str("\n\n");
            }
            instruction.push_str(&format!(
                "This Engineer chat is bound to work item `{}` in workspace `{}`. \
                 Its artifacts are in {}. Use this binding for the current turn and all workflow tool calls. \
                 If the user wants to work on another item, ask them to open that item's chat.",
                cfg.item_id,
                cfg.workspace,
                cfg.item_dir.display()
            ));
        }
        prepend_system_instruction(wire_text, text, &instruction)
    }

    pub async fn send_prompt(self: &Arc<Self>, text: impl Into<String>) -> bool {
        self.send_user_prompt(text.into(), Vec::new()).await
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
    instruction: &str,
) -> Option<String> {
    if instruction.trim().is_empty() {
        return wire_text;
    }
    let body = wire_text.as_deref().unwrap_or(raw_text);
    Some(wrap_system_instruction(instruction, body))
}

#[derive(Default)]
pub struct ChatHub {
    sessions: StdMutex<HashMap<String, Arc<RunningChat>>>,
    /// Held while a chat is looked up and started, so one session never gets two agents.
    starting: StdMutex<()>,
    waits: waiting::WaitSignal,
    /// Where the settings are saved. Without it, agents use their own defaults.
    config_path: Option<PathBuf>,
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

    /// Returns the live chat for `key`, or the one `start` creates and adds to this hub.
    pub(crate) fn get_or_start(
        &self,
        key: &str,
        start: impl FnOnce() -> Arc<RunningChat>,
    ) -> Arc<RunningChat> {
        let _starting = crate::http::lock_unpoisoned(&self.starting);
        self.get(key).unwrap_or_else(start)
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
            chat.announce_wait();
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
            let running_for_clear = Arc::clone(&running);
            tokio::spawn(async move {
                let emitter = ChatEmitter {
                    running: running_for_clear,
                };
                emitter.set_queued_prompts(Vec::new()).await;
            });
            running.send_driver_cmd(DriverCommand::Shutdown);
            running.announce_wait();
            return true;
        }
        false
    }

    /// Shuts down all active chat drivers whose session key starts with `prefix`.
    /// Returns the number of matching active drivers signalled.
    pub fn kill_prefix(&self, prefix: &str) -> usize {
        let entries: Vec<Arc<RunningChat>> = if let Ok(mut guard) = self.sessions.lock() {
            let keys: Vec<String> = guard
                .keys()
                .filter(|k| k.starts_with(prefix))
                .cloned()
                .collect();
            keys.into_iter().filter_map(|k| guard.remove(&k)).collect()
        } else {
            Vec::new()
        };
        let count = entries.len();
        for running in entries {
            {
                let _guard = crate::http::lock_unpoisoned(&running.disk_writes);
                running.alive.store(false, Ordering::SeqCst);
            }
            let _ = running.turn_tx.send((false, "killed".to_string()));
            running.send_driver_cmd(DriverCommand::Shutdown);
            running.announce_wait();
        }
        count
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
                if runner == "codex" {
                    emitter.diagnostic(trimmed).await;
                } else {
                    emitter
                        .push_error(format!("[{runner} stderr] {trimmed}"))
                        .await;
                }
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

/// Whether the runner reopens its own earlier session. The others start a new one, so they need
/// the saved transcript with the next prompt or they forget the conversation.
fn can_resume_natively(runner: &str, agent_session_id: Option<&str>) -> bool {
    runner == "claude" && agent_session_id.is_some_and(|id| !id.is_empty())
}

/// Reads persisted chat messages from `<item_dir>/sessions/<sid>.chat.jsonl`.
/// Whether anything was said in a chat. Reads no further than its first message.
pub(crate) fn has_saved_messages(item_dir: &Path, session_id: &str) -> bool {
    let file = safe_session_chat_path(item_dir, session_id)
        .ok()
        .and_then(|path| std::fs::File::open(path).ok());
    file.is_some_and(|file| {
        std::io::BufReader::new(file)
            .lines()
            .map_while(Result::ok)
            .any(|line| serde_json::from_str::<ChatMessage>(line.trim()).is_ok())
    })
}

pub fn load_persisted_chat_messages(item_dir: &Path, session_id: &str) -> Vec<ChatMessage> {
    let Ok(path) = safe_session_chat_path(item_dir, session_id) else {
        return Vec::new();
    };
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return Vec::new();
    };
    activity::replay(raw.lines().filter_map(|line| {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return None;
        }
        serde_json::from_str::<ChatMessage>(trimmed).ok()
    }))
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

    pub async fn push_user_message(&self, msg: ChatMessage) {
        {
            let mut waiting = self.running.waiting();
            if let Some(taken) = waiting.iter().position(|p| p.is_shown_by(&msg)) {
                waiting.remove(taken);
            }
        }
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
        let mut st = self.running.state.lock().await;
        st.messages.push(msg.clone());
        st.active_turn = true;
        st.live_thinking.clear();
        st.live_text.clear();
        st.live_citations.clear();
        st.turn_diff_baseline = baseline;
        self.persist_message(&msg);
        self.running
            .publish(&st, &ChatServerEvent::UserMessage { message: msg });
        self.running.publish(
            &st,
            &ChatServerEvent::TurnState {
                active_turn: true,
                status: "running".to_string(),
            },
        );
        let _ = self.running.turn_tx.send((true, "running".to_string()));
    }

    pub async fn push_delta(&self, kind: &str, delta: &str) {
        if delta.is_empty() {
            return;
        }
        let mut st = self.running.state.lock().await;
        st.active_turn = true;
        if kind == "reasoning" {
            st.live_thinking.push_str(delta);
        } else {
            st.live_text.push_str(delta);
        }
        self.running.publish(
            &st,
            &ChatServerEvent::AssistantDelta {
                kind: kind.to_string(),
                delta: delta.to_string(),
            },
        );
    }

    pub async fn push_assistant_message(&self, mut msg: ChatMessage) {
        let mut st = self.running.state.lock().await;
        let mut has_text_block = false;
        for block in &mut msg.blocks {
            if let ChatBlock::Text { text, citations } = block {
                has_text_block = true;
                if citations.is_empty() {
                    citations.extend(
                        st.live_citations
                            .iter()
                            .filter(|citation| {
                                citation
                                    .citation_marker
                                    .as_deref()
                                    .is_none_or(|marker| text.contains(marker))
                            })
                            .cloned(),
                    );
                }
            }
        }
        if has_text_block {
            st.live_citations
                .retain(|citation| citation.citation_marker.is_some());
        }
        st.messages.push(msg.clone());
        st.live_thinking.clear();
        st.live_text.clear();
        self.persist_message(&msg);
        self.running
            .publish(&st, &ChatServerEvent::AssistantMessage { message: msg });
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
            blocks.push(ChatBlock::Text {
                text,
                citations: Vec::new(),
            });
        }
        self.push_assistant_message(ChatMessage {
            id: format!("asst-{}", chrono::Local::now().timestamp_millis()),
            role: ChatRole::Assistant,
            blocks,
            created_at: now_timestamp(),
        })
        .await;
    }

    pub async fn push_tool_call(&self, call_id: String, name: String, input: serde_json::Value) {
        let msg = ChatMessage {
            id: format!("tool-{call_id}"),
            role: ChatRole::Assistant,
            blocks: vec![ChatBlock::ToolCall {
                call_id: call_id.clone(),
                name: name.clone(),
                input: input.clone(),
            }],
            created_at: now_timestamp(),
        };
        let mut st = self.running.state.lock().await;
        if let Some(existing) = st.messages.iter_mut().find(|m| m.id == msg.id) {
            *existing = msg.clone();
        } else {
            st.messages.push(msg.clone());
        }
        self.persist_message(&msg);
        self.running.publish(
            &st,
            &ChatServerEvent::ToolCall {
                call_id,
                name,
                input,
            },
        );
    }

    pub async fn push_tool_result(
        &self,
        call_id: String,
        name: String,
        output: String,
        is_error: bool,
        images: Vec<ChatAttachmentRef>,
    ) {
        let display_output = activity::bounded(&output);
        let msg = ChatMessage {
            id: format!("toolres-{call_id}"),
            role: ChatRole::Assistant,
            blocks: vec![ChatBlock::ToolResult {
                call_id: call_id.clone(),
                name: name.clone(),
                output: display_output.clone(),
                is_error,
                images: images.clone(),
            }],
            created_at: now_timestamp(),
        };
        let mut st = self.running.state.lock().await;
        st.messages.retain(|m| !matches!(m.blocks.as_slice(), [ChatBlock::Activity{activity}] if activity.kind == activity::ActivityKind::Progress && activity.title == call_id));
        st.messages.push(msg.clone());
        let citations_changed =
            !is_error && citations::collect_tool_citations(&mut st.live_citations, &name, &output);
        self.persist_message(&msg);
        self.running.publish(
            &st,
            &ChatServerEvent::ToolResult {
                call_id,
                name,
                output: display_output,
                is_error,
                images,
            },
        );
        if citations_changed {
            self.running.publish(
                &st,
                &ChatServerEvent::CitationsUpdated {
                    citations: st.live_citations.clone(),
                },
            );
        }
    }

    pub async fn push_approval_request(&self, approval: PendingApproval) {
        let mut st = self.running.state.lock().await;
        st.pending_approvals.push(approval.clone());
        self.running
            .publish(&st, &ChatServerEvent::ApprovalRequest { approval });
        self.running.announce_wait();
    }

    pub async fn resolve_approval(&self, request_id: &str, decision: &str) {
        let mut st = self.running.state.lock().await;
        st.pending_approvals.retain(|p| p.request_id != request_id);
        self.running.publish(
            &st,
            &ChatServerEvent::ApprovalResolved {
                request_id: request_id.to_string(),
                decision: decision.to_string(),
            },
        );
        self.running.announce_wait();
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
                            role: ChatRole::Assistant,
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
                st.live_citations.clear();
            }
            self.running.publish(
                &st,
                &ChatServerEvent::TurnState {
                    active_turn,
                    status: status.to_string(),
                },
            );
            let _ = self.running.turn_tx.send((active_turn, status.to_string()));
        }
        if !active_turn {
            // A finished turn is when agents typically finalize their title.
            self.spawn_title_sync();
        }
    }

    async fn diagnostic(&self, line: &str) {
        use std::hash::{Hash, Hasher};
        let mut hash = std::collections::hash_map::DefaultHasher::new();
        // Strip a changing log timestamp from the deduplication key.
        line.split_once(" ERROR ")
            .map_or(line, |(_, body)| body)
            .hash(&mut hash);
        let a = activity::Activity::new(
            activity::ActivityKind::Notice,
            "Codex diagnostic",
            "warning",
            line,
        );
        self.activity(&format!("diagnostic:{}", hash.finish()), a, true)
            .await;
    }
    pub async fn push_error(&self, message: impl Into<String>) {
        let message = message.into();
        let msg = ChatMessage {
            id: format!("err-{}", chrono::Local::now().timestamp_millis()),
            role: ChatRole::System,
            blocks: vec![ChatBlock::Text {
                text: message.clone(),
                citations: Vec::new(),
            }],
            created_at: now_timestamp(),
        };
        let mut st = self.running.state.lock().await;
        st.messages.push(msg.clone());
        self.persist_message(&msg);
        self.running
            .publish(&st, &ChatServerEvent::Error { message });
    }

    pub async fn approval_level(&self) -> ChatApprovalLevel {
        self.running.state.lock().await.approval_level
    }

    pub async fn set_queued_prompts(&self, queued_prompts: Vec<QueuedPrompt>) {
        let mut st = self.running.state.lock().await;
        st.queued_prompts = queued_prompts.clone();
        self.running.publish(
            &st,
            &ChatServerEvent::QueueUpdated {
                session_id: self.running.session_id.clone(),
                queued_prompts,
            },
        );
    }

    pub async fn set_models(
        &self,
        current_model: Option<String>,
        available_models: Vec<ModelOption>,
    ) {
        let mut st = self.running.state.lock().await;
        if let Some(m) = current_model {
            st.current_model = Some(m);
        }
        if !available_models.is_empty() {
            st.available_models = available_models;
        }
        self.running.publish(
            &st,
            &ChatServerEvent::ModelsUpdated {
                current_model: st.current_model.clone(),
                available_models: st.available_models.clone(),
            },
        );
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
        let mut st = self.running.state.lock().await;
        st.current_model = current_model;
        self.running.publish(
            &st,
            &ChatServerEvent::ModelsUpdated {
                current_model: st.current_model.clone(),
                available_models: st.available_models.clone(),
            },
        );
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

/// The config file this server was started with, if it is not the usual one. Agents run in other folders,
/// where a relative path would lead to another file.
fn config_override(value: Option<std::ffi::OsString>) -> Option<PathBuf> {
    let path = PathBuf::from(value.filter(|value| !value.is_empty())?);
    Some(std::path::absolute(&path).unwrap_or(path))
}

/// What ecplane's own tools need to find this server's data, for agents that start them without their own
/// environment.
pub(crate) fn ecplane_tools_env(cfg: &ChatLaunchConfig) -> BTreeMap<&'static str, String> {
    let config = config_override(std::env::var_os("ENGINEER_CONFIG"));
    [
        ("ENGINEER_WORKSPACE", Some(cfg.workspace.clone())),
        ("ENGINEER_ITEM", Some(cfg.item_id.clone())),
        (
            "ENGINEER_CONFIG",
            config.map(|path| path.to_string_lossy().into_owned()),
        ),
    ]
    .into_iter()
    .filter_map(|(name, value)| Some((name, value?)))
    .collect()
}

pub(crate) fn apply_common_env(cmd: &mut tokio::process::Command, cfg: &ChatLaunchConfig) {
    cmd.current_dir(&cfg.cwd);
    if let Some(config) = config_override(std::env::var_os("ENGINEER_CONFIG")) {
        cmd.env("ENGINEER_CONFIG", config);
    }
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

/// Launches a headless Chat Mode session and returns a `turn_tx` receiver subscribed *before*
/// spawning the driver task so callers never miss an immediate failure or fast completion.
pub fn launch_headless_chat_with_turns(
    cfg: ChatLaunchConfig,
    hub: Arc<ChatHub>,
    approval_level: ChatApprovalLevel,
) -> (Arc<RunningChat>, broadcast::Receiver<(bool, String)>) {
    launch_chat_with_turns(cfg, hub, approval_level, false)
}

/// Restore the visible transcript and replay its context when restarting an automated task.
pub(crate) async fn relaunch_task_chat_with_turns(
    cfg: ChatLaunchConfig,
    hub: Arc<ChatHub>,
    prompt: String,
) -> (Arc<RunningChat>, broadcast::Receiver<(bool, String)>) {
    let (running, turns) = launch_chat_with_turns(cfg, hub, ChatApprovalLevel::Auto, true);
    if !running.send_prompt(prompt).await {
        let _ = running.turn_tx.send((
            false,
            "error:Could not send task feedback to the agent.".into(),
        ));
    }
    (running, turns)
}

fn launch_chat_with_turns(
    mut cfg: ChatLaunchConfig,
    hub: Arc<ChatHub>,
    approval_level: ChatApprovalLevel,
    replay_task_history: bool,
) -> (Arc<RunningChat>, broadcast::Receiver<(bool, String)>) {
    let chat_path = session_chat_path(&cfg.item_dir, &cfg.session_id);
    let (tx, _rx) = broadcast::channel::<String>(256);
    let (turn_tx, _turn_rx) = broadcast::channel::<(bool, String)>(32);
    let key = ChatHub::key(&cfg.workspace, &cfg.item_id, &cfg.session_id);

    let initial_messages = if cfg.resume || replay_task_history {
        load_persisted_chat_messages(&cfg.item_dir, &cfg.session_id)
    } else {
        Vec::new()
    };

    let system_instruction = cfg.system_instruction.take();
    let pending_system_instruction = if cfg.seed_prompt.is_some() {
        None
    } else {
        system_instruction.clone()
    };

    let cold_handoff_from = if cfg.resume || replay_task_history {
        handoff::should_handoff_on_cold_resume(&initial_messages).or_else(|| {
            let resumes_itself = !replay_task_history
                && can_resume_natively(&cfg.runner, cfg.agent_session_id.as_deref());
            (!resumes_itself && !initial_messages.is_empty()).then(|| cfg.runner.clone())
        })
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
        driver_lifecycle: Mutex::new(()),
        sending: Mutex::new(()),
        waiting: StdMutex::new(Vec::new()),
        pending_system_instruction: StdMutex::new(pending_system_instruction),
        session_instruction: system_instruction,
        generation: AtomicU64::new(1),
        prompt_seq: AtomicU64::new(0),
        tx,
        turn_tx,
        state: Mutex::new(ChatRuntimeState {
            runner: cfg.runner.clone(),
            pending_handoff: start_deferred,
            handoff_from: cold_handoff_from,
            messages: initial_messages,
            pending_approvals: Vec::new(),
            queued_prompts: Vec::new(),
            approval_level,
            current_model: cfg.model.clone(),
            current_thinking_level: sanitize_thinking_level(cfg.thinking_level.as_deref()),
            available_models: Vec::new(),
            active_turn: !start_deferred && cfg.seed_prompt.is_some(),
            live_thinking: String::new(),
            live_text: String::new(),
            live_citations: Vec::new(),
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
        // The first prompt starts the driver with the saved transcript on its wire payload.
        if !replay_task_history {
            running.spawn_model_probe(cfg.runner.clone(), 1);
        }
    } else {
        running.spawn_driver(cfg, 1);
    }

    (running, turn_rx)
}

pub(crate) fn start_chat(cfg: ChatLaunchConfig, hub: Arc<ChatHub>) -> Arc<RunningChat> {
    start_chat_with_turns(cfg, hub).0
}

pub(crate) fn start_chat_with_turns(
    mut cfg: ChatLaunchConfig,
    hub: Arc<ChatHub>,
) -> (Arc<RunningChat>, broadcast::Receiver<(bool, String)>) {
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
    launch_headless_chat_with_turns(cfg, hub, approval_level)
}

/// Attaches a WebSocket to an existing `RunningChat` session.
pub async fn attach_chat_socket(
    socket: WebSocket,
    running: Arc<RunningChat>,
    workspace: String,
    item_id: String,
) {
    let (mut ws_tx, mut ws_rx) = socket.split();
    let cwd = running.base_cfg.cwd.clone();
    let branch = tokio::task::spawn_blocking(move || crate::detect_git_branch(&cwd))
        .await
        .ok()
        .flatten();
    let (snapshot, mut rx) = running.subscribe_snapshot(branch.clone()).await;
    if let Ok(json) = serde_json::to_string(&snapshot) {
        if ws_tx.send(Message::Text(json.into())).await.is_err() {
            return;
        }
    }

    let snapshot_source = running.clone();
    let send_task = tokio::spawn(async move {
        let heartbeat_period = std::time::Duration::from_secs(20);
        let mut heartbeat = tokio::time::interval_at(
            tokio::time::Instant::now() + heartbeat_period,
            heartbeat_period,
        );
        heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tokio::select! {
                result = rx.recv() => match result {
                    Ok(json) => {
                        if ws_tx.send(Message::Text(json.into())).await.is_err() {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        let (snapshot, fresh) =
                            snapshot_source.subscribe_snapshot(branch.clone()).await;
                        rx = fresh;
                        if let Ok(json) = serde_json::to_string(&snapshot) {
                            if ws_tx.send(Message::Text(json.into())).await.is_err() {
                                break;
                            }
                        }
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                },
                _ = heartbeat.tick() => {
                    if !snapshot_source.alive.load(Ordering::SeqCst) {
                        let _ = ws_tx.send(Message::Close(None)).await;
                        break;
                    }
                    if let Ok(json) = serde_json::to_string(&ChatServerEvent::Heartbeat) {
                        if ws_tx.send(Message::Text(json.into())).await.is_err() {
                            break;
                        }
                    }
                }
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
                ChatClientMsg::SendMessage {
                    text,
                    attachments,
                    mode,
                } => {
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
                    running_recv.send_or_report(text, resolved, mode).await;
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
                ChatClientMsg::RemoveQueuedPrompt { id } => {
                    running_recv.forget_queued(Some(&id)).await;
                    running_recv.send_driver_cmd(DriverCommand::RemoveQueuedPrompt { id });
                }
                ChatClientMsg::Interrupt => {
                    running_recv.forget_queued(None).await;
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
#[cfg(test)]
pub(crate) mod test_support {
    use super::*;

    /// A live chat in the middle of a turn, without an agent process behind it.
    pub(crate) fn chat_in_a_turn(
        hub: &Arc<ChatHub>,
        workspace: &str,
        item_id: &str,
        session_id: &str,
        item_dir: &Path,
        runner: &str,
    ) -> Arc<RunningChat> {
        let key = ChatHub::key(workspace, item_id, session_id);
        let cfg = ChatLaunchConfig {
            workspace: workspace.to_string(),
            cwd: item_dir.to_path_buf(),
            runner: runner.to_string(),
            session_id: session_id.to_string(),
            item_id: item_id.to_string(),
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
            hub: Arc::clone(hub),
            key: key.clone(),
            driver: StdMutex::new(None),
            driver_lifecycle: Mutex::new(()),
            sending: Mutex::new(()),
            waiting: StdMutex::new(Vec::new()),
            pending_system_instruction: StdMutex::new(None),
            session_instruction: None,
            generation: AtomicU64::new(1),
            prompt_seq: AtomicU64::new(0),
            tx,
            turn_tx,
            state: Mutex::new(ChatRuntimeState {
                runner: runner.to_string(),
                pending_handoff: false,
                handoff_from: None,
                messages: Vec::new(),
                pending_approvals: Vec::new(),
                queued_prompts: Vec::new(),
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
                live_citations: Vec::new(),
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

    /// The agent asks for permission to run a command. Returns the id of its request.
    pub(crate) async fn ask_permission(running: &Arc<RunningChat>) -> &'static str {
        let approval = PendingApproval {
            request_id: "ask-1".to_string(),
            kind: ApprovalKind::Permission,
            tool_name: "Bash".to_string(),
            summary: "npm test".to_string(),
            input: serde_json::Value::Null,
            questions: Vec::new(),
        };
        let running = Arc::clone(running);
        ChatEmitter { running }
            .push_approval_request(approval)
            .await;
        "ask-1"
    }

    pub(crate) async fn answer(running: &Arc<RunningChat>, request_id: &str) {
        let running = Arc::clone(running);
        ChatEmitter { running }
            .resolve_approval(request_id, "allow_once")
            .await;
    }

    pub(crate) async fn end_turn(running: &Arc<RunningChat>) {
        let running = Arc::clone(running);
        ChatEmitter { running }.set_turn_active(false, "idle").await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use engineer_core::sessions::{create_session_with_mode, list_sessions, SessionMode};
    use std::time::Duration;
    use tempfile::TempDir;

    fn queued(id: &str, text: &str, order: usize) -> QueuedPrompt {
        QueuedPrompt {
            id: id.to_string(),
            text: text.to_string(),
            attachments: Vec::new(),
            order,
            mode: None,
        }
    }

    fn parse_event(json: &str) -> serde_json::Value {
        serde_json::from_str(json).expect("expected valid event json")
    }

    fn search_output(
        resource_id: &str,
        display_name: &str,
        start_line: usize,
        end_line: usize,
    ) -> String {
        serde_json::json!({
            "workspace": "ws",
            "query": "oauth",
            "hits": [{
                "resource_id": resource_id,
                "display_name": display_name,
                "source_kind": "uploaded",
                "target_id": null,
                "path": format!(".workspace/resources/{display_name}"),
                "chunk_index": 0,
                "start_line": start_line,
                "end_line": end_line,
                "content": "All endpoints require Bearer tokens.",
                "score": 0.9
            }]
        })
        .to_string()
    }

    fn test_running_chat(item_dir: &Path, session_id: &str, runner: &str) -> Arc<RunningChat> {
        let hub = Arc::new(ChatHub::default());
        test_support::chat_in_a_turn(&hub, "ws", "item", session_id, item_dir, runner)
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn snapshot_waits_for_a_message_that_is_still_being_published() {
        let tmp = TempDir::new().unwrap();
        let rec =
            create_session_with_mode(tmp.path(), None, None, "codex", SessionMode::Chat).unwrap();
        let running = test_running_chat(tmp.path(), &rec.id, "codex");
        let emitter = ChatEmitter {
            running: running.clone(),
        };

        let state = running.state.lock().await;
        let (disk_locked, disk_ready) = tokio::sync::oneshot::channel();
        let (release_disk, disk_released) = std::sync::mpsc::channel();
        let disk_session = running.clone();
        let disk_holder = std::thread::spawn(move || {
            let _disk = disk_session.disk_writes.lock().unwrap();
            disk_locked.send(()).unwrap();
            let _ = disk_released.recv();
        });
        disk_ready.await.unwrap();
        let mut publish = Box::pin(async move {
            emitter
                .push_assistant_message(ChatMessage {
                    id: "assistant-message".into(),
                    role: ChatRole::Assistant,
                    blocks: vec![ChatBlock::Text {
                        text: "Final answer".into(),
                        citations: Vec::new(),
                    }],
                    created_at: now_timestamp(),
                })
                .await;
        });
        // Queue the publisher first, then let it update state while the disk
        // lock prevents it from finishing the write and sending the event.
        assert!(futures_util::poll!(&mut publish).is_pending());
        let publisher = tokio::spawn(publish);
        drop(state);
        let mut snapshot = Box::pin(running.subscribe_snapshot(None));
        let blocked = tokio::time::timeout(std::time::Duration::from_millis(250), &mut snapshot)
            .await
            .is_err();
        release_disk.send(()).unwrap();
        disk_holder.join().unwrap();

        publisher.await.unwrap();
        assert!(
            blocked,
            "snapshot captured a message before its event was sent"
        );
        let (snapshot, mut stream) = snapshot.await;
        let ChatServerEvent::Snapshot { messages, .. } = snapshot else {
            panic!("expected snapshot");
        };
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].id, "assistant-message");
        assert!(matches!(
            stream.try_recv(),
            Err(broadcast::error::TryRecvError::Empty)
        ));

        let emitter = ChatEmitter {
            running: running.clone(),
        };
        emitter.push_delta("text", "Next response").await;
        let event = parse_event(&stream.recv().await.unwrap());
        assert_eq!(event["type"], "assistant_delta");
        assert_eq!(event["delta"], "Next response");
    }

    #[tokio::test]
    async fn reconnect_replaces_missed_updates_with_one_revision() {
        use super::activity::{Activity, ActivityKind};
        let tmp = TempDir::new().unwrap();
        let rec =
            create_session_with_mode(tmp.path(), None, None, "codex", SessionMode::Chat).unwrap();
        let running = test_running_chat(tmp.path(), &rec.id, "codex");
        let emitter = ChatEmitter {
            running: running.clone(),
        };
        let mut slow = running.tx.subscribe();
        for i in 0..50 {
            emitter
                .activity(
                    "plan",
                    Activity::new(ActivityKind::Plan, "Plan", "", &i.to_string()),
                    i == 0,
                )
                .await;
        }
        assert!(matches!(
            slow.recv().await,
            Err(broadcast::error::RecvError::Lagged(_))
        ));
        let (snapshot, mut stream) = running.subscribe_snapshot(None).await;
        let ChatServerEvent::Snapshot { messages, .. } = snapshot else {
            panic!("expected snapshot")
        };
        assert_eq!(messages.len(), 1);
        assert!(
            matches!(&messages[0].blocks[0],ChatBlock::Activity{activity} if activity.revision==50 && activity.detail=="49")
        );
        emitter
            .activity(
                "plan",
                Activity::new(ActivityKind::Plan, "Plan", "completed", "done"),
                true,
            )
            .await;
        let update = parse_event(&stream.recv().await.unwrap());
        assert_eq!(update["message"]["blocks"][0]["activity"]["revision"], 51);
        let saved = load_persisted_chat_messages(tmp.path(), &rec.id);
        assert_eq!(saved.len(), 1);
        assert!(
            matches!(&saved[0].blocks[0],ChatBlock::Activity{activity} if activity.status=="completed")
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn codex_activity_survives_replay_and_child_completion() {
        for outcome in ["completed", "failed", "interrupted"] {
            check_codex_outcome(outcome).await;
        }
    }

    #[cfg(unix)]
    async fn check_codex_outcome(outcome: &str) {
        let tmp = TempDir::new().unwrap();
        let rec =
            create_session_with_mode(tmp.path(), None, None, "codex", SessionMode::Chat).unwrap();
        let running = test_running_chat(tmp.path(), &rec.id, "codex");
        let mut cfg = running.base_cfg.clone();
        cfg.seed_prompt = Some("test".into());
        let emitter = ChatEmitter {
            running: running.clone(),
        };
        let mut events = running.tx.subscribe();
        let (send, recv) = mpsc::unbounded_channel();
        // Drive the real stdio loop without credentials, network, or a model.
        let mut cmd = tokio::process::Command::new("sh");
        cmd.arg("-c").arg(r#"
read -r init
echo '{"id":1,"result":{}}'
read -r initialized
read -r models
read -r thread
echo '{"id":2,"result":{"data":[]}}'
echo '{"id":3,"result":{"thread":{"id":"parent"}}}'
read -r input
cat <<'EVENTS'
{"method":"turn/started","params":{"threadId":"parent","turn":{"id":"a"}}}
{"method":"turn/plan/updated","params":{"threadId":"parent","turnId":"a","plan":[{"step":"Check UI","status":"inProgress"}]}}
{"method":"item/completed","params":{"threadId":"parent","turnId":"a","item":{"type":"agentMessage","id":"ask","text":"Framework?","delivery":"async","questions":[{"title":"Framework?","options":["Vue","React"]}]}}}
{"method":"item/completed","params":{"threadId":"parent","turnId":"a","item":{"type":"agentMessage","id":"echo","text":"Framework?"}}}
{"method":"item/tool/requestUserInput","id":99,"params":{"threadId":"parent","questions":[]}}
{"method":"serverRequest/resolved","params":{"threadId":"parent","requestId":99}}
{"method":"item/started","params":{"threadId":"parent","turnId":"a","item":{"id":"cmd","type":"commandExecution","command":"echo ok"}}}
{"method":"item/commandExecution/outputDelta","params":{"threadId":"parent","turnId":"a","itemId":"cmd","delta":"live output"}}
{"method":"turn/completed","params":{"threadId":"child","turn":{"id":"a","status":"failed"}}}
EVENTS
sleep 0.2
cat <<'EVENTS'
{"method":"item/completed","params":{"threadId":"parent","turnId":"a","item":{"id":"cmd","type":"commandExecution","aggregatedOutput":"final output","exitCode":0}}}
{"method":"item/completed","params":{"threadId":"parent","turnId":"a","item":{"type":"collabAgentToolCall","id":"bad","tool":"spawnAgent","status":"failed"}}}
{"method":"item/started","params":{"threadId":"parent","turnId":"a","item":{"id":"pending","type":"commandExecution","command":"pending"}}}
{"method":"turn/completed","params":{"threadId":"parent","turn":{"id":"a","status":"OUTCOME"}}}
EVENTS
read -r end
"#.replace("OUTCOME",outcome));
        let driver = tokio::spawn(drivers::codex::run_app_server(cmd, cfg, emitter, recv));
        let mut progress = false;
        let mut resolved = false;
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            loop {
                let event = events.recv().await.unwrap();
                let v: serde_json::Value = serde_json::from_str(&event).unwrap();
                if v["type"] == "approval_resolved" {
                    resolved = true;
                }
                if event.contains("live output") {
                    progress = true;
                }
                if v["type"] == "turn_state" && v["active_turn"] == false {
                    break;
                }
            }
        })
        .await
        .unwrap();
        send.send(DriverCommand::Shutdown).unwrap();
        driver.await.unwrap().unwrap();
        assert!(progress && resolved);
        let messages = load_persisted_chat_messages(tmp.path(), &rec.id);
        let json = serde_json::to_string(&messages).unwrap();
        assert!(!json.contains("live output"));
        assert!(json.contains("final output"));
        assert!(json.contains("attempt:bad"));
        assert!(json.contains("Check UI"));
        assert!(!messages.iter().any(|m| m.id == "echo"));
        assert!(messages.iter().any(|m| matches!(&m.blocks[0], ChatBlock::Questions{questions,..} if questions[0].options==["Vue","React"])));
        assert!(json.contains(&format!("Turn {outcome} without a final tool result")));
        assert!(messages.iter().any(|m|matches!(&m.blocks[0],ChatBlock::Activity{activity} if activity.kind==activity::ActivityKind::Turn && activity.status==outcome)));
        assert_eq!(
            messages
                .iter()
                .filter(|m| m.id == "activity-parent:a:turn")
                .count(),
            1
        );
        let state = running.state.lock().await;
        assert!(state.pending_approvals.is_empty());
        assert_eq!(
            state.status,
            if outcome == "completed" {
                "idle"
            } else {
                outcome
            }
        );
        assert_eq!(state.messages.len(), messages.len());
    }
    #[tokio::test]
    async fn task_relaunch_restores_chat_and_saves_overflow_context() {
        let tmp = TempDir::new().unwrap();
        let rec =
            create_session_with_mode(tmp.path(), None, None, "fixture", SessionMode::Chat).unwrap();
        let previous = test_running_chat(tmp.path(), &rec.id, "fixture");
        let message = ChatMessage {
            id: "previous-progress".to_string(),
            role: ChatRole::Assistant,
            blocks: vec![ChatBlock::Text {
                text: format!(
                    "Original task progress. {}",
                    "x".repeat(handoff::DEFAULT_HANDOFF_MAX_CHARS)
                ),
                citations: Vec::new(),
            }],
            created_at: now_timestamp(),
        };
        let emitter = ChatEmitter {
            running: Arc::clone(&previous),
        };
        emitter.persist_message(&message);
        let hub = Arc::new(ChatHub::default());

        let (restarted, _turns) = relaunch_task_chat_with_turns(
            previous.base_cfg.clone(),
            hub,
            "Continue where the work stopped.".to_string(),
        )
        .await;

        let (snapshot, _) = restarted.subscribe_snapshot(None).await;
        let ChatServerEvent::Snapshot {
            messages,
            session_id,
            ..
        } = snapshot
        else {
            panic!("expected chat snapshot");
        };
        assert_eq!(session_id, rec.id);
        assert_eq!(messages.first().unwrap().id, message.id);
        let overflow = std::fs::read_to_string(session_handoff_path(tmp.path(), &rec.id)).unwrap();
        assert!(overflow.contains("Original task progress."));
        assert_eq!(
            load_persisted_chat_messages(tmp.path(), &rec.id)[0].id,
            message.id
        );
    }

    #[test]
    fn only_claude_with_a_saved_session_resumes_without_a_handoff() {
        assert!(can_resume_natively("claude", Some("agent-1")));
        assert!(!can_resume_natively("claude", None));
        assert!(!can_resume_natively("claude", Some("")));
        assert!(!can_resume_natively("codex", Some("thread-1")));
        assert!(!can_resume_natively("opencode", Some("acp-1")));
    }

    /// Uses an agent that does not exist, so no real one is started.
    #[tokio::test]
    async fn resuming_hands_over_the_saved_transcript_and_starts_the_chat_once() {
        let tmp = TempDir::new().unwrap();
        let rec =
            create_session_with_mode(tmp.path(), None, None, "other", SessionMode::Chat).unwrap();
        let previous = test_running_chat(tmp.path(), &rec.id, "other");
        let emitter = ChatEmitter {
            running: Arc::clone(&previous),
        };
        emitter.persist_message(&ChatMessage {
            id: "assistant-1".into(),
            role: ChatRole::Assistant,
            blocks: vec![ChatBlock::Text {
                text: "Earlier answer".into(),
                citations: Vec::new(),
            }],
            created_at: now_timestamp(),
        });
        let cfg = ChatLaunchConfig {
            resume: true,
            agent_session_id: Some("thread-1".into()),
            ..previous.base_cfg.clone()
        };

        let hub = Arc::new(ChatHub::default());
        let key = ChatHub::key(&cfg.workspace, &cfg.item_id, &cfg.session_id);
        let starts = std::sync::atomic::AtomicUsize::new(0);
        let open = || {
            hub.get_or_start(&key, || {
                starts.fetch_add(1, Ordering::SeqCst);
                // Give the other sockets time to look for a running chat.
                std::thread::sleep(std::time::Duration::from_millis(20));
                start_chat(cfg.clone(), Arc::clone(&hub))
            })
        };

        let runtime = tokio::runtime::Handle::current();
        let chats: Vec<_> = std::thread::scope(|scope| {
            let sockets: Vec<_> = (0..4)
                .map(|_| {
                    scope.spawn(|| {
                        let _runtime = runtime.enter();
                        open()
                    })
                })
                .collect();
            sockets.into_iter().map(|s| s.join().unwrap()).collect()
        });
        assert_eq!(starts.load(Ordering::SeqCst), 1);
        assert!(chats.iter().all(|chat| Arc::ptr_eq(chat, &chats[0])));

        let resumed = &chats[0];
        let state = resumed.state.lock().await;
        assert_eq!(state.messages.len(), 1);
        assert!(state.pending_handoff);
        assert_eq!(state.handoff_from.as_deref(), Some("other"));
    }

    #[tokio::test]
    async fn set_queued_prompts_updates_state_broadcasts_event_and_snapshots_in_order() {
        let tmp = TempDir::new().unwrap();
        let rec =
            create_session_with_mode(tmp.path(), None, None, "commandcode", SessionMode::Chat)
                .unwrap();
        let running = test_running_chat(tmp.path(), &rec.id, "commandcode");
        let emitter = ChatEmitter {
            running: Arc::clone(&running),
        };
        let mut rx = running.tx.subscribe();

        let items = vec![
            queued("prompt-2", "second", 1),
            queued("prompt-3", "third", 2),
        ];
        emitter.set_queued_prompts(items.clone()).await;

        {
            let st = running.state.lock().await;
            assert_eq!(st.queued_prompts, items);
        }

        let json = rx.try_recv().expect("expected QueueUpdated broadcast");
        let event = parse_event(&json);
        assert_eq!(event["type"], "queue_updated");
        assert_eq!(event["session_id"].as_str(), Some(rec.id.as_str()));
        let prompts = event["queued_prompts"].as_array().unwrap();
        assert_eq!(prompts.len(), 2);
        assert_eq!(prompts[0]["id"], "prompt-2");
        assert_eq!(prompts[0]["text"], "second");
        assert_eq!(prompts[0]["order"], 1);
        assert_eq!(prompts[1]["id"], "prompt-3");
        assert_eq!(prompts[1]["text"], "third");
        assert_eq!(prompts[1]["order"], 2);

        match running.subscribe_snapshot(None).await.0 {
            ChatServerEvent::Snapshot {
                session_id,
                queued_prompts,
                ..
            } => {
                assert_eq!(session_id, rec.id);
                assert_eq!(queued_prompts, items);
            }
            _ => panic!("expected Snapshot"),
        }
    }

    #[tokio::test]
    async fn switch_runner_clears_queued_prompts_and_emits_empty_queue() {
        let tmp = TempDir::new().unwrap();
        let rec =
            create_session_with_mode(tmp.path(), None, None, "commandcode", SessionMode::Chat)
                .unwrap();
        let running = test_running_chat(tmp.path(), &rec.id, "commandcode");
        let emitter = ChatEmitter {
            running: Arc::clone(&running),
        };
        emitter
            .set_queued_prompts(vec![queued("prompt-1", "first", 1)])
            .await;
        let mut rx = running.tx.subscribe();

        running
            .switch_runner("codex".to_string(), None)
            .await
            .unwrap();

        assert!(running.state.lock().await.queued_prompts.is_empty());
        let mut saw_empty_queue = false;
        while let Ok(json) = rx.try_recv() {
            let event = parse_event(&json);
            if event["type"] == "queue_updated" {
                assert_eq!(event["session_id"].as_str(), Some(rec.id.as_str()));
                assert_eq!(event["queued_prompts"], serde_json::json!([]));
                saw_empty_queue = true;
            }
        }
        assert!(
            saw_empty_queue,
            "expected empty QueueUpdated after switch_runner"
        );
    }

    #[tokio::test]
    async fn kill_clears_queued_prompts_and_emits_empty_queue() {
        let tmp = TempDir::new().unwrap();
        let rec =
            create_session_with_mode(tmp.path(), None, None, "commandcode", SessionMode::Chat)
                .unwrap();
        let running = test_running_chat(tmp.path(), &rec.id, "commandcode");
        let emitter = ChatEmitter {
            running: Arc::clone(&running),
        };
        emitter
            .set_queued_prompts(vec![queued("prompt-1", "first", 1)])
            .await;
        let mut rx = running.tx.subscribe();
        let hub = Arc::clone(&running.hub);

        assert!(hub.kill(&running.key, &running.item_dir, &running.session_id));

        let json = tokio::time::timeout(Duration::from_secs(1), rx.recv())
            .await
            .expect("timed out waiting for QueueUpdated")
            .expect("broadcast channel closed");
        let event = parse_event(&json);
        assert_eq!(event["type"], "queue_updated");
        assert_eq!(event["session_id"].as_str(), Some(rec.id.as_str()));
        assert_eq!(event["queued_prompts"], serde_json::json!([]));
        assert!(running.state.lock().await.queued_prompts.is_empty());
    }

    #[tokio::test]
    async fn current_generation_driver_exit_clears_queue_and_emits_empty() {
        let tmp = TempDir::new().unwrap();
        let rec =
            create_session_with_mode(tmp.path(), None, None, "commandcode", SessionMode::Chat)
                .unwrap();
        let running = test_running_chat(tmp.path(), &rec.id, "commandcode");
        let emitter = ChatEmitter {
            running: Arc::clone(&running),
        };
        emitter
            .set_queued_prompts(vec![queued("prompt-1", "first", 1)])
            .await;
        let mut rx = running.tx.subscribe();

        assert!(running.clear_queue_on_driver_exit(1).await);

        assert!(running.state.lock().await.queued_prompts.is_empty());
        let json = tokio::time::timeout(Duration::from_secs(1), rx.recv())
            .await
            .expect("timed out waiting for QueueUpdated")
            .expect("broadcast channel closed");
        let event = parse_event(&json);
        assert_eq!(event["type"], "queue_updated");
        assert_eq!(event["session_id"].as_str(), Some(rec.id.as_str()));
        assert_eq!(event["queued_prompts"], serde_json::json!([]));
    }

    #[tokio::test]
    async fn exiting_driver_must_recheck_generation_after_waiting_for_state() {
        let tmp = TempDir::new().unwrap();
        let rec =
            create_session_with_mode(tmp.path(), None, None, "commandcode", SessionMode::Chat)
                .unwrap();
        let running = test_running_chat(tmp.path(), &rec.id, "commandcode");
        let mut state = running.state.lock().await;
        let mut cleanup = std::pin::pin!(running.clear_queue_on_driver_exit(1));

        assert!(futures_util::poll!(&mut cleanup).is_pending());
        running.generation.fetch_add(1, Ordering::SeqCst);
        let prompts = vec![queued("prompt-2", "new runner", 1)];
        state.queued_prompts = prompts.clone();
        drop(state);

        let accepted = cleanup.await;
        assert_eq!(running.state.lock().await.queued_prompts, prompts);
        assert!(!accepted);
    }

    #[tokio::test]
    async fn stale_generation_driver_exit_does_not_clear_or_emit() {
        let tmp = TempDir::new().unwrap();
        let rec =
            create_session_with_mode(tmp.path(), None, None, "commandcode", SessionMode::Chat)
                .unwrap();
        let running = test_running_chat(tmp.path(), &rec.id, "commandcode");
        let emitter = ChatEmitter {
            running: Arc::clone(&running),
        };
        let items = vec![queued("prompt-1", "first", 1)];
        emitter.set_queued_prompts(items.clone()).await;
        let mut rx = running.tx.subscribe();
        running.generation.fetch_add(1, Ordering::SeqCst);

        assert!(!running.clear_queue_on_driver_exit(1).await);

        assert_eq!(running.state.lock().await.queued_prompts, items);
        assert!(rx.try_recv().is_err());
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
        assert_eq!(st.messages[0].role, ChatRole::System);
        assert_eq!(st.messages[1].role, ChatRole::System);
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
    fn agents_in_other_folders_find_the_config_of_this_server() {
        let here = std::env::current_dir().unwrap();
        assert_eq!(
            config_override(Some("live/config.yaml".into())),
            Some(here.join("live/config.yaml"))
        );
        assert_eq!(
            config_override(Some("/etc/engineer.yaml".into())),
            Some(PathBuf::from("/etc/engineer.yaml"))
        );
        assert_eq!(config_override(Some("".into())), None);
        assert_eq!(config_override(None), None);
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
        let wrapped = prepend_system_instruction(wire.clone(), "hello", "RULES");
        assert_eq!(
            wrapped.as_deref(),
            Some("<system_instruction>\nRULES\n</system_instruction>\nPREAMBLE\n\nhello")
        );
        assert_eq!(
            prepend_system_instruction(wire.clone(), "hello", "   "),
            wire
        );
    }

    #[tokio::test]
    async fn sends_work_item_binding_on_every_turn_and_stage_instructions_once() {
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
                id,
                text,
                wire_text,
                ..
            } => {
                assert_eq!(id, "prompt-1");
                assert_eq!(text, "first question");
                let wire_text = wire_text.unwrap();
                assert!(wire_text.starts_with("<system_instruction>\nWorkspace Context Resources:"));
                assert!(wire_text.contains("bound to work item `item` in workspace `ws`"));
                assert!(wire_text.ends_with("</system_instruction>\nfirst question"));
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
                id,
                text,
                wire_text,
                ..
            } => {
                assert_eq!(id, "prompt-2");
                assert_eq!(text, "second question");
                let wire_text = wire_text.unwrap();
                assert!(wire_text.starts_with("<system_instruction>\nThis Engineer chat is bound"));
                assert!(wire_text.contains("bound to work item `item` in workspace `ws`"));
                assert!(wire_text.ends_with("</system_instruction>\nsecond question"));
            }
            _ => panic!("expected SendPrompt"),
        }
    }

    fn shown_texts(messages: &[ChatMessage]) -> String {
        let texts = messages.iter().flat_map(|message| &message.blocks);
        texts
            .filter_map(|block| match block {
                ChatBlock::Text { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n---\n")
    }

    fn attachment(filename: &str) -> ChatAttachmentRef {
        ChatAttachmentRef {
            id: filename.to_string(),
            filename: filename.to_string(),
            mime_type: "text/plain".to_string(),
            is_image: false,
            url: String::new(),
            path: String::new(),
        }
    }

    #[tokio::test]
    async fn a_message_is_not_lost_when_the_agent_cannot_start() {
        let tmp = TempDir::new().unwrap();
        let running = test_running_chat(tmp.path(), "sess-1", "not-installed");
        running
            .send_or_report("Fix the login".into(), vec![attachment("a.txt")], None)
            .await;
        for _ in 0..100 {
            if !running.alive.load(Ordering::SeqCst) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let shown = shown_texts(&running.state.lock().await.messages);
        assert!(shown.contains("does not support Chat Mode"), "{shown}");
        assert!(shown.contains("not sent"), "{shown}");
        assert!(
            shown.contains("Fix the login") && shown.contains("a.txt"),
            "{shown}"
        );
    }

    #[tokio::test]
    async fn a_message_the_agent_took_or_the_user_removed_is_not_reported() {
        let tmp = TempDir::new().unwrap();
        let running = test_running_chat(tmp.path(), "sess-1", "claude");
        let (cmd_tx, _cmd_rx) = mpsc::unbounded_channel();
        *running.driver.lock().unwrap() = Some(ActiveDriver {
            generation: 1,
            cmd_tx,
        });
        for text in ["taken", "removed", "left"] {
            assert!(running.send_prompt(text).await);
        }
        let emitter = ChatEmitter {
            running: Arc::clone(&running),
        };
        emitter
            .push_user_message(ChatMessage {
                id: "user-1".into(),
                role: ChatRole::User,
                blocks: vec![ChatBlock::Text {
                    text: "taken".into(),
                    citations: Vec::new(),
                }],
                created_at: String::new(),
            })
            .await;
        running.forget_queued(Some("prompt-2")).await;
        running.report_unsent().await;
        running.report_unsent().await;

        let shown = shown_texts(&running.state.lock().await.messages);
        assert_eq!(shown.matches("not sent").count(), 1, "{shown}");
        assert!(shown.ends_with("left"), "{shown}");
    }

    #[tokio::test]
    async fn a_second_prompt_waits_while_the_first_starts_the_agent() {
        let tmp = TempDir::new().unwrap();
        let running = test_running_chat(tmp.path(), "sess-1", "claude");
        let lifecycle = running.driver_lifecycle.lock().await;
        let send = |text: &str| {
            let (running, text) = (Arc::clone(&running), text.to_string());
            tokio::spawn(async move { running.send_or_report(text, Vec::new(), None).await })
        };
        let first = send("first");
        tokio::task::yield_now().await;
        let second = send("second");
        tokio::time::sleep(Duration::from_millis(20)).await;

        // The agent is replaced meanwhile, so the first prompt has nobody to go to.
        let (cmd_tx, mut cmd_rx) = mpsc::unbounded_channel();
        *running.driver.lock().unwrap() = Some(ActiveDriver {
            generation: 2,
            cmd_tx,
        });
        running.generation.store(2, Ordering::SeqCst);
        drop(lifecycle);
        first.await.unwrap();
        second.await.unwrap();

        let Ok(DriverCommand::SendPrompt { text, .. }) = cmd_rx.try_recv() else {
            panic!("the second prompt was lost");
        };
        assert_eq!(text, "second");
        let shown = shown_texts(&running.state.lock().await.messages);
        assert!(
            shown.contains("not sent") && shown.contains("first"),
            "{shown}"
        );
    }

    #[tokio::test]
    async fn send_user_prompt_and_send_prompt_share_monotonic_prompt_ids() {
        let tmp = TempDir::new().unwrap();
        let rec =
            create_session_with_mode(tmp.path(), None, None, "claude", SessionMode::Chat).unwrap();
        let running = test_running_chat(tmp.path(), &rec.id, "claude");
        let (cmd_tx, mut cmd_rx) = mpsc::unbounded_channel();
        *running.driver.lock().unwrap() = Some(ActiveDriver {
            generation: 1,
            cmd_tx,
        });

        assert!(
            running
                .send_user_prompt("user message".to_string(), Vec::new())
                .await
        );
        assert!(running.send_prompt("driver prompt").await);
        assert!(
            running
                .send_user_prompt("another message".to_string(), Vec::new())
                .await
        );

        let mut ids = Vec::new();
        while let Ok(cmd) = cmd_rx.try_recv() {
            match cmd {
                DriverCommand::SendPrompt { id, .. } => ids.push(id),
                _ => panic!("expected SendPrompt"),
            }
        }
        assert_eq!(ids, vec!["prompt-1", "prompt-2", "prompt-3"]);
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
                [ChatBlock::Reasoning { text: thought }, ChatBlock::Text { text: answer, .. }] => {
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
                [ChatBlock::Text { text: answer, .. }] => assert_eq!(answer, "second answer"),
                other => panic!("unexpected blocks: {other:?}"),
            }
        }
    }

    #[tokio::test]
    async fn search_tool_hits_stream_and_attach_to_flushed_text_block() {
        let tmp = TempDir::new().unwrap();
        let rec =
            create_session_with_mode(tmp.path(), None, None, "commandcode", SessionMode::Chat)
                .unwrap();
        let running = test_running_chat(tmp.path(), &rec.id, "commandcode");
        let emitter = ChatEmitter {
            running: Arc::clone(&running),
        };
        let mut rx = running.tx.subscribe();

        let output = search_output("res-1", "auth-spec.md", 10, 18);
        emitter
            .push_tool_result(
                "call-1".to_string(),
                "mcp__engineer__search_context_resources".to_string(),
                output,
                false,
                Vec::new(),
            )
            .await;

        {
            let st = running.state.lock().await;
            assert_eq!(st.live_citations.len(), 1);
            assert_eq!(st.live_citations[0].id, 1);
            assert_eq!(st.live_citations[0].kind, ChatCitationKind::Resource);
            assert_eq!(st.live_citations[0].resource_id.as_deref(), Some("res-1"));
            assert_eq!(st.live_citations[0].title, "auth-spec.md");
            assert_eq!(st.live_citations[0].start_line, Some(10));
            assert_eq!(st.live_citations[0].end_line, Some(18));
            assert_eq!(
                st.live_citations[0].excerpt.as_deref(),
                Some("All endpoints require Bearer tokens.")
            );
            assert!(st.live_citations[0].resolvable);
        }

        match running.subscribe_snapshot(None).await.0 {
            ChatServerEvent::Snapshot { live_citations, .. } => {
                assert_eq!(live_citations.len(), 1);
                assert_eq!(live_citations[0].id, 1);
                assert_eq!(live_citations[0].resource_id.as_deref(), Some("res-1"));
            }
            _ => panic!("expected Snapshot"),
        }

        let mut saw_tool_result = false;
        let mut saw_citations_updated = false;
        while let Ok(json) = rx.try_recv() {
            let event = parse_event(&json);
            match event["type"].as_str() {
                Some("tool_result") => saw_tool_result = true,
                Some("citations_updated") => {
                    saw_citations_updated = true;
                    assert_eq!(event["citations"][0]["id"], 1);
                    assert_eq!(event["citations"][0]["kind"], "resource");
                    assert_eq!(event["citations"][0]["resource_id"], "res-1");
                }
                _ => {}
            }
        }
        assert!(saw_tool_result);
        assert!(saw_citations_updated);

        let error_output = search_output("res-2", "other.md", 1, 2);
        emitter
            .push_tool_result(
                "call-2".to_string(),
                "search_context_resources".to_string(),
                error_output,
                true,
                Vec::new(),
            )
            .await;
        {
            let st = running.state.lock().await;
            assert_eq!(st.live_citations.len(), 1);
            assert_eq!(st.live_citations[0].resource_id.as_deref(), Some("res-1"));
        }
        let mut saw_citations_updated_after_error = false;
        while let Ok(json) = rx.try_recv() {
            let event = parse_event(&json);
            if event["type"] == "citations_updated" {
                saw_citations_updated_after_error = true;
            }
        }
        assert!(!saw_citations_updated_after_error);

        let duplicate_output = search_output("res-1", "auth-spec.md", 10, 18);
        emitter
            .push_tool_result(
                "call-3".to_string(),
                "search_context_resources".to_string(),
                duplicate_output,
                false,
                Vec::new(),
            )
            .await;
        assert_eq!(running.state.lock().await.live_citations.len(), 2);

        let mut thinking = "reasoned".to_string();
        let mut text = "The API enforces OAuth [1].".to_string();
        emitter
            .flush_assistant_buffers(&mut thinking, &mut text)
            .await;

        {
            let st = running.state.lock().await;
            assert!(st.live_citations.is_empty());
            let last = st.messages.last().unwrap();
            match &last.blocks[..] {
                [ChatBlock::Reasoning { text: thought }, ChatBlock::Text { text, citations }] => {
                    assert_eq!(thought, "reasoned");
                    assert_eq!(text, "The API enforces OAuth [1].");
                    assert_eq!(citations.len(), 2);
                    assert_eq!(citations[0].id, 1);
                    assert_eq!(citations[0].kind, ChatCitationKind::Resource);
                    assert_eq!(citations[0].resource_id.as_deref(), Some("res-1"));
                    assert_eq!(citations[0].title, "auth-spec.md");
                    assert_eq!(citations[0].start_line, Some(10));
                    assert_eq!(citations[0].end_line, Some(18));
                    assert_eq!(
                        citations[0].excerpt.as_deref(),
                        Some("All endpoints require Bearer tokens.")
                    );
                    assert!(citations[0].resolvable);
                }
                other => panic!("unexpected blocks: {other:?}"),
            }
        }

        let persisted = load_persisted_chat_messages(tmp.path(), &rec.id);
        let persisted_citations = persisted
            .iter()
            .rev()
            .find_map(|message| {
                message.blocks.iter().find_map(|block| match block {
                    ChatBlock::Text { citations, .. } if !citations.is_empty() => {
                        Some(citations.clone())
                    }
                    _ => None,
                })
            })
            .expect("expected persisted text block with citations");
        assert_eq!(persisted_citations.len(), 2);
        assert_eq!(persisted_citations[0].resource_id.as_deref(), Some("res-1"));
        assert_eq!(
            persisted_citations[0].excerpt.as_deref(),
            Some("All endpoints require Bearer tokens.")
        );

        let next_output = search_output("res-3", "next.md", 4, 6);
        emitter
            .push_tool_result(
                "call-4".to_string(),
                "search_context_resources".to_string(),
                next_output,
                false,
                Vec::new(),
            )
            .await;
        {
            let st = running.state.lock().await;
            assert_eq!(st.live_citations.len(), 1);
            assert_eq!(st.live_citations[0].id, 1);
            assert_eq!(st.live_citations[0].resource_id.as_deref(), Some("res-3"));
        }

        let mut next_thinking = String::new();
        let mut next_text = "Next [1].".to_string();
        emitter
            .flush_assistant_buffers(&mut next_thinking, &mut next_text)
            .await;
        {
            let st = running.state.lock().await;
            assert!(st.live_citations.is_empty());
            let last = st.messages.last().unwrap();
            match &last.blocks[..] {
                [ChatBlock::Text { text, citations }] => {
                    assert_eq!(text, "Next [1].");
                    assert_eq!(citations.len(), 1);
                    assert_eq!(citations[0].id, 1);
                    assert_eq!(citations[0].resource_id.as_deref(), Some("res-3"));
                }
                other => panic!("unexpected blocks: {other:?}"),
            }
        }
    }

    #[tokio::test]
    async fn explicit_resource_and_code_markers_survive_intermediate_messages() {
        let tmp = TempDir::new().unwrap();
        let rec =
            create_session_with_mode(tmp.path(), None, None, "commandcode", SessionMode::Chat)
                .unwrap();
        let running = test_running_chat(tmp.path(), &rec.id, "commandcode");
        let emitter = ChatEmitter {
            running: Arc::clone(&running),
        };

        let mut first: serde_json::Value =
            serde_json::from_str(&search_output("res-1", "auth.md", 1, 4)).unwrap();
        first["hits"][0]["citation_marker"] = serde_json::json!("[cite:aaaa-0]");
        let mut later: serde_json::Value =
            serde_json::from_str(&search_output("res-2", "delivery.md", 4, 9)).unwrap();
        later["hits"][0]["citation_marker"] = serde_json::json!("[cite:bbbb-1]");
        let mut repeated = first["hits"][0].clone();
        repeated["citation_marker"] = serde_json::json!("[cite:bbbb-0]");
        later["hits"].as_array_mut().unwrap().insert(0, repeated);

        let code = serde_json::json!({
            "citation_marker": "[cite:cccc]",
            "code_source": {
                "path": "/repo/src/lib.rs",
                "start_line": 9,
                "end_line": 12,
                "symbol": "deliver",
                "excerpt": "fn deliver() {}"
            }
        });
        let wrapped_code = serde_json::json!({
            "content": [{"type": "text", "text": code.to_string()}],
            "isError": false
        });
        // A runner may deliver parallel search results in the opposite order.
        for (id, name, result) in [
            ("call-2", "search_context_resources", later),
            ("call-1", "search_context_resources", first),
            ("call-3", "mcp__engineer__cite_code", wrapped_code),
        ] {
            emitter
                .push_tool_result(
                    id.into(),
                    name.into(),
                    result.to_string(),
                    false,
                    Vec::new(),
                )
                .await;
        }

        for text in [
            "I checked the sources.",
            "Delivery is described here [cite:bbbb-1] and implemented here [cite:cccc].",
        ] {
            let mut thinking = String::new();
            let mut text = text.to_string();
            emitter
                .flush_assistant_buffers(&mut thinking, &mut text)
                .await;
        }

        let messages = load_persisted_chat_messages(tmp.path(), &rec.id);
        let [ChatBlock::Text { citations, .. }] = messages.last().unwrap().blocks.as_slice() else {
            panic!("expected a text block");
        };
        assert_eq!(citations.len(), 2);
        assert_eq!(citations[0].resource_id.as_deref(), Some("res-2"));
        assert_eq!(
            citations[0].citation_marker.as_deref(),
            Some("[cite:bbbb-1]")
        );
        let code = &citations[1];
        assert_eq!(code.kind, ChatCitationKind::Code);
        assert_eq!(code.path.as_deref(), Some("/repo/src/lib.rs"));
        assert_eq!(code.symbol.as_deref(), Some("deliver"));
        assert_eq!(code.excerpt.as_deref(), Some("fn deliver() {}"));
        assert_eq!((code.start_line, code.end_line), (Some(9), Some(12)));
        assert!(code.resolvable);

        emitter.set_turn_active(false, "idle").await;
        assert!(running.state.lock().await.live_citations.is_empty());
    }

    #[tokio::test]
    async fn live_citations_reset_on_user_message_runner_switch_turn_end_and_assistant_message() {
        let tmp = TempDir::new().unwrap();
        let rec =
            create_session_with_mode(tmp.path(), None, None, "commandcode", SessionMode::Chat)
                .unwrap();
        let running = test_running_chat(tmp.path(), &rec.id, "commandcode");
        let emitter = ChatEmitter {
            running: Arc::clone(&running),
        };
        let output = search_output("res-1", "auth-spec.md", 10, 18);

        emitter
            .push_tool_result(
                "call-1".to_string(),
                "search_context_resources".to_string(),
                output.clone(),
                false,
                Vec::new(),
            )
            .await;
        assert_eq!(running.state.lock().await.live_citations.len(), 1);
        emitter
            .push_user_message(ChatMessage {
                id: "user-1".to_string(),
                role: ChatRole::User,
                blocks: vec![ChatBlock::Text {
                    text: "hello".to_string(),
                    citations: Vec::new(),
                }],
                created_at: now_timestamp(),
            })
            .await;
        assert!(running.state.lock().await.live_citations.is_empty());

        emitter
            .push_tool_result(
                "call-2".to_string(),
                "search_context_resources".to_string(),
                output.clone(),
                false,
                Vec::new(),
            )
            .await;
        assert_eq!(running.state.lock().await.live_citations.len(), 1);
        running
            .switch_runner("codex".to_string(), None)
            .await
            .unwrap();
        assert!(running.state.lock().await.live_citations.is_empty());

        emitter
            .push_tool_result(
                "call-3".to_string(),
                "search_context_resources".to_string(),
                output.clone(),
                false,
                Vec::new(),
            )
            .await;
        assert_eq!(running.state.lock().await.live_citations.len(), 1);
        emitter.set_turn_active(false, "idle").await;
        assert!(running.state.lock().await.live_citations.is_empty());

        emitter
            .push_tool_result(
                "call-4".to_string(),
                "search_context_resources".to_string(),
                output,
                false,
                Vec::new(),
            )
            .await;
        emitter
            .push_assistant_message(ChatMessage {
                id: "asst-direct".to_string(),
                role: ChatRole::Assistant,
                blocks: vec![ChatBlock::Text {
                    text: "See [1].".to_string(),
                    citations: Vec::new(),
                }],
                created_at: now_timestamp(),
            })
            .await;
        {
            let st = running.state.lock().await;
            assert!(st.live_citations.is_empty());
            let last = st.messages.last().unwrap();
            match &last.blocks[..] {
                [ChatBlock::Text { citations, .. }] => {
                    assert_eq!(citations.len(), 1);
                    assert_eq!(citations[0].id, 1);
                    assert_eq!(citations[0].resource_id.as_deref(), Some("res-1"));
                }
                other => panic!("unexpected blocks: {other:?}"),
            }
        }
    }
}
