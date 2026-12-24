use std::path::{Path, PathBuf};
use std::sync::Mutex;

use chrono::Local;
use serde::{Deserialize, Serialize};

use crate::error::{EngineerError, Result};
use crate::state::Stage;

static SESSION_INDEX_LOCK: Mutex<()> = Mutex::new(());

/// Lifecycle status of a Work Item agent/terminal session.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SessionStatus {
    Running,
    Closed,
}

/// Execution mode of a Work Item agent session.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SessionMode {
    #[default]
    Terminal,
    Chat,
}

/// Persistent metadata for a single session bound to a Work Item.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SessionRecord {
    pub id: String,
    pub stage: Option<Stage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ticket: Option<String>,
    pub runner: String,
    pub created_at: String,
    pub status: SessionStatus,
    pub log_file: String,
    #[serde(default)]
    pub mode: SessionMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// Where `title` came from: `"agent"` (upstream agent's own session title)
    /// or `"user"` (derived from the first user message). Agent titles win.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title_source: Option<String>,
    /// Upstream agent session/thread ID (Claude session UUID, Codex thread ID,
    /// ACP session ID) used to resolve the agent's real title from its store.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub purpose: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking_level: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approval_level: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub archived: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub empty: bool,
}

/// Lists all recorded sessions for a Work Item, newest first.
pub fn list_sessions(item_dir: &Path) -> Result<Vec<SessionRecord>> {
    let _guard = SESSION_INDEX_LOCK.lock().unwrap();
    let index_path = item_dir.join("sessions").join("index.json");
    if !index_path.exists() {
        return Ok(Vec::new());
    }
    let raw = std::fs::read_to_string(&index_path).map_err(|source| EngineerError::Io {
        path: index_path.clone(),
        source,
    })?;
    let mut records: Vec<SessionRecord> =
        serde_json::from_str(&raw).map_err(|e| EngineerError::CommandFailed {
            cmd: "parse sessions/index.json".to_string(),
            reason: e.to_string(),
        })?;
    records.reverse();
    Ok(records)
}

/// Creates and persists a new terminal session record with its launch scope.
pub fn create_session(
    item_dir: &Path,
    stage: Option<Stage>,
    ticket: Option<String>,
    runner: &str,
) -> Result<SessionRecord> {
    create_session_with_mode(item_dir, stage, ticket, runner, SessionMode::Terminal)
}

/// Creates and persists a new session record with an explicit execution mode.
pub fn create_session_with_mode(
    item_dir: &Path,
    stage: Option<Stage>,
    ticket: Option<String>,
    runner: &str,
    mode: SessionMode,
) -> Result<SessionRecord> {
    create_session_with_metadata(item_dir, stage, ticket, runner, mode, None, None)
}

/// Creates and persists a new session record with optional display title and purpose.
pub fn create_session_with_metadata(
    item_dir: &Path,
    stage: Option<Stage>,
    ticket: Option<String>,
    runner: &str,
    mode: SessionMode,
    title: Option<String>,
    purpose: Option<String>,
) -> Result<SessionRecord> {
    let _guard = SESSION_INDEX_LOCK.lock().unwrap();
    let sessions_dir = item_dir.join("sessions");
    std::fs::create_dir_all(&sessions_dir).map_err(|source| EngineerError::Io {
        path: sessions_dir.clone(),
        source,
    })?;

    let index_path = sessions_dir.join("index.json");
    let mut existing = if index_path.exists() {
        let raw = std::fs::read_to_string(&index_path).map_err(|source| EngineerError::Io {
            path: index_path.clone(),
            source,
        })?;
        serde_json::from_str::<Vec<SessionRecord>>(&raw).unwrap_or_default()
    } else {
        Vec::new()
    };

    let next_num = existing
        .iter()
        .filter_map(|record| session_number(&record.id))
        .max()
        .unwrap_or(0)
        .max(deleted_session_number(&sessions_dir)?)
        + 1;
    let id = format!("sess-{next_num:03}");
    let log_file = match mode {
        SessionMode::Terminal => format!("{id}.log"),
        SessionMode::Chat => format!("{id}.chat.jsonl"),
    };
    let record = SessionRecord {
        id,
        stage,
        ticket,
        runner: runner.to_string(),
        created_at: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        status: SessionStatus::Running,
        log_file: log_file.clone(),
        mode,
        title,
        title_source: None,
        agent_session_id: None,
        purpose,
        model: None,
        thinking_level: None,
        approval_level: None,
        archived: false,
        empty: false,
    };

    let log_path = sessions_dir.join(&log_file);
    std::fs::write(&log_path, "").map_err(|source| EngineerError::Io {
        path: log_path,
        source,
    })?;

    existing.push(record.clone());
    write_index(&index_path, &existing)?;
    Ok(record)
}

/// The agent settings a chat session starts with.
#[derive(Debug, Clone, Copy, Default)]
pub struct ChatSessionSettings<'a> {
    pub runner: &'a str,
    pub model: Option<&'a str>,
    pub thinking_level: Option<&'a str>,
    pub approval_level: Option<&'a str>,
}

/// Opens the chat session `session_id`, recording it on first use so its transcript, runner and
/// agent session survive a restart. An existing record and its transcript are kept as they are.
///
/// Unlike [`create_session`], the caller chooses the ID.
pub fn open_chat_session(
    item_dir: &Path,
    session_id: &str,
    settings: ChatSessionSettings<'_>,
) -> Result<SessionRecord> {
    let chat_path = safe_session_chat_path(item_dir, session_id)?;
    let _guard = SESSION_INDEX_LOCK.lock().unwrap();
    let sessions_dir = item_dir.join("sessions");
    std::fs::create_dir_all(&sessions_dir).map_err(|source| EngineerError::Io {
        path: sessions_dir.clone(),
        source,
    })?;
    let index_path = sessions_dir.join("index.json");
    let records = read_index(&index_path)?;

    let record = match records.iter().find(|rec| rec.id == session_id) {
        Some(existing) => SessionRecord {
            status: SessionStatus::Running,
            ..existing.clone()
        },
        None => SessionRecord {
            id: session_id.to_string(),
            stage: None,
            ticket: None,
            runner: settings.runner.to_string(),
            created_at: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
            status: SessionStatus::Running,
            log_file: format!("{session_id}.chat.jsonl"),
            mode: SessionMode::Chat,
            title: None,
            title_source: None,
            agent_session_id: None,
            purpose: None,
            model: settings.model.map(str::to_string),
            thinking_level: settings.thinking_level.map(str::to_string),
            approval_level: settings.approval_level.map(str::to_string),
            archived: false,
            empty: false,
        },
    };
    std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&chat_path)
        .map_err(|source| EngineerError::Io {
            path: chat_path,
            source,
        })?;

    let updated: Vec<SessionRecord> = if records.iter().any(|rec| rec.id == session_id) {
        records
            .into_iter()
            .map(|rec| {
                if rec.id == session_id {
                    record.clone()
                } else {
                    rec
                }
            })
            .collect()
    } else {
        records.into_iter().chain([record.clone()]).collect()
    };
    write_index(&index_path, &updated)?;
    Ok(record)
}

/// Updates the display title of a recorded session if it exists.
/// Ignored once an agent-derived title is set, so a stale first-message
/// fallback cannot overwrite the agent's real title.
pub fn update_session_title(item_dir: &Path, session_id: &str, title: &str) -> Result<()> {
    let _guard = SESSION_INDEX_LOCK.lock().unwrap();
    let index_path = item_dir.join("sessions").join("index.json");
    if !index_path.exists() {
        return Ok(());
    }
    let raw = std::fs::read_to_string(&index_path).map_err(|source| EngineerError::Io {
        path: index_path.clone(),
        source,
    })?;
    let mut records: Vec<SessionRecord> = serde_json::from_str(&raw).unwrap_or_default();
    let trimmed = title.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    for rec in &mut records {
        if rec.id == session_id && rec.title_source.as_deref() != Some("agent") {
            rec.title = Some(trimmed.to_string());
            rec.title_source = Some("user".to_string());
        }
    }
    write_index(&index_path, &records)
}

/// Sets the title from the upstream agent's own session store. Always wins
/// over a user-derived fallback.
pub fn update_session_title_agent(item_dir: &Path, session_id: &str, title: &str) -> Result<()> {
    let _guard = SESSION_INDEX_LOCK.lock().unwrap();
    let index_path = item_dir.join("sessions").join("index.json");
    if !index_path.exists() {
        return Ok(());
    }
    let raw = std::fs::read_to_string(&index_path).map_err(|source| EngineerError::Io {
        path: index_path.clone(),
        source,
    })?;
    let mut records: Vec<SessionRecord> = serde_json::from_str(&raw).unwrap_or_default();
    let trimmed = title.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    for rec in &mut records {
        if rec.id == session_id {
            rec.title = Some(trimmed.to_string());
            rec.title_source = Some("agent".to_string());
        }
    }
    write_index(&index_path, &records)
}

/// Persists the upstream agent session/thread ID for a recorded session.
pub fn update_session_agent_id(item_dir: &Path, session_id: &str, agent_id: &str) -> Result<()> {
    let _guard = SESSION_INDEX_LOCK.lock().unwrap();
    let index_path = item_dir.join("sessions").join("index.json");
    if !index_path.exists() {
        return Ok(());
    }
    let raw = std::fs::read_to_string(&index_path).map_err(|source| EngineerError::Io {
        path: index_path.clone(),
        source,
    })?;
    let mut records: Vec<SessionRecord> = serde_json::from_str(&raw).unwrap_or_default();
    let trimmed = agent_id.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    for rec in &mut records {
        if rec.id == session_id {
            rec.agent_session_id = Some(trimmed.to_string());
        }
    }
    write_index(&index_path, &records)
}

/// Updates the active runner of a recorded session if it exists. The saved agent session belongs
/// to the previous runner, so it is dropped.
pub fn update_session_runner(item_dir: &Path, session_id: &str, runner: &str) -> Result<()> {
    let _guard = SESSION_INDEX_LOCK.lock().unwrap();
    let index_path = item_dir.join("sessions").join("index.json");
    if !index_path.exists() {
        return Ok(());
    }
    let raw = std::fs::read_to_string(&index_path).map_err(|source| EngineerError::Io {
        path: index_path.clone(),
        source,
    })?;
    let mut records: Vec<SessionRecord> = serde_json::from_str(&raw).unwrap_or_default();
    let trimmed = runner.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    for rec in &mut records {
        if rec.id == session_id && rec.runner != trimmed {
            rec.agent_session_id = None;
            rec.runner = trimmed.to_string();
        }
    }
    write_index(&index_path, &records)
}

/// Returns a single recorded session by ID, if present.
pub fn get_session_record(item_dir: &Path, session_id: &str) -> Option<SessionRecord> {
    let _guard = SESSION_INDEX_LOCK.lock().ok()?;
    let index_path = item_dir.join("sessions").join("index.json");
    let raw = std::fs::read_to_string(&index_path).ok()?;
    let records: Vec<SessionRecord> = serde_json::from_str(&raw).ok()?;
    records.into_iter().find(|r| r.id == session_id)
}

/// Updates the persisted model ID for a recorded session.
pub fn update_session_model(item_dir: &Path, session_id: &str, model: Option<&str>) -> Result<()> {
    let _guard = SESSION_INDEX_LOCK.lock().unwrap();
    let index_path = item_dir.join("sessions").join("index.json");
    if !index_path.exists() {
        return Ok(());
    }
    let raw = std::fs::read_to_string(&index_path).map_err(|source| EngineerError::Io {
        path: index_path.clone(),
        source,
    })?;
    let mut records: Vec<SessionRecord> = serde_json::from_str(&raw).unwrap_or_default();
    let cleaned = model
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    for rec in &mut records {
        if rec.id == session_id {
            rec.model = cleaned.clone();
        }
    }
    write_index(&index_path, &records)
}

/// Updates the persisted thinking level (effort) for a recorded session.
pub fn update_session_thinking_level(
    item_dir: &Path,
    session_id: &str,
    thinking_level: Option<&str>,
) -> Result<()> {
    let _guard = SESSION_INDEX_LOCK.lock().unwrap();
    let index_path = item_dir.join("sessions").join("index.json");
    if !index_path.exists() {
        return Ok(());
    }
    let raw = std::fs::read_to_string(&index_path).map_err(|source| EngineerError::Io {
        path: index_path.clone(),
        source,
    })?;
    let mut records: Vec<SessionRecord> = serde_json::from_str(&raw).unwrap_or_default();
    let cleaned = thinking_level
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    for rec in &mut records {
        if rec.id == session_id {
            rec.thinking_level = cleaned.clone();
        }
    }
    write_index(&index_path, &records)
}

/// Updates the persisted approval level (run mode) for a recorded session.
pub fn update_session_approval_level(
    item_dir: &Path,
    session_id: &str,
    approval_level: &str,
) -> Result<()> {
    let _guard = SESSION_INDEX_LOCK.lock().unwrap();
    let index_path = item_dir.join("sessions").join("index.json");
    if !index_path.exists() {
        return Ok(());
    }
    let raw = std::fs::read_to_string(&index_path).map_err(|source| EngineerError::Io {
        path: index_path.clone(),
        source,
    })?;
    let mut records: Vec<SessionRecord> = serde_json::from_str(&raw).unwrap_or_default();
    let trimmed = approval_level.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    for rec in &mut records {
        if rec.id == session_id {
            rec.approval_level = Some(trimmed.to_string());
        }
    }
    write_index(&index_path, &records)
}

/// Sets the `archived` flag on a recorded session if it exists.
pub fn set_session_archived(item_dir: &Path, session_id: &str, archived: bool) -> Result<()> {
    let _guard = SESSION_INDEX_LOCK.lock().unwrap();
    let index_path = item_dir.join("sessions").join("index.json");
    if !index_path.exists() {
        return Ok(());
    }
    let raw = std::fs::read_to_string(&index_path).map_err(|source| EngineerError::Io {
        path: index_path.clone(),
        source,
    })?;
    let mut records: Vec<SessionRecord> = serde_json::from_str(&raw).unwrap_or_default();
    for rec in &mut records {
        if rec.id == session_id {
            rec.archived = archived;
            if archived {
                rec.status = SessionStatus::Closed;
            }
        }
    }
    write_index(&index_path, &records)
}

/// Permanently removes an archived, stopped session and its local data.
pub fn delete_session(item_dir: &Path, session_id: &str) -> Result<()> {
    validate_session_id(session_id)?;
    let _guard = SESSION_INDEX_LOCK.lock().unwrap();
    let sessions_dir = item_dir.join("sessions");
    let index_path = sessions_dir.join("index.json");
    let raw = match std::fs::read_to_string(&index_path) {
        Ok(raw) => raw,
        Err(source) if source.kind() == std::io::ErrorKind::NotFound => {
            return Err(EngineerError::SessionNotFound(session_id.into()));
        }
        Err(source) => {
            return Err(EngineerError::Io {
                path: index_path,
                source,
            })
        }
    };
    let mut records: Vec<SessionRecord> =
        serde_json::from_str(&raw).map_err(|err| EngineerError::CommandFailed {
            cmd: "parse sessions/index.json".into(),
            reason: err.to_string(),
        })?;
    let position = records
        .iter()
        .position(|record| record.id == session_id)
        .ok_or_else(|| EngineerError::SessionNotFound(session_id.into()))?;
    let record = &records[position];
    if !record.archived || record.status != SessionStatus::Closed {
        return Err(EngineerError::SessionNotDeletable(session_id.into()));
    }

    // Keep IDs unique even if the newest session is deleted.
    if let Some(number) = session_number(session_id) {
        if number > deleted_session_number(&sessions_dir)? {
            crate::config::write_atomic(
                &sessions_dir.join("deleted-session-number"),
                number.to_string().as_bytes(),
            )?;
        }
    }

    // Keep the index entry until cleanup succeeds so a partial failure can be retried.
    for path in [
        session_log_path(item_dir, session_id),
        session_chat_path(item_dir, session_id),
        session_handoff_path(item_dir, session_id),
        sessions_dir.join(format!("{session_id}.usage.json")),
    ] {
        match std::fs::remove_file(&path) {
            Ok(()) => {}
            Err(source) if source.kind() == std::io::ErrorKind::NotFound => {}
            Err(source) => return Err(EngineerError::Io { path, source }),
        }
    }
    records.remove(position);
    write_index(&index_path, &records)
}

fn session_number(session_id: &str) -> Option<usize> {
    session_id.strip_prefix("sess-")?.parse().ok()
}

fn deleted_session_number(sessions_dir: &Path) -> Result<usize> {
    let path = sessions_dir.join("deleted-session-number");
    match std::fs::read_to_string(&path) {
        Ok(raw) => raw.trim().parse().map_err(|err: std::num::ParseIntError| {
            EngineerError::CommandFailed {
                cmd: "parse deleted-session-number".into(),
                reason: err.to_string(),
            }
        }),
        Err(source) if source.kind() == std::io::ErrorKind::NotFound => Ok(0),
        Err(source) => Err(EngineerError::Io { path, source }),
    }
}

/// Marks a session as `closed` in `sessions/index.json`.
pub fn mark_session_closed(item_dir: &Path, session_id: &str) -> Result<()> {
    let _guard = SESSION_INDEX_LOCK.lock().unwrap();
    let index_path = item_dir.join("sessions").join("index.json");
    if !index_path.exists() {
        return Ok(());
    }
    let raw = std::fs::read_to_string(&index_path).map_err(|source| EngineerError::Io {
        path: index_path.clone(),
        source,
    })?;
    let mut records: Vec<SessionRecord> = serde_json::from_str(&raw).unwrap_or_default();
    for rec in &mut records {
        if rec.id == session_id {
            rec.status = SessionStatus::Closed;
        }
    }
    write_index(&index_path, &records)
}

/// Marks an existing session as `running` again in `sessions/index.json` and returns it.
pub fn reopen_session(item_dir: &Path, session_id: &str) -> Result<SessionRecord> {
    let _guard = SESSION_INDEX_LOCK.lock().unwrap();
    let index_path = item_dir.join("sessions").join("index.json");
    let raw = std::fs::read_to_string(&index_path).map_err(|source| EngineerError::Io {
        path: index_path.clone(),
        source,
    })?;
    let mut records: Vec<SessionRecord> = serde_json::from_str(&raw).unwrap_or_default();
    let mut found = None;
    for rec in &mut records {
        if rec.id == session_id {
            rec.status = SessionStatus::Running;
            found = Some(rec.clone());
        }
    }
    let record = found.ok_or_else(|| EngineerError::CommandFailed {
        cmd: "reopen_session".to_string(),
        reason: format!("Session `{session_id}` not found"),
    })?;
    write_index(&index_path, &records)?;
    Ok(record)
}

/// Validates that a session ID is a single safe path segment (no traversal or separators).
pub fn validate_session_id(session_id: &str) -> Result<()> {
    let valid = !session_id.is_empty()
        && session_id != "."
        && session_id != ".."
        && !session_id.starts_with('.')
        && session_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'));
    if !valid {
        return Err(EngineerError::CommandFailed {
            cmd: "validate_session_id".to_string(),
            reason: "Invalid session ID".to_string(),
        });
    }
    Ok(())
}

/// Returns the log file path for a given session ID.
pub fn session_log_path(item_dir: &Path, session_id: &str) -> PathBuf {
    item_dir.join("sessions").join(format!("{session_id}.log"))
}

/// Returns the chat JSONL path for a given session ID.
pub fn session_chat_path(item_dir: &Path, session_id: &str) -> PathBuf {
    item_dir
        .join("sessions")
        .join(format!("{session_id}.chat.jsonl"))
}

/// Returns the overflow Markdown handoff transcript path for a given session ID.
pub fn session_handoff_path(item_dir: &Path, session_id: &str) -> PathBuf {
    item_dir
        .join("sessions")
        .join(format!("{session_id}.handoff.md"))
}

/// Returns a validated log file path inside `<item_dir>/sessions/`.
pub fn safe_session_log_path(item_dir: &Path, session_id: &str) -> Result<PathBuf> {
    validate_session_id(session_id)?;
    Ok(session_log_path(item_dir, session_id))
}

/// Returns a validated chat JSONL path inside `<item_dir>/sessions/`.
pub fn safe_session_chat_path(item_dir: &Path, session_id: &str) -> Result<PathBuf> {
    validate_session_id(session_id)?;
    Ok(session_chat_path(item_dir, session_id))
}

/// Reads the saved transcript for a session (log or chat JSONL).
pub fn read_session_log(item_dir: &Path, session_id: &str) -> Result<String> {
    let chat_path = safe_session_chat_path(item_dir, session_id)?;
    if chat_path.exists() {
        return std::fs::read_to_string(&chat_path).map_err(|source| EngineerError::Io {
            path: chat_path,
            source,
        });
    }
    let path = safe_session_log_path(item_dir, session_id)?;
    if !path.exists() {
        return Ok(String::new());
    }
    std::fs::read_to_string(&path).map_err(|source| EngineerError::Io { path, source })
}

pub const ATTACHMENT_MAX_BYTES: usize = 20 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AttachmentMeta {
    pub id: String,
    pub filename: String,
    pub mime_type: String,
    pub size: u64,
    pub is_image: bool,
    pub path: PathBuf,
}

/// Detects MIME type from magic bytes first, falling back to filename extension.
pub fn detect_attachment_mime(filename: &str, bytes: &[u8]) -> (&'static str, bool) {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', b'\r', b'\n', 0x1A, b'\n']) {
        return ("image/png", true);
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return ("image/jpeg", true);
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return ("image/gif", true);
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return ("image/webp", true);
    }
    if bytes.starts_with(b"%PDF-") {
        return ("application/pdf", false);
    }
    let ext = Path::new(filename)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());
    match ext.as_deref() {
        Some("png") => ("image/png", true),
        Some("jpg" | "jpeg") => ("image/jpeg", true),
        Some("gif") => ("image/gif", true),
        Some("webp") => ("image/webp", true),
        Some("svg") => ("image/svg+xml", false),
        Some("pdf") => ("application/pdf", false),
        Some("md" | "markdown") => ("text/markdown", false),
        Some("json") => ("application/json", false),
        Some("txt" | "log" | "csv" | "yaml" | "yml" | "toml") => ("text/plain", false),
        _ => ("application/octet-stream", false),
    }
}

fn sanitize_attachment_name(name: &str) -> String {
    let base = Path::new(name)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("attachment");
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('.');
    if trimmed.is_empty() {
        "attachment".to_string()
    } else {
        trimmed.chars().take(80).collect()
    }
}

/// Saves an uploaded media/file attachment under `<item_dir>/attachments/`.
pub fn save_attachment(
    item_dir: &Path,
    original_name: &str,
    bytes: &[u8],
) -> Result<AttachmentMeta> {
    if bytes.is_empty() {
        return Err(EngineerError::CommandFailed {
            cmd: "save_attachment".to_string(),
            reason: "Attachment is empty".to_string(),
        });
    }
    if bytes.len() > ATTACHMENT_MAX_BYTES {
        return Err(EngineerError::CommandFailed {
            cmd: "save_attachment".to_string(),
            reason: format!(
                "Attachment exceeds maximum size of {} MiB",
                ATTACHMENT_MAX_BYTES / (1024 * 1024)
            ),
        });
    }
    let dir = item_dir.join("attachments");
    std::fs::create_dir_all(&dir).map_err(|source| EngineerError::Io {
        path: dir.clone(),
        source,
    })?;
    let (mime_type, is_image) = detect_attachment_mime(original_name, bytes);
    let safe_name = sanitize_attachment_name(original_name);
    let ts = Local::now().format("%Y%m%d%H%M%S%3f");
    let id = format!("att-{ts}");
    let filename = format!("{id}-{safe_name}");
    let path = dir.join(&filename);
    std::fs::write(&path, bytes).map_err(|source| EngineerError::Io {
        path: path.clone(),
        source,
    })?;
    Ok(AttachmentMeta {
        id,
        filename,
        mime_type: mime_type.to_string(),
        size: bytes.len() as u64,
        is_image,
        path,
    })
}

fn resolve_file_in_dir(dir: &Path, filename: &str, cmd: &str, label: &str) -> Result<PathBuf> {
    if filename.is_empty()
        || filename.contains('/')
        || filename.contains('\\')
        || filename.contains("..")
    {
        return Err(EngineerError::CommandFailed {
            cmd: cmd.to_string(),
            reason: format!("Invalid {label} filename"),
        });
    }
    let path = dir.join(filename);
    if !path.is_file() {
        return Err(EngineerError::CommandFailed {
            cmd: cmd.to_string(),
            reason: format!("{label} `{filename}` not found"),
        });
    }
    let canon_dir = dir.canonicalize().map_err(|source| EngineerError::Io {
        path: dir.to_path_buf(),
        source,
    })?;
    let canon_path = path
        .canonicalize()
        .map_err(|source| EngineerError::Io { path, source })?;
    if !canon_path.starts_with(&canon_dir) {
        return Err(EngineerError::CommandFailed {
            cmd: cmd.to_string(),
            reason: format!("{label} path escapes directory"),
        });
    }
    Ok(canon_path)
}

fn list_files_in_dir(dir: &Path, id_from_filename: impl Fn(&str) -> String) -> Vec<AttachmentMeta> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut items: Vec<AttachmentMeta> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if !path.is_file() {
                return None;
            }
            let filename = entry.file_name().to_string_lossy().to_string();
            if filename.starts_with('.') {
                return None;
            }
            let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
            let mut prefix = [0u8; 16];
            let read_len = std::fs::File::open(&path)
                .and_then(|mut f| std::io::Read::read(&mut f, &mut prefix))
                .unwrap_or(0);
            let (mime_type, is_image) = detect_attachment_mime(&filename, &prefix[..read_len]);
            let id = id_from_filename(&filename);
            Some(AttachmentMeta {
                id,
                filename,
                mime_type: mime_type.to_string(),
                size,
                is_image,
                path,
            })
        })
        .collect();
    items.sort_by(|a, b| a.filename.cmp(&b.filename));
    items
}

/// Resolves an attachment filename safely inside `<item_dir>/attachments/`.
pub fn resolve_attachment_path(item_dir: &Path, filename: &str) -> Result<PathBuf> {
    resolve_file_in_dir(
        &item_dir.join("attachments"),
        filename,
        "resolve_attachment",
        "Attachment",
    )
}

/// Resolves a direct workspace file safely inside `<ws_root>` (e.g. `.workspace/<filename>`).
/// Rejects dotfiles and subdirectories such as `sessions/` and `attachments/`.
pub fn resolve_workspace_file_path(ws_root: &Path, filename: &str) -> Result<PathBuf> {
    if filename.starts_with('.') {
        return Err(EngineerError::CommandFailed {
            cmd: "resolve_workspace_file".to_string(),
            reason: "Invalid workspace file filename".to_string(),
        });
    }
    resolve_file_in_dir(
        ws_root,
        filename,
        "resolve_workspace_file",
        "Workspace file",
    )
}

/// Lists all attachment files stored under `<item_dir>/attachments/`, sorted by filename.
pub fn list_attachments(item_dir: &Path) -> Vec<AttachmentMeta> {
    list_files_in_dir(&item_dir.join("attachments"), |filename| {
        filename
            .strip_prefix("att-")
            .and_then(|rest| rest.split('-').next())
            .map(|ts| format!("att-{ts}"))
            .unwrap_or_else(|| filename.to_string())
    })
}

/// Lists direct files stored under `<ws_root>` (e.g. `.workspace/*.md`), excluding dotfiles
/// and subdirectories (`sessions/`, `attachments/`), sorted by filename.
pub fn list_workspace_files(ws_root: &Path) -> Vec<AttachmentMeta> {
    list_files_in_dir(ws_root, |filename| format!("ws-file-{filename}"))
}

/// Deletes an attachment file safely inside `<item_dir>/attachments/`.
pub fn delete_attachment(item_dir: &Path, filename: &str) -> Result<()> {
    let canon_path = resolve_attachment_path(item_dir, filename)?;
    std::fs::remove_file(&canon_path).map_err(|source| EngineerError::Io {
        path: canon_path,
        source,
    })
}

/// Deletes a direct workspace file safely inside `<ws_root>`.
pub fn delete_workspace_file(ws_root: &Path, filename: &str) -> Result<()> {
    let canon_path = resolve_workspace_file_path(ws_root, filename)?;
    std::fs::remove_file(&canon_path).map_err(|source| EngineerError::Io {
        path: canon_path,
        source,
    })
}

/// Reads the session index. Only a missing file counts as empty: treating an unreadable one as
/// empty would erase every other session on the next save.
fn read_index(path: &Path) -> Result<Vec<SessionRecord>> {
    let raw = match std::fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(source) => {
            return Err(EngineerError::Io {
                path: path.to_path_buf(),
                source,
            })
        }
    };
    serde_json::from_str(&raw).map_err(|e| EngineerError::CommandFailed {
        cmd: "parse sessions/index.json".to_string(),
        reason: e.to_string(),
    })
}

fn write_index(path: &Path, records: &[SessionRecord]) -> Result<()> {
    let serialized =
        serde_json::to_string_pretty(records).map_err(|e| EngineerError::CommandFailed {
            cmd: "serialize sessions/index.json".to_string(),
            reason: e.to_string(),
        })?;
    crate::config::write_atomic(path, serialized.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn open_chat_session_records_once_and_keeps_the_transcript() {
        let tmp = TempDir::new().unwrap();
        let id = "run-1:brief:attempt-1";
        let first = ChatSessionSettings {
            runner: "claude",
            model: Some("model-a"),
            thinking_level: Some("high"),
            approval_level: Some("auto_edits"),
        };
        let opened = open_chat_session(tmp.path(), id, first).unwrap();
        assert_eq!(opened.mode, SessionMode::Chat);
        std::fs::write(session_chat_path(tmp.path(), id), "saved\n").unwrap();
        update_session_agent_id(tmp.path(), id, "agent-1").unwrap();
        mark_session_closed(tmp.path(), id).unwrap();

        let other = ChatSessionSettings {
            runner: "codex",
            ..Default::default()
        };
        let reopened = open_chat_session(tmp.path(), id, other).unwrap();

        assert_eq!(reopened.runner, "claude");
        assert_eq!(reopened.model.as_deref(), Some("model-a"));
        assert_eq!(reopened.thinking_level.as_deref(), Some("high"));
        assert_eq!(reopened.approval_level.as_deref(), Some("auto_edits"));
        assert_eq!(reopened.agent_session_id.as_deref(), Some("agent-1"));
        assert_eq!(reopened.status, SessionStatus::Running);
        assert_eq!(list_sessions(tmp.path()).unwrap().len(), 1);
        assert_eq!(read_session_log(tmp.path(), id).unwrap(), "saved\n");
    }

    #[test]
    fn open_chat_session_rejects_paths_and_leaves_an_unreadable_index_alone() {
        let tmp = TempDir::new().unwrap();
        let settings = ChatSessionSettings {
            runner: "claude",
            ..Default::default()
        };
        assert!(open_chat_session(tmp.path(), "../../escape", settings).is_err());

        let index = tmp.path().join("sessions").join("index.json");
        std::fs::create_dir_all(index.parent().unwrap()).unwrap();
        std::fs::write(&index, "[{ broken").unwrap();
        assert!(open_chat_session(tmp.path(), "chat-1", settings).is_err());
        assert_eq!(std::fs::read_to_string(&index).unwrap(), "[{ broken");
    }

    #[test]
    fn creates_and_closes_stage_tagged_sessions() {
        let tmp = TempDir::new().unwrap();
        let s1 = create_session(tmp.path(), Some(Stage::Brief), None, "codex").unwrap();
        let s2 = create_session(tmp.path(), Some(Stage::Spec), None, "claude").unwrap();
        assert_eq!(s1.id, "sess-001");
        assert_eq!(s1.stage, Some(Stage::Brief));
        assert_eq!(s1.mode, SessionMode::Terminal);
        assert_eq!(s2.id, "sess-002");

        mark_session_closed(tmp.path(), &s1.id).unwrap();
        let listed = list_sessions(tmp.path()).unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[1].status, SessionStatus::Closed);
        assert_eq!(listed[0].status, SessionStatus::Running);

        let chat = create_session_with_mode(
            tmp.path(),
            Some(Stage::Design),
            None,
            "claude",
            SessionMode::Chat,
        )
        .unwrap();
        assert_eq!(chat.mode, SessionMode::Chat);
        assert_eq!(chat.log_file, "sess-003.chat.jsonl");
    }

    #[test]
    fn saves_and_resolves_attachments_safely() {
        let tmp = TempDir::new().unwrap();
        let png_bytes = [
            0x89, b'P', b'N', b'G', b'\r', b'\n', 0x1A, b'\n', 1, 2, 3, 4,
        ];
        let meta = save_attachment(tmp.path(), "screen shot.png", &png_bytes).unwrap();
        assert!(meta.is_image);
        assert_eq!(meta.mime_type, "image/png");
        assert!(meta.filename.ends_with("-screen_shot.png"));

        let resolved = resolve_attachment_path(tmp.path(), &meta.filename).unwrap();
        assert!(resolved.exists());
        assert!(resolve_attachment_path(tmp.path(), "../secret.txt").is_err());

        let listed = list_attachments(tmp.path());
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].filename, meta.filename);
        assert_eq!(listed[0].size, png_bytes.len() as u64);
        assert!(listed[0].is_image);

        delete_attachment(tmp.path(), &meta.filename).unwrap();
        assert!(!resolved.exists());
        assert!(list_attachments(tmp.path()).is_empty());
        assert!(delete_attachment(tmp.path(), &meta.filename).is_err());
    }

    #[test]
    fn rejects_invalid_session_ids_for_paths() {
        let tmp = TempDir::new().unwrap();
        assert!(safe_session_log_path(tmp.path(), "sess-001").is_ok());
        assert!(safe_session_chat_path(tmp.path(), "sess-001").is_ok());
        assert!(safe_session_chat_path(tmp.path(), "run-1:dev:t-101:exec-1").is_ok());
        for bad in [
            "",
            ".",
            "..",
            "../escape",
            "a/b",
            "a\\b",
            ".hidden",
            "bad id",
        ] {
            assert!(
                validate_session_id(bad).is_err(),
                "expected error for {bad:?}"
            );
            assert!(
                read_session_log(tmp.path(), bad).is_err(),
                "expected read error for {bad:?}"
            );
        }
    }

    #[test]
    fn updates_only_target_session_runner() {
        let tmp = TempDir::new().unwrap();
        let s1 = create_session_with_metadata(
            tmp.path(),
            Some(Stage::Brief),
            None,
            "claude",
            SessionMode::Chat,
            Some("Auth design".to_string()),
            Some("general".to_string()),
        )
        .unwrap();
        let s2 = create_session_with_mode(
            tmp.path(),
            Some(Stage::Spec),
            None,
            "codex",
            SessionMode::Chat,
        )
        .unwrap();

        update_session_agent_id(tmp.path(), &s1.id, "claude-session").unwrap();
        update_session_runner(tmp.path(), &s1.id, "opencode").unwrap();
        let switched = get_session_record(tmp.path(), &s1.id).unwrap();
        assert_eq!(switched.agent_session_id, None);

        let listed = list_sessions(tmp.path()).unwrap();
        let r1 = listed.iter().find(|r| r.id == s1.id).unwrap();
        let r2 = listed.iter().find(|r| r.id == s2.id).unwrap();
        assert_eq!(r1.runner, "opencode");
        assert_eq!(r1.title.as_deref(), Some("Auth design"));
        assert_eq!(r1.purpose.as_deref(), Some("general"));
        assert_eq!(r1.stage, Some(Stage::Brief));
        assert_eq!(r2.runner, "codex");

        let handoff = session_handoff_path(tmp.path(), &s1.id);
        assert_eq!(
            handoff,
            tmp.path().join("sessions").join("sess-001.handoff.md")
        );
    }

    #[test]
    fn persists_model_and_approval_level_across_reloads() {
        let tmp = TempDir::new().unwrap();
        let s1 =
            create_session_with_mode(tmp.path(), None, None, "claude", SessionMode::Chat).unwrap();
        update_session_model(tmp.path(), &s1.id, Some("opus")).unwrap();
        update_session_approval_level(tmp.path(), &s1.id, "auto_edits").unwrap();

        let loaded = get_session_record(tmp.path(), &s1.id).unwrap();
        assert_eq!(loaded.model.as_deref(), Some("opus"));
        assert_eq!(loaded.approval_level.as_deref(), Some("auto_edits"));

        update_session_model(tmp.path(), &s1.id, None).unwrap();
        let cleared = get_session_record(tmp.path(), &s1.id).unwrap();
        assert_eq!(cleared.model, None);
        assert_eq!(cleared.approval_level.as_deref(), Some("auto_edits"));
    }
}
