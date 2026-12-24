//! Pure path validation rules shared by HTTP and MCP adapters (no filesystem I/O).

use std::path::{Component, Path, PathBuf};

use crate::error::{EngineerError, Result};

/// Validates that `raw` is a non-empty relative path containing only normal path segments
/// (rejecting empty strings, `.`, `..`, root `/`, and Windows prefixes).
pub fn sanitize_relative_path(raw: &str) -> Result<PathBuf> {
    if raw.trim().is_empty() {
        return Err(EngineerError::InvalidTransition(
            "invalid artifact path".to_string(),
        ));
    }
    let p = Path::new(raw);
    let mut count = 0usize;
    for comp in p.components() {
        if !matches!(comp, Component::Normal(_)) {
            return Err(EngineerError::InvalidTransition(
                "invalid artifact path".to_string(),
            ));
        }
        count += 1;
    }
    if count == 0 {
        return Err(EngineerError::InvalidTransition(
            "invalid artifact path".to_string(),
        ));
    }
    Ok(p.to_path_buf())
}

/// Returns `true` for control-plane-owned metadata files that agents must not
/// overwrite directly through artifact submission tools.
pub fn is_protected_control_plane_path(rel: &Path) -> bool {
    let Some(first) = rel.components().next().and_then(|c| c.as_os_str().to_str()) else {
        return true;
    };
    let lower = first.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "readme.md"
            | "execution_state.yaml"
            | "verification_state.yaml"
            | "rewind-request.md"
            | "sessions"
            | "attachments"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_accepts_clean_relative_paths() {
        assert_eq!(
            sanitize_relative_path("brief.md").unwrap(),
            PathBuf::from("brief.md")
        );
        assert_eq!(
            sanitize_relative_path("tickets/ticket-01.md").unwrap(),
            PathBuf::from("tickets/ticket-01.md")
        );
    }

    #[test]
    fn sanitize_rejects_traversal_and_absolute_paths() {
        for bad in [
            "",
            "   ",
            ".",
            "..",
            "../secret.md",
            "/etc/passwd",
            "a/../b",
        ] {
            assert!(
                sanitize_relative_path(bad).is_err(),
                "expected error for {bad:?}"
            );
        }
    }

    #[test]
    fn detects_protected_control_plane_files() {
        for protected in [
            "README.md",
            "readme.md",
            "execution_state.yaml",
            "verification_state.yaml",
            "rewind-request.md",
            "sessions/session.chat.jsonl",
            "attachments/image.png",
        ] {
            assert!(
                is_protected_control_plane_path(Path::new(protected)),
                "expected protection for {protected}"
            );
        }
        assert!(!is_protected_control_plane_path(Path::new("brief.md")));
        assert!(!is_protected_control_plane_path(Path::new(
            "tickets/README.md"
        )));
    }
}
