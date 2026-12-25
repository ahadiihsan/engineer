//! Standalone Git worktree management, target-scope diff guard, and trunk integration
//! for custom ICM workflows.
//!
//! This module is intentionally decoupled from legacy `crate::git_worktree` and
//! `crate::orchestrator`; all Git operations invoke `git` directly via `std::process::Command`.

use std::collections::BTreeSet;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::{AtomicU64, Ordering};

use engineer_core::config::MergeStrategy;
use serde::{Deserialize, Serialize};

static TEMP_WORKTREE_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Summary of a task branch's changes relative to its run trunk branch, including
/// any target-scope or hard-exclusion violations.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct IcmDiffSummary {
    pub trunk_branch: String,
    pub task_branch: String,
    pub additions: u32,
    pub deletions: u32,
    pub files_changed: u32,
    pub changed_files: Vec<String>,
    pub scope_violations: Vec<String>,
    pub diff_text: String,
}

/// Snapshot of a task worktree's on-disk state used when inspecting or retrying
/// interrupted tasks.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WorktreeInspection {
    pub exists: bool,
    pub dirty_worktree: bool,
    pub existing_commits: Vec<String>,
}

/// Outcome of merging a task branch into a trunk branch or integrating trunk into base.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IcmMergeOutcome {
    Merged,
    Conflict { files: Vec<String> },
}

/// Returns the branch name for a run's isolated integration trunk (`icm/trunk/{run_id}`).
pub fn run_trunk_branch(run_id: &str) -> String {
    format!("icm/trunk/{run_id}")
}

/// Returns the branch name for a task within a run (`icm/{run_id}/{task_id}`).
pub fn task_branch_name(run_id: &str, task_id: &str) -> String {
    format!("icm/{run_id}/{task_id}")
}

/// Folder inside a repository that holds its task worktrees.
const WORKTREES_DIR: &str = ".icm-worktrees";

/// Returns the worktree path for a task within `repo` (`<repo>/.icm-worktrees/<run_id>/<task_id>`).
pub fn task_worktree_dir(repo: &Path, run_id: &str, task_id: &str) -> PathBuf {
    repo.join(WORKTREES_DIR).join(run_id).join(task_id)
}

/// Ensures `trunk_branch` exists in `repo`, creating it from `base_branch` if absent.
pub fn ensure_run_trunk(repo: &Path, base_branch: &str, trunk_branch: &str) -> Result<(), String> {
    validate_branch_name(repo, base_branch)?;
    validate_branch_name(repo, trunk_branch)?;

    if branch_exists(repo, trunk_branch)? {
        return Ok(());
    }

    if !branch_exists(repo, base_branch)? {
        return Err(format!(
            "base branch '{base_branch}' does not exist in '{}'",
            repo.display()
        ));
    }

    run_git(repo, &["branch", trunk_branch, base_branch])?;
    Ok(())
}

/// Frees the branch of a worktree whose folder was moved to `moved_dir`.
///
/// Git still ties the branch to the old location, so a new worktree for it would
/// be refused. Commits stay on the branch and uncommitted files stay in `moved_dir`.
///
/// Runs no hooks: this happens without anybody asking, in a folder an agent worked in.
pub fn release_moved_worktree(moved_dir: &Path) -> Result<(), String> {
    let git = |args: &[&str]| {
        run_git(
            moved_dir,
            &[&["-c", "core.hooksPath=/dev/null"], args].concat(),
        )
    };
    git(&["worktree", "repair"])?;
    let head = git(&["rev-parse", "HEAD"])?;
    git(&["update-ref", "--no-deref", "HEAD", head.trim()])?;
    Ok(())
}

/// Keeps the task worktrees out of `git status` through the repository's local
/// exclude file, which is never committed.
fn ignore_worktrees_folder(repo: &Path) -> Result<(), String> {
    let line = format!("/{WORKTREES_DIR}/");
    let git_dir = run_git(repo, &["rev-parse", "--git-common-dir"])?;
    let info = repo.join(git_dir.trim()).join("info");
    let path = info.join("exclude");
    let failed = |err: std::io::Error| format!("failed to update '{}': {err}", path.display());
    let current = match std::fs::read(&path) {
        Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(err) => return Err(failed(err)),
    };
    if current.lines().any(|existing| existing.trim() == line) {
        return Ok(());
    }
    let separator = if current.is_empty() || current.ends_with('\n') {
        ""
    } else {
        "\n"
    };
    std::fs::create_dir_all(&info).map_err(failed)?;
    // Only ever append: the file holds the person's own entries.
    std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .and_then(|mut file| file.write_all(format!("{separator}{line}\n").as_bytes()))
        .map_err(failed)
}

/// Renames the branch of a merged task that is worked on again, so that the new work starts from
/// the trunk. Its old commits are not on the trunk when it was squashed, and would conflict with it.
pub fn set_merged_branch_aside(repo: &Path, run_id: &str, task_id: &str) -> Result<(), String> {
    let branch = task_branch_name(run_id, task_id);
    validate_branch_name(repo, &branch)?;
    if !branch_exists(repo, &branch)? || task_worktree_dir(repo, run_id, task_id).exists() {
        return Ok(());
    }
    let mut number = 1;
    while branch_exists(repo, &format!("{branch}-merged-{number}"))? {
        number += 1;
    }
    run_git(
        repo,
        &[
            "branch",
            "-m",
            &branch,
            &format!("{branch}-merged-{number}"),
        ],
    )
    .map(drop)
}

/// Creates a git worktree at `worktree_dir` on `task_branch` branched from `trunk_branch`.
///
/// If `worktree_dir` already exists and is checked out on `task_branch`, returns `Ok(())`.
/// If `task_branch` already exists without a worktree (e.g. after cleanup during retry),
/// attaches the worktree to the existing branch instead of recreating it.
pub fn create_task_worktree(
    repo: &Path,
    trunk_branch: &str,
    task_branch: &str,
    worktree_dir: &Path,
) -> Result<(), String> {
    validate_branch_name(repo, trunk_branch)?;
    validate_branch_name(repo, task_branch)?;

    if worktree_dir.exists() {
        if worktree_dir.join(".git").exists() {
            let current = run_git(worktree_dir, &["rev-parse", "--abbrev-ref", "HEAD"])?;
            if current.trim() == task_branch {
                return Ok(());
            }
            return Err(format!(
                "worktree '{}' already exists on branch '{}', expected '{task_branch}'",
                worktree_dir.display(),
                current.trim()
            ));
        }
        return Err(format!(
            "path '{}' already exists and is not a git worktree",
            worktree_dir.display()
        ));
    }

    if !branch_exists(repo, trunk_branch)? {
        return Err(format!(
            "trunk branch '{trunk_branch}' does not exist in '{}'",
            repo.display()
        ));
    }

    ignore_worktrees_folder(repo)?;
    if let Some(parent) = worktree_dir.parent() {
        std::fs::create_dir_all(parent).map_err(|err| {
            format!(
                "failed to create worktree parent directory '{}': {err}",
                parent.display()
            )
        })?;
    }

    let wt_str = worktree_dir.to_string_lossy();
    if branch_exists(repo, task_branch)? {
        run_git(repo, &["worktree", "add", wt_str.as_ref(), task_branch])?;
    } else {
        run_git(
            repo,
            &[
                "worktree",
                "add",
                "-b",
                task_branch,
                wt_str.as_ref(),
                trunk_branch,
            ],
        )?;
    }

    Ok(())
}

/// Inspects a task worktree for existence, uncommitted changes, and commits ahead of `trunk_branch`.
pub fn inspect_task_worktree(
    worktree_dir: &Path,
    trunk_branch: &str,
) -> Result<WorktreeInspection, String> {
    if !worktree_dir.exists() || !worktree_dir.join(".git").exists() {
        return Ok(WorktreeInspection {
            exists: false,
            dirty_worktree: false,
            existing_commits: Vec::new(),
        });
    }

    validate_branch_name(worktree_dir, trunk_branch)?;

    let status = run_git(worktree_dir, &["status", "--porcelain"])?;
    let dirty_worktree = !status.trim().is_empty();

    let range = format!("{trunk_branch}..HEAD");
    let log = run_git(worktree_dir, &["log", "--oneline", &range])?;
    let existing_commits = log
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(ToOwned::to_owned)
        .collect();

    Ok(WorktreeInspection {
        exists: true,
        dirty_worktree,
        existing_commits,
    })
}

/// Computes the diff summary for `task_branch` relative to `trunk_branch` and flags any
/// changed file that falls outside `allowed_target_paths` (when non-empty) or matches
/// `hard_excluded_patterns`.
///
/// Uses the merge-base between `trunk_branch` and `task_branch` so unrelated commits merged
/// onto `trunk_branch` never appear as task changes or false scope violations. When
/// `worktree_dir`'s `HEAD` matches `task_branch`, staged/unstaged tracked edits and
/// non-ignored untracked files are also included.
pub fn compute_task_diff(
    worktree_dir: &Path,
    trunk_branch: &str,
    task_branch: &str,
    allowed_target_paths: &[String],
    hard_excluded_patterns: &[String],
) -> Result<IcmDiffSummary, String> {
    validate_branch_name(worktree_dir, trunk_branch)?;
    validate_branch_name(worktree_dir, task_branch)?;

    let merge_base = run_git(worktree_dir, &["merge-base", trunk_branch, task_branch])?
        .trim()
        .to_owned();
    let head_sha = run_git(worktree_dir, &["rev-parse", "HEAD"])?
        .trim()
        .to_owned();
    let task_sha = run_git(
        worktree_dir,
        &["rev-parse", &format!("refs/heads/{task_branch}")],
    )?
    .trim()
    .to_owned();
    let compare_working_tree = head_sha == task_sha;

    let mut numstat_args = vec![
        "-c",
        "core.quotepath=false",
        "diff",
        "--numstat",
        "--no-renames",
        merge_base.as_str(),
    ];
    let mut diff_args = vec![
        "-c",
        "core.quotepath=false",
        "diff",
        "--no-renames",
        merge_base.as_str(),
    ];
    if !compare_working_tree {
        numstat_args.push(task_branch);
        diff_args.push(task_branch);
    }

    let numstat_out = run_git(worktree_dir, &numstat_args)?;
    let (additions, deletions, mut changed_set) = parse_numstat(&numstat_out);

    if compare_working_tree {
        let untracked_out = run_git(
            worktree_dir,
            &[
                "-c",
                "core.quotepath=false",
                "ls-files",
                "--others",
                "--exclude-standard",
            ],
        )?;
        for line in untracked_out.lines() {
            let trimmed = line.trim();
            if !trimmed.is_empty() {
                changed_set.insert(trimmed.to_owned());
            }
        }
    }

    let diff_text = run_git(worktree_dir, &diff_args)?;
    let changed_files: Vec<String> = changed_set.into_iter().collect();
    let files_changed = u32::try_from(changed_files.len()).unwrap_or(u32::MAX);
    let scope_violations =
        find_scope_violations(&changed_files, allowed_target_paths, hard_excluded_patterns);

    Ok(IcmDiffSummary {
        trunk_branch: trunk_branch.to_owned(),
        task_branch: task_branch.to_owned(),
        additions,
        deletions,
        files_changed,
        changed_files,
        scope_violations,
        diff_text,
    })
}

/// Merges `task_branch` into `trunk_branch` using a temporary worktree so the caller's
/// main repository checkout is never disturbed.
pub fn merge_task_branch(
    repo: &Path,
    trunk_branch: &str,
    task_branch: &str,
    strategy: MergeStrategy,
) -> Result<IcmMergeOutcome, String> {
    validate_branch_name(repo, trunk_branch)?;
    validate_branch_name(repo, task_branch)?;
    ensure_branch_exists(repo, trunk_branch)?;
    ensure_branch_exists(repo, task_branch)?;

    if let Some(checked_out_at) = find_checked_out_worktree(repo, trunk_branch)? {
        return Err(format!(
            "trunk branch '{trunk_branch}' is currently checked out at '{}'; refusing to disturb an active worktree",
            checked_out_at.display()
        ));
    }

    if is_ancestor(repo, task_branch, trunk_branch)? {
        return Ok(IcmMergeOutcome::Merged);
    }

    let tmp = create_temp_worktree(repo, Some(trunk_branch), trunk_branch)?;
    merge_in_worktree(repo, &tmp.dir, trunk_branch, task_branch, strategy)
}

/// Integrates `trunk_branch` back into `base_branch` using `strategy`.
///
/// If `base_branch` is not currently checked out in any worktree, a temporary worktree is
/// used so the main repository checkout stays untouched. If `base_branch` is checked out
/// (e.g. `main` in the user's repository), the worktree must be clean before merging.
pub fn integrate_trunk_to_base(
    repo: &Path,
    base_branch: &str,
    trunk_branch: &str,
    strategy: MergeStrategy,
) -> Result<IcmMergeOutcome, String> {
    validate_branch_name(repo, base_branch)?;
    validate_branch_name(repo, trunk_branch)?;
    ensure_branch_exists(repo, base_branch)?;
    ensure_branch_exists(repo, trunk_branch)?;

    if is_ancestor(repo, trunk_branch, base_branch)? {
        return Ok(IcmMergeOutcome::Merged);
    }

    if let Some(checked_out_dir) = find_checked_out_worktree(repo, base_branch)? {
        if has_uncommitted_changes(&checked_out_dir)? {
            return Err(format!(
                "cannot integrate '{trunk_branch}' into '{base_branch}': worktree '{}' has uncommitted changes",
                checked_out_dir.display()
            ));
        }
        return merge_in_worktree(repo, &checked_out_dir, base_branch, trunk_branch, strategy);
    }

    let tmp = create_temp_worktree(repo, Some(base_branch), base_branch)?;
    merge_in_worktree(repo, &tmp.dir, base_branch, trunk_branch, strategy)
}

/// Fails unless everything in the task worktree is committed on `task_branch`.
///
/// Merging only takes the branch, and the worktree is removed afterwards, so anything the
/// branch does not contain would be lost. A missing worktree holds nothing to lose.
pub fn ensure_worktree_fully_committed(
    worktree_dir: &Path,
    task_branch: &str,
) -> Result<(), String> {
    if !worktree_dir.join(".git").exists() {
        return Ok(());
    }

    // Explicit flag: a user's `status.showUntrackedFiles=no` must not hide new files here.
    let status = run_git(
        worktree_dir,
        &["status", "--porcelain", "--untracked-files=normal"],
    )?;
    let pending = status
        .lines()
        .filter(|line| !line.trim().is_empty())
        .count();
    if pending > 0 {
        return Err(format!(
            "worktree '{}' has {pending} uncommitted change(s); commit them to '{task_branch}', then merge again",
            worktree_dir.display()
        ));
    }

    let task_ref = format!("refs/heads/{task_branch}");
    if !is_ancestor(worktree_dir, "HEAD", &task_ref)? {
        return Err(format!(
            "worktree '{}' has commits that are not on '{task_branch}'; move them to that branch, then merge again",
            worktree_dir.display()
        ));
    }
    Ok(())
}

/// Removes a merged task's worktree without `--force`, so git itself refuses if files
/// changed since the merge was checked.
pub fn remove_merged_task_worktree(repo: &Path, worktree_dir: &Path) -> Result<(), String> {
    remove_worktree(repo, worktree_dir, false)
}

/// Removes a worktree from `repo`, discarding its contents, and prunes stale metadata.
pub fn remove_task_worktree(repo: &Path, worktree_dir: &Path) -> Result<(), String> {
    remove_worktree(repo, worktree_dir, true)
}

fn remove_worktree(repo: &Path, worktree_dir: &Path, force: bool) -> Result<(), String> {
    if !worktree_dir.exists() {
        let _ = run_git(repo, &["worktree", "prune"]);
        return Ok(());
    }

    let wt_str = worktree_dir.to_string_lossy();
    let mut args = vec!["worktree", "remove"];
    if force {
        args.push("--force");
    }
    args.push(wt_str.as_ref());
    run_git(repo, &args)?;

    let _ = run_git(repo, &["worktree", "prune"]);

    // Best-effort cleanup of empty `<run_id>` parent directory under `.icm-worktrees`.
    if let Some(parent) = worktree_dir.parent() {
        let _ = std::fs::remove_dir(parent);
    }

    Ok(())
}

// ── Internal helpers ──────────────────────────────────────────────────────────

struct TempWorktreeGuard<'a> {
    repo: &'a Path,
    dir: PathBuf,
}

impl Drop for TempWorktreeGuard<'_> {
    fn drop(&mut self) {
        let _ = remove_task_worktree(self.repo, &self.dir);
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn create_temp_worktree<'a>(
    repo: &'a Path,
    checked_out_branch: Option<&str>,
    start_point: &str,
) -> Result<TempWorktreeGuard<'a>, String> {
    let seq = TEMP_WORKTREE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!("engineer-icm-wt-{}-{seq}", std::process::id()));
    if dir.exists() {
        let _ = std::fs::remove_dir_all(&dir);
    }
    let dir_str = dir.to_string_lossy();
    match checked_out_branch {
        Some(branch) => run_git(repo, &["worktree", "add", dir_str.as_ref(), branch])?,
        None => run_git(
            repo,
            &["worktree", "add", "--detach", dir_str.as_ref(), start_point],
        )?,
    };
    Ok(TempWorktreeGuard { repo, dir })
}

fn merge_in_worktree(
    repo: &Path,
    target_wt: &Path,
    target_branch: &str,
    source_branch: &str,
    strategy: MergeStrategy,
) -> Result<IcmMergeOutcome, String> {
    match strategy {
        MergeStrategy::Merge => {
            let output = run_git_raw(target_wt, &["merge", "--no-ff", "--no-edit", source_branch])?;
            if output.status.success() {
                return Ok(IcmMergeOutcome::Merged);
            }
            let files = conflicted_files(target_wt)?;
            let _ = run_git_raw(target_wt, &["merge", "--abort"]);
            if !files.is_empty() {
                return Ok(IcmMergeOutcome::Conflict { files });
            }
            Err(format!(
                "git merge '{source_branch}' into '{target_branch}' failed: {}",
                stderr_text(&output)
            ))
        }
        MergeStrategy::Squash => {
            let output = run_git_raw(target_wt, &["merge", "--squash", source_branch])?;
            if !output.status.success() {
                let files = conflicted_files(target_wt)?;
                let _ = run_git_raw(target_wt, &["reset", "--hard", "HEAD"]);
                if !files.is_empty() {
                    return Ok(IcmMergeOutcome::Conflict { files });
                }
                return Err(format!(
                    "git merge --squash '{source_branch}' into '{target_branch}' failed: {}",
                    stderr_text(&output)
                ));
            }
            let diff_cached = run_git_raw(target_wt, &["diff", "--cached", "--quiet"])?;
            if diff_cached.status.success() {
                return Ok(IcmMergeOutcome::Merged);
            }
            let msg = format!("icm: squash {source_branch} into {target_branch}");
            run_git(target_wt, &["commit", "-m", &msg])?;
            Ok(IcmMergeOutcome::Merged)
        }
        MergeStrategy::RebaseFf => {
            // Rebase on a detached temp worktree so `source_branch` history is never rewritten.
            let rebase_wt = create_temp_worktree(repo, None, source_branch)?;
            let output = run_git_raw(&rebase_wt.dir, &["rebase", target_branch])?;
            if !output.status.success() {
                let files = conflicted_files(&rebase_wt.dir)?;
                let _ = run_git_raw(&rebase_wt.dir, &["rebase", "--abort"]);
                if !files.is_empty() {
                    return Ok(IcmMergeOutcome::Conflict { files });
                }
                return Err(format!(
                    "git rebase '{source_branch}' onto '{target_branch}' failed: {}",
                    stderr_text(&output)
                ));
            }
            let rebased_sha = run_git(&rebase_wt.dir, &["rev-parse", "HEAD"])?
                .trim()
                .to_owned();
            drop(rebase_wt);

            run_git(target_wt, &["merge", "--ff-only", &rebased_sha])?;
            Ok(IcmMergeOutcome::Merged)
        }
    }
}

fn conflicted_files(worktree_dir: &Path) -> Result<Vec<String>, String> {
    let out = run_git(
        worktree_dir,
        &[
            "-c",
            "core.quotepath=false",
            "diff",
            "--name-only",
            "--diff-filter=U",
        ],
    )?;
    let files: BTreeSet<String> = out
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(ToOwned::to_owned)
        .collect();
    Ok(files.into_iter().collect())
}

fn has_uncommitted_changes(worktree_dir: &Path) -> Result<bool, String> {
    let status = run_git(worktree_dir, &["status", "--porcelain"])?;
    Ok(status.lines().any(|line| {
        let trimmed = line.trim_end();
        !trimmed.is_empty() && trimmed != "?? .icm-worktrees/" && trimmed != "?? .icm-worktrees"
    }))
}

fn find_checked_out_worktree(repo: &Path, branch: &str) -> Result<Option<PathBuf>, String> {
    let output = run_git(repo, &["worktree", "list", "--porcelain"])?;
    let target_ref = format!("refs/heads/{branch}");
    let mut current_path: Option<PathBuf> = None;

    for line in output.lines() {
        if let Some(path) = line.strip_prefix("worktree ") {
            current_path = Some(PathBuf::from(path.trim()));
        } else if let Some(bref) = line.strip_prefix("branch ") {
            if bref.trim() == target_ref {
                return Ok(current_path);
            }
        } else if line.trim().is_empty() {
            current_path = None;
        }
    }

    Ok(None)
}

fn validate_branch_name(repo: &Path, branch: &str) -> Result<(), String> {
    if branch.is_empty() || branch.trim().is_empty() || branch.starts_with('-') {
        return Err(format!("invalid git branch name '{branch}'"));
    }
    let output = run_git_raw(repo, &["check-ref-format", "--branch", branch])?;
    if !output.status.success() {
        return Err(format!("invalid git branch name '{branch}'"));
    }
    Ok(())
}

fn branch_exists(repo: &Path, branch: &str) -> Result<bool, String> {
    let full_ref = format!("refs/heads/{branch}");
    let output = run_git_raw(repo, &["show-ref", "--verify", "--quiet", &full_ref])?;
    Ok(output.status.success())
}

fn ensure_branch_exists(repo: &Path, branch: &str) -> Result<(), String> {
    if branch_exists(repo, branch)? {
        Ok(())
    } else {
        Err(format!(
            "branch '{branch}' does not exist in '{}'",
            repo.display()
        ))
    }
}

/// The commit a local branch points at.
pub fn branch_commit(repo: &Path, branch: &str) -> Result<String, String> {
    let full_ref = format!("refs/heads/{branch}");
    run_git(repo, &["rev-parse", "--verify", &full_ref]).map(|out| out.trim().to_owned())
}

fn is_ancestor(repo: &Path, ancestor: &str, descendant: &str) -> Result<bool, String> {
    let output = run_git_raw(repo, &["merge-base", "--is-ancestor", ancestor, descendant])?;
    Ok(output.status.success())
}

fn run_git_raw(cwd: &Path, args: &[&str]) -> Result<Output, String> {
    Command::new("git")
        .arg("-C")
        .arg(cwd)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .map_err(|err| {
            format!(
                "failed to execute git {:?} in '{}': {err}",
                args,
                cwd.display()
            )
        })
}

fn run_git(cwd: &Path, args: &[&str]) -> Result<String, String> {
    let output = run_git_raw(cwd, args)?;
    if !output.status.success() {
        return Err(format!(
            "git {:?} failed in '{}': {}",
            args,
            cwd.display(),
            stderr_text(&output)
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn stderr_text(output: &Output) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
    if stderr.is_empty() {
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    } else {
        stderr
    }
}

fn parse_numstat(output: &str) -> (u32, u32, BTreeSet<String>) {
    let mut additions: u32 = 0;
    let mut deletions: u32 = 0;
    let mut changed = BTreeSet::new();

    for line in output.lines() {
        if line.is_empty() {
            continue;
        }
        let mut parts = line.splitn(3, '\t');
        let (Some(add_s), Some(del_s), Some(path)) = (parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        if let Ok(add) = add_s.parse::<u32>() {
            additions = additions.saturating_add(add);
        }
        if let Ok(del) = del_s.parse::<u32>() {
            deletions = deletions.saturating_add(del);
        }
        if !path.is_empty() {
            changed.insert(path.to_owned());
        }
    }

    (additions, deletions, changed)
}

// ── Target-scope & hard-exclusion pattern matching ────────────────────────────

fn find_scope_violations(
    changed_files: &[String],
    allowed_target_paths: &[String],
    hard_excluded_patterns: &[String],
) -> Vec<String> {
    let active_allowed: Vec<String> = allowed_target_paths
        .iter()
        .map(|p| normalize_pattern(p))
        .filter(|p| !p.is_empty())
        .collect();
    let active_excluded: Vec<String> = hard_excluded_patterns
        .iter()
        .map(|p| normalize_pattern(p))
        .filter(|p| !p.is_empty())
        .collect();

    let mut violations = Vec::new();
    for file in changed_files {
        let norm = normalize_pattern(file);
        let excluded = active_excluded
            .iter()
            .any(|pattern| path_matches_exclude(pattern, &norm));
        let allowed = active_allowed.is_empty()
            || active_allowed
                .iter()
                .any(|pattern| path_matches_allowed(pattern, &norm));
        if excluded || !allowed {
            violations.push(file.clone());
        }
    }
    violations
}

fn normalize_pattern(raw: &str) -> String {
    let trimmed = raw.trim().replace('\\', "/");
    let stripped = trimmed
        .strip_prefix("./")
        .unwrap_or(&trimmed)
        .trim_end_matches('/');
    stripped
        .split('/')
        .filter(|seg| !seg.is_empty() && *seg != ".")
        .collect::<Vec<_>>()
        .join("/")
}

fn is_wildcard_all(pattern: &str) -> bool {
    matches!(pattern, "*" | "**")
}

fn path_matches_exclude(pattern: &str, candidate: &str) -> bool {
    if is_wildcard_all(pattern) {
        return true;
    }

    let pat_segs: Vec<&str> = pattern.split('/').collect();
    let cand_segs: Vec<&str> = candidate.split('/').collect();

    if pat_segs.len() == 1 {
        let single = pat_segs[0];
        if single.contains('*') || single.contains('?') {
            return cand_segs.iter().any(|seg| segment_glob_match(single, seg));
        }
        return cand_segs.contains(&single);
    }

    if cand_segs.len() >= pat_segs.len()
        && cand_segs[..pat_segs.len()]
            .iter()
            .zip(pat_segs.iter())
            .all(|(c, p)| segment_glob_match(p, c))
    {
        return true;
    }
    segments_glob_match(&pat_segs, &cand_segs)
}

fn path_matches_allowed(pattern: &str, candidate: &str) -> bool {
    if is_wildcard_all(pattern) {
        return true;
    }

    let pat_segs: Vec<&str> = pattern.split('/').collect();
    let cand_segs: Vec<&str> = candidate.split('/').collect();

    if !pattern.contains('*') && !pattern.contains('?') {
        return cand_segs.len() >= pat_segs.len() && cand_segs[..pat_segs.len()] == pat_segs[..];
    }

    segments_glob_match(&pat_segs, &cand_segs)
}

fn segments_glob_match(pattern: &[&str], path: &[&str]) -> bool {
    match (pattern.first(), path.first()) {
        (None, None) => true,
        (Some(&"**"), _) => {
            segments_glob_match(&pattern[1..], path)
                || (!path.is_empty() && segments_glob_match(pattern, &path[1..]))
        }
        (Some(p), Some(s)) => {
            segment_glob_match(p, s) && segments_glob_match(&pattern[1..], &path[1..])
        }
        _ => false,
    }
}

fn segment_glob_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star_idx: Option<usize> = None;
    let mut match_idx = 0usize;

    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_idx = Some(pi);
            match_idx = ti;
            pi += 1;
        } else if let Some(si) = star_idx {
            pi = si + 1;
            match_idx += 1;
            ti = match_idx;
        } else {
            return false;
        }
    }

    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }

    pi == p.len()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::TempDir;

    fn git(dir: &Path, args: &[&str]) -> String {
        run_git(dir, args).expect("git command should succeed")
    }

    #[test]
    fn task_worktrees_do_not_show_up_as_untracked_files() {
        let dir = init_repo();
        let repo = dir.path();
        ensure_run_trunk(repo, "main", "icm/trunk/r1").expect("trunk");
        for task in ["t-1", "t-2"] {
            create_task_worktree(
                repo,
                "icm/trunk/r1",
                &task_branch_name("r1", task),
                &task_worktree_dir(repo, "r1", task),
            )
            .expect("worktree");
        }
        let status = run_git(repo, &["status", "--porcelain"]).expect("status");
        assert_eq!(status, "");
        let exclude = fs::read_to_string(repo.join(".git/info/exclude")).expect("exclude");
        assert_eq!(exclude.matches("/.icm-worktrees/").count(), 1);
    }

    fn init_repo() -> TempDir {
        let dir = TempDir::new().expect("tempdir");
        let p = dir.path();
        git(p, &["init", "-b", "main"]);
        git(p, &["config", "user.name", "ICM Test"]);
        git(p, &["config", "user.email", "icm@example.com"]);

        fs::create_dir_all(p.join("src/allowed")).expect("mkdir src/allowed");
        fs::create_dir_all(p.join("src/other")).expect("mkdir src/other");
        fs::write(p.join("src/allowed/lib.rs"), "pub fn greet() {}\n").expect("write lib.rs");
        fs::write(p.join("src/other/file.rs"), "pub const X: i32 = 1;\n").expect("write file.rs");
        fs::write(p.join("README.md"), "hello\n").expect("write README.md");

        git(p, &["add", "."]);
        git(p, &["commit", "-m", "initial"]);
        dir
    }

    #[test]
    fn branch_and_worktree_naming_helpers() {
        assert_eq!(run_trunk_branch("run-1"), "icm/trunk/run-1");
        assert_eq!(task_branch_name("run-1", "task-a"), "icm/run-1/task-a");
        assert_eq!(
            task_worktree_dir(Path::new("/repo"), "run-1", "task-a"),
            PathBuf::from("/repo/.icm-worktrees/run-1/task-a")
        );
    }

    #[test]
    fn trunk_worktree_lifecycle_and_inspection() {
        let repo = init_repo();
        let trunk = run_trunk_branch("r1");
        let branch = task_branch_name("r1", "t1");
        let wt = task_worktree_dir(repo.path(), "r1", "t1");

        // Non-existent worktree reports exists = false.
        let missing = inspect_task_worktree(&wt, &trunk).expect("inspect missing");
        assert_eq!(
            missing,
            WorktreeInspection {
                exists: false,
                dirty_worktree: false,
                existing_commits: Vec::new(),
            }
        );

        ensure_run_trunk(repo.path(), "main", &trunk).expect("ensure trunk");
        // Idempotent second call.
        ensure_run_trunk(repo.path(), "main", &trunk).expect("ensure trunk idempotent");

        create_task_worktree(repo.path(), &trunk, &branch, &wt).expect("create wt");
        assert!(wt.exists());
        // Idempotent call on matching worktree.
        create_task_worktree(repo.path(), &trunk, &branch, &wt).expect("create wt idempotent");

        let clean = inspect_task_worktree(&wt, &trunk).expect("inspect clean");
        assert!(clean.exists);
        assert!(!clean.dirty_worktree);
        assert!(clean.existing_commits.is_empty());

        // Make a dirty edit.
        fs::write(
            wt.join("src/allowed/lib.rs"),
            "pub fn greet() { /* edited */ }\n",
        )
        .expect("edit lib.rs");
        let dirty = inspect_task_worktree(&wt, &trunk).expect("inspect dirty");
        assert!(dirty.exists);
        assert!(dirty.dirty_worktree);
        assert!(dirty.existing_commits.is_empty());

        // Commit the edit -> clean again with one commit ahead of trunk.
        git(&wt, &["add", "src/allowed/lib.rs"]);
        git(&wt, &["commit", "-m", "update greet"]);
        let committed = inspect_task_worktree(&wt, &trunk).expect("inspect committed");
        assert!(committed.exists);
        assert!(!committed.dirty_worktree);
        assert_eq!(committed.existing_commits.len(), 1);
        assert!(committed.existing_commits[0].contains("update greet"));

        // Remove worktree cleans up directory while leaving branch intact.
        remove_task_worktree(repo.path(), &wt).expect("remove wt");
        assert!(!wt.exists());
        assert!(branch_exists(repo.path(), &branch).expect("branch still exists"));
        // Removing an already-removed worktree is a safe no-op.
        remove_task_worktree(repo.path(), &wt).expect("remove wt idempotent");
    }

    #[test]
    fn compute_task_diff_detects_in_scope_out_of_scope_and_hard_excluded_files() {
        let repo = init_repo();
        let trunk = run_trunk_branch("r2");
        let branch = task_branch_name("r2", "t1");
        let wt = task_worktree_dir(repo.path(), "r2", "t1");
        ensure_run_trunk(repo.path(), "main", &trunk).expect("ensure trunk");
        create_task_worktree(repo.path(), &trunk, &branch, &wt).expect("create wt");

        // In-scope edit.
        fs::write(
            wt.join("src/allowed/lib.rs"),
            "pub fn greet() {}\npub fn bye() {}\n",
        )
        .expect("write allowed");
        git(&wt, &["add", "src/allowed/lib.rs"]);
        git(&wt, &["commit", "-m", "in scope"]);

        let allowed = vec!["src/allowed".to_owned()];
        let excluded = vec!["**/.env".to_owned(), "*.pem".to_owned()];

        let ok_diff =
            compute_task_diff(&wt, &trunk, &branch, &allowed, &excluded).expect("in-scope diff");
        assert_eq!(ok_diff.trunk_branch, trunk);
        assert_eq!(ok_diff.task_branch, branch);
        assert_eq!(ok_diff.files_changed, 1);
        assert_eq!(ok_diff.changed_files, vec!["src/allowed/lib.rs"]);
        assert_eq!(ok_diff.additions, 1);
        assert_eq!(ok_diff.deletions, 0);
        assert!(ok_diff.scope_violations.is_empty());
        assert!(ok_diff.diff_text.contains("pub fn bye()"));

        // Out-of-scope edit + hard-excluded file inside allowed path.
        fs::write(wt.join("src/other/file.rs"), "pub const X: i32 = 2;\n").expect("write other");
        fs::write(wt.join("src/allowed/.env"), "SECRET=1\n").expect("write .env");
        git(&wt, &["add", "src/other/file.rs", "src/allowed/.env"]);
        git(&wt, &["commit", "-m", "violations"]);

        let bad_diff =
            compute_task_diff(&wt, &trunk, &branch, &allowed, &excluded).expect("violation diff");
        assert_eq!(bad_diff.files_changed, 3);
        assert_eq!(
            bad_diff.scope_violations,
            vec!["src/allowed/.env", "src/other/file.rs"]
        );

        // Uncommitted untracked hard-excluded file is also caught.
        fs::write(wt.join("src/allowed/cert.pem"), "PEM\n").expect("write cert.pem");
        let untracked_diff =
            compute_task_diff(&wt, &trunk, &branch, &allowed, &excluded).expect("untracked diff");
        assert!(untracked_diff
            .scope_violations
            .contains(&"src/allowed/cert.pem".to_owned()));

        // Empty allowed_target_paths allows non-excluded paths everywhere.
        let open_diff =
            compute_task_diff(&wt, &trunk, &branch, &[], &excluded).expect("open allowed diff");
        assert_eq!(
            open_diff.scope_violations,
            vec!["src/allowed/.env", "src/allowed/cert.pem"]
        );

        remove_task_worktree(repo.path(), &wt).expect("cleanup");
    }

    #[test]
    fn compute_task_diff_ignores_unrelated_commits_merged_to_trunk() {
        let repo = init_repo();
        let trunk = run_trunk_branch("r-mb");
        let b1 = task_branch_name("r-mb", "t1");
        let b2 = task_branch_name("r-mb", "t2");
        let wt1 = task_worktree_dir(repo.path(), "r-mb", "t1");
        let wt2 = task_worktree_dir(repo.path(), "r-mb", "t2");

        ensure_run_trunk(repo.path(), "main", &trunk).expect("ensure trunk");
        create_task_worktree(repo.path(), &trunk, &b1, &wt1).expect("wt1");
        create_task_worktree(repo.path(), &trunk, &b2, &wt2).expect("wt2");

        // Task 1 edits src/other/file.rs and merges into trunk.
        fs::write(wt1.join("src/other/file.rs"), "pub const X: i32 = 99;\n").expect("write t1");
        git(&wt1, &["add", "src/other/file.rs"]);
        git(&wt1, &["commit", "-m", "task 1"]);
        assert_eq!(
            merge_task_branch(repo.path(), &trunk, &b1, MergeStrategy::Merge).expect("merge t1"),
            IcmMergeOutcome::Merged
        );

        // Task 2 only edits src/allowed/lib.rs.
        fs::write(
            wt2.join("src/allowed/lib.rs"),
            "pub fn greet() { let _ = 2; }\n",
        )
        .expect("write t2");
        git(&wt2, &["add", "src/allowed/lib.rs"]);
        git(&wt2, &["commit", "-m", "task 2"]);

        let diff = compute_task_diff(&wt2, &trunk, &b2, &["src/allowed".to_owned()], &[])
            .expect("task 2 diff");
        assert_eq!(diff.changed_files, vec!["src/allowed/lib.rs"]);
        assert!(diff.scope_violations.is_empty());

        remove_task_worktree(repo.path(), &wt1).expect("cleanup wt1");
        remove_task_worktree(repo.path(), &wt2).expect("cleanup wt2");
    }

    #[test]
    fn merge_task_branch_merges_and_detects_conflicts_without_touching_main_checkout() {
        let repo = init_repo();
        let trunk = run_trunk_branch("r3");
        let b1 = task_branch_name("r3", "t1");
        let b2 = task_branch_name("r3", "t2");
        let wt1 = task_worktree_dir(repo.path(), "r3", "t1");
        let wt2 = task_worktree_dir(repo.path(), "r3", "t2");

        let main_head_before = git(repo.path(), &["rev-parse", "main"]).trim().to_owned();
        let main_readme_before = fs::read_to_string(repo.path().join("README.md")).expect("read");

        ensure_run_trunk(repo.path(), "main", &trunk).expect("ensure trunk");
        create_task_worktree(repo.path(), &trunk, &b1, &wt1).expect("wt1");
        create_task_worktree(repo.path(), &trunk, &b2, &wt2).expect("wt2");

        // Leave an uncommitted marker in main repo checkout to prove merge_task_branch never touches it.
        fs::write(repo.path().join("README.md"), "local uncommitted edit\n").expect("dirty main");

        fs::write(wt1.join("README.md"), "task 1 line\n").expect("write t1");
        git(&wt1, &["add", "README.md"]);
        git(&wt1, &["commit", "-m", "t1 readme"]);

        fs::write(wt2.join("README.md"), "task 2 conflicting line\n").expect("write t2");
        git(&wt2, &["add", "README.md"]);
        git(&wt2, &["commit", "-m", "t2 readme"]);

        // Merge t1 succeeds with Squash.
        assert_eq!(
            merge_task_branch(repo.path(), &trunk, &b1, MergeStrategy::Squash).expect("merge t1"),
            IcmMergeOutcome::Merged
        );

        // Merge t2 conflicts cleanly across all strategies.
        for strategy in [
            MergeStrategy::Merge,
            MergeStrategy::Squash,
            MergeStrategy::RebaseFf,
        ] {
            let outcome =
                merge_task_branch(repo.path(), &trunk, &b2, strategy).expect("conflict outcome");
            assert_eq!(
                outcome,
                IcmMergeOutcome::Conflict {
                    files: vec!["README.md".to_owned()]
                }
            );
        }

        // Main repo branch, HEAD, and uncommitted README remain completely untouched.
        assert_eq!(
            git(repo.path(), &["rev-parse", "--abbrev-ref", "HEAD"]).trim(),
            "main"
        );
        assert_eq!(
            git(repo.path(), &["rev-parse", "main"]).trim(),
            main_head_before
        );
        assert_eq!(
            fs::read_to_string(repo.path().join("README.md")).expect("read main"),
            "local uncommitted edit\n"
        );
        assert_ne!(main_readme_before, "local uncommitted edit\n");

        remove_task_worktree(repo.path(), &wt1).expect("cleanup wt1");
        remove_task_worktree(repo.path(), &wt2).expect("cleanup wt2");
    }

    #[test]
    fn integrate_trunk_to_base_supports_checked_out_and_detached_base() {
        // Case 1: `main` is checked out in `repo`.
        let repo = init_repo();
        let trunk = run_trunk_branch("r4");
        let b1 = task_branch_name("r4", "t1");
        let wt1 = task_worktree_dir(repo.path(), "r4", "t1");

        ensure_run_trunk(repo.path(), "main", &trunk).expect("ensure trunk");
        create_task_worktree(repo.path(), &trunk, &b1, &wt1).expect("wt1");

        fs::write(
            wt1.join("src/allowed/new_mod.rs"),
            "pub fn ok() -> bool { true }\n",
        )
        .expect("write new_mod");
        git(&wt1, &["add", "src/allowed/new_mod.rs"]);
        git(&wt1, &["commit", "-m", "add new_mod"]);

        assert_eq!(
            merge_task_branch(repo.path(), &trunk, &b1, MergeStrategy::RebaseFf)
                .expect("rebase-ff into trunk"),
            IcmMergeOutcome::Merged
        );

        assert!(!repo.path().join("src/allowed/new_mod.rs").exists());

        assert_eq!(
            integrate_trunk_to_base(repo.path(), "main", &trunk, MergeStrategy::Merge)
                .expect("integrate trunk to checked-out main"),
            IcmMergeOutcome::Merged
        );
        assert!(repo.path().join("src/allowed/new_mod.rs").exists());

        remove_task_worktree(repo.path(), &wt1).expect("cleanup wt1");

        // Case 2: `main` is NOT checked out (repo is on a different branch).
        let repo2 = init_repo();
        git(repo2.path(), &["checkout", "-b", "unrelated"]);
        let trunk2 = run_trunk_branch("r5");
        let b2 = task_branch_name("r5", "t1");
        let wt2 = task_worktree_dir(repo2.path(), "r5", "t1");

        ensure_run_trunk(repo2.path(), "main", &trunk2).expect("ensure trunk2");
        create_task_worktree(repo2.path(), &trunk2, &b2, &wt2).expect("wt2");
        fs::write(wt2.join("README.md"), "integrated via temp wt\n").expect("write readme");
        git(&wt2, &["add", "README.md"]);
        git(&wt2, &["commit", "-m", "readme change"]);

        assert_eq!(
            merge_task_branch(repo2.path(), &trunk2, &b2, MergeStrategy::Squash).expect("merge t2"),
            IcmMergeOutcome::Merged
        );
        assert_eq!(
            integrate_trunk_to_base(repo2.path(), "main", &trunk2, MergeStrategy::Squash)
                .expect("integrate trunk to non-checked-out main"),
            IcmMergeOutcome::Merged
        );

        // `unrelated` checkout was not switched or modified.
        assert_eq!(
            git(repo2.path(), &["rev-parse", "--abbrev-ref", "HEAD"]).trim(),
            "unrelated"
        );
        assert_eq!(
            fs::read_to_string(repo2.path().join("README.md")).expect("read"),
            "hello\n"
        );
        assert_eq!(
            git(repo2.path(), &["show", "main:README.md"]).trim(),
            "integrated via temp wt"
        );

        remove_task_worktree(repo2.path(), &wt2).expect("cleanup wt2");
    }

    #[test]
    fn integrate_trunk_to_base_refuses_dirty_checked_out_base() {
        let repo = init_repo();
        let trunk = run_trunk_branch("r6");
        let b1 = task_branch_name("r6", "t1");
        let wt1 = task_worktree_dir(repo.path(), "r6", "t1");

        ensure_run_trunk(repo.path(), "main", &trunk).expect("ensure trunk");
        create_task_worktree(repo.path(), &trunk, &b1, &wt1).expect("wt1");
        fs::write(wt1.join("README.md"), "new\n").expect("write");
        git(&wt1, &["add", "README.md"]);
        git(&wt1, &["commit", "-m", "update"]);
        assert_eq!(
            merge_task_branch(repo.path(), &trunk, &b1, MergeStrategy::Merge).expect("merge"),
            IcmMergeOutcome::Merged
        );

        fs::write(repo.path().join("README.md"), "dirty\n").expect("dirty main");
        let err = integrate_trunk_to_base(repo.path(), "main", &trunk, MergeStrategy::Merge)
            .expect_err("should refuse dirty base");
        assert!(err.contains("uncommitted changes"));

        remove_task_worktree(repo.path(), &wt1).expect("cleanup wt1");
    }

    #[test]
    fn a_moved_worktree_gives_its_branch_back_and_keeps_its_files() {
        let tmp = TempDir::new().expect("tempdir");
        let repo = tmp.path().join("repo");
        fs::create_dir_all(&repo).expect("mkdir");
        git(&repo, &["init", "-b", "main"]);
        git(&repo, &["config", "user.name", "ICM Test"]);
        git(&repo, &["config", "user.email", "icm@example.com"]);
        git(&repo, &["commit", "--allow-empty", "-m", "initial"]);
        let trunk = run_trunk_branch("run-1");
        let branch = task_branch_name("run-1", "t-1");
        let wt = task_worktree_dir(&repo, "run-1", "t-1");
        ensure_run_trunk(&repo, "main", &trunk).expect("trunk");
        create_task_worktree(&repo, &trunk, &branch, &wt).expect("worktree");
        fs::write(wt.join("wip.rs"), "// unfinished\n").expect("write wip");

        let aside = tmp.path().join("aside");
        fs::rename(&wt, &aside).expect("move");
        release_moved_worktree(&aside).expect("release");

        create_task_worktree(&repo, &trunk, &branch, &wt).expect("rework in a fresh worktree");
        assert!(!wt.join("wip.rs").exists());
        assert!(aside.join("wip.rs").exists());
    }
}
