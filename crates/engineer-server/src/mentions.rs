//! `@file:` / `@dir:` chat mentions.
//!
//! Stored message text keeps tokens like `@file:<target>/<relative-path>`;
//! `expand_mentions` rewrites valid tokens to absolute paths for the agent
//! prompt (`wire_text`) only. Listing powers the composer's `@` popup.

use std::collections::BTreeSet;
use std::path::{Component, Path, PathBuf};
use std::process::Command;

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MentionFileItem {
    pub target: String,
    /// Path relative to the target root, `/`-separated. Empty for the root dir itself.
    pub path: String,
    pub kind: String, // "file" | "dir"
}

const MAX_RESULTS: usize = 24;
const MAX_LISTED_FILES: usize = 50_000;
const FALLBACK_MAX_DEPTH: usize = 6;
const FALLBACK_MAX_ENTRIES: usize = 2_000;
const FALLBACK_SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    ".venv",
    "venv",
    ".idea",
    ".next",
    "dist",
    "build",
    ".turbo",
];

/// Lists mentionable files/dirs for one target root.
///
/// Prefers `git ls-files` (tracked + untracked, ignore-respecting) and
/// synthesizes directory entries from file path prefixes. Falls back to a
/// bounded filesystem walk for non-git folders.
pub fn list_target_paths(root: &Path) -> Vec<(String, &'static str)> {
    if !root.exists() {
        return Vec::new();
    }
    if let Some(files) = git_listed_files(root) {
        let mut dirs: BTreeSet<String> = BTreeSet::new();
        for f in &files {
            let mut prefix = String::new();
            let parts: Vec<&str> = f.split('/').collect();
            for part in &parts[..parts.len().saturating_sub(1)] {
                if !prefix.is_empty() {
                    prefix.push('/');
                }
                prefix.push_str(part);
                dirs.insert(prefix.clone());
            }
        }
        let mut out: Vec<(String, &'static str)> = dirs
            .into_iter()
            .map(|d| (d, "dir"))
            .chain(files.into_iter().map(|f| (f, "file")))
            .collect();
        out.sort_by(|a, b| a.0.cmp(&b.0));
        return out;
    }
    walk_target_paths(root)
}

fn git_listed_files(root: &Path) -> Option<Vec<String>> {
    let output = Command::new("git")
        .args([
            "-C",
            &root.to_string_lossy(),
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
        ])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let mut files: Vec<String> = text
        .split('\0')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .take(MAX_LISTED_FILES)
        .map(str::to_string)
        .collect();
    files.sort();
    files.dedup();
    Some(files)
}

fn walk_target_paths(root: &Path) -> Vec<(String, &'static str)> {
    fn visit(
        dir: &Path,
        prefix: &str,
        depth: usize,
        out: &mut Vec<(String, &'static str)>,
        budget: &mut usize,
    ) {
        if depth > FALLBACK_MAX_DEPTH || *budget == 0 {
            return;
        }
        let entries = match std::fs::read_dir(dir) {
            Ok(e) => e,
            Err(_) => return,
        };
        let mut names: Vec<(String, PathBuf, bool)> = Vec::new();
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') {
                continue;
            }
            let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
            if is_dir && FALLBACK_SKIP_DIRS.contains(&name.as_str()) {
                continue;
            }
            names.push((name, entry.path(), is_dir));
        }
        names.sort();
        for (name, path, is_dir) in names {
            if *budget == 0 {
                return;
            }
            *budget -= 1;
            let rel = if prefix.is_empty() {
                name.clone()
            } else {
                format!("{prefix}/{name}")
            };
            if is_dir {
                out.push((rel.clone(), "dir"));
                visit(&path, &rel, depth + 1, out, budget);
            } else {
                out.push((rel, "file"));
            }
        }
    }

    let mut out = Vec::new();
    let mut budget = FALLBACK_MAX_ENTRIES;
    visit(root, "", 0, &mut out, &mut budget);
    out.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(b.1)));
    out
}

/// Filters all targets' paths by `query` and ranks matches.
///
/// Query may start with `<target>/` to scope to one target; a partial target
/// prefix (no `/` yet) matches target names. Ranking: basename prefix >
/// path prefix > path substring > target-name match; dirs win ties.
pub fn search_mentions(
    targets: &[(String, PathBuf)],
    query: &str,
) -> Vec<MentionFileItem> {
    let directives = parse_query_directives(query);
    let mut scored: Vec<(u8, MentionFileItem)> = Vec::new();

    for (target_name, root) in targets {
        if let Some(prefixes) = &directives.target_prefixes {
            if !prefixes.iter().any(|p| target_name.starts_with(p)) {
                continue;
            }
        }
        for (path, kind) in list_target_paths(root) {
            for rest in query_rests(query, target_name) {
                if let Some(score) = mention_score(target_name, &path, kind, &rest) {
                    scored.push((
                        score,
                        MentionFileItem {
                            target: target_name.clone(),
                            path: path.clone(),
                            kind: kind.to_string(),
                        },
                    ));
                    break;
                }
            }
        }
    }

    scored.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| kind_rank(&a.1.kind).cmp(&kind_rank(&b.1.kind)))
            .then_with(|| a.1.target.cmp(&b.1.target))
            .then_with(|| a.1.path.cmp(&b.1.path))
    });
    scored.truncate(MAX_RESULTS);
    scored.into_iter().map(|(_, item)| item).collect()
}

fn kind_rank(kind: &str) -> u8 {
    if kind == "dir" {
        0
    } else {
        1
    }
}

struct QueryDirectives {
    target_prefixes: Option<Vec<String>>,
}

fn parse_query_directives(query: &str) -> QueryDirectives {
    if let Some((head, _)) = query.split_once('/') {
        if !head.is_empty() && !head.contains(':') {
            return QueryDirectives {
                target_prefixes: Some(vec![head.to_lowercase()]),
            };
        }
    }
    QueryDirectives {
        target_prefixes: None,
    }
}

/// Candidate remainders of `query` to match against one target's paths:
/// the full query, plus the part after `<target>/` when applicable.
fn query_rests(query: &str, target_name: &str) -> Vec<String> {
    let mut rests = vec![query.to_lowercase()];
    if let Some((head, tail)) = query.split_once('/') {
        if head.eq_ignore_ascii_case(target_name) {
            rests.push(tail.to_lowercase());
        }
    }
    rests
}

fn mention_score(target: &str, path: &str, kind: &str, query: &str) -> Option<u8> {
    if query.is_empty() {
        return Some(2);
    }
    let q = query.to_lowercase();
    let p = path.to_lowercase();
    let basename = p.rsplit('/').next().unwrap_or(&p);
    if basename.starts_with(&q) {
        return Some(0);
    }
    if p.starts_with(&q) {
        return Some(1);
    }
    if p.contains(&q) {
        return Some(2);
    }
    if target.to_lowercase().starts_with(&q) && kind == "dir" {
        return Some(3);
    }
    None
}

/// Rewrites valid `@file:<target>/<rel>` / `@dir:<target>/<rel>` tokens to
/// absolute paths. Unknown targets, missing paths, kind mismatches, and
/// unsafe (`..`/absolute) paths are left untouched.
pub fn expand_mentions(text: &str, targets: &[(String, PathBuf)]) -> String {
    if targets.is_empty() || !text.contains('@') {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'@' && (i == 0 || bytes[i - 1].is_ascii_whitespace()) {
            if let Some((is_file, rest_start)) = match_token_prefix(&text[i..]) {
                let token_start = i + rest_start;
                let mut end = token_start;
                while end < bytes.len() && !bytes[end].is_ascii_whitespace() {
                    end += 1;
                }
                let token = &text[token_start..end];
                let trimmed_len = token
                    .trim_end_matches(|c: char| {
                        matches!(c, '.' | ',' | ';' | ':' | '!' | '?' | ')' | ']' | '}')
                    })
                    .len();
                if let Some(abs) =
                    resolve_mention(&token[..trimmed_len], is_file, targets)
                {
                    out.push_str(&abs);
                    out.push_str(&token[trimmed_len..]);
                    i = end;
                    continue;
                }
            }
        }
        // Push one full UTF-8 char.
        let ch_len = utf8_len(bytes[i]);
        let next = (i + ch_len).min(bytes.len());
        out.push_str(&text[i..next]);
        i = next;
    }
    out
}

/// If `s` starts with `@file:` or `@dir:`, returns whether it's a file token
/// and the byte offset where the `<target>/<path>` part begins (after `@file:`).
fn match_token_prefix(s: &str) -> Option<(bool, usize)> {
    if let Some(rest) = s.strip_prefix("@file:") {
        Some((true, s.len() - rest.len()))
    } else if let Some(rest) = s.strip_prefix("@dir:") {
        Some((false, s.len() - rest.len()))
    } else {
        None
    }
}

fn utf8_len(first: u8) -> usize {
    if first < 0x80 {
        1
    } else if first >> 5 == 0b110 {
        2
    } else if first >> 4 == 0b1110 {
        3
    } else {
        4
    }
}

fn resolve_mention(token: &str, is_file: bool, targets: &[(String, PathBuf)]) -> Option<String> {
    let (target_name, rel) = token.split_once('/')?;
    let candidate = Path::new(rel);
    if rel.is_empty() || !candidate.components().all(|c| matches!(c, Component::Normal(_))) {
        return None;
    }
    let (_, root) = targets.iter().find(|(name, _)| name == target_name)?;
    let full = root.join(candidate);
    let ok = if is_file {
        full.is_file()
    } else {
        full.is_dir()
    };
    if ok {
        Some(full.to_string_lossy().into_owned())
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::process::Command as ProcCommand;
    use tempfile::TempDir;

    fn git(dir: &Path, args: &[&str]) {
        let out = ProcCommand::new("git")
            .current_dir(dir)
            .args(args)
            .output()
            .expect("git should run");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    }

    fn init_git_repo(dir: &Path) {
        git(dir, &["init", "-q"]);
        git(dir, &["config", "user.email", "test@example.com"]);
        git(dir, &["config", "user.name", "Test"]);
    }

    fn write(path: &Path, contents: &str) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, contents).unwrap();
    }

    fn targets(pairs: &[(&str, &Path)]) -> Vec<(String, PathBuf)> {
        pairs
            .iter()
            .map(|(name, path)| (name.to_string(), path.to_path_buf()))
            .collect()
    }

    #[test]
    fn lists_tracked_and_untracked_files_and_dirs_ignoring_gitignored() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path().join("repo");
        fs::create_dir_all(&root).unwrap();
        init_git_repo(&root);
        write(&root.join("src/main.rs"), "fn main() {}");
        write(&root.join("README.md"), "# hi");
        write(&root.join(".gitignore"), "ignored.log\n");
        git(&root, &["add", "src/main.rs", "README.md", ".gitignore"]);
        git(&root, &["commit", "-qm", "init"]);
        write(&root.join("src/lib.rs"), "// untracked");
        write(&root.join("ignored.log"), "secret");

        let listed = list_target_paths(&root);
        assert!(listed.contains(&("src/main.rs".to_string(), "file")));
        assert!(listed.contains(&("src/lib.rs".to_string(), "file")));
        assert!(listed.contains(&("README.md".to_string(), "file")));
        assert!(listed.contains(&("src".to_string(), "dir")));
        assert!(!listed.iter().any(|(p, _)| p == "ignored.log"));
    }

    #[test]
    fn fallback_walk_skips_junk_dirs_for_non_git_folder() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path().join("plain");
        write(&root.join("src/app.ts"), "");
        write(&root.join("node_modules/dep/index.js"), "");
        write(&root.join(".git/config"), "");
        write(&root.join("target/debug/build.o"), "");

        let listed = list_target_paths(&root);
        assert!(listed.contains(&("src/app.ts".to_string(), "file")));
        assert!(listed.contains(&("src".to_string(), "dir")));
        assert!(!listed.iter().any(|(p, _)| p.starts_with("node_modules")));
        assert!(!listed.iter().any(|(p, _)| p.starts_with("target")));
        assert!(!listed.iter().any(|(p, _)| p.starts_with(".git")));
    }

    #[test]
    fn search_ranks_basename_prefix_first_and_scopes_by_target() {
        let tmp = TempDir::new().unwrap();
        let a = tmp.path().join("a");
        let b = tmp.path().join("b");
        write(&a.join("src/app/main.rs"), "");
        write(&a.join("src/apple.rs"), "");
        write(&b.join("docs/apple-guide.md"), "");

        let all = targets(&[("alpha", &a), ("beta", &b)]);
        let results = search_mentions(&all, "app");
        assert!(!results.is_empty());
        // Basename-prefix matches ("app" dir, "apple.rs") rank before substring-only hits.
        assert_eq!(results[0].kind, "dir");
        assert_eq!(results[0].path, "src/app");

        let scoped = search_mentions(&all, "beta/app");
        assert!(scoped.iter().all(|r| r.target == "beta"));
        assert_eq!(scoped.len(), 1);
        assert_eq!(scoped[0].path, "docs/apple-guide.md");
    }

    #[test]
    fn expand_replaces_valid_file_and_dir_tokens_with_abs_paths() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path().join("web");
        write(&root.join("src/App.tsx"), "");
        fs::create_dir_all(root.join("src/components")).unwrap();

        let all = targets(&[("web", &root)]);
        let abs_file = root.join("src/App.tsx").to_string_lossy().into_owned();
        let abs_dir = root.join("src/components").to_string_lossy().into_owned();

        assert_eq!(
            expand_mentions("look at @file:web/src/App.tsx pleases", &all),
            format!("look at {abs_file} pleases")
        );
        assert_eq!(
            expand_mentions("@dir:web/src/components!", &all),
            format!("{abs_dir}!")
        );
        // Trailing sentence punctuation is not swallowed into the path.
        assert_eq!(
            expand_mentions("see @file:web/src/App.tsx.", &all),
            format!("see {abs_file}.")
        );
    }

    #[test]
    fn expand_leaves_invalid_or_unrelated_at_text_untouched() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path().join("web");
        write(&root.join("src/App.tsx"), "");
        fs::create_dir_all(root.join("src/components")).unwrap();

        let all = targets(&[("web", &root)]);
        for input in [
            "mail user@example.com please",
            "hi @someone there",
            "unknown @file:nope/src/App.tsx",
            "missing @file:web/src/missing.tsx",
            "wrong kind @file:web/src/components",
            "wrong kind @dir:web/src/App.tsx",
            "traversal @file:web/../secret.txt",
            "absolute @file:web//etc/passwd",
            "no slash @file:web",
            "glued x@file:web/src/App.tsx",
        ] {
            assert_eq!(expand_mentions(input, &all), input, "input: {input}");
        }
    }

    #[test]
    fn expand_handles_multiple_mentions_and_no_targets() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path().join("web");
        write(&root.join("a.txt"), "");
        write(&root.join("b.txt"), "");

        let all = targets(&[("web", &root)]);
        let out = expand_mentions("@file:web/a.txt and @file:web/b.txt", &all);
        assert_eq!(
            out,
            format!(
                "{} and {}",
                root.join("a.txt").display(),
                root.join("b.txt").display()
            )
        );
        assert_eq!(expand_mentions("@file:web/a.txt", &[]), "@file:web/a.txt");
    }
}
