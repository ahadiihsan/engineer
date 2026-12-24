use std::io::{self, BufRead, BufReader, Read};
use std::path::Path;
use std::process::{Command, Stdio};

use chrono::{Local, Utc};
use serde::Serialize;

use crate::config::{TargetRepo, WorkspaceConfig};
use crate::error::{EngineerError, Result};
use crate::state::WorkItem;
use crate::verification::{
    save_record, verification_command, VerificationOutcome, VerificationRecord,
};
use crate::work_location::{
    find_work, git, CommitCheckout, RepositoryWork, WorkLocation, GIT_LOCATION_VARIABLES,
};

/// Outcome of Layer 1 verification of a work item, across all its repositories.
#[derive(Debug, Clone, Serialize)]
pub struct VerificationReport {
    pub outcome: VerificationOutcome,
    pub repositories: Vec<RepositoryCheck>,
}

/// Outcome of Layer 1 verification in one repository.
#[derive(Debug, Clone, Serialize)]
pub struct RepositoryCheck {
    pub target_repo: String,
    pub outcome: VerificationOutcome,
    pub verify_cmd: Option<String>,
    pub exit_code: Option<i32>,
    /// The branch and commit that were checked, or none for the user's checkout.
    pub branch: Option<String>,
    pub commit: Option<String>,
    pub diff_stat: String,
    #[serde(skip)]
    output: String,
}

impl VerificationReport {
    fn new(repositories: Vec<RepositoryCheck>) -> Self {
        let any = |outcome| repositories.iter().any(|check| check.outcome == outcome);
        let outcome = if any(VerificationOutcome::Failed) {
            VerificationOutcome::Failed
        } else if any(VerificationOutcome::Passed) {
            VerificationOutcome::Passed
        } else {
            VerificationOutcome::NoCommand
        };
        Self {
            outcome,
            repositories,
        }
    }

    /// The first check that failed.
    pub fn failure(&self) -> Option<&RepositoryCheck> {
        self.repositories
            .iter()
            .find(|check| check.outcome == VerificationOutcome::Failed)
    }

    /// Repositories without a verification command.
    pub fn unchecked(&self) -> Vec<&str> {
        self.repositories
            .iter()
            .filter(|check| check.outcome == VerificationOutcome::NoCommand)
            .map(|check| check.target_repo.as_str())
            .collect()
    }
}

/// Runs the `verify_cmd` of every repository the item has work in, records the results and
/// writes `verification-report.md`.
pub fn run_layer1_verify(ws: &WorkspaceConfig, item: &WorkItem) -> Result<VerificationReport> {
    run_layer1_verify_with_output(ws, item, &|_| {})
}

/// Runs the same check and report workflow while forwarding process output.
pub fn run_layer1_verify_with_output(
    ws: &WorkspaceConfig,
    item: &WorkItem,
    output: &(impl Fn(&str) + Sync),
) -> Result<VerificationReport> {
    let work = find_work(ws, item)?;
    if work.is_empty() {
        return Err(EngineerError::NotVerified(
            "This workspace has no repository to verify.".to_string(),
        ));
    }
    let checks = work
        .iter()
        .map(|work| {
            // Read before the command runs, so an edit made meanwhile is not taken as checked.
            let content = work.content()?;
            let check = check_repository(work, output)?;
            save_record(&item.dir, &check.target_repo, record(&check, content))?;
            Ok(check)
        })
        .collect::<Result<Vec<_>>>()?;
    let report = VerificationReport::new(checks);

    let report_path = item.dir.join("verification-report.md");
    std::fs::write(&report_path, render(&report)).map_err(|source| EngineerError::Io {
        path: report_path,
        source,
    })?;
    Ok(report)
}

fn check_repository(
    work: &RepositoryWork<'_>,
    output: &(impl Fn(&str) + Sync),
) -> Result<RepositoryCheck> {
    let target = work.target;
    let (branch, commit) = match &work.location {
        WorkLocation::Branch { name, commit } => (Some(name.clone()), Some(commit.clone())),
        WorkLocation::Checkout => (None, None),
    };
    let check = RepositoryCheck {
        target_repo: target.name.clone(),
        outcome: VerificationOutcome::NoCommand,
        verify_cmd: verification_command(target).map(str::to_owned),
        exit_code: None,
        diff_stat: diff_stat(target, branch.as_deref()),
        branch,
        commit,
        output: String::new(),
    };
    let place = checked_place(&check);
    let Some(command) = &check.verify_cmd else {
        output(&format!(
            "{}: no verification command is set, so nothing was run.\n",
            target.name
        ));
        return Ok(check);
    };

    output(&format!("{}: checking {place}\n$ {command}\n", target.name));
    let checkout = check
        .commit
        .as_deref()
        .map(|commit| CommitCheckout::create(&target.path, commit))
        .transpose()?;
    let folder = checkout
        .as_ref()
        .map_or(target.path.as_path(), CommitCheckout::path);
    let (passed, exit_code, command_output) =
        run_verify_command(command, folder, output).map_err(|source| EngineerError::Io {
            path: folder.to_path_buf(),
            source,
        })?;
    Ok(RepositoryCheck {
        outcome: if passed {
            VerificationOutcome::Passed
        } else {
            VerificationOutcome::Failed
        },
        exit_code,
        output: command_output,
        ..check
    })
}

fn checked_place(check: &RepositoryCheck) -> String {
    match (&check.branch, &check.commit) {
        (Some(branch), Some(commit)) => {
            let short = commit.get(..12).unwrap_or(commit);
            format!("branch `{branch}` at `{short}`, in a clean checkout")
        }
        _ => "your checkout as it is, including uncommitted changes".to_string(),
    }
}

fn record(check: &RepositoryCheck, content: Option<String>) -> VerificationRecord {
    VerificationRecord {
        outcome: check.outcome,
        content,
        command: check.verify_cmd.clone(),
        exit_code: check.exit_code,
        checked_at: Utc::now(),
    }
}

fn outcome_label(outcome: VerificationOutcome) -> &'static str {
    match outcome {
        VerificationOutcome::Passed => "PASSED",
        VerificationOutcome::Failed => "FAILED",
        VerificationOutcome::NoCommand => "NOT RUN",
    }
}

fn render(report: &VerificationReport) -> String {
    let timestamp = Local::now().format("%Y-%m-%d %H:%M");
    let result = outcome_label(report.outcome);
    let sections: String = report.repositories.iter().map(render_check).collect();
    format!("# Verification Report ({timestamp})\n\n- **Layer 1 Result:** **{result}**\n{sections}")
}

fn render_check(check: &RepositoryCheck) -> String {
    let name = &check.target_repo;
    let place = checked_place(check);
    let result = outcome_label(check.outcome);
    let diff = or_placeholder(&check.diff_stat, "<no changes>");
    let Some(command) = &check.verify_cmd else {
        return format!(
            "\n## `{name}`\n\n- **Result:** **{result}** (no verification command is set)\n\n### Git Diff Stat\n```text\n{diff}\n```\n"
        );
    };
    let exit = check
        .exit_code
        .map_or("stopped by a signal".to_string(), |code| {
            format!("exit `{code}`")
        });
    let output = or_placeholder(&check.output, "<no output>");
    format!(
        "\n## `{name}`\n\n- **Checked:** {place}\n- **Command:** `{command}`\n- **Result:** **{result}** ({exit})\n\n### Git Diff Stat\n```text\n{diff}\n```\n\n### Output\n```text\n{output}\n```\n"
    )
}

fn or_placeholder<'a>(text: &'a str, placeholder: &'a str) -> &'a str {
    if text.is_empty() {
        placeholder
    } else {
        text
    }
}

fn run_verify_command(
    cmd: &str,
    folder: &Path,
    output: &(impl Fn(&str) + Sync),
) -> io::Result<(bool, Option<i32>, String)> {
    let mut shell = Command::new("sh");
    for name in GIT_LOCATION_VARIABLES {
        shell.env_remove(name);
    }
    let mut child = shell
        .arg("-c")
        .arg(cmd)
        .current_dir(folder)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let stdout = child.stdout.take().expect("verification stdout is piped");
    let stderr = child.stderr.take().expect("verification stderr is piped");
    let (stdout, stderr) = std::thread::scope(|scope| {
        let stdout = scope.spawn(|| capture_output(stdout, output));
        let stderr = capture_output(stderr, output);
        (
            stdout.join().expect("verification output reader panicked"),
            stderr,
        )
    });
    let status = child.wait()?;
    let combined = format!("{}\n{}", stdout?, stderr?).trim().to_string();
    Ok((status.success(), status.code(), combined))
}

fn capture_output(reader: impl Read, output: &impl Fn(&str)) -> io::Result<String> {
    let mut reader = BufReader::new(reader);
    let mut line = Vec::new();
    let mut captured = String::new();
    while reader.read_until(b'\n', &mut line)? != 0 {
        let text = String::from_utf8_lossy(&line);
        output(&text);
        captured.push_str(&text);
        line.clear();
    }
    Ok(captured)
}

/// What changed since the base branch, for the report only.
fn diff_stat(target: &TargetRepo, branch: Option<&str>) -> String {
    let base = &target.base_branch;
    let stat = |args: &[&str]| {
        let out = git(&target.path, args).ok()?;
        let text = || String::from_utf8_lossy(&out.stdout).trim().to_string();
        out.status.success().then(text)
    };
    match branch {
        Some(branch) => stat(&["diff", "--stat", &format!("{base}...{branch}")]),
        None => stat(&["diff", "--stat", base]).or_else(|| stat(&["diff", "--stat"])),
    }
    .unwrap_or_default()
}

#[cfg(test)]
#[path = "verify_tests.rs"]
mod tests;
