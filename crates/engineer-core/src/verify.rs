use std::io::{self, BufRead, BufReader, Read};
use std::process::{Command, Stdio};

use chrono::Local;
use serde::Serialize;

use crate::config::{TargetRepo, WorkspaceConfig};
use crate::error::{EngineerError, Result};
use crate::state::WorkItem;

/// Outcome of running Layer 1 verification against a target repository.
#[derive(Debug, Clone, Serialize)]
pub struct VerificationReport {
    pub target_repo: String,
    pub verify_cmd: Option<String>,
    pub layer1_passed: bool,
    pub exit_code: Option<i32>,
    pub diff_stat: String,
}

/// Runs Layer 1 (`verify_cmd`) in the active target repo, collects `git diff`, and writes `verification-report.md`.
pub fn run_layer1_verify(ws: &WorkspaceConfig, item: &WorkItem) -> Result<VerificationReport> {
    run_layer1_verify_with_output(ws, item, &|_| {})
}

/// Runs the same check and report workflow while forwarding process output.
pub fn run_layer1_verify_with_output(
    ws: &WorkspaceConfig,
    item: &WorkItem,
    output: &(impl Fn(&str) + Sync),
) -> Result<VerificationReport> {
    let target = resolve_active_target(ws, item)?;

    let (layer1_passed, exit_code, cmd_output) = match &target.verify_cmd {
        Some(cmd) => {
            output(&format!("$ {cmd}\n"));
            run_verify_command(cmd, target, output).map_err(|source| EngineerError::Io {
                path: target.path.clone(),
                source,
            })?
        }
        None => {
            let message = "No verify_cmd configured for this target.";
            output(message);
            (true, Some(0), message.to_string())
        }
    };

    let diff_stat = collect_git_diff_stat(&target.path, &target.base_branch);
    let report = VerificationReport {
        target_repo: target.name.clone(),
        verify_cmd: target.verify_cmd.clone(),
        layer1_passed,
        exit_code,
        diff_stat: diff_stat.clone(),
    };

    let timestamp = Local::now().format("%Y-%m-%d %H:%M");
    let status_label = if layer1_passed { "PASSED" } else { "FAILED" };
    let report_md = format!(
        "# Verification Report ({timestamp})\n\n- **Target Repo:** `{}`\n- **Layer 1 Command:** `{}`\n- **Layer 1 Result:** **{}** (exit `{:?}`)\n\n## Git Diff Stat\n```text\n{}\n```\n\n## Layer 1 Output\n```text\n{}\n```\n",
        target.name,
        target.verify_cmd.as_deref().unwrap_or("<none>"),
        status_label,
        exit_code,
        if diff_stat.is_empty() { "<no changes>" } else { &diff_stat },
        if cmd_output.is_empty() { "<no output>" } else { &cmd_output }
    );

    let report_path = item.dir.join("verification-report.md");
    std::fs::write(&report_path, report_md).map_err(|source| EngineerError::Io {
        path: report_path,
        source,
    })?;

    crate::plugins::events::committed(
        &item.dir,
        &item.readme.meta.id,
        "verify_finished",
        serde_json::json!({"result":if layer1_passed{"passed"}else{"failed"}}),
    );
    Ok(report)
}

fn run_verify_command(
    cmd: &str,
    target: &TargetRepo,
    output: &(impl Fn(&str) + Sync),
) -> io::Result<(bool, Option<i32>, String)> {
    let mut child = Command::new("sh")
        .arg("-c")
        .arg(cmd)
        .current_dir(&target.path)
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

fn resolve_active_target<'a>(ws: &'a WorkspaceConfig, item: &WorkItem) -> Result<&'a TargetRepo> {
    if let Some(ticket_name) = &item.readme.meta.active_ticket {
        let tickets = item.load_tickets()?;
        if let Some((_, doc)) = tickets.iter().find(|(n, _)| n == ticket_name) {
            return ws.target(&doc.meta.target_repo);
        }
    }
    ws.targets
        .first()
        .ok_or_else(|| EngineerError::TargetNotFound("default".to_string()))
}

fn collect_git_diff_stat(repo_path: &std::path::Path, base_branch: &str) -> String {
    let output = Command::new("git")
        .args(["diff", "--stat", base_branch])
        .current_dir(repo_path)
        .output();

    match output {
        Ok(out) if out.status.success() => String::from_utf8_lossy(&out.stdout).trim().to_string(),
        _ => {
            let fallback = Command::new("git")
                .args(["diff", "--stat"])
                .current_dir(repo_path)
                .output();
            match fallback {
                Ok(out) => String::from_utf8_lossy(&out.stdout).trim().to_string(),
                Err(_) => String::new(),
            }
        }
    }
}
