//! Which agent actions "auto-edits" approves without asking.
//!
//! An action is approved for the files it touches, not for its name alone. A request that
//! does not say clearly which files it touches goes to the person.

use std::path::{Component, Path, PathBuf};

use engineer_core::domain::paths::is_protected_control_plane_path;
use serde_json::{json, Value};

use super::drivers::acp_tool_call_input;
use super::{ChatApprovalLevel, ChatLaunchConfig};

/// Files that make Git, an editor or an agent run commands or skip approvals.
const COMMAND_SETTINGS: &[&str] = &[
    ".git",
    ".claude",
    ".codex",
    ".cursor",
    ".gemini",
    ".opencode",
    "opencode.json",
    "opencode.jsonc",
    ".commandcode",
    ".antigravity",
    ".agent",
    ".agents",
    ".husky",
    ".githooks",
    ".vscode",
    ".idea",
    ".zed",
    ".devcontainer",
    ".envrc",
    ".mcp.json",
];

/// Where [`engineer_core::config::WorkspaceConfig::active_work_dir`] keeps board items.
const ACTIVE_WORK_DIR: &str = "active-work";

/// More steps than this to write out a file pattern, and the person decides.
const MAX_PATTERN_STEPS: usize = 256;

#[derive(Debug, Clone)]
pub(crate) struct AgentFolders {
    pub(crate) cwd: PathBuf,
    pub(crate) sources: Vec<PathBuf>,
    /// The workspace's other repositories.
    pub(crate) readable: Vec<PathBuf>,
    /// The item's records. Agents may read them. Board agents also write documents here;
    /// anything else changes through ecplane's tools.
    pub(crate) item_dir: PathBuf,
    /// The records of every item in the workspace.
    pub(crate) artifacts_dir: PathBuf,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FileAccess {
    Read,
    SearchText,
    FindFiles,
    Write,
}

pub(crate) fn should_auto_approve(
    level: ChatApprovalLevel,
    folders: &AgentFolders,
    tool_name: &str,
    input: &Value,
) -> bool {
    match level {
        ChatApprovalLevel::Auto => true,
        ChatApprovalLevel::AutoEdits => {
            file_access(tool_name).is_some_and(|access| folders.allow(access, input))
        }
        ChatApprovalLevel::Ask => false,
    }
}

/// ACP agents describe a tool by a title they write themselves, and its files in several
/// places. All of them have to agree.
pub(crate) fn should_auto_approve_acp(
    level: ChatApprovalLevel,
    folders: &AgentFolders,
    title: &str,
    tool_call: &Value,
) -> bool {
    let tool_name = match tool_call["kind"].as_str() {
        Some("edit") if file_access(title).is_some() => "edit",
        Some("read" | "search" | "edit") | None => title,
        Some(_) if level == ChatApprovalLevel::Auto => title,
        Some(_) => return false,
    };
    let inputs = ["rawInput", "arguments", "input"].map(|name| {
        acp_tool_call_input(&json!({ "input": tool_call[name] })).unwrap_or(Value::Null)
    });
    // Free text, such as a patch, may name other files.
    if level == ChatApprovalLevel::AutoEdits && inputs.iter().any(Value::is_string) {
        return false;
    }
    let input = json!({
        "inputs": inputs,
        "locations": tool_call["locations"],
        "content": tool_call["content"],
    });
    should_auto_approve(level, folders, tool_name, &input)
}

fn file_access(tool_name: &str) -> Option<FileAccess> {
    match tool_name.trim().to_ascii_lowercase().as_str() {
        "read" | "read_file" | "view_file" | "view_file_outline" | "view_code_item" => {
            Some(FileAccess::Read)
        }
        "grep" | "grep_search" => Some(FileAccess::SearchText),
        "glob" | "ls" | "list_dir" | "find_by_name" => Some(FileAccess::FindFiles),
        "edit"
        | "edit_file"
        | "multiedit"
        | "notebookedit"
        | "replace_file_content"
        | "multi_replace_file_content"
        | "write"
        | "write_file"
        | "write_to_file" => Some(FileAccess::Write),
        _ => None,
    }
}

impl AgentFolders {
    pub(crate) fn of(cfg: &ChatLaunchConfig) -> Self {
        Self {
            cwd: cfg.cwd.clone(),
            sources: cfg.extra_source_dirs.clone(),
            readable: cfg
                .mention_targets
                .iter()
                .map(|(_, path)| path.clone())
                .collect(),
            item_dir: cfg.item_dir.clone(),
            artifacts_dir: cfg.artifacts_dir.clone(),
        }
    }

    fn allow(&self, access: FileAccess, input: &Value) -> bool {
        let Some(Requested { paths, patterns }) = Requested::from(input) else {
            return false;
        };
        let is_search = matches!(access, FileAccess::SearchText | FileAccess::FindFiles);
        if access == FileAccess::FindFiles && !patterns.into_iter().all(stays_in_folder) {
            return false;
        }
        // Without a folder, a search covers the working folder.
        let covers_cwd = is_search && paths.is_empty() && input["pattern"].is_string();
        covers_cwd
            || !paths.is_empty()
                && paths.iter().all(|path| {
                    resolve(&self.cwd, path).is_some_and(|path| match access {
                        FileAccess::Write => self.may_write(&path),
                        _ => self.may_read(&path),
                    })
                })
    }

    fn may_read(&self, path: &Path) -> bool {
        [&self.cwd, &self.item_dir, &self.artifacts_dir]
            .into_iter()
            .chain(&self.sources)
            .chain(&self.readable)
            .any(|folder| contains(folder, path).is_some())
    }

    fn may_write(&self, path: &Path) -> bool {
        if let Some(document) = self.board_item_file(path) {
            let document = fold_case(&document);
            let changes_ticket = document.starts_with("tickets") && path.exists();
            return !changes_ticket
                && !is_protected_control_plane_path(&document)
                && !changes_commands(&document);
        }
        let Some(source) = self.innermost_source(path) else {
            return false;
        };
        // Worktrees live among the records, so the innermost folder decides.
        let is_record = [&self.item_dir, &self.artifacts_dir]
            .into_iter()
            .filter_map(|records| contains(records, path))
            .any(|records| records.starts_with(&source));
        !is_record && !path.strip_prefix(&source).is_ok_and(changes_commands)
    }

    /// The part of `path` below the item's folder, if this is an item on the board.
    fn board_item_file(&self, path: &Path) -> Option<PathBuf> {
        if self.item_dir.parent()? != self.artifacts_dir.join(ACTIVE_WORK_DIR) {
            return None;
        }
        let item_dir = contains(&self.item_dir, path)?;
        path.strip_prefix(item_dir).ok().map(Path::to_path_buf)
    }

    fn innermost_source(&self, path: &Path) -> Option<PathBuf> {
        std::iter::once(&self.cwd)
            .chain(&self.sources)
            .filter_map(|source| contains(source, path))
            .max_by_key(|source| source.components().count())
    }
}

fn changes_commands(relative: &Path) -> bool {
    fold_case(relative).components().any(|part| {
        COMMAND_SETTINGS
            .iter()
            .any(|setting| part.as_os_str() == *setting)
    })
}

/// macOS ignores case for all letters, so `ſ` is also an `s` there. Changing to upper case
/// first turns such letters into plain ones.
fn fold_case(path: &Path) -> PathBuf {
    PathBuf::from(path.to_string_lossy().to_uppercase().to_lowercase())
}

/// The real location of `folder`, if `path` is in it.
fn contains(folder: &Path, path: &Path) -> Option<PathBuf> {
    let folder = folder.canonicalize().ok()?;
    path.starts_with(&folder).then_some(folder)
}

/// Where `path` really is, following links. The file itself may not exist yet.
fn resolve(cwd: &Path, path: &str) -> Option<PathBuf> {
    let is_plain = !path.is_empty() && !path.starts_with('~') && !path.contains("://");
    let has_parent = Path::new(path)
        .components()
        .any(|part| part == Component::ParentDir);
    if !is_plain || has_parent {
        return None;
    }
    // Collecting the parts drops a trailing slash, which would hide a link at the end.
    let path: PathBuf = cwd.join(path).components().collect();
    let existing = path
        .ancestors()
        .find(|ancestor| ancestor.symlink_metadata().is_ok())?;
    let missing = path.strip_prefix(existing).ok()?;
    let existing = existing.canonicalize().ok()?;
    // Joining an empty path would add a trailing slash.
    Some(match missing.as_os_str().is_empty() {
        true => existing,
        false => existing.join(missing),
    })
}

/// The files a tool's input names.
#[derive(Default)]
struct Requested<'a> {
    paths: Vec<&'a str>,
    patterns: Vec<&'a str>,
}

impl<'a> Requested<'a> {
    /// `None` if the input also runs a command.
    fn from(input: &'a Value) -> Option<Self> {
        let mut requested = Self::default();
        requested.collect(input).then_some(requested)
    }

    fn collect(&mut self, value: &'a Value) -> bool {
        match value {
            Value::Array(items) => items.iter().all(|item| self.collect(item)),
            Value::Object(fields) => fields.iter().all(|(name, value)| {
                let name = name.to_ascii_lowercase().replace(['_', '-'], "");
                match name.as_str() {
                    "command" | "commandline" | "cmd" => false,
                    "pattern" => {
                        self.patterns.extend(value.as_str());
                        true
                    }
                    name if names_a_path(name) => self.add_paths(value),
                    _ => self.collect(value),
                }
            }),
            _ => true,
        }
    }

    fn add_paths(&mut self, value: &'a Value) -> bool {
        match value {
            Value::Null | Value::Bool(_) | Value::Number(_) => true,
            Value::String(path) => {
                self.paths.push(path);
                true
            }
            Value::Array(items) => items.iter().all(|item| self.add_paths(item)),
            Value::Object(_) => self.collect(value),
        }
    }
}

fn names_a_path(name: &str) -> bool {
    ["path", "folder", "directory", "uri", "url"]
        .iter()
        .any(|word| name.contains(word))
        || ["file", "files", "filename", "dir", "dirs"]
            .iter()
            .any(|word| name.ends_with(word))
}

/// Whether a file pattern such as `src/**/*.rs` can only match below the searched folder.
fn stays_in_folder(pattern: &str) -> bool {
    // `@(a|b)` patterns are rare, so they are not worked out here.
    if pattern.contains(['(', '|']) {
        return false;
    }
    let mut pending = vec![pattern.to_string()];
    for _ in 0..MAX_PATTERN_STEPS {
        let Some(pattern) = pending.pop() else {
            return true;
        };
        match expand_first_group(&pattern) {
            Some(expanded) => pending.extend(expanded),
            None if pattern.contains(['{', '}']) || leaves_folder(&pattern) => return false,
            None => {}
        }
    }
    pending.is_empty()
}

fn leaves_folder(pattern: &str) -> bool {
    pattern.starts_with(['/', '~']) || pattern.split('/').any(|part| part == "..")
}

/// Writes out the first innermost `{a,b}` of a pattern: `{a,b}/c` gives `a/c` and `b/c`.
fn expand_first_group(pattern: &str) -> Option<Vec<String>> {
    let (before, after) = pattern.split_once('}')?;
    let (before, choices) = before.rsplit_once('{')?;
    let expanded = choices
        .split(',')
        .map(|choice| format!("{before}{choice}{after}"));
    Some(expanded.collect())
}

#[cfg(test)]
#[path = "auto_approval_tests.rs"]
mod tests;
