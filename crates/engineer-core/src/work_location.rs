//! Where the work of an item is in each repository, and exactly what it contains.

use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use tempfile::TempDir;

use crate::config::{TargetRepo, WorkspaceConfig};
use crate::error::{EngineerError, Result};
use crate::execution::{load_execution_state, work_branch, ExecState, WorkItemExecutionState};
use crate::state::{TicketEntry, WorkItem};

/// Set when ecplane is started from a Git hook. They would point Git at another repository.
pub(crate) const GIT_LOCATION_VARIABLES: [&str; 5] = [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_PREFIX",
    "GIT_COMMON_DIR",
];

/// The changes of an item in one repository.
#[derive(Debug)]
pub(crate) struct RepositoryWork<'a> {
    pub(crate) target: &'a TargetRepo,
    pub(crate) location: WorkLocation,
    /// Where ecplane keeps its records. They change with every check.
    artifacts_dir: &'a Path,
    /// Branches of single tickets, with the ticket they belong to.
    ticket_branches: Vec<(String, String)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum WorkLocation {
    /// Merged tickets are on the item's own branch.
    Branch { name: String, commit: String },
    /// Nothing is on the item's branch, so the changes were made in the user's checkout.
    Checkout,
}

/// Finds the work of an item in every repository its tickets or branches belong to. An item
/// without either is about the first repository of the workspace.
pub(crate) fn find_work<'a>(
    ws: &'a WorkspaceConfig,
    item: &WorkItem,
) -> Result<Vec<RepositoryWork<'a>>> {
    let execution = load_execution_state(&item.dir)?;
    let tickets = item.load_tickets()?;
    repositories_of(ws, &tickets, &execution)?
        .into_iter()
        .map(|target| {
            let own_tickets: Vec<_> = tickets
                .iter()
                .filter(|(_, ticket)| is_about(ws, &ticket.meta.target_repo, target))
                .map(|(_, ticket)| ticket.meta.id.as_str())
                .collect();
            let branch = item_branch(ws, item, target, &execution);
            let location = locate(target, &branch, &own_tickets, &execution)?;
            let ticket_branches = own_tickets
                .iter()
                .filter_map(|id| {
                    let branch = execution.tickets.get(*id)?.work_branch.clone()?;
                    Some(((*id).to_owned(), branch))
                })
                .collect();
            Ok(RepositoryWork {
                target,
                location,
                artifacts_dir: &ws.artifacts_dir,
                ticket_branches,
            })
        })
        .collect()
}

/// A ticket or branch that names no repository belongs to the first one.
fn is_about(ws: &WorkspaceConfig, name: &str, target: &TargetRepo) -> bool {
    let is_first = ws.targets.first().is_some_and(|first| first == target);
    name == target.name || (is_first && name.trim().is_empty())
}

fn repositories_of<'a>(
    ws: &'a WorkspaceConfig,
    tickets: &[TicketEntry],
    execution: &WorkItemExecutionState,
) -> Result<Vec<&'a TargetRepo>> {
    if ws.targets.is_empty() {
        return Ok(Vec::new());
    }
    for (file, ticket) in tickets {
        let name = &ticket.meta.target_repo;
        if !ws.targets.iter().any(|target| is_about(ws, name, target)) {
            return Err(EngineerError::NotVerified(format!(
                "Ticket `{file}` is for the repository `{name}`, which is not in this workspace. Correct the ticket or add the repository."
            )));
        }
    }
    let has_work = |target: &&TargetRepo| {
        let names = tickets
            .iter()
            .map(|(_, ticket)| &ticket.meta.target_repo)
            .chain(execution.work_trunks.keys());
        names.into_iter().any(|name| is_about(ws, name, target))
    };
    let found: Vec<_> = ws.targets.iter().filter(has_work).collect();
    Ok(if found.is_empty() {
        ws.targets.iter().take(1).collect()
    } else {
        found
    })
}

/// Older items did not record their branch, but it always had the same name.
fn item_branch(
    ws: &WorkspaceConfig,
    item: &WorkItem,
    target: &TargetRepo,
    execution: &WorkItemExecutionState,
) -> String {
    execution
        .work_trunks
        .iter()
        .find(|(name, branch)| is_about(ws, name, target) && !branch.trim().is_empty())
        .map_or_else(
            || work_branch(&item.readme.meta.id),
            |(_, branch)| branch.trim().to_owned(),
        )
}

fn locate(
    target: &TargetRepo,
    branch: &str,
    tickets: &[&str],
    execution: &WorkItemExecutionState,
) -> Result<WorkLocation> {
    if !is_git_repository(&target.path)? {
        return Ok(WorkLocation::Checkout);
    }
    let Some(commit) = branch_commit(&target.path, branch)? else {
        return Ok(WorkLocation::Checkout);
    };
    ensure_committed(&target.path, branch)?;
    let has_merged_ticket = tickets.iter().any(|id| {
        let ticket = execution.tickets.get(*id);
        ticket.is_some_and(|ticket| ticket.exec_state == ExecState::Merged)
    });
    // Opening a chat creates the branch, even if the work is then done somewhere else.
    if !has_merged_ticket && is_ancestor(&target.path, &commit, &target.base_branch)? {
        return Ok(WorkLocation::Checkout);
    }
    Ok(WorkLocation::Branch {
        name: branch.to_owned(),
        commit,
    })
}

/// Uncommitted changes would be missing from a check of the branch.
fn ensure_committed(repo: &Path, branch: &str) -> Result<()> {
    let listed = git_text(repo, &["worktree", "list", "--porcelain"])?;
    let line = format!("branch refs/heads/{branch}");
    let folder = listed
        .split("\n\n")
        .filter(|entry| entry.lines().any(|entry_line| entry_line == line))
        .find_map(|entry| entry.lines().next()?.strip_prefix("worktree "))
        .map(Path::new)
        .filter(|folder| folder.is_dir());
    let Some(folder) = folder else {
        return Ok(());
    };
    if git_text(folder, &["status", "--porcelain"])?.is_empty() {
        return Ok(());
    }
    Err(EngineerError::NotVerified(format!(
        "The branch `{branch}` has uncommitted changes in `{}`. Commit or discard them, then verify.",
        folder.display()
    )))
}

impl RepositoryWork<'_> {
    /// A check cannot cover work that is still on a ticket's own branch.
    pub(crate) fn ensure_tickets_are_merged(&self) -> Result<()> {
        let repo = &self.target.path;
        let work = match &self.location {
            WorkLocation::Branch { commit, .. } => commit.as_str(),
            WorkLocation::Checkout => "HEAD",
        };
        for (id, branch) in &self.ticket_branches {
            let Some(commit) = branch_commit(repo, branch)? else {
                continue;
            };
            ensure_committed(repo, branch)?;
            if !is_ancestor(repo, &commit, work)? {
                return Err(EngineerError::NotVerified(format!(
                    "The work of ticket `{id}` on the branch `{branch}` is not merged. Merge it, or delete the branch if it is not needed."
                )));
            }
        }
        Ok(())
    }

    /// Identifies the files of the work, whichever commit or folder they are in. None if the
    /// repository does not use Git, so changes cannot be noticed.
    pub(crate) fn content(&self) -> Result<Option<String>> {
        let repo = &self.target.path;
        match &self.location {
            WorkLocation::Branch { commit, .. } => {
                git_text(repo, &["rev-parse", &format!("{commit}^{{tree}}")]).map(Some)
            }
            WorkLocation::Checkout if is_git_repository(repo)? => {
                checkout_content(repo, self.artifacts_dir).map(Some)
            }
            WorkLocation::Checkout => Ok(None),
        }
    }
}

/// The tree the checkout would have if everything in it was committed. It is worked out in a
/// temporary folder, so the user's index and repository stay as they are.
fn checkout_content(repo: &Path, artifacts_dir: &Path) -> Result<String> {
    let folder = temporary_folder()?;
    let index = folder.path().join("index");
    let objects = folder.path().join("objects");
    std::fs::create_dir(&objects).map_err(|source| io_error(&objects, source))?;
    let git_path = |name: &str| -> Result<PathBuf> {
        Ok(repo.join(git_text(repo, &["rev-parse", "--git-path", name])?))
    };
    // The copy keeps what Git knows about unchanged files, which makes this quick.
    let user_index = git_path("index")?;
    if user_index.is_file() {
        copy_with_time(&user_index, &index).map_err(|source| io_error(&user_index, source))?;
    }
    let user_objects = git_path("objects")?;
    let user_objects = std::fs::canonicalize(&user_objects).unwrap_or(user_objects);
    let run = |args: &[&str]| {
        let mut command = git_command(repo, args);
        command
            .env("GIT_INDEX_FILE", &index)
            .env("GIT_OBJECT_DIRECTORY", &objects)
            .env("GIT_ALTERNATE_OBJECT_DIRECTORIES", &user_objects);
        text_of(args, &run_command(repo, command)?)
    };
    let mut add = vec!["-c", "core.splitIndex=false", "add", "--all", "--", ":/"];
    let records = records_inside(repo, artifacts_dir)?;
    add.extend(records.as_deref());
    run(&add)?;
    run(&["write-tree"])
}

/// Leaves ecplane's own records out, if they are kept inside the repository.
fn records_inside(repo: &Path, artifacts_dir: &Path) -> Result<Option<String>> {
    let root = PathBuf::from(git_text(repo, &["rev-parse", "--show-toplevel"])?);
    let real = |path: &Path| std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    Ok(real(artifacts_dir)
        .strip_prefix(real(&root))
        .ok()
        .filter(|records| !records.as_os_str().is_empty())
        .map(|records| format!(":(top,exclude,literal){}", records.to_string_lossy())))
}

/// Git compares the time of the index with the files to notice edits made right after it was
/// written, so the copy needs the same time.
fn copy_with_time(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::copy(from, to)?;
    let modified = std::fs::metadata(from)?.modified()?;
    std::fs::File::options()
        .write(true)
        .open(to)?
        .set_modified(modified)
}

/// A clean copy of one commit in a temporary folder, removed when dropped. Checks run here,
/// so files in the user's checkout can neither help nor break them.
#[derive(Debug)]
pub struct CommitCheckout {
    repo: PathBuf,
    root: PathBuf,
    path: PathBuf,
    _folder: TempDir,
}

impl CommitCheckout {
    /// `folder` is the repository, or the part of it that the workspace is about.
    pub fn create(folder: &Path, commit: &str) -> Result<Self> {
        let part = git_text(folder, &["rev-parse", "--show-prefix"])?;
        let temporary = temporary_folder()?;
        let name = folder.file_name().unwrap_or("repository".as_ref());
        let root = temporary.path().join(name);
        let root_arg = root.to_string_lossy().into_owned();
        let args = ["worktree", "add", "--detach", &root_arg, commit];
        let added = git(folder, &args)?;
        // Built before the check below, so a half-made worktree is removed as well.
        let checkout = Self {
            repo: folder.to_path_buf(),
            path: root.join(part),
            root,
            _folder: temporary,
        };
        text_of(&args, &added)?;
        Ok(checkout)
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for CommitCheckout {
    fn drop(&mut self) {
        let root = self.root.to_string_lossy();
        let _ = git(&self.repo, &["worktree", "remove", "--force", &root]);
    }
}

/// The commit `branch` is on, or none if there is no such branch.
pub fn branch_commit(repo: &Path, branch: &str) -> Result<Option<String>> {
    let reference = format!("refs/heads/{branch}");
    let args = ["rev-parse", "--verify", "--quiet", &reference];
    let found = git(repo, &args)?;
    if found.status.code() == Some(1) {
        return Ok(None);
    }
    text_of(&args, &found).map(Some)
}

fn is_git_repository(folder: &Path) -> Result<bool> {
    let args = ["rev-parse", "--git-dir"];
    let found = git(folder, &args)?;
    if String::from_utf8_lossy(&found.stderr).contains("not a git repository") {
        return Ok(false);
    }
    // Git can also refuse a repository, for example because of its owner.
    text_of(&args, &found).map(|_| true)
}

/// False if `later` does not exist, so nothing is assumed to be part of it.
fn is_ancestor(repo: &Path, commit: &str, later: &str) -> Result<bool> {
    let args = ["merge-base", "--is-ancestor", commit, later];
    Ok(git(repo, &args)?.status.success())
}

pub(crate) fn git(folder: &Path, args: &[&str]) -> Result<Output> {
    run_command(folder, git_command(folder, args))
}

fn git_command(folder: &Path, args: &[&str]) -> Command {
    let mut command = Command::new("git");
    command.args(args).current_dir(folder).env("LC_ALL", "C");
    for name in GIT_LOCATION_VARIABLES {
        command.env_remove(name);
    }
    command
}

fn run_command(folder: &Path, mut command: Command) -> Result<Output> {
    command.output().map_err(|source| io_error(folder, source))
}

fn git_text(folder: &Path, args: &[&str]) -> Result<String> {
    text_of(args, &git(folder, args)?)
}

fn text_of(args: &[&str], output: &Output) -> Result<String> {
    if output.status.success() {
        return Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned());
    }
    Err(EngineerError::CommandFailed {
        cmd: format!("git {}", args.join(" ")),
        reason: String::from_utf8_lossy(&output.stderr).trim().to_owned(),
    })
}

fn temporary_folder() -> Result<TempDir> {
    tempfile::Builder::new()
        .prefix("ecplane-verify-")
        .tempdir()
        .map_err(|source| io_error(&std::env::temp_dir(), source))
}

fn io_error(path: &Path, source: std::io::Error) -> EngineerError {
    EngineerError::Io {
        path: path.to_path_buf(),
        source,
    }
}
