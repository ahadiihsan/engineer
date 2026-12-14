use std::path::Path;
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
        return Err(format!("Working directory `{}` does not exist", dir.display()));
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
    let unmerged = run_git(worktree_path, &["diff", "--name-only", "--diff-filter=U"])
        .unwrap_or_default();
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

pub fn compute_task_diff(
    worktree_path: &Path,
    trunk_branch: &str,
    task_branch: &str,
) -> Result<TaskDiffResponse, String> {
    let status_out = run_git(worktree_path, &["status", "--porcelain"])?;
    let uncommitted_changes = !status_out.trim().is_empty();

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
    let current_head = run_git(repo_path, &["symbolic-ref", "--short", "HEAD"])
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    if current_head == trunk_branch {
        run_git(repo_path, &["merge", "--ff-only", target_commit])?;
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
    let status_out = run_git(worktree_path, &["status", "--porcelain"])?;
    if !status_out.trim().is_empty() {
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
        let conflicted = run_git(worktree_path, &["diff", "--name-only", "--diff-filter=U"])
            .unwrap_or_default();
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
        ensure_work_trunk(repo.path(), "main", "work/item-1").unwrap();

        let wt_dir = TempDir::new().unwrap();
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
}
