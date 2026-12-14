//! Resolves the upstream agent's real session title from its local store.
//!
//! Each runner keeps its own session/title store (mirrors the formats used by
//! adetxt/ai-usage-analyzer):
//! - claude:      `~/.claude/projects/<cwd-encoded>/<session-uuid>.jsonl`
//!                `custom-title` / `ai-title` / `summary` events.
//! - codex:       `~/.codex/session_index.jsonl` (`id` -> `thread_name`).
//! - commandcode: `~/.commandcode/projects/*/<session-id>.meta.json` (`title`).
//! - opencode:    `~/.local/share/opencode/opencode.db` `session.title`
//!                (read via the `sqlite3` CLI; best-effort, no driver dep).
//! - agy:         no stable on-disk title store exposed; returns None.
//!
//! All lookups are best-effort: any failure yields `None` and the caller
//! falls back to the first-user-message title.

use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

/// Looks up the agent's real title for `agent_session_id` under `runner`.
/// `cwd` is the launch working directory (needed for Claude's project dir).
pub fn lookup_agent_title(runner: &str, agent_session_id: &str, cwd: &Path) -> Option<String> {
    let agent_session_id = agent_session_id.trim();
    if agent_session_id.is_empty() {
        return None;
    }
    let title = match runner {
        "claude" => lookup_claude_title(agent_session_id, cwd),
        "codex" => lookup_codex_title(agent_session_id),
        "commandcode" => lookup_commandcode_title(agent_session_id),
        "opencode" => lookup_opencode_title(agent_session_id),
        _ => None,
    };
    title.filter(|t| !t.trim().is_empty())
}

/// Claude stores transcripts at `~/.claude/projects/<encoded-cwd>/<uuid>.jsonl`
/// where the encoding replaces `/` and `.` with `-`.
fn claude_project_dir_name(cwd: &str) -> String {
    cwd.replace('/', "-").replace('.', "-")
}

fn lookup_claude_title(session_uuid: &str, cwd: &Path) -> Option<String> {
    let home = dirs::home_dir()?;
    let dir = home
        .join(".claude")
        .join("projects")
        .join(claude_project_dir_name(&cwd.to_string_lossy()));
    let file = dir.join(format!("{session_uuid}.jsonl"));
    if !file.exists() {
        return None;
    }
    let mut custom: Option<String> = None;
    let mut ai: Option<String> = None;
    let mut summary: Option<String> = None;
    let f = std::fs::File::open(&file).ok()?;
    for line in BufReader::new(f).lines() {
        let Ok(line) = line else { continue };
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        let Ok(val) = serde_json::from_str::<serde_json::Value>(t) else {
            continue;
        };
        match val.get("type").and_then(|v| v.as_str()) {
            Some("custom-title") => {
                if let Some(s) = val.get("customTitle").and_then(|v| v.as_str()) {
                    custom = Some(s.trim().to_string());
                }
            }
            Some("ai-title") => {
                if let Some(s) = val.get("aiTitle").and_then(|v| v.as_str()) {
                    ai = Some(s.trim().to_string());
                }
            }
            Some("summary") => {
                if let Some(s) = val.get("summary").and_then(|v| v.as_str()) {
                    summary = Some(s.trim().to_string());
                }
            }
            _ => {}
        }
    }
    custom.or(ai).or(summary)
}

fn lookup_codex_title(thread_id: &str) -> Option<String> {
    let home = dirs::home_dir()?;
    let index = home.join(".codex").join("session_index.jsonl");
    let f = std::fs::File::open(&index).ok()?;
    let mut found: Option<String> = None;
    for line in BufReader::new(f).lines() {
        let Ok(line) = line else { continue };
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        let Ok(val) = serde_json::from_str::<serde_json::Value>(t) else {
            continue;
        };
        if val.get("id").and_then(|v| v.as_str()) == Some(thread_id) {
            if let Some(name) = val.get("thread_name").and_then(|v| v.as_str()) {
                let name = name.trim();
                if !name.is_empty() {
                    found = Some(name.to_string());
                }
            }
        }
    }
    found
}

fn lookup_commandcode_title(session_id: &str) -> Option<String> {
    let home = dirs::home_dir()?;
    let projects = home.join(".commandcode").join("projects");
    let entries = std::fs::read_dir(&projects).ok()?;
    for entry in entries.flatten() {
        let path: PathBuf = entry.path().join(format!("{session_id}.meta.json"));
        let Ok(raw) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
            continue;
        };
        if let Some(title) = val.get("title").and_then(|v| v.as_str()) {
            let title = title.trim();
            if !title.is_empty() {
                return Some(title.to_string());
            }
        }
    }
    None
}

fn lookup_opencode_title(session_id: &str) -> Option<String> {
    let home = dirs::home_dir()?;
    let db = home
        .join(".local")
        .join("share")
        .join("opencode")
        .join("opencode.db");
    if !db.exists() {
        return None;
    }
    // No sqlite driver dep: query via the system sqlite3 CLI, read-only.
    // Session IDs are agent-generated tokens; still, escape quotes defensively.
    let escaped = session_id.replace('\'', "''");
    let sql = format!("SELECT title FROM session WHERE id = '{escaped}' LIMIT 1;");
    let output = std::process::Command::new("sqlite3")
        .arg("-readonly")
        .arg("-noheader")
        .arg("-batch")
        .arg(&db)
        .arg(&sql)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let title = text.trim();
    if title.is_empty() {
        None
    } else {
        Some(title.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_project_dir_encodes_cwd() {
        assert_eq!(
            claude_project_dir_name("/Users/ade/development/engineer"),
            "-Users-ade-development-engineer"
        );
    }

    #[test]
    fn empty_id_yields_none() {
        assert!(lookup_agent_title("claude", "", Path::new("/tmp")).is_none());
        assert!(lookup_agent_title("agy", "whatever", Path::new("/tmp")).is_none());
    }
}
