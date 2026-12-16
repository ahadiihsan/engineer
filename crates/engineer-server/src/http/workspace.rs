//! Shared HTTP workspace resolution, path sanitization, and attachment response helpers.

use std::path::{Component, Path, PathBuf};

use axum::body::Body;
use axum::http::header;
use axum::response::{IntoResponse, Response};
use engineer_core::config::{GlobalConfig, WorkspaceConfig};
use engineer_core::error::EngineerError;
use engineer_core::sessions::detect_attachment_mime;
use serde::Deserialize;

use crate::http::ApiError;
use crate::AppState;

/// Reads the currently checked-out git branch for a repo or worktree directory.
pub(crate) fn detect_git_branch(path: &Path) -> Option<String> {
    if !path.exists() {
        return None;
    }
    let dot_git = path.join(".git");
    if dot_git.is_dir() {
        if let Ok(head) = std::fs::read_to_string(dot_git.join("HEAD")) {
            let trimmed = head.trim();
            if let Some(branch) = trimmed.strip_prefix("ref: refs/heads/") {
                if !branch.is_empty() {
                    return Some(branch.to_string());
                }
            }
            if trimmed.len() >= 7 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
                return Some(trimmed[..7].to_string());
            }
        }
    }
    let output = std::process::Command::new("git")
        .args([
            "-C",
            &path.to_string_lossy(),
            "rev-parse",
            "--abbrev-ref",
            "HEAD",
        ])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let branch = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if branch.is_empty() {
        return None;
    }
    if branch == "HEAD" {
        let short = std::process::Command::new("git")
            .args([
                "-C",
                &path.to_string_lossy(),
                "rev-parse",
                "--short",
                "HEAD",
            ])
            .output()
            .ok()?;
        if short.status.success() {
            let sha = String::from_utf8_lossy(&short.stdout).trim().to_string();
            if !sha.is_empty() {
                return Some(sha);
            }
        }
    }
    Some(branch)
}

#[derive(Debug, Deserialize)]
pub(crate) struct WorkspaceQuery {
    pub(crate) workspace: String,
}

#[derive(Debug, Deserialize)]
pub(crate) struct UploadAttachmentBody {
    pub(crate) filename: String,
    pub(crate) data_base64: String,
}

pub(crate) fn attachment_response(filename: &str, bytes: Vec<u8>) -> Response {
    let (mime, is_image) = detect_attachment_mime(filename, &bytes);
    let safe_inline = is_image && mime != "image/svg+xml";
    let disposition = if safe_inline { "inline" } else { "attachment" };
    (
        [
            (header::CONTENT_TYPE, mime),
            (header::CONTENT_DISPOSITION, disposition),
            (
                header::HeaderName::from_static("x-content-type-options"),
                "nosniff",
            ),
            (
                header::HeaderName::from_static("content-security-policy"),
                "default-src 'none'; sandbox",
            ),
        ],
        Body::from(bytes),
    )
        .into_response()
}

pub(crate) fn load_ws(state: &AppState, name: &str) -> Result<WorkspaceConfig, ApiError> {
    let global = GlobalConfig::load(&state.global_config_path)?;
    let dir = global
        .workspaces
        .get(name)
        .ok_or_else(|| EngineerError::WorkspaceNotFound(name.to_string()))?;
    Ok(WorkspaceConfig::load_from_dir(dir)?)
}

pub(crate) fn sanitize_relative_path(raw: &str) -> Result<PathBuf, ApiError> {
    if raw.trim().is_empty() {
        return Err(ApiError::bad_request("invalid artifact path".to_string()));
    }
    let p = Path::new(raw);
    let mut count = 0usize;
    for comp in p.components() {
        if !matches!(comp, Component::Normal(_)) {
            return Err(ApiError::bad_request("invalid artifact path".to_string()));
        }
        count += 1;
    }
    if count == 0 {
        return Err(ApiError::bad_request("invalid artifact path".to_string()));
    }
    Ok(p.to_path_buf())
}
