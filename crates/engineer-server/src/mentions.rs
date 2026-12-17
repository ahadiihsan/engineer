//! `@file:` / `@dir:` / `@gh-issue:` chat mentions.
//!
//! Stored message text keeps tokens like `@file:<target>/<relative-path>` and
//! `@gh-issue:<owner>/<repo>#<number>`; expansion rewrites valid tokens to
//! absolute paths / readable issue references for the agent prompt
//! (`wire_text`) only. Listing powers the composer's `@` popup.

use std::collections::{BTreeSet, HashMap};
use std::path::{Component, Path, PathBuf};
use std::process::Command;

use serde::Serialize;

use crate::github::{IssueCache, MentionIssue};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MentionItem {
    pub target: String,
    /// Relative path for files/dirs; `<repo>#<number>` for GitHub issues.
    pub path: String,
    pub kind: String, // "file" | "dir" | "gh-issue"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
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
pub fn search_mentions(targets: &[(String, PathBuf)], query: &str) -> Vec<MentionItem> {
    let directives = parse_query_directives(query);
    let mut scored: Vec<(u8, MentionItem)> = Vec::new();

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
                        MentionItem {
                            target: target_name.clone(),
                            path: path.clone(),
                            kind: kind.to_string(),
                            title: None,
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

/// Open issues across the workspace's linked repositories, filtered and ranked
/// for the composer's `@gh-issue:` popup.
pub async fn search_issues(
    cache: &IssueCache,
    repos: &[String],
    query: &str,
) -> Result<Vec<MentionItem>, String> {
    if repos.is_empty() {
        return Ok(Vec::new());
    }
    let results =
        futures_util::future::join_all(repos.iter().map(|repo| cache.open_issues(repo))).await;
    let mut issues = Vec::new();
    let mut last_error = None;
    let mut any_ok = false;
    for result in results {
        match result {
            Ok(found) => {
                any_ok = true;
                issues.extend(found);
            }
            Err(error) => last_error = Some(error),
        }
    }
    if !any_ok {
        return Err(last_error.unwrap_or_else(|| "Could not load GitHub issues".to_string()));
    }
    Ok(rank_issue_mentions(issues, query))
}

/// Ranking: reference prefix > number/title prefix > substring; ties sort by
/// repository and issue number.
pub fn rank_issue_mentions(issues: Vec<MentionIssue>, query: &str) -> Vec<MentionItem> {
    let q = query.trim().to_lowercase();
    let mut scored: Vec<(u8, MentionIssue)> = issues
        .into_iter()
        .filter_map(|issue| issue_score(&issue, &q).map(|score| (score, issue)))
        .collect();
    scored.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| a.1.repo.cmp(&b.1.repo))
            .then_with(|| a.1.number.cmp(&b.1.number))
    });
    scored.truncate(MAX_RESULTS);
    scored
        .into_iter()
        .map(|(_, issue)| issue_to_item(issue))
        .collect()
}

fn issue_score(issue: &MentionIssue, q: &str) -> Option<u8> {
    if q.is_empty() {
        return Some(2);
    }
    let repo = issue.repo.to_lowercase();
    let reference = format!("{repo}#{}", issue.number);
    let hash_number = format!("#{}", issue.number);
    let digits = issue.number.to_string();
    let title = issue.title.to_lowercase();
    if reference.starts_with(q) {
        return Some(0);
    }
    if hash_number.starts_with(q) || digits.starts_with(q) || title.starts_with(q) {
        return Some(1);
    }
    if reference.contains(q) || title.contains(q) || repo.contains(q) {
        return Some(2);
    }
    None
}

fn issue_to_item(issue: MentionIssue) -> MentionItem {
    let (owner, repo) = issue
        .repo
        .split_once('/')
        .unwrap_or((issue.repo.as_str(), ""));
    MentionItem {
        target: owner.to_string(),
        path: format!("{repo}#{}", issue.number),
        kind: "gh-issue".to_string(),
        title: Some(issue.title),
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
    let spans = scan_tokens(text);
    if spans.is_empty() {
        return text.to_string();
    }
    rewrite_mentions(text, &spans, targets, &HashMap::new())
}

/// Rewrites file/dir mentions to absolute paths and open `@gh-issue:` mentions
/// to readable issue references. Missing, closed, or unreachable issues are
/// left untouched.
pub async fn expand_all_mentions(
    text: &str,
    targets: &[(String, PathBuf)],
    issue_cache: &IssueCache,
) -> String {
    if !text.contains('@') {
        return text.to_string();
    }
    if !text.contains("@gh-issue:") {
        return expand_mentions(text, targets);
    }
    let spans = scan_tokens(text);
    if spans.is_empty() {
        return text.to_string();
    }
    let mut refs: Vec<(&str, u64)> = Vec::new();
    for span in &spans {
        if let MentionToken::Issue { repo, number } = &span.token {
            let seen = refs
                .iter()
                .any(|(seen_repo, seen_number)| *seen_repo == *repo && *seen_number == *number);
            if !seen {
                refs.push((repo, *number));
            }
        }
    }
    let resolved = futures_util::future::join_all(
        refs.iter()
            .map(|(repo, number)| issue_cache.open_issue(repo, *number)),
    )
    .await;
    let issues: HashMap<String, MentionIssue> = refs
        .into_iter()
        .zip(resolved)
        .filter_map(|((repo, number), issue)| {
            issue.map(|issue| (format!("{repo}#{number}"), issue))
        })
        .collect();
    rewrite_mentions(text, &spans, targets, &issues)
}

#[derive(Clone, Copy)]
enum TokenKind {
    File,
    Dir,
    Issue,
}

enum MentionToken<'a> {
    File {
        is_file: bool,
        target: &'a str,
        path: &'a str,
    },
    Issue {
        repo: &'a str,
        number: u64,
    },
}

struct TokenSpan<'a> {
    /// Start of the leading `@`.
    start: usize,
    /// End of the token, before any trailing prose punctuation.
    end: usize,
    token: MentionToken<'a>,
}

fn scan_tokens(text: &str) -> Vec<TokenSpan<'_>> {
    let mut spans = Vec::new();
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'@' && (i == 0 || bytes[i - 1].is_ascii_whitespace()) {
            if let Some((kind, rest_start)) = match_token_prefix(&text[i..]) {
                let token_start = i + rest_start;
                let mut end = token_start;
                while end < bytes.len() && !bytes[end].is_ascii_whitespace() {
                    end += 1;
                }
                let raw = &text[token_start..end];
                let trimmed = raw.trim_end_matches(|c: char| {
                    matches!(c, '.' | ',' | ';' | ':' | '!' | '?' | ')' | ']' | '}')
                });
                if let Some(token) = parse_token(kind, trimmed) {
                    spans.push(TokenSpan {
                        start: i,
                        end: token_start + trimmed.len(),
                        token,
                    });
                }
                i = end;
                continue;
            }
        }
        i = (i + utf8_len(bytes[i])).min(bytes.len());
    }
    spans
}

fn match_token_prefix(s: &str) -> Option<(TokenKind, usize)> {
    let (kind, rest) = if let Some(rest) = s.strip_prefix("@file:") {
        (TokenKind::File, rest)
    } else if let Some(rest) = s.strip_prefix("@dir:") {
        (TokenKind::Dir, rest)
    } else {
        (TokenKind::Issue, s.strip_prefix("@gh-issue:")?)
    };
    Some((kind, s.len() - rest.len()))
}

fn parse_token(kind: TokenKind, content: &str) -> Option<MentionToken<'_>> {
    match kind {
        TokenKind::File | TokenKind::Dir => {
            let (target, path) = content.split_once('/')?;
            if target.is_empty() || path.is_empty() {
                return None;
            }
            Some(MentionToken::File {
                is_file: matches!(kind, TokenKind::File),
                target,
                path,
            })
        }
        TokenKind::Issue => {
            let (repo, number) = content.split_once('#')?;
            if !crate::github::valid_repository(repo)
                || number.is_empty()
                || !number.bytes().all(|byte| byte.is_ascii_digit())
            {
                return None;
            }
            let number = number.parse::<u64>().ok().filter(|number| *number > 0)?;
            Some(MentionToken::Issue { repo, number })
        }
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

fn rewrite_mentions(
    text: &str,
    spans: &[TokenSpan<'_>],
    targets: &[(String, PathBuf)],
    issues: &HashMap<String, MentionIssue>,
) -> String {
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    let mut changed = false;
    for span in spans {
        let replacement = match &span.token {
            MentionToken::File {
                is_file,
                target,
                path,
            } => resolve_mention(target, path, *is_file, targets),
            MentionToken::Issue { repo, number } => issues
                .get(&format!("{repo}#{number}"))
                .map(format_issue_reference),
        };
        if let Some(replacement) = replacement {
            out.push_str(&text[last..span.start]);
            out.push_str(&replacement);
            last = span.end;
            changed = true;
        }
    }
    if !changed {
        return text.to_string();
    }
    out.push_str(&text[last..]);
    out
}

fn resolve_mention(
    target_name: &str,
    rel: &str,
    is_file: bool,
    targets: &[(String, PathBuf)],
) -> Option<String> {
    let candidate = Path::new(rel);
    if rel.is_empty()
        || !candidate
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
    {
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

const MAX_ISSUE_BODY_CHARS: usize = 300;

pub fn format_issue_reference(issue: &MentionIssue) -> String {
    let title = collapse_whitespace(&issue.title);
    let mut out = format!(
        "GitHub issue {}#{} \"{}\" ({})",
        issue.repo, issue.number, title, issue.html_url
    );
    if let Some(body) = &issue.body {
        let excerpt = truncate_chars(&collapse_whitespace(body), MAX_ISSUE_BODY_CHARS);
        if !excerpt.is_empty() {
            out.push_str(" — ");
            out.push_str(&excerpt);
        }
    }
    out
}

fn collapse_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    let mut out: String = text.chars().take(max_chars).collect();
    out.push('…');
    out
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

    fn issue(repo: &str, number: u64, title: &str, body: Option<&str>) -> MentionIssue {
        MentionIssue {
            repo: repo.to_string(),
            number,
            title: title.to_string(),
            body: body.map(str::to_string),
            html_url: format!("https://github.com/{repo}/issues/{number}"),
        }
    }

    fn resolved(issues: &[MentionIssue]) -> HashMap<String, MentionIssue> {
        issues
            .iter()
            .map(|issue| (format!("{}#{}", issue.repo, issue.number), issue.clone()))
            .collect()
    }

    #[test]
    fn issue_search_ranks_reference_number_and_title() {
        let issues = vec![
            issue("acme/app", 12, "Login bug", None),
            issue("acme/app", 123, "Refactor auth", None),
            issue("other/lib", 7, "Login timeout", None),
        ];

        let by_reference = rank_issue_mentions(issues.clone(), "acme/app#12");
        assert_eq!(by_reference[0].path, "app#12");
        assert_eq!(by_reference[1].path, "app#123");
        assert_eq!(by_reference[0].kind, "gh-issue");
        assert_eq!(by_reference[0].title.as_deref(), Some("Login bug"));

        let by_number = rank_issue_mentions(issues.clone(), "7");
        assert_eq!(by_number[0].path, "lib#7");

        let by_title = rank_issue_mentions(issues.clone(), "login");
        assert_eq!(by_title.len(), 2);
        assert_eq!(by_title[0].path, "app#12");
        assert_eq!(by_title[1].path, "lib#7");

        assert!(rank_issue_mentions(issues, "nomatch").is_empty());
    }

    #[test]
    fn expand_rewrites_open_issue_tokens_to_readable_references() {
        let issues = resolved(&[issue(
            "acme/app",
            12,
            "Login  bug\non mobile",
            Some("Steps:\n1. open app"),
        )]);
        let text = "fix @gh-issue:acme/app#12, thanks";
        let out = rewrite_mentions(text, &scan_tokens(text), &[], &issues);
        assert_eq!(
            out,
            "fix GitHub issue acme/app#12 \"Login bug on mobile\" (https://github.com/acme/app/issues/12) — Steps: 1. open app, thanks"
        );
    }

    #[test]
    fn expand_leaves_missing_closed_or_invalid_issue_tokens_untouched() {
        let issues = resolved(&[issue("acme/app", 12, "Login bug", None)]);
        for input in [
            "closed @gh-issue:acme/app#13",
            "bad repo @gh-issue:acme#12",
            "bad number @gh-issue:acme/app#0",
            "bad number @gh-issue:acme/app#12a",
            "too many slashes @gh-issue:acme/app/extra#12",
            "glued x@gh-issue:acme/app#12",
        ] {
            assert_eq!(
                rewrite_mentions(input, &scan_tokens(input), &[], &issues),
                input,
                "input: {input}"
            );
        }
    }

    #[test]
    fn expand_handles_mixed_file_and_issue_mentions() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path().join("web");
        write(&root.join("a.txt"), "");
        let all = targets(&[("web", &root)]);
        let issues = resolved(&[issue("acme/app", 12, "Login bug", None)]);

        let text = "@file:web/a.txt and @gh-issue:acme/app#12.";
        let out = rewrite_mentions(text, &scan_tokens(text), &all, &issues);
        assert_eq!(
            out,
            format!(
                "{} and GitHub issue acme/app#12 \"Login bug\" (https://github.com/acme/app/issues/12).",
                root.join("a.txt").display()
            )
        );
    }

    #[test]
    fn issue_reference_omits_blank_body_and_truncates_long_bodies() {
        let blank = format_issue_reference(&issue("acme/app", 1, "Title", Some("  \n ")));
        assert_eq!(
            blank,
            "GitHub issue acme/app#1 \"Title\" (https://github.com/acme/app/issues/1)"
        );

        let long_body = "a".repeat(MAX_ISSUE_BODY_CHARS + 50);
        let formatted = format_issue_reference(&issue("acme/app", 2, "Title", Some(&long_body)));
        assert!(formatted.ends_with(&format!("{}…", "a".repeat(MAX_ISSUE_BODY_CHARS))));
    }
}
