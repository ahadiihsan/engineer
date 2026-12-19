//! Slug validation, lexical relative-path sanitization, and canonical root containment.

use std::ffi::OsString;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

use crate::error::{IcmError, Result};

const MAX_SLUG_LEN: usize = 128;

/// Validates an ICM identifier slug (workflow, policy, node, edge, work item, run, task, actor).
///
/// Accepts non-empty ASCII strings up to 128 bytes that start with an ASCII alphanumeric
/// character and contain only ASCII alphanumeric characters, `-`, or `_`.
pub fn validate_slug(id: &str) -> Result<()> {
    if id.is_empty() {
        return Err(IcmError::InvalidId("identifier must not be empty".into()));
    }
    if id.len() > MAX_SLUG_LEN {
        return Err(IcmError::InvalidId(format!(
            "identifier '{id}' exceeds maximum length of {MAX_SLUG_LEN} bytes"
        )));
    }
    let mut chars = id.chars();
    let Some(first) = chars.next() else {
        return Err(IcmError::InvalidId("identifier must not be empty".into()));
    };
    if !first.is_ascii_alphanumeric() {
        return Err(IcmError::InvalidId(format!(
            "identifier '{id}' must start with an ASCII letter or digit"
        )));
    }
    if !chars.all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err(IcmError::InvalidId(format!(
            "identifier '{id}' may only contain ASCII letters, digits, '-', or '_'"
        )));
    }
    Ok(())
}

/// Validates that `raw` is a non-empty relative path containing only normal path segments
/// (rejecting empty strings, NUL bytes, backslashes, `.`, `..`, root `/`, and Windows prefixes).
pub fn sanitize_relative_path(raw: &str) -> Result<PathBuf> {
    if raw.trim().is_empty() {
        return Err(IcmError::InvalidPath("path must not be empty".into()));
    }
    if raw.contains('\0') {
        return Err(IcmError::InvalidPath(format!(
            "path '{raw}' must not contain NUL bytes"
        )));
    }
    if raw.contains('\\') {
        return Err(IcmError::InvalidPath(format!(
            "path '{raw}' must use forward slashes only"
        )));
    }
    for segment in raw.split('/') {
        if segment == "." || segment == ".." {
            return Err(IcmError::InvalidPath(format!(
                "path '{raw}' must not contain '.' or '..' segments"
            )));
        }
    }

    let mut clean = PathBuf::new();
    let mut count = 0usize;
    for comp in Path::new(raw).components() {
        match comp {
            Component::Normal(part) => {
                clean.push(part);
                count += 1;
            }
            _ => {
                return Err(IcmError::InvalidPath(format!(
                    "path '{raw}' must be a relative path with normal segments only"
                )));
            }
        }
    }
    if count == 0 {
        return Err(IcmError::InvalidPath("path must not be empty".into()));
    }
    Ok(clean)
}

/// Canonicalizes `root` and `target` (or the nearest existing ancestor of `target`) and
/// verifies that the resolved path stays inside `root`.
///
/// Rejects symlink escapes, dangling symlinks, parent traversal in non-existent suffixes,
/// and paths outside `root` with [`IcmError::ScopeViolation`].
pub fn verify_canonical_containment(root: &Path, target: &Path) -> Result<PathBuf> {
    let canon_root = std::fs::canonicalize(root).map_err(|source| IcmError::io(root, source))?;

    let candidate = if target.is_absolute() {
        target.to_path_buf()
    } else {
        root.join(target)
    };

    let mut cursor = candidate;
    let mut suffix: Vec<OsString> = Vec::new();

    let canon_ancestor = loop {
        match std::fs::symlink_metadata(&cursor) {
            Ok(meta) => {
                match std::fs::canonicalize(&cursor) {
                    Ok(canon) => break canon,
                    Err(err) if meta.file_type().is_symlink() => {
                        return Err(IcmError::ScopeViolation(format!(
                            "symlink '{}' cannot be verified within root '{}': {err}",
                            cursor.display(),
                            canon_root.display()
                        )));
                    }
                    Err(err) => return Err(IcmError::io(&cursor, err)),
                }
            }
            Err(err) if err.kind() == ErrorKind::NotFound => {
                match cursor.components().next_back() {
                    Some(Component::Normal(name)) => {
                        suffix.push(name.to_os_string());
                        cursor.pop();
                    }
                    Some(Component::CurDir) => {
                        cursor.pop();
                    }
                    Some(Component::ParentDir) => {
                        return Err(IcmError::ScopeViolation(format!(
                            "path '{}' traverses parent directory above non-existent segment",
                            target.display()
                        )));
                    }
                    Some(Component::RootDir | Component::Prefix(_)) | None => {
                        return Err(IcmError::ScopeViolation(format!(
                            "path '{}' has no existing ancestor within root '{}'",
                            target.display(),
                            canon_root.display()
                        )));
                    }
                }
            }
            Err(err) => return Err(IcmError::io(&cursor, err)),
        }
    };

    if !canon_ancestor.starts_with(&canon_root) {
        return Err(IcmError::ScopeViolation(format!(
            "path '{}' resolves to '{}' outside authorized root '{}'",
            target.display(),
            canon_ancestor.display(),
            canon_root.display()
        )));
    }

    let mut resolved = canon_ancestor;
    for part in suffix.into_iter().rev() {
        resolved.push(part);
    }

    if !resolved.starts_with(&canon_root) {
        return Err(IcmError::ScopeViolation(format!(
            "path '{}' escapes authorized root '{}'",
            target.display(),
            canon_root.display()
        )));
    }

    Ok(resolved)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::TempDir;

    #[test]
    fn validate_slug_accepts_valid_identifiers() {
        for ok in [
            "a",
            "triage",
            "builtin_parity",
            "WI-001",
            "run_2026-12-19",
            "Node2",
        ] {
            assert!(validate_slug(ok).is_ok(), "expected valid slug for {ok:?}");
        }
    }

    #[test]
    fn validate_slug_rejects_invalid_identifiers() {
        let too_long = "a".repeat(MAX_SLUG_LEN + 1);
        for bad in [
            "",
            " ",
            ".",
            "..",
            "-leading",
            "_leading",
            "has space",
            "a/b",
            "a\\b",
            "a.b",
            "café",
            "id\0nul",
            too_long.as_str(),
        ] {
            assert!(
                matches!(validate_slug(bad), Err(IcmError::InvalidId(_))),
                "expected InvalidId for {bad:?}"
            );
        }
    }

    #[test]
    fn sanitize_relative_path_accepts_clean_paths() {
        assert_eq!(
            sanitize_relative_path("brief.md").unwrap(),
            PathBuf::from("brief.md")
        );
        assert_eq!(
            sanitize_relative_path("tickets/ticket-01.md").unwrap(),
            PathBuf::from("tickets/ticket-01.md")
        );
        assert_eq!(
            sanitize_relative_path("a//b/c.yaml").unwrap(),
            PathBuf::from("a/b/c.yaml")
        );
    }

    #[test]
    fn sanitize_relative_path_rejects_unsafe_paths() {
        for bad in [
            "",
            "   ",
            ".",
            "..",
            "./brief.md",
            "../secret.md",
            "a/../b",
            "a/./b",
            "/etc/passwd",
            "a\\b.md",
            "a\0b.md",
        ] {
            assert!(
                matches!(sanitize_relative_path(bad), Err(IcmError::InvalidPath(_))),
                "expected InvalidPath for {bad:?}"
            );
        }
    }

    #[test]
    fn containment_accepts_existing_and_non_existent_paths_inside_root() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().join("root");
        fs::create_dir_all(root.join("sub")).unwrap();
        let existing = root.join("sub/file.md");
        fs::write(&existing, "ok").unwrap();

        let canon_root = fs::canonicalize(&root).unwrap();
        let got_existing = verify_canonical_containment(&root, &existing).unwrap();
        assert_eq!(got_existing, canon_root.join("sub/file.md"));

        let missing = root.join("new_dir/new_file.md");
        let got_missing = verify_canonical_containment(&root, &missing).unwrap();
        assert_eq!(got_missing, canon_root.join("new_dir/new_file.md"));

        let got_relative = verify_canonical_containment(&root, Path::new("sub/other.md")).unwrap();
        assert_eq!(got_relative, canon_root.join("sub/other.md"));
    }

    #[test]
    fn containment_rejects_prefix_collision_and_parent_traversal() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().join("root");
        let sibling = dir.path().join("root-evil");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(&sibling).unwrap();
        let evil_file = sibling.join("secret.md");
        fs::write(&evil_file, "secret").unwrap();

        assert!(matches!(
            verify_canonical_containment(&root, &evil_file),
            Err(IcmError::ScopeViolation(_))
        ));
        assert!(matches!(
            verify_canonical_containment(&root, Path::new("../root-evil/secret.md")),
            Err(IcmError::ScopeViolation(_))
        ));
        assert!(matches!(
            verify_canonical_containment(&root, &root.join("missing/../../root-evil/secret.md")),
            Err(IcmError::ScopeViolation(_))
        ));
    }

    #[cfg(unix)]
    #[test]
    fn containment_rejects_symlink_escape_for_existing_and_new_targets() {
        use std::os::unix::fs::symlink;

        let dir = TempDir::new().unwrap();
        let root = dir.path().join("root");
        let outside = dir.path().join("outside");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(&outside).unwrap();
        let secret = outside.join("secret.md");
        fs::write(&secret, "top-secret").unwrap();

        // Direct file symlink escaping root.
        let file_link = root.join("escape_file.md");
        symlink(&secret, &file_link).unwrap();
        assert!(matches!(
            verify_canonical_containment(&root, &file_link),
            Err(IcmError::ScopeViolation(_))
        ));

        // Directory symlink escaping root, targeting a not-yet-existing child.
        let dir_link = root.join("escape_dir");
        symlink(&outside, &dir_link).unwrap();
        assert!(matches!(
            verify_canonical_containment(&root, &dir_link.join("nested/new.md")),
            Err(IcmError::ScopeViolation(_))
        ));

        // Dangling symlink pointing outside root.
        let dangling_link = root.join("dangling.md");
        symlink(outside.join("does_not_exist.md"), &dangling_link).unwrap();
        assert!(matches!(
            verify_canonical_containment(&root, &dangling_link),
            Err(IcmError::ScopeViolation(_))
        ));
    }

    #[cfg(unix)]
    #[test]
    fn containment_allows_internal_symlink_within_root() {
        use std::os::unix::fs::symlink;

        let dir = TempDir::new().unwrap();
        let root = dir.path().join("root");
        let sub = root.join("sub");
        fs::create_dir_all(&sub).unwrap();
        let real = sub.join("real.md");
        fs::write(&real, "inside").unwrap();

        let alias = root.join("alias.md");
        symlink(&real, &alias).unwrap();

        let canon_root = fs::canonicalize(&root).unwrap();
        let resolved = verify_canonical_containment(&root, &alias).unwrap();
        assert_eq!(resolved, canon_root.join("sub/real.md"));
    }
}
