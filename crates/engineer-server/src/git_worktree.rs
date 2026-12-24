use std::path::{Path, PathBuf};
use std::process::Command;

use engineer_core::config::MergeStrategy;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DiffHunk {
    pub header: String,
    pub lines: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DiffFile {
    pub path: String,
    pub status: String,
    pub additions: u32,
    pub deletions: u32,
    pub hunks: Vec<DiffHunk>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TaskDiffResponse {
    pub trunk_branch: String,
    pub task_branch: String,
    pub total_additions: u32,
    pub total_deletions: u32,
    pub files_changed: u32,
    pub uncommitted_changes: bool,
    pub commits: Vec<String>,
    pub files: Vec<DiffFile>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MergeOutcome {
    Merged,
    Conflict { conflicted_files: Vec<String> },
}

pub fn is_repo(path: &Path) -> bool {
    run_git(path, &["rev-parse", "--is-inside-work-tree"]).is_ok_and(|s| s.trim() == "true")
}

pub fn require_repo(path: &Path) -> Result<(), String> {
    if is_repo(path) {
        Ok(())
    } else {
        Err(format!(
            "Dev and worktrees require Git. Initialize Git in {} first.",
            path.display()
        ))
    }
}

pub fn initialize(path: &Path, base: &str) -> Result<(), String> {
    if is_repo(path) || path.join(".git").exists() {
        return Err("A repository already exists here.".into());
    }
    run_git(path, &["check-ref-format", "--branch", base])?;
    run_git(path, &["init", "-b", base])?;
    run_git(
        path,
        &[
            "-c",
            "user.name=Engineer",
            "-c",
            "user.email=engineer@localhost",
            "commit",
            "--only",
            "--allow-empty",
            "-m",
            "Initial commit",
        ],
    )?;
    Ok(())
}

pub(crate) fn run_git(dir: &Path, args: &[&str]) -> Result<String, String> {
    if !dir.exists() {
        return Err(format!(
            "Working directory `{}` does not exist",
            dir.display()
        ));
    }
    let out = Command::new("git")
        .current_dir(dir)
        .env("GIT_TERMINAL_PROMPT", "0")
        .args(args)
        .output()
        .map_err(|e| format!("failed to run git {:?}: {}", args, e))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let msg = if stderr.is_empty() { stdout } else { stderr };
        return Err(format!("git {:?} failed: {}", args, msg));
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

fn branch_exists(repo_path: &Path, branch: &str) -> bool {
    let ref_name = format!("refs/heads/{}", branch);
    Command::new("git")
        .current_dir(repo_path)
        .args(["rev-parse", "--verify", "--quiet", &ref_name])
        .output()
        .is_ok_and(|o| o.status.success())
}

pub fn ensure_work_trunk(
    repo_path: &Path,
    base_branch: &str,
    trunk_branch: &str,
) -> Result<(), String> {
    require_repo(repo_path)?;
    if branch_exists(repo_path, trunk_branch) {
        return Ok(());
    }
    run_git(repo_path, &["branch", trunk_branch, base_branch])?;
    Ok(())
}

/// Opens the work-item branch without switching the workspace checkout.
pub fn open_work_trunk(
    repo_path: &Path,
    base_branch: &str,
    trunk_branch: &str,
    worktree_path: &Path,
) -> Result<PathBuf, String> {
    if let Some(path) = checked_out_worktree(repo_path, trunk_branch)? {
        return Ok(path);
    }
    ensure_work_trunk(repo_path, base_branch, trunk_branch)?;
    if worktree_path.exists() {
        return Err(format!(
            "Worktree path already exists: {}",
            worktree_path.display(),
        ));
    }
    create_task_worktree(repo_path, base_branch, trunk_branch, worktree_path)?;
    worktree_path
        .canonicalize()
        .map_err(|err| format!("Could not resolve {}: {err}", worktree_path.display()))
}

fn checked_out_worktree(repo_path: &Path, branch: &str) -> Result<Option<PathBuf>, String> {
    let raw = run_git(repo_path, &["worktree", "list", "--porcelain"])?;
    Ok(parse_worktree_list(&raw)
        .into_iter()
        .find(|worktree| {
            worktree.branch.as_deref() == Some(branch) && Path::new(&worktree.path).is_dir()
        })
        .map(|worktree| PathBuf::from(worktree.path)))
}

pub fn create_task_worktree(
    repo_path: &Path,
    trunk_branch: &str,
    task_branch: &str,
    worktree_path: &Path,
) -> Result<(), String> {
    if worktree_path.exists() && worktree_path.join(".git").exists() {
        return Ok(());
    }
    if let Some(parent) = worktree_path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("failed to create worktree parent dir: {}", e))?;
    }
    let wt_str = worktree_path
        .to_str()
        .ok_or_else(|| "worktree path is not valid UTF-8".to_string())?;
    if branch_exists(repo_path, task_branch) {
        run_git(repo_path, &["worktree", "add", wt_str, task_branch])?;
    } else {
        run_git(
            repo_path,
            &["worktree", "add", "-b", task_branch, wt_str, trunk_branch],
        )?;
    }
    Ok(())
}

pub fn has_unresolved_conflicts(worktree_path: &Path) -> bool {
    if !worktree_path.exists() {
        return false;
    }
    let unmerged =
        run_git(worktree_path, &["diff", "--name-only", "--diff-filter=U"]).unwrap_or_default();
    if !unmerged.trim().is_empty() {
        return true;
    }
    for marker in ["rebase-merge", "rebase-apply"] {
        if let Ok(path_str) = run_git(worktree_path, &["rev-parse", "--git-path", marker]) {
            let p = Path::new(path_str.trim());
            let resolved = if p.is_absolute() {
                p.to_path_buf()
            } else {
                worktree_path.join(p)
            };
            if resolved.exists() {
                return true;
            }
        }
    }
    false
}

pub fn remove_task_worktree(
    repo_path: &Path,
    task_branch: &str,
    worktree_path: &Path,
) -> Result<(), String> {
    if worktree_path.exists() {
        if let Some(wt_str) = worktree_path.to_str() {
            let _ = run_git(repo_path, &["worktree", "remove", "--force", wt_str]);
        }
        if worktree_path.exists() {
            let _ = std::fs::remove_dir_all(worktree_path);
        }
    }
    let _ = run_git(repo_path, &["worktree", "prune"]);
    if branch_exists(repo_path, task_branch) {
        run_git(repo_path, &["branch", "-D", task_branch])?;
    }
    Ok(())
}

fn has_uncommitted_changes(worktree_path: &Path) -> Result<bool, String> {
    let status = run_git(
        worktree_path,
        &["status", "--porcelain", "--untracked-files=normal"],
    )?;
    Ok(!status.trim().is_empty())
}

pub fn compute_task_diff(
    worktree_path: &Path,
    trunk_branch: &str,
    task_branch: &str,
) -> Result<TaskDiffResponse, String> {
    let uncommitted_changes = has_uncommitted_changes(worktree_path)?;

    let range = format!("{}..{}", trunk_branch, task_branch);
    let log_out = run_git(worktree_path, &["log", "--oneline", &range]).unwrap_or_default();
    let commits: Vec<String> = log_out
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(String::from)
        .collect();

    let merge_base = run_git(worktree_path, &["merge-base", trunk_branch, "HEAD"])
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|_| trunk_branch.to_string());

    let raw_diff = run_git(worktree_path, &["diff", "--no-color", "-U3", &merge_base])?;
    let mut files = parse_unified_diff(&raw_diff);

    // Include untracked files so TaskDiffReview shows newly created uncommitted files.
    if let Ok(untracked) = run_git(
        worktree_path,
        &["ls-files", "--others", "--exclude-standard"],
    ) {
        for rel in untracked.lines().map(str::trim).filter(|l| !l.is_empty()) {
            if files.iter().any(|f| f.path == rel) {
                continue;
            }
            let full = worktree_path.join(rel);
            let lines: Vec<String> = std::fs::read_to_string(&full)
                .map(|c| c.lines().map(|l| format!("+{l}")).collect())
                .unwrap_or_default();
            let additions = lines.len() as u32;
            let hunks = if lines.is_empty() {
                Vec::new()
            } else {
                vec![DiffHunk {
                    header: format!("@@ -0,0 +1,{additions} @@"),
                    lines,
                }]
            };
            files.push(DiffFile {
                path: rel.to_string(),
                status: "added".to_string(),
                additions,
                deletions: 0,
                hunks,
            });
        }
    }

    let total_additions: u32 = files.iter().map(|f| f.additions).sum();
    let total_deletions: u32 = files.iter().map(|f| f.deletions).sum();
    let files_changed = files.len() as u32;

    Ok(TaskDiffResponse {
        trunk_branch: trunk_branch.to_string(),
        task_branch: task_branch.to_string(),
        total_additions,
        total_deletions,
        files_changed,
        uncommitted_changes,
        commits,
        files,
    })
}

#[derive(Debug, Clone, Serialize)]
pub struct WorkspaceDiffFile {
    pub target_id: String,
    pub path: String,
    pub status: String,
    pub additions: u32,
    pub deletions: u32,
    pub hunks: Vec<DiffHunk>,
}

#[derive(Debug, Clone, Serialize)]
pub struct WorkspaceDiffResponse {
    pub workspace: String,
    pub files_changed: u32,
    pub total_additions: u32,
    pub total_deletions: u32,
    pub files: Vec<WorkspaceDiffFile>,
}

/// Computes uncommitted working-tree + untracked diffs across all target repos in a workspace.
pub fn compute_workspace_diff(
    ws: &engineer_core::config::WorkspaceConfig,
) -> WorkspaceDiffResponse {
    let mut all_files: Vec<WorkspaceDiffFile> = Vec::new();

    for target in &ws.targets {
        if !target.path.is_dir() {
            continue;
        }
        let raw_diff = run_git(&target.path, &["diff", "--no-color", "-U3", "HEAD"])
            .or_else(|_| run_git(&target.path, &["diff", "--no-color", "-U3"]))
            .unwrap_or_default();
        let mut repo_files = parse_unified_diff(&raw_diff);

        if let Ok(untracked) = run_git(
            &target.path,
            &["ls-files", "--others", "--exclude-standard"],
        ) {
            for rel in untracked.lines().map(str::trim).filter(|l| !l.is_empty()) {
                if repo_files.iter().any(|f| f.path == rel) {
                    continue;
                }
                let full = target.path.join(rel);
                let lines: Vec<String> = std::fs::read_to_string(&full)
                    .map(|c| c.lines().take(500).map(|l| format!("+{l}")).collect())
                    .unwrap_or_default();
                let additions = lines.len() as u32;
                let hunks = if lines.is_empty() {
                    Vec::new()
                } else {
                    vec![DiffHunk {
                        header: format!("@@ -0,0 +1,{additions} @@"),
                        lines,
                    }]
                };
                repo_files.push(DiffFile {
                    path: rel.to_string(),
                    status: "added".to_string(),
                    additions,
                    deletions: 0,
                    hunks,
                });
            }
        }

        for f in repo_files {
            all_files.push(WorkspaceDiffFile {
                target_id: target.name.clone(),
                path: f.path,
                status: f.status,
                additions: f.additions,
                deletions: f.deletions,
                hunks: f.hunks,
            });
        }
    }

    let total_additions: u32 = all_files.iter().map(|f| f.additions).sum();
    let total_deletions: u32 = all_files.iter().map(|f| f.deletions).sum();
    let files_changed = all_files.len() as u32;

    WorkspaceDiffResponse {
        workspace: ws.id.clone(),
        files_changed,
        total_additions,
        total_deletions,
        files: all_files,
    }
}

#[derive(Debug, Clone)]
pub struct TurnFileSnapshot {
    pub target_id: String,
    pub path: String,
    pub status: String,
    pub additions: u32,
    pub deletions: u32,
    pub hash: u64,
}

#[derive(Debug, Clone, Serialize, serde::Deserialize, PartialEq, Eq)]
pub struct TurnFileChange {
    pub target_id: String,
    pub path: String,
    pub status: String,
    pub additions: u32,
    pub deletions: u32,
}

fn hash_diff_file(f: &DiffFile) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    f.status.hash(&mut hasher);
    f.additions.hash(&mut hasher);
    f.deletions.hash(&mut hasher);
    for h in &f.hunks {
        h.header.hash(&mut hasher);
        for line in &h.lines {
            line.hash(&mut hasher);
        }
    }
    hasher.finish()
}

/// Snapshots uncommitted working-tree + untracked diffs across target repos so a turn's
/// own file edits can be computed as a delta from before the turn started.
pub fn snapshot_targets_diff(targets: &[(String, std::path::PathBuf)]) -> Vec<TurnFileSnapshot> {
    let mut out = Vec::new();
    for (target_id, target_path) in targets {
        if !target_path.is_dir() {
            continue;
        }
        let raw_diff = run_git(target_path, &["diff", "--no-color", "-U3", "HEAD"])
            .or_else(|_| run_git(target_path, &["diff", "--no-color", "-U3"]))
            .unwrap_or_default();
        let mut repo_files = parse_unified_diff(&raw_diff);

        if let Ok(untracked) = run_git(target_path, &["ls-files", "--others", "--exclude-standard"])
        {
            for rel in untracked.lines().map(str::trim).filter(|l| !l.is_empty()) {
                if repo_files.iter().any(|f| f.path == rel) {
                    continue;
                }
                let full = target_path.join(rel);
                let lines: Vec<String> = std::fs::read_to_string(&full)
                    .map(|c| c.lines().take(500).map(|l| format!("+{l}")).collect())
                    .unwrap_or_default();
                let additions = lines.len() as u32;
                let hunks = if lines.is_empty() {
                    Vec::new()
                } else {
                    vec![DiffHunk {
                        header: format!("@@ -0,0 +1,{additions} @@"),
                        lines,
                    }]
                };
                repo_files.push(DiffFile {
                    path: rel.to_string(),
                    status: "added".to_string(),
                    additions,
                    deletions: 0,
                    hunks,
                });
            }
        }

        for f in repo_files {
            let hash = hash_diff_file(&f);
            out.push(TurnFileSnapshot {
                target_id: target_id.clone(),
                path: f.path,
                status: f.status,
                additions: f.additions,
                deletions: f.deletions,
                hash,
            });
        }
    }
    out
}

/// Computes the files that were created or changed between `before` and `after` snapshots.
pub fn diff_turn_snapshots(
    before: &[TurnFileSnapshot],
    after: &[TurnFileSnapshot],
) -> Vec<TurnFileChange> {
    let before_map: std::collections::HashMap<(&str, &str), &TurnFileSnapshot> = before
        .iter()
        .map(|s| ((s.target_id.as_str(), s.path.as_str()), s))
        .collect();

    let mut changed = Vec::new();
    for cur in after {
        match before_map.get(&(cur.target_id.as_str(), cur.path.as_str())) {
            None => {
                changed.push(TurnFileChange {
                    target_id: cur.target_id.clone(),
                    path: cur.path.clone(),
                    status: cur.status.clone(),
                    additions: cur.additions,
                    deletions: cur.deletions,
                });
            }
            Some(prev) if prev.hash != cur.hash => {
                let da = cur.additions.saturating_sub(prev.additions);
                let dd = cur.deletions.saturating_sub(prev.deletions);
                let (additions, deletions) = if da == 0 && dd == 0 {
                    (cur.additions, cur.deletions)
                } else {
                    (da, dd)
                };
                changed.push(TurnFileChange {
                    target_id: cur.target_id.clone(),
                    path: cur.path.clone(),
                    status: cur.status.clone(),
                    additions,
                    deletions,
                });
            }
            Some(_) => {}
        }
    }
    changed
}

fn parse_unified_diff(raw: &str) -> Vec<DiffFile> {
    let mut files: Vec<DiffFile> = Vec::new();
    let mut current_file: Option<DiffFile> = None;
    let mut current_hunk: Option<DiffHunk> = None;

    let flush_hunk = |file: &mut Option<DiffFile>, hunk: &mut Option<DiffHunk>| {
        if let (Some(f), Some(h)) = (file.as_mut(), hunk.take()) {
            f.hunks.push(h);
        }
    };
    let flush_file =
        |files: &mut Vec<DiffFile>, file: &mut Option<DiffFile>, hunk: &mut Option<DiffHunk>| {
            flush_hunk(file, hunk);
            if let Some(f) = file.take() {
                files.push(f);
            }
        };

    for line in raw.lines() {
        if let Some(rest) = line.strip_prefix("diff --git ") {
            flush_file(&mut files, &mut current_file, &mut current_hunk);
            let path = rest
                .split(" b/")
                .nth(1)
                .unwrap_or(rest)
                .trim_matches('"')
                .to_string();
            current_file = Some(DiffFile {
                path,
                status: "modified".to_string(),
                additions: 0,
                deletions: 0,
                hunks: Vec::new(),
            });
            continue;
        }

        let Some(file) = current_file.as_mut() else {
            continue;
        };

        if line.starts_with("new file mode") {
            file.status = "added".to_string();
        } else if line.starts_with("deleted file mode") {
            file.status = "deleted".to_string();
        } else if line.starts_with("rename from ") {
            file.status = "renamed".to_string();
        } else if let Some(p) = line.strip_prefix("+++ b/") {
            file.path = p.trim_matches('"').to_string();
        } else if line.starts_with("@@ ") {
            flush_hunk(&mut current_file, &mut current_hunk);
            current_hunk = Some(DiffHunk {
                header: line.to_string(),
                lines: Vec::new(),
            });
        } else if let Some(hunk) = current_hunk.as_mut() {
            if line.starts_with('+') && !line.starts_with("+++") {
                file.additions += 1;
            } else if line.starts_with('-') && !line.starts_with("---") {
                file.deletions += 1;
            }
            hunk.lines.push(line.to_string());
        }
    }

    flush_file(&mut files, &mut current_file, &mut current_hunk);
    files
}

fn update_trunk_ref(
    repo_path: &Path,
    trunk_branch: &str,
    target_commit: &str,
) -> Result<(), String> {
    if let Some(path) = checked_out_worktree(repo_path, trunk_branch)? {
        run_git(&path, &["merge", "--ff-only", target_commit])?;
    } else {
        let ref_name = format!("refs/heads/{}", trunk_branch);
        run_git(repo_path, &["update-ref", &ref_name, target_commit])?;
    }
    Ok(())
}

pub fn merge_task_to_trunk(
    repo_path: &Path,
    worktree_path: &Path,
    trunk_branch: &str,
    task_branch: &str,
    strategy: MergeStrategy,
    commit_msg: &str,
) -> Result<MergeOutcome, String> {
    if has_uncommitted_changes(worktree_path)? {
        return Err(
            "Worktree has uncommitted changes. Please commit or discard them before merging."
                .to_string(),
        );
    }

    let rebase_out = Command::new("git")
        .current_dir(worktree_path)
        .args(["rebase", trunk_branch])
        .output()
        .map_err(|e| format!("failed to run git rebase: {}", e))?;

    if !rebase_out.status.success() {
        let conflicted =
            run_git(worktree_path, &["diff", "--name-only", "--diff-filter=U"]).unwrap_or_default();
        let conflicted_files: Vec<String> = conflicted
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map(String::from)
            .collect();
        if !conflicted_files.is_empty() {
            return Ok(MergeOutcome::Conflict { conflicted_files });
        }
        let _ = run_git(worktree_path, &["rebase", "--abort"]);
        let stderr = String::from_utf8_lossy(&rebase_out.stderr);
        return Err(format!("git rebase failed: {}", stderr.trim()));
    }

    let trunk_commit = run_git(repo_path, &["rev-parse", trunk_branch])?
        .trim()
        .to_string();
    let task_commit = run_git(repo_path, &["rev-parse", task_branch])?
        .trim()
        .to_string();

    if trunk_commit == task_commit {
        return Ok(MergeOutcome::Merged);
    }

    match strategy {
        MergeStrategy::RebaseFf => {
            update_trunk_ref(repo_path, trunk_branch, &task_commit)?;
        }
        MergeStrategy::Squash => {
            let tree_ref = format!("{}^{{tree}}", task_branch);
            let tree = run_git(worktree_path, &["rev-parse", &tree_ref])?
                .trim()
                .to_string();
            let new_commit = run_git(
                repo_path,
                &["commit-tree", &tree, "-p", &trunk_commit, "-m", commit_msg],
            )?
            .trim()
            .to_string();
            update_trunk_ref(repo_path, trunk_branch, &new_commit)?;
        }
        MergeStrategy::Merge => {
            let tree_ref = format!("{}^{{tree}}", task_branch);
            let tree = run_git(worktree_path, &["rev-parse", &tree_ref])?
                .trim()
                .to_string();
            let new_commit = run_git(
                repo_path,
                &[
                    "commit-tree",
                    &tree,
                    "-p",
                    &trunk_commit,
                    "-p",
                    &task_commit,
                    "-m",
                    commit_msg,
                ],
            )?
            .trim()
            .to_string();
            update_trunk_ref(repo_path, trunk_branch, &new_commit)?;
        }
    }

    Ok(MergeOutcome::Merged)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitBranchInfo {
    pub name: String,
    pub is_current: bool,
    pub worktree_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitWorktreeInfo {
    pub path: String,
    pub branch: Option<String>,
    pub is_main: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WorkspaceGitStatus {
    pub is_repo: bool,
    pub target_name: String,
    pub path: String,
    pub base_branch: String,
    pub current_branch: Option<String>,
    pub dirty: bool,
    pub branches: Vec<GitBranchInfo>,
    pub worktrees: Vec<GitWorktreeInfo>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SwitchOutcome {
    pub branch: String,
    pub path: PathBuf,
}

fn parse_worktree_list(raw: &str) -> Vec<GitWorktreeInfo> {
    let mut result = Vec::new();
    let mut cur_path: Option<String> = None;
    let mut cur_branch: Option<String> = None;

    let flush = |result: &mut Vec<GitWorktreeInfo>,
                 path: &mut Option<String>,
                 branch: &mut Option<String>| {
        if let Some(p) = path.take() {
            let is_main = result.is_empty();
            result.push(GitWorktreeInfo {
                path: p,
                branch: branch.take(),
                is_main,
            });
        } else {
            branch.take();
        }
    };

    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            flush(&mut result, &mut cur_path, &mut cur_branch);
        } else if let Some(p) = trimmed.strip_prefix("worktree ") {
            cur_path = Some(p.trim().to_string());
        } else if let Some(b) = trimmed.strip_prefix("branch ") {
            let name = b
                .trim()
                .strip_prefix("refs/heads/")
                .unwrap_or(b.trim())
                .to_string();
            cur_branch = Some(name);
        }
    }
    flush(&mut result, &mut cur_path, &mut cur_branch);
    result
}

/// Inspects a workspace target directory for git repository status, local branches, and worktrees.
pub fn inspect_workspace_git(
    repo_path: &Path,
    target_name: &str,
    base_branch: &str,
) -> WorkspaceGitStatus {
    let empty = WorkspaceGitStatus {
        is_repo: false,
        target_name: target_name.to_string(),
        path: repo_path.to_string_lossy().into_owned(),
        base_branch: base_branch.to_string(),
        current_branch: None,
        dirty: false,
        branches: Vec::new(),
        worktrees: Vec::new(),
    };
    if !repo_path.exists() {
        return empty;
    }
    if !is_repo(repo_path) {
        return empty;
    }

    let current_branch = run_git(repo_path, &["rev-parse", "--abbrev-ref", "HEAD"])
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && s != "HEAD")
        .or_else(|| {
            run_git(repo_path, &["rev-parse", "--short", "HEAD"])
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        });

    let dirty = run_git(repo_path, &["status", "--porcelain"])
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);

    let worktrees = run_git(repo_path, &["worktree", "list", "--porcelain"])
        .map(|raw| parse_worktree_list(&raw))
        .unwrap_or_default();

    let canonical_target = repo_path
        .canonicalize()
        .unwrap_or_else(|_| repo_path.to_path_buf());

    let branch_names: Vec<String> = run_git(
        repo_path,
        &["for-each-ref", "--format=%(refname:short)", "refs/heads"],
    )
    .map(|raw| {
        raw.lines()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect()
    })
    .unwrap_or_default();

    let mut branches: Vec<GitBranchInfo> = branch_names
        .into_iter()
        .map(|name| {
            let wt_path = worktrees
                .iter()
                .find(|wt| wt.branch.as_deref() == Some(name.as_str()))
                .map(|wt| wt.path.clone());
            let is_current = current_branch.as_deref() == Some(name.as_str())
                && wt_path
                    .as_deref()
                    .map(Path::new)
                    .and_then(|p| p.canonicalize().ok())
                    .as_deref()
                    .is_none_or(|p| p == canonical_target.as_path());
            GitBranchInfo {
                name,
                is_current,
                worktree_path: wt_path,
            }
        })
        .collect();
    branches.sort_by(|a, b| a.name.cmp(&b.name));

    WorkspaceGitStatus {
        is_repo: true,
        target_name: target_name.to_string(),
        path: repo_path.to_string_lossy().into_owned(),
        base_branch: base_branch.to_string(),
        current_branch,
        dirty,
        branches,
        worktrees,
    }
}

pub fn chat_tree(repo: &Path, root: &Path, branch: &str, base: &str) -> Result<PathBuf, String> {
    require_repo(repo)?;
    for name in [branch, base] {
        if name.starts_with('-') || name.contains("@{") {
            return Err("Invalid branch".into());
        }
        run_git(repo, &["check-ref-format", "--branch", name])?;
    }
    if let Some(path) = checked_out_worktree(repo, branch)? {
        return Ok(path);
    }
    std::fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let path = root.join(branch.replace('/', "_"));
    if path.exists() {
        return Err("Chat worktree directory already exists. Choose another branch.".into());
    }
    let dest = path.to_str().ok_or("Invalid worktree path")?;
    if branch_exists(repo, branch) {
        run_git(repo, &["worktree", "add", dest, branch])?;
    } else {
        run_git(repo, &["worktree", "add", "-b", branch, dest, base])?;
    }
    Ok(path)
}

#[derive(Debug, Serialize)]
pub struct CheckoutChange {
    path: String,
    previous_path: Option<String>,
    status: String,
    overlaps: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum SwitchError {
    #[error("{0}")]
    Git(String),
    #[error("Checkout has uncommitted changes")]
    Review {
        checkout: PathBuf,
        current: String,
        files: Vec<CheckoutChange>,
    },
}

impl From<String> for SwitchError {
    fn from(message: String) -> Self {
        Self::Git(message)
    }
}

fn checkout_changes(
    repo: &Path,
    branch: &str,
    new_branch: bool,
) -> Result<Vec<CheckoutChange>, String> {
    let raw = run_git(
        repo,
        &["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    )?;
    if raw.is_empty() {
        return Ok(vec![]);
    }
    let diff = if new_branch {
        String::new()
    } else {
        run_git(
            repo,
            &[
                "diff",
                "--name-only",
                "--no-renames",
                "-z",
                "HEAD",
                &format!("refs/heads/{branch}"),
                "--",
            ],
        )?
    };
    let changed: std::collections::HashSet<_> = diff.split_terminator('\0').collect();
    let mut records = raw.split_terminator('\0');
    let mut files = Vec::new();
    while let Some(record) = records.next() {
        let status = record.get(..2).ok_or("Invalid Git status")?;
        let path = record.get(3..).ok_or("Invalid Git path")?;
        let previous = if status.contains(['R', 'C']) {
            Some(records.next().ok_or("Missing original path")?)
        } else {
            None
        };
        files.push(CheckoutChange {
            path: path.into(),
            previous_path: previous.map(str::to_owned),
            status: status.into(),
            overlaps: changed.contains(path) || previous.is_some_and(|p| changed.contains(p)),
        });
    }
    files.sort_by_key(|file| !file.overlaps);
    Ok(files)
}

/// Switches a workspace target's active git branch or linked worktree.
///
/// If `worktree_path` is provided, it must match a known worktree from `git worktree list`.
/// If `branch` is already checked out in a linked worktree, returns that worktree's path
/// so the workspace target points at it cleanly (git forbids checking out the same branch twice).
pub fn switch_workspace_git(
    repo_path: &Path,
    branch: Option<&str>,
    worktree_path: Option<&str>,
    create_new: bool,
    confirmed_path: Option<&str>,
) -> Result<SwitchOutcome, SwitchError> {
    if !repo_path.exists() {
        return Err(SwitchError::Git(format!(
            "Repository path does not exist: {}",
            repo_path.display()
        )));
    }
    if !is_repo(repo_path) {
        return Err(SwitchError::Git(format!(
            "Not a git repository: {}",
            repo_path.display()
        )));
    }

    let worktrees = run_git(repo_path, &["worktree", "list", "--porcelain"])
        .map(|raw| parse_worktree_list(&raw))
        .unwrap_or_default();

    // Case 1: explicit worktree selection
    if let Some(wt_req) = worktree_path.map(str::trim).filter(|s| !s.is_empty()) {
        let req_canon = Path::new(wt_req)
            .canonicalize()
            .map_err(|e| format!("Worktree path does not exist: {wt_req} ({e})"))?;
        let found = worktrees.iter().find(|wt| {
            Path::new(&wt.path)
                .canonicalize()
                .ok()
                .as_ref()
                .is_some_and(|p| p == &req_canon)
        });
        let Some(wt) = found else {
            return Err(SwitchError::Git(format!(
                "Path `{wt_req}` is not a registered git worktree of this repository"
            )));
        };
        let common_dir = |dir: &Path| -> Result<PathBuf, String> {
            let raw = run_git(
                dir,
                &["rev-parse", "--path-format=absolute", "--git-common-dir"],
            )?;
            Path::new(raw.trim())
                .canonicalize()
                .map_err(|e| e.to_string())
        };
        if common_dir(repo_path)? != common_dir(&req_canon)?
            || Path::new(&run_git(&req_canon, &["rev-parse", "--show-toplevel"])?.trim())
                .canonicalize()
                .ok()
                .as_ref()
                != Some(&req_canon)
        {
            return Err("Worktree registration is stale".to_string().into());
        }
        let active_branch = wt
            .branch
            .clone()
            .ok_or_else(|| "Selected worktree is in detached HEAD state".to_string())?;
        return Ok(SwitchOutcome {
            branch: active_branch,
            path: req_canon,
        });
    }

    // Case 2: branch switch or creation
    let branch_name = branch
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Provide a branch name or worktree path".to_string())?;

    if branch_name.starts_with('-') || branch_name.contains("..") || branch_name.contains(' ') {
        return Err(SwitchError::Git(format!(
            "Invalid branch name: `{branch_name}`"
        )));
    }

    if let Some(existing) = worktrees
        .iter()
        .find(|wt| wt.branch.as_deref() == Some(branch_name))
    {
        return switch_workspace_git(repo_path, None, Some(&existing.path), false, None);
    }
    // Git lists its main checkout first. Keep configured subfolders in the main tree.
    let primary = worktrees
        .first()
        .ok_or_else(|| "Cannot locate the primary checkout".to_string())?;
    let top = run_git(repo_path, &["rev-parse", "--show-toplevel"])?;
    let repo_path = if Path::new(top.trim()) == Path::new(&primary.path) {
        repo_path
    } else {
        Path::new(&primary.path)
    };
    let canonical_target = repo_path.canonicalize().map_err(|e| e.to_string())?;
    let new_branch = !branch_exists(repo_path, branch_name);
    if new_branch && !create_new {
        return Err(SwitchError::Git(format!(
            "Branch `{branch_name}` does not exist"
        )));
    }
    if confirmed_path != canonical_target.to_str() {
        let files = checkout_changes(repo_path, branch_name, new_branch)?;
        if !files.is_empty() {
            return Err(SwitchError::Review {
                checkout: canonical_target,
                current: run_git(repo_path, &["branch", "--show-current"])?
                    .trim()
                    .into(),
                files,
            });
        }
    }
    let switch = |args: &[&str]| {
        run_git(repo_path, args).map_err(|e| {
            format!("Git declined the switch. Commit or stash conflicting changes first. {e}")
        })
    };
    if new_branch {
        switch(&["switch", "--no-overwrite-ignore", "-c", branch_name])?;
    } else {
        switch(&["switch", "--no-overwrite-ignore", branch_name])?;
    }

    Ok(SwitchOutcome {
        branch: branch_name.to_string(),
        path: canonical_target,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn git(dir: &Path, args: &[&str]) -> String {
        let out = Command::new("git")
            .current_dir(dir)
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    fn init_repo() -> TempDir {
        let tmp = TempDir::new().unwrap();
        git(tmp.path(), &["init", "-b", "main"]);
        git(tmp.path(), &["config", "user.email", "test@example.com"]);
        git(tmp.path(), &["config", "user.name", "Test User"]);
        std::fs::write(tmp.path().join("README.md"), "line1\nline2\n").unwrap();
        git(tmp.path(), &["add", "."]);
        git(tmp.path(), &["commit", "-m", "initial"]);
        tmp
    }

    #[test]
    fn init_keeps_local_files_untracked_and_creates_a_usable_base() {
        let dir = TempDir::new().unwrap();
        let path = dir.path();
        std::fs::write(path.join("local.txt"), "private").unwrap();
        assert!(ensure_work_trunk(path, "dev", "work/item")
            .unwrap_err()
            .contains("Initialize Git"));
        initialize(path, "dev").unwrap();
        assert_eq!(git(path, &["status", "--porcelain"]), "?? local.txt");
        ensure_work_trunk(path, "dev", "work/item").unwrap();
        assert!(initialize(path, "other").is_err());
    }

    #[test]
    fn checkout_review_tracks_both_sides_of_renames_and_lists_untracked_files() {
        let repo = init_repo();
        let path = repo.path();
        git(path, &["switch", "-c", "develop"]);
        std::fs::write(path.join("README.md"), "changed on develop").unwrap();
        git(path, &["commit", "-am", "change readme"]);
        git(path, &["switch", "main"]);
        git(path, &["mv", "README.md", "new name.md"]);
        std::fs::create_dir(path.join("docs")).unwrap();
        std::fs::write(path.join("docs/local notes.md"), "local").unwrap();
        let SwitchError::Review { current, files, .. } =
            switch_workspace_git(path, Some("develop"), None, false, None).unwrap_err()
        else {
            panic!("expected checkout review")
        };
        assert_eq!(current, "main");
        assert_eq!(files.len(), 2);
        assert_eq!(files[0].previous_path.as_deref(), Some("README.md"));
        assert_eq!(files[0].path, "new name.md");
        assert_eq!(files[0].status, "R ");
        assert!(files[0].overlaps);
        assert_eq!(files[1].path, "docs/local notes.md");
        assert_eq!(files[1].status, "??");
        assert!(!files[1].overlaps);
        assert_eq!(git(path, &["branch", "--show-current"]), "main");
    }

    #[test]
    fn linked_checkout_is_untouched_and_confirmation_cannot_force_overwrite() {
        let repo = init_repo();
        let path = repo.path();
        let dir = TempDir::new().unwrap();
        let linked = chat_tree(path, dir.path(), "chat/a", "main").unwrap();
        assert_eq!(
            chat_tree(path, dir.path(), "chat/a", "main")
                .unwrap()
                .canonicalize()
                .unwrap(),
            linked.canonicalize().unwrap()
        );
        std::fs::write(linked.join("README.md"), "chat edits").unwrap();
        git(path, &["branch", "develop"]);
        let switched = switch_workspace_git(&linked, Some("develop"), None, false, None).unwrap();
        assert_eq!(switched.path, path.canonicalize().unwrap());
        std::fs::write(path.join("README.md"), "new").unwrap();
        git(path, &["commit", "-am", "new"]);
        std::fs::write(path.join("README.md"), "local edits").unwrap();
        assert!(
            switch_workspace_git(&linked, Some("main"), None, false, None)
                .unwrap_err()
                .to_string()
                .contains("uncommitted")
        );
        assert!(
            switch_workspace_git(&linked, Some("main"), None, false, switched.path.to_str())
                .is_err()
        );
        assert_eq!(git(path, &["branch", "--show-current"]), "develop");
        assert_eq!(git(&linked, &["branch", "--show-current"]), "chat/a");
        assert_eq!(
            std::fs::read_to_string(path.join("README.md")).unwrap(),
            "local edits"
        );
        assert_eq!(
            std::fs::read_to_string(linked.join("README.md")).unwrap(),
            "chat edits"
        );
    }

    #[test]
    fn ensure_work_trunk_is_idempotent() {
        let repo = init_repo();
        ensure_work_trunk(repo.path(), "main", "work/item-1").unwrap();
        ensure_work_trunk(repo.path(), "main", "work/item-1").unwrap();
        let branches = git(repo.path(), &["branch", "--list", "work/item-1"]);
        assert!(branches.contains("work/item-1"));
    }

    #[test]
    fn worktree_lifecycle_diff_and_squash_merge() {
        let repo = init_repo();
        let wt_dir = TempDir::new().unwrap();
        let trunk_path = wt_dir.path().join("trunk");
        open_work_trunk(repo.path(), "main", "work/item-1", &trunk_path).unwrap();

        let wt_path = wt_dir.path().join("T1");
        create_task_worktree(repo.path(), "work/item-1", "tasks/item-1/T1", &wt_path).unwrap();

        std::fs::write(wt_path.join("hello.txt"), "hello world\n").unwrap();
        git(&wt_path, &["add", "."]);
        git(&wt_path, &["commit", "-m", "add hello"]);
        std::fs::write(wt_path.join("hello.txt"), "hello world\nsecond line\n").unwrap();
        git(&wt_path, &["add", "."]);
        git(&wt_path, &["commit", "-m", "add second line"]);

        // Main repo stays clean on main.
        assert!(git(repo.path(), &["status", "--porcelain"]).is_empty());

        let diff = compute_task_diff(&wt_path, "work/item-1", "tasks/item-1/T1").unwrap();
        assert_eq!(diff.files_changed, 1);
        assert_eq!(diff.total_additions, 2);
        assert_eq!(diff.files[0].path, "hello.txt");
        assert!(!diff.files[0].hunks.is_empty());

        let outcome = merge_task_to_trunk(
            repo.path(),
            &wt_path,
            "work/item-1",
            "tasks/item-1/T1",
            MergeStrategy::Squash,
            "T1: Add hello",
        )
        .unwrap();
        assert_eq!(outcome, MergeOutcome::Merged);
        assert!(trunk_path.join("hello.txt").is_file());
        assert!(git(&trunk_path, &["status", "--porcelain"]).is_empty());
        assert!(!repo.path().join("hello.txt").exists());

        // Squash produced 1 commit on top of initial.
        let count = git(repo.path(), &["rev-list", "--count", "main..work/item-1"]);
        assert_eq!(count, "1");

        remove_task_worktree(repo.path(), "tasks/item-1/T1", &wt_path).unwrap();
        assert!(!wt_path.exists());
    }

    #[test]
    fn parallel_conflict_returns_conflict_with_files() {
        let repo = init_repo();
        ensure_work_trunk(repo.path(), "main", "work/item-1").unwrap();

        let wt_dir = TempDir::new().unwrap();
        let wt1 = wt_dir.path().join("T1");
        let wt2 = wt_dir.path().join("T2");
        create_task_worktree(repo.path(), "work/item-1", "tasks/item-1/T1", &wt1).unwrap();
        create_task_worktree(repo.path(), "work/item-1", "tasks/item-1/T2", &wt2).unwrap();

        std::fs::write(wt1.join("README.md"), "from T1\nline2\n").unwrap();
        git(&wt1, &["add", "."]);
        git(&wt1, &["commit", "-m", "T1 edit"]);

        std::fs::write(wt2.join("README.md"), "from T2\nline2\n").unwrap();
        git(&wt2, &["add", "."]);
        git(&wt2, &["commit", "-m", "T2 edit"]);

        let o1 = merge_task_to_trunk(
            repo.path(),
            &wt1,
            "work/item-1",
            "tasks/item-1/T1",
            MergeStrategy::Squash,
            "T1: edit",
        )
        .unwrap();
        assert_eq!(o1, MergeOutcome::Merged);

        let o2 = merge_task_to_trunk(
            repo.path(),
            &wt2,
            "work/item-1",
            "tasks/item-1/T2",
            MergeStrategy::Squash,
            "T2: edit",
        )
        .unwrap();
        assert_eq!(
            o2,
            MergeOutcome::Conflict {
                conflicted_files: vec!["README.md".to_string()]
            }
        );
    }

    #[test]
    fn workspace_git_inspect_and_switch_branches_and_worktrees() {
        let repo = init_repo();
        let status = inspect_workspace_git(repo.path(), "app", "main");
        assert!(status.is_repo);
        assert_eq!(status.current_branch.as_deref(), Some("main"));
        assert!(!status.dirty);
        assert_eq!(status.branches.len(), 1);
        assert!(status.branches[0].is_current);

        // Create and switch to a new branch
        let created =
            switch_workspace_git(repo.path(), Some("feat/new-base"), None, true, None).unwrap();
        assert_eq!(created.branch, "feat/new-base");
        let after_create = inspect_workspace_git(repo.path(), "app", "feat/new-base");
        assert_eq!(
            after_create.current_branch.as_deref(),
            Some("feat/new-base")
        );
        assert_eq!(after_create.branches.len(), 2);

        // Dirty tree blocks checkout
        std::fs::write(repo.path().join("dirty.txt"), "uncommitted").unwrap();
        let err = switch_workspace_git(repo.path(), Some("main"), None, false, None).unwrap_err();
        assert!(err.to_string().contains("uncommitted"));
        switch_workspace_git(
            repo.path(),
            Some("main"),
            None,
            false,
            repo.path().canonicalize().unwrap().to_str(),
        )
        .unwrap();
        assert!(repo.path().join("dirty.txt").exists());
        std::fs::remove_file(repo.path().join("dirty.txt")).unwrap();

        // Clean switch back to main
        let switched = switch_workspace_git(repo.path(), Some("main"), None, false, None).unwrap();
        assert_eq!(switched.branch, "main");

        // Linked worktree selection returns worktree path
        let wt_dir = TempDir::new().unwrap();
        let wt_path = wt_dir.path().join("wt-square");
        git(
            repo.path(),
            &[
                "worktree",
                "add",
                "-b",
                "squarev2",
                wt_path.to_str().unwrap(),
                "main",
            ],
        );
        let by_branch =
            switch_workspace_git(repo.path(), Some("squarev2"), None, false, None).unwrap();
        assert_eq!(by_branch.branch, "squarev2");
        assert_eq!(
            by_branch.path.canonicalize().unwrap(),
            wt_path.canonicalize().unwrap()
        );
    }
}
