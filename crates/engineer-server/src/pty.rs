use std::collections::{HashMap, VecDeque};
use std::fs::OpenOptions;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use axum::extract::ws::{Message, WebSocket};
use chrono::Utc;
use engineer_core::sessions::{mark_session_closed, session_log_path};
use futures_util::{SinkExt, StreamExt};
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ClientMsg {
    Input { data: String },
    Resize { cols: u16, rows: u16 },
}

/// Launch configuration for a work item PTY session.
pub struct PtyLaunchConfig {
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
    pub sql_mcp_enabled: bool,
    pub sql_mcp_internal: bool,
}

pub struct RunningPty {
    writer: Mutex<Box<dyn Write + Send>>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    child: Mutex<Box<dyn portable_pty::Child + Send + Sync>>,
    tx: broadcast::Sender<Vec<u8>>,
    log_path: PathBuf,
    alive: AtomicBool,
}

#[derive(Default)]
pub struct SessionHub {
    sessions: Mutex<HashMap<String, Arc<RunningPty>>>,
}

impl SessionHub {
    pub fn key(workspace: &str, item_id: &str, session_id: &str) -> String {
        format!("{workspace}:{item_id}:{session_id}")
    }

    pub fn get(&self, key: &str) -> Option<Arc<RunningPty>> {
        let guard = self.sessions.lock().ok()?;
        guard
            .get(key)
            .filter(|s| s.alive.load(Ordering::SeqCst))
            .cloned()
    }

    pub fn is_alive(&self, key: &str) -> bool {
        self.get(key).is_some()
    }

    pub fn insert(&self, key: String, pty: Arc<RunningPty>) {
        if let Ok(mut guard) = self.sessions.lock() {
            guard.insert(key, pty);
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
        if let Some(running) = entry {
            running.alive.store(false, Ordering::SeqCst);
            if let Ok(mut child) = running.child.lock() {
                let _ = child.kill();
            }
            let _ = mark_session_closed(item_dir, session_id);
            return true;
        }
        let _ = mark_session_closed(item_dir, session_id);
        false
    }
}

/// Attaches a WebSocket to an existing `RunningPty` in `SessionHub`.
pub async fn attach_pty_socket(socket: WebSocket, running: Arc<RunningPty>, session_id: String) {
    let (mut ws_tx, mut ws_rx) = socket.split();
    let mut rx = running.tx.subscribe();
    let attached = serde_json::json!({ "session_id": session_id });
    if ws_tx
        .send(Message::Text(attached.to_string().into()))
        .await
        .is_err()
    {
        return;
    }

    // Replay existing raw session log bytes so the user sees full prior output.
    if let Ok(existing) = std::fs::read(&running.log_path) {
        if !existing.is_empty() {
            for chunk in existing.chunks(16 * 1024) {
                if ws_tx
                    .send(Message::Binary(chunk.to_vec().into()))
                    .await
                    .is_err()
                {
                    return;
                }
            }
        }
    }

    let send_task = tokio::spawn(async move {
        loop {
            match rx.recv().await {
                Ok(bytes) => {
                    if ws_tx.send(Message::Binary(bytes.into())).await.is_err() {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    });

    while let Some(Ok(msg)) = ws_rx.next().await {
        match msg {
            Message::Text(txt) => {
                if let Ok(parsed) = serde_json::from_str::<ClientMsg>(&txt) {
                    match parsed {
                        ClientMsg::Input { data } => {
                            if let Ok(mut w) = running.writer.lock() {
                                let _ = w.write_all(data.as_bytes());
                                let _ = w.flush();
                            }
                        }
                        ClientMsg::Resize { cols, rows } => {
                            if let Ok(m) = running.master.lock() {
                                let _ = m.resize(PtySize {
                                    rows,
                                    cols,
                                    pixel_width: 0,
                                    pixel_height: 0,
                                });
                            }
                        }
                    }
                }
            }
            Message::Close(_) => break,
            _ => {}
        }
    }

    // Detach only: keep child process running in SessionHub.
    send_task.abort();
}

/// Spawns a new interactive `portable-pty` session registered in `SessionHub` and attaches the socket.
pub async fn handle_pty_socket(mut socket: WebSocket, cfg: PtyLaunchConfig, hub: Arc<SessionHub>) {
    let pty_system = native_pty_system();
    let pair = match pty_system.openpty(PtySize {
        rows: 24,
        cols: 100,
        pixel_width: 0,
        pixel_height: 0,
    }) {
        Ok(p) => p,
        Err(e) => {
            let err_msg = format!("\r\n\x1b[31m[engineer] failed to open PTY: {e}\x1b[0m\r\n");
            let _ = socket
                .send(Message::Binary(err_msg.into_bytes().into()))
                .await;
            let _ = mark_session_closed(&cfg.item_dir, &cfg.session_id);
            return;
        }
    };

    let mut cmd = build_runner_command(&cfg);
    let child = match pair.slave.spawn_command(cmd.take_cmd()) {
        Ok(c) => c,
        Err(e) => {
            let err_msg = format!(
                "\r\n\x1b[31m[engineer] failed to spawn '{}': {e}\x1b[0m\r\n",
                cfg.runner
            );
            let _ = socket
                .send(Message::Binary(err_msg.into_bytes().into()))
                .await;
            let _ = mark_session_closed(&cfg.item_dir, &cfg.session_id);
            return;
        }
    };
    drop(pair.slave);

    let mut reader = match pair.master.try_clone_reader() {
        Ok(r) => r,
        Err(e) => {
            let err_msg =
                format!("\r\n\x1b[31m[engineer] failed to attach PTY reader: {e}\x1b[0m\r\n");
            let _ = socket
                .send(Message::Binary(err_msg.into_bytes().into()))
                .await;
            let _ = mark_session_closed(&cfg.item_dir, &cfg.session_id);
            return;
        }
    };
    let writer = match pair.master.take_writer() {
        Ok(w) => w,
        Err(e) => {
            let err_msg =
                format!("\r\n\x1b[31m[engineer] failed to attach PTY writer: {e}\x1b[0m\r\n");
            let _ = socket
                .send(Message::Binary(err_msg.into_bytes().into()))
                .await;
            let _ = mark_session_closed(&cfg.item_dir, &cfg.session_id);
            return;
        }
    };

    let (tx, _rx) = broadcast::channel::<Vec<u8>>(256);
    let log_path = session_log_path(&cfg.item_dir, &cfg.session_id);
    let key = SessionHub::key(&cfg.workspace, &cfg.item_id, &cfg.session_id);

    let running = Arc::new(RunningPty {
        writer: Mutex::new(writer),
        master: Mutex::new(pair.master),
        child: Mutex::new(child),
        tx: tx.clone(),
        log_path: log_path.clone(),
        alive: AtomicBool::new(true),
    });

    hub.insert(key.clone(), Arc::clone(&running));

    let running_reader = Arc::clone(&running);
    let hub_reader = Arc::clone(&hub);
    let item_dir_reader = cfg.item_dir.clone();
    let session_id_reader = cfg.session_id.clone();

    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        let mut log_file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .ok();
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let chunk = buf[..n].to_vec();
                    if let Some(f) = &mut log_file {
                        let _ = f.write_all(&chunk);
                        let _ = f.flush();
                    }
                    let _ = tx.send(chunk);
                }
            }
        }
        running_reader.alive.store(false, Ordering::SeqCst);
        if let Ok(mut guard) = running_reader.child.lock() {
            let _ = guard.wait();
        }
        let _ = mark_session_closed(&item_dir_reader, &session_id_reader);
        hub_reader.remove(&key);
    });

    attach_pty_socket(socket, running, cfg.session_id).await;
}

struct RunnerWrapper(CommandBuilder);

impl RunnerWrapper {
    fn take_cmd(&mut self) -> CommandBuilder {
        std::mem::replace(&mut self.0, CommandBuilder::new("sh"))
    }
}

fn add_context_dirs(cmd: &mut CommandBuilder, cfg: &PtyLaunchConfig) {
    for dir in std::iter::once(&cfg.item_dir).chain(&cfg.extra_source_dirs) {
        if *dir != cfg.cwd {
            cmd.arg("--add-dir");
            cmd.arg(dir);
        }
    }
}

fn build_runner_command(cfg: &PtyLaunchConfig) -> RunnerWrapper {
    let mut cmd = match cfg.runner.as_str() {
        "codex" => {
            let mut c = CommandBuilder::new("codex");
            if cfg.resume {
                c.arg("resume");
                c.arg("--last");
            }
            add_context_dirs(&mut c, cfg);
            if !cfg.resume {
                if let Some(prompt) = &cfg.seed_prompt {
                    c.arg(prompt);
                }
            }
            c
        }
        "claude" => {
            let mut c = CommandBuilder::new("claude");
            if cfg.resume {
                c.arg("--continue");
            }
            add_context_dirs(&mut c, cfg);
            if !cfg.resume {
                if let Some(prompt) = &cfg.seed_prompt {
                    c.arg(prompt);
                }
            }
            c
        }
        "agy" => {
            let mut c = CommandBuilder::new("agy");
            if cfg.resume {
                c.arg("--continue");
            }
            add_context_dirs(&mut c, cfg);
            if !cfg.resume {
                if let Some(prompt) = &cfg.seed_prompt {
                    c.arg("-i");
                    c.arg(prompt);
                }
            }
            c
        }
        "opencode" => {
            let mut c = CommandBuilder::new("opencode");
            if cfg.resume {
                c.arg("--continue");
            }
            if !cfg.resume {
                if let Some(prompt) = &cfg.seed_prompt {
                    c.arg("--prompt");
                    c.arg(prompt);
                }
            }
            c
        }
        "deepseek" => {
            let mut c = CommandBuilder::new("deepseek");
            if cfg.resume {
                c.arg("--continue");
            }
            if !cfg.resume {
                if let Some(prompt) = &cfg.seed_prompt {
                    c.arg(prompt);
                }
            }
            c
        }
        "commandcode" => {
            let mut c = CommandBuilder::new("command-code");
            if cfg.resume {
                c.arg("--continue");
            }
            add_context_dirs(&mut c, cfg);
            if !cfg.resume {
                if let Some(prompt) = &cfg.seed_prompt {
                    c.arg(prompt);
                }
            }
            c
        }
        _ => {
            let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
            CommandBuilder::new(shell)
        }
    };

    cmd.cwd(&cfg.cwd);
    cmd.env("TERM", "xterm-256color");
    cmd.env("ENGINEER_WORKSPACE", &cfg.workspace);
    cmd.env("ENGINEER_ARTIFACTS_DIR", &cfg.artifacts_dir);
    cmd.env("ENGINEER_ITEM", &cfg.item_id);
    if let Some(stage) = &cfg.stage {
        cmd.env("ENGINEER_STAGE", stage);
    } else {
        cmd.env_remove("ENGINEER_STAGE");
    }
    cmd.env("ENGINEER_SESSION_ID", &cfg.session_id);
    cmd.env(
        "ENGINEER_SQL_MCP_ENABLED",
        if cfg.sql_mcp_enabled { "1" } else { "0" },
    );
    cmd.env(
        "ENGINEER_SQL_MCP_INTERNAL",
        if cfg.sql_mcp_internal { "1" } else { "0" },
    );
    RunnerWrapper(cmd)
}

const MAX_TERMINAL_SCROLLBACK_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone, Serialize)]
pub struct TerminalInfo {
    pub id: String,
    pub workspace: String,
    pub title: String,
    pub cwd: PathBuf,
    pub created_at: String,
    pub alive: bool,
}

pub struct TerminalLaunchConfig {
    pub workspace: String,
    pub id: String,
    pub title: String,
    pub cwd: PathBuf,
}

struct TerminalScrollback {
    bytes: VecDeque<u8>,
    max_bytes: usize,
}

impl TerminalScrollback {
    fn new(max_bytes: usize) -> Self {
        Self {
            bytes: VecDeque::new(),
            max_bytes,
        }
    }

    fn push(&mut self, chunk: &[u8]) {
        if chunk.len() >= self.max_bytes {
            self.bytes.clear();
            let start = chunk.len() - self.max_bytes;
            self.bytes.extend(&chunk[start..]);
            return;
        }
        let overflow = (self.bytes.len() + chunk.len()).saturating_sub(self.max_bytes);
        if overflow > 0 {
            self.bytes.drain(..overflow);
        }
        self.bytes.extend(chunk);
    }

    fn snapshot(&self) -> Vec<u8> {
        let (a, b) = self.bytes.as_slices();
        let mut out = Vec::with_capacity(a.len() + b.len());
        out.extend_from_slice(a);
        out.extend_from_slice(b);
        out
    }
}

pub struct RunningTerminal {
    pub id: String,
    pub workspace: String,
    pub title: String,
    pub cwd: PathBuf,
    pub created_at: String,
    writer: Mutex<Box<dyn Write + Send>>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    child: Mutex<Box<dyn portable_pty::Child + Send + Sync>>,
    tx: broadcast::Sender<Vec<u8>>,
    scrollback: Mutex<TerminalScrollback>,
    alive: AtomicBool,
}

impl RunningTerminal {
    pub fn info(&self) -> TerminalInfo {
        TerminalInfo {
            id: self.id.clone(),
            workspace: self.workspace.clone(),
            title: self.title.clone(),
            cwd: self.cwd.clone(),
            created_at: self.created_at.clone(),
            alive: self.alive.load(Ordering::SeqCst),
        }
    }
}

#[derive(Default)]
pub struct TerminalHub {
    terminals: Mutex<HashMap<String, Arc<RunningTerminal>>>,
}

impl TerminalHub {
    pub fn key(workspace: &str, id: &str) -> String {
        format!("{workspace}:{id}")
    }

    pub fn get(&self, workspace: &str, id: &str) -> Option<Arc<RunningTerminal>> {
        let key = Self::key(workspace, id);
        let guard = self.terminals.lock().ok()?;
        guard
            .get(&key)
            .filter(|t| t.alive.load(Ordering::SeqCst))
            .cloned()
    }

    pub fn list_for_workspace(&self, workspace: &str) -> Vec<TerminalInfo> {
        let Ok(guard) = self.terminals.lock() else {
            return Vec::new();
        };
        let mut items: Vec<TerminalInfo> = guard
            .values()
            .filter(|t| t.workspace == workspace && t.alive.load(Ordering::SeqCst))
            .map(|t| t.info())
            .collect();
        items.sort_by(|a, b| {
            a.created_at
                .cmp(&b.created_at)
                .then_with(|| a.id.cmp(&b.id))
        });
        items
    }

    pub fn insert(&self, term: Arc<RunningTerminal>) {
        let key = Self::key(&term.workspace, &term.id);
        if let Ok(mut guard) = self.terminals.lock() {
            guard.insert(key, term);
        }
    }

    pub fn remove(&self, workspace: &str, id: &str) {
        let key = Self::key(workspace, id);
        if let Ok(mut guard) = self.terminals.lock() {
            guard.remove(&key);
        }
    }

    pub fn kill(&self, workspace: &str, id: &str) -> bool {
        let key = Self::key(workspace, id);
        let entry = if let Ok(mut guard) = self.terminals.lock() {
            guard.remove(&key)
        } else {
            None
        };
        if let Some(running) = entry {
            running.alive.store(false, Ordering::SeqCst);
            if let Ok(mut child) = running.child.lock() {
                let _ = child.kill();
            }
            return true;
        }
        false
    }
}

pub async fn attach_terminal_socket(socket: WebSocket, running: Arc<RunningTerminal>) {
    let (mut ws_tx, mut ws_rx) = socket.split();
    let mut rx = running.tx.subscribe();
    let ready = serde_json::json!({
        "type": "ready",
        "terminal": running.info(),
    });
    if ws_tx
        .send(Message::Text(ready.to_string().into()))
        .await
        .is_err()
    {
        return;
    }

    let snapshot = running
        .scrollback
        .lock()
        .map(|s| s.snapshot())
        .unwrap_or_default();
    if !snapshot.is_empty() {
        for chunk in snapshot.chunks(16 * 1024) {
            if ws_tx
                .send(Message::Binary(chunk.to_vec().into()))
                .await
                .is_err()
            {
                return;
            }
        }
    }

    let send_task = tokio::spawn(async move {
        loop {
            match rx.recv().await {
                Ok(bytes) => {
                    if ws_tx.send(Message::Binary(bytes.into())).await.is_err() {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    });

    while let Some(Ok(msg)) = ws_rx.next().await {
        match msg {
            Message::Text(txt) => {
                if let Ok(parsed) = serde_json::from_str::<ClientMsg>(&txt) {
                    match parsed {
                        ClientMsg::Input { data } => {
                            if let Ok(mut w) = running.writer.lock() {
                                let _ = w.write_all(data.as_bytes());
                                let _ = w.flush();
                            }
                        }
                        ClientMsg::Resize { cols, rows } => {
                            if let Ok(m) = running.master.lock() {
                                let _ = m.resize(PtySize {
                                    rows,
                                    cols,
                                    pixel_width: 0,
                                    pixel_height: 0,
                                });
                            }
                        }
                    }
                }
            }
            Message::Close(_) => break,
            _ => {}
        }
    }

    send_task.abort();
}

pub async fn handle_terminal_socket(
    mut socket: WebSocket,
    cfg: TerminalLaunchConfig,
    hub: Arc<TerminalHub>,
) {
    let pty_system = native_pty_system();
    let pair = match pty_system.openpty(PtySize {
        rows: 24,
        cols: 80,
        pixel_width: 0,
        pixel_height: 0,
    }) {
        Ok(p) => p,
        Err(e) => {
            let err_msg =
                format!("\r\n\x1b[31m[engineer] failed to open terminal PTY: {e}\x1b[0m\r\n");
            let _ = socket
                .send(Message::Binary(err_msg.into_bytes().into()))
                .await;
            return;
        }
    };

    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
    let mut cmd = CommandBuilder::new(&shell);
    cmd.arg("-l");
    cmd.cwd(&cfg.cwd);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");

    let child = match pair.slave.spawn_command(cmd) {
        Ok(c) => c,
        Err(e) => {
            let err_msg =
                format!("\r\n\x1b[31m[engineer] failed to spawn '{shell}': {e}\x1b[0m\r\n");
            let _ = socket
                .send(Message::Binary(err_msg.into_bytes().into()))
                .await;
            return;
        }
    };
    drop(pair.slave);

    let mut reader = match pair.master.try_clone_reader() {
        Ok(r) => r,
        Err(e) => {
            let err_msg =
                format!("\r\n\x1b[31m[engineer] failed to attach terminal reader: {e}\x1b[0m\r\n");
            let _ = socket
                .send(Message::Binary(err_msg.into_bytes().into()))
                .await;
            return;
        }
    };
    let writer = match pair.master.take_writer() {
        Ok(w) => w,
        Err(e) => {
            let err_msg =
                format!("\r\n\x1b[31m[engineer] failed to attach terminal writer: {e}\x1b[0m\r\n");
            let _ = socket
                .send(Message::Binary(err_msg.into_bytes().into()))
                .await;
            return;
        }
    };

    let (tx, _rx) = broadcast::channel::<Vec<u8>>(256);
    let created_at = Utc::now().to_rfc3339();
    let workspace = cfg.workspace.clone();
    let id = cfg.id.clone();

    let running = Arc::new(RunningTerminal {
        id: id.clone(),
        workspace: workspace.clone(),
        title: cfg.title,
        cwd: cfg.cwd,
        created_at,
        writer: Mutex::new(writer),
        master: Mutex::new(pair.master),
        child: Mutex::new(child),
        tx: tx.clone(),
        scrollback: Mutex::new(TerminalScrollback::new(MAX_TERMINAL_SCROLLBACK_BYTES)),
        alive: AtomicBool::new(true),
    });

    hub.insert(Arc::clone(&running));

    let running_reader = Arc::clone(&running);
    let hub_reader = Arc::clone(&hub);

    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let chunk = buf[..n].to_vec();
                    if let Ok(mut sb) = running_reader.scrollback.lock() {
                        sb.push(&chunk);
                    }
                    let _ = tx.send(chunk);
                }
            }
        }
        running_reader.alive.store(false, Ordering::SeqCst);
        if let Ok(mut guard) = running_reader.child.lock() {
            let _ = guard.wait();
        }
        hub_reader.remove(&workspace, &id);
    });

    attach_terminal_socket(socket, running).await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn base_cfg(runner: &str, resume: bool) -> PtyLaunchConfig {
        PtyLaunchConfig {
            workspace: "ws".into(),
            cwd: PathBuf::from("/tmp/repo"),
            runner: runner.into(),
            session_id: "sess-1".into(),
            item_id: "item-1".into(),
            stage: Some("dev".into()),
            item_dir: PathBuf::from("/tmp/item"),
            artifacts_dir: PathBuf::from("/tmp/artifacts"),
            extra_source_dirs: Vec::new(),
            seed_prompt: Some("hello world".into()),
            resume,
            sql_mcp_enabled: false,
            sql_mcp_internal: false,
        }
    }

    fn argv(cfg: &PtyLaunchConfig) -> Vec<String> {
        build_runner_command(cfg)
            .0
            .get_argv()
            .iter()
            .map(|s| s.to_string_lossy().into_owned())
            .collect()
    }

    #[test]
    fn opencode_fresh_and_resume_commands() {
        assert_eq!(
            argv(&base_cfg("opencode", false)),
            vec!["opencode", "--prompt", "hello world"]
        );
        assert_eq!(
            argv(&base_cfg("opencode", true)),
            vec!["opencode", "--continue"]
        );
    }

    #[test]
    fn deepseek_fresh_and_resume_commands() {
        assert_eq!(
            argv(&base_cfg("deepseek", false)),
            vec!["deepseek", "hello world"]
        );
        assert_eq!(
            argv(&base_cfg("deepseek", true)),
            vec!["deepseek", "--continue"]
        );
    }

    #[test]
    fn commandcode_fresh_and_resume_commands() {
        assert_eq!(
            argv(&base_cfg("commandcode", false)),
            vec!["command-code", "--add-dir", "/tmp/item", "hello world"]
        );
        assert_eq!(
            argv(&base_cfg("commandcode", true)),
            vec!["command-code", "--continue", "--add-dir", "/tmp/item"]
        );
    }

    #[test]
    fn terminal_scrollback_caps_bytes() {
        let mut buf = TerminalScrollback::new(10);
        buf.push(b"123456");
        buf.push(b"7890abcd");
        assert_eq!(buf.snapshot(), b"567890abcd");
    }

    #[test]
    fn terminal_hub_key_is_scoped_by_workspace() {
        assert_eq!(TerminalHub::key("eng", "t-1"), "eng:t-1");
        assert_ne!(
            TerminalHub::key("ws-a", "t-1"),
            TerminalHub::key("ws-b", "t-1")
        );
    }
}
