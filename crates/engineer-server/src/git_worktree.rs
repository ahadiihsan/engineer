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

fn run_git(dir: &Path, args: &[&str]) -> Result<String, String> {
    if !dir.exists() {
        return Err(format!(
            "Working directory `{}` does not exist",
            dir.display()
        ));
    }
    let out = Command::new("git")
        .current_dir(dir)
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

#[cfg_attr(test, derive(ts_rs::TS))]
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

/// The rebase acts on whatever is checked out, while the merge takes the named branch.
/// If the two differ, commits would be left behind and newer files on the trunk could
/// be replaced by older ones.
fn ensure_on_branch(worktree_path: &Path, task_branch: &str) -> Result<(), String> {
    let head = run_git(
        worktree_path,
        &["rev-parse", "--symbolic-full-name", "HEAD"],
    )?;
    let head = head.trim();
    if head == format!("refs/heads/{task_branch}") {
        return Ok(());
    }
    let current = head
        .strip_prefix("refs/heads/")
        .map_or("no branch".to_string(), |branch| format!("`{branch}`"));
    Err(format!(
        "Nothing was merged: the worktree is on {current}, not on `{task_branch}`. Finish any rebase that is in progress, bring the commits you want to keep onto `{task_branch}`, check it out, and merge again. Worktree: {}",
        worktree_path.display()
    ))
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

    ensure_on_branch(worktree_path, task_branch)?;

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
    if run_git(repo_path, &["rev-parse", "--is-inside-work-tree"]).is_err() {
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
) -> Result<SwitchOutcome, String> {
    if !repo_path.exists() {
        return Err(format!(
            "Repository path does not exist: {}",
            repo_path.display()
        ));
    }
    if run_git(repo_path, &["rev-parse", "--is-inside-work-tree"]).is_err() {
        return Err(format!("Not a git repository: {}", repo_path.display()));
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
            return Err(format!(
                "Path `{wt_req}` is not a registered git worktree of this repository"
            ));
        };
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
        return Err(format!("Invalid branch name: `{branch_name}`"));
    }

    let canonical_target = repo_path
        .canonicalize()
        .unwrap_or_else(|_| repo_path.to_path_buf());

    // If branch is already checked out in another worktree, switch workspace target path to it.
    if let Some(existing_wt) = worktrees
        .iter()
        .find(|wt| wt.branch.as_deref() == Some(branch_name))
    {
        let wt_canon = Path::new(&existing_wt.path)
            .canonicalize()
            .unwrap_or_else(|_| PathBuf::from(&existing_wt.path));
        if wt_canon != canonical_target {
            return Ok(SwitchOutcome {
                branch: branch_name.to_string(),
                path: wt_canon,
            });
        }
        return Ok(SwitchOutcome {
            branch: branch_name.to_string(),
            path: canonical_target,
        });
    }

    // Refuse checkout if the current target working tree has uncommitted changes.
    let status = run_git(repo_path, &["status", "--porcelain"])?;
    if !status.trim().is_empty() {
        return Err(
            "Working tree has uncommitted changes. Commit or stash them before switching branches."
                .to_string(),
        );
    }

    if create_new && !branch_exists(repo_path, branch_name) {
        run_git(repo_path, &["checkout", "-b", branch_name])?;
    } else {
        if !branch_exists(repo_path, branch_name) {
            return Err(format!("Branch `{branch_name}` does not exist"));
        }
        run_git(repo_path, &["checkout", branch_name])?;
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
    fn merging_is_refused_when_the_worktree_left_the_task_branch() {
        for strategy in [
            MergeStrategy::Squash,
            MergeStrategy::Merge,
            MergeStrategy::RebaseFf,
        ] {
            for checkout in [&["switch", "-c", "side"][..], &["switch", "--detach"][..]] {
                let repo = init_repo();
                let wt_dir = TempDir::new().unwrap();
                let wt = wt_dir.path().join("T1");
                let other = wt_dir.path().join("T2");
                create_task_worktree(repo.path(), "main", "work/item-1", &other).unwrap();
                create_task_worktree(repo.path(), "work/item-1", "tasks/item-1/T1", &wt).unwrap();

                std::fs::write(wt.join("task.txt"), "task\n").unwrap();
                git(&wt, &["add", "."]);
                git(&wt, &["commit", "-m", "on the task branch"]);
                git(&wt, checkout);
                std::fs::write(wt.join("late.txt"), "late\n").unwrap();
                git(&wt, &["add", "."]);
                git(&wt, &["commit", "-m", "somewhere else"]);
                let late_commit = git(&wt, &["rev-parse", "HEAD"]);

                std::fs::write(other.join("README.md"), "newer work\n").unwrap();
                git(&other, &["commit", "-am", "another task was merged"]);
                let trunk_before = git(repo.path(), &["rev-parse", "work/item-1"]);

                let err = merge_task_to_trunk(
                    repo.path(),
                    &wt,
                    "work/item-1",
                    "tasks/item-1/T1",
                    strategy,
                    "T1: task",
                )
                .expect_err("the late commit is not on the task branch");

                assert!(err.contains("tasks/item-1/T1"), "{err}");
                assert_eq!(
                    git(repo.path(), &["rev-parse", "work/item-1"]),
                    trunk_before
                );
                assert_eq!(git(&wt, &["rev-parse", "HEAD"]), late_commit);
            }
        }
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
        let created = switch_workspace_git(repo.path(), Some("feat/new-base"), None, true).unwrap();
        assert_eq!(created.branch, "feat/new-base");
        let after_create = inspect_workspace_git(repo.path(), "app", "feat/new-base");
        assert_eq!(
            after_create.current_branch.as_deref(),
            Some("feat/new-base")
        );
        assert_eq!(after_create.branches.len(), 2);

        // Dirty tree blocks checkout
        std::fs::write(repo.path().join("dirty.txt"), "uncommitted").unwrap();
        let err = switch_workspace_git(repo.path(), Some("main"), None, false).unwrap_err();
        assert!(err.contains("uncommitted"));
        std::fs::remove_file(repo.path().join("dirty.txt")).unwrap();

        // Clean switch back to main
        let switched = switch_workspace_git(repo.path(), Some("main"), None, false).unwrap();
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
        let by_branch = switch_workspace_git(repo.path(), Some("squarev2"), None, false).unwrap();
        assert_eq!(by_branch.branch, "squarev2");
        assert_eq!(
            by_branch.path.canonicalize().unwrap(),
            wt_path.canonicalize().unwrap()
        );
    }
}
