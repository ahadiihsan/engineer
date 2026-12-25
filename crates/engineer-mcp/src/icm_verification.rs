//! `icm_run_verification`: an agent asks ecplane to check the merged work of a run.

use std::path::Path;
use std::process::Command;

use chrono::Utc;
use engineer_core::check_command::{run_check, CheckRun};
use engineer_core::config::{TargetRepo, WorkspaceConfig};
use engineer_core::work_location::{branch_commit, CommitCheckout};
use engineer_icm::context::sha256_digest;
use engineer_icm::error::IcmError;
use engineer_icm::model::{
    ContextSnapshot, NodeExecStatus, TrunkState, TrunkVerification, VerificationOutcome,
};
use engineer_icm::IcmStore;
use serde_json::{json, Value};

use crate::ending;
use crate::icm::{opt_non_empty_str, req_str, req_u32, store_for, RUN_LOCK_TIMEOUT_MS};

const NO_COMMAND: &str = "This repository has no `verify_cmd` in the workspace settings, so nothing was run. Check the work another way and say so in the report.";
const CODE_CHANGED: &str = "The run trunk changed while the check ran, so this result does not count for the code that is on it now. Run the verification again.";

/// The attempt that asks for the check.
struct Asker<'a> {
    store: &'a IcmStore,
    work_item_id: &'a str,
    run_id: &'a str,
    node_id: &'a str,
    attempt: u32,
}

/// What is checked: a repository, and the run's trunk in it if it has one.
struct Subject<'a> {
    target: &'a TargetRepo,
    trunk: Option<(TrunkState, String)>,
}

pub(crate) fn handle_run_verification(
    args: &Value,
    ws_override: Option<&str>,
    global_config_path: &Path,
    cwd: &Path,
) -> Result<Value, String> {
    let ws = crate::resolve_ws(ws_override, global_config_path, cwd)?;
    let store = store_for(global_config_path, &ws);
    let asker = Asker {
        store: &store,
        work_item_id: req_str(args, "work_item_id")?,
        run_id: req_str(args, "run_id")?,
        node_id: req_str(args, "node_id")?,
        attempt: req_u32(args, "expected_attempt")?,
    };
    let report_path = opt_non_empty_str(args, "report_path")
        .unwrap_or_else(|| "verification-report.md".to_owned());

    let epoch = asker.may_ask()?.1;
    let target = target_to_check(
        &ws,
        opt_non_empty_str(args, "repo").as_deref(),
        asker.snapshot().as_ref(),
    )?;
    let subject = Subject {
        trunk: asker.trunk(target)?,
        target,
    };
    let Some(command) = target.check_command() else {
        asker.record(&subject, VerificationOutcome::NoCommand, None, None)?;
        return Ok(asker.answer(&json!({
            "repo": target.name,
            "command": Value::Null,
            "passed": Value::Null,
            "message": NO_COMMAND,
        })));
    };

    // The run is not locked meanwhile, because a check can take long.
    let result = subject.check(command)?;
    let (diff_label, diff_stat) = subject.diff_stat();
    let outcome = if result.passed {
        VerificationOutcome::Passed
    } else {
        VerificationOutcome::Failed
    };
    let is_current = asker.record(&subject, outcome, Some(command), Some(&result))?;
    let mut report = render_report(
        &asker,
        epoch,
        &subject,
        command,
        &result,
        (&diff_label, &diff_stat),
    );
    if !is_current {
        report = format!("{report}\n> {CODE_CHANGED}\n");
    }
    let report_path = asker
        .write_report(&report_path, report.as_bytes())?
        .then_some(report_path);

    Ok(asker.answer(&json!({
        "repo": target.name,
        "command": command,
        "passed": result.passed,
        "exit_code": result.exit_code,
        "report_path": report_path,
        "sha256": sha256_digest(report.as_bytes()),
        "diff_stat": diff_stat,
        "output_excerpt": result.output,
        "message": (!is_current).then_some(CODE_CHANGED),
    })))
}

impl Asker<'_> {
    /// The status of the attempt and the run's epoch. The result belongs to the trunk, so a
    /// finished step can still ask for it, but not one that was replaced or given up.
    fn may_ask(&self) -> Result<(NodeExecStatus, u32), String> {
        let run = self
            .store
            .load_run(self.work_item_id, self.run_id)
            .map_err(|e| e.to_string())?;
        let status = run
            .latest_attempt(self.node_id, self.attempt)
            .map_err(|e| e.to_string())?
            .status;
        if status.is_terminal() && status != NodeExecStatus::Completed {
            return Err(IcmError::InvalidTransition(format!(
                "cannot run verification on terminal node '{}' ({status:?})",
                self.node_id
            ))
            .to_string());
        }
        Ok((status, run.epoch))
    }

    fn snapshot(&self) -> Option<ContextSnapshot> {
        self.store
            .load_context_snapshot(self.work_item_id, self.run_id, self.node_id, self.attempt)
            .ok()
    }

    /// The run's trunk in a repository and the commit it is on.
    fn trunk(&self, target: &TargetRepo) -> Result<Option<(TrunkState, String)>, String> {
        let execution = self
            .store
            .load_execution_state(self.work_item_id, self.run_id)
            .map_err(|e| e.to_string())?;
        let Some(trunk) = execution.trunks.get(&target.name) else {
            return Ok(None);
        };
        let commit = branch_commit(&target.path, &trunk.trunk_branch)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("Run trunk '{}' does not exist", trunk.trunk_branch))?;
        Ok(Some((trunk.clone(), commit)))
    }

    /// Saves the result, unless the trunk has other code by now. Returns whether it counts.
    fn record(
        &self,
        subject: &Subject<'_>,
        outcome: VerificationOutcome,
        command: Option<&str>,
        result: Option<&CheckRun>,
    ) -> Result<bool, String> {
        let Some((_, commit)) = &subject.trunk else {
            return Ok(true);
        };
        // Loads only what this needs, so that a damaged task cannot keep a result from being stored.
        let _lock = self
            .store
            .acquire_run_lock(self.work_item_id, self.run_id, RUN_LOCK_TIMEOUT_MS)
            .map_err(|e| e.to_string())?;
        let now_on = self.trunk(subject.target)?.map(|(_, commit)| commit);
        if now_on.as_ref() != Some(commit) {
            return Ok(false);
        }
        let check = TrunkVerification {
            outcome,
            commit: commit.clone(),
            command: command.map(ToOwned::to_owned),
            exit_code: result.and_then(|run| run.exit_code),
            output: result.map(|run| run.output.clone()),
            checked_at: Utc::now(),
        };
        self.store
            .load_execution_state(self.work_item_id, self.run_id)
            .map(|execution| execution.with_trunk_check(&subject.target.name, check))
            .and_then(|execution| {
                self.store
                    .save_execution_state(self.work_item_id, self.run_id, &execution)
            })
            .map_err(|e| e.to_string())?;
        Ok(true)
    }

    /// Submitted and finished steps keep the documents they were submitted with. Returns whether
    /// the report was written.
    fn write_report(&self, path: &str, report: &[u8]) -> Result<bool, String> {
        let _lock = self
            .store
            .acquire_run_lock(self.work_item_id, self.run_id, RUN_LOCK_TIMEOUT_MS)
            .map_err(|e| e.to_string())?;
        let (status, _) = self.may_ask()?;
        if matches!(
            status,
            NodeExecStatus::Completed | NodeExecStatus::AwaitingApproval
        ) {
            return Ok(false);
        }
        self.store
            .write_artifact(
                self.work_item_id,
                self.run_id,
                self.node_id,
                self.attempt,
                path,
                report,
            )
            .map_err(|e| e.to_string())?;
        Ok(true)
    }

    fn answer(&self, result: &Value) -> Value {
        let mut answer = json!({
            "work_item_id": self.work_item_id,
            "run_id": self.run_id,
            "node_id": self.node_id,
            "attempt": self.attempt,
        });
        for (key, value) in result.as_object().into_iter().flatten() {
            answer[key] = value.clone();
        }
        answer
    }
}

impl Subject<'_> {
    /// Merged work is checked on its own, without touching the user's checkout.
    fn check(&self, command: &str) -> Result<CheckRun, String> {
        let _running = ending::Check::begin();
        let checkout = self
            .trunk
            .as_ref()
            .map(|(_, commit)| CommitCheckout::create(&self.target.path, commit))
            .transpose()
            .map_err(|e| e.to_string())?;
        let folder = checkout
            .as_ref()
            .map_or(self.target.path.as_path(), CommitCheckout::path);
        run_check(command, folder, &ending::is_ending)
            .map_err(|e| format!("Failed to execute verify_cmd '{command}': {e}"))?
            .ok_or_else(|| "The verification was called off".to_owned())
    }

    /// What was compared, and what changed. For the report only, so a problem leaves it empty.
    fn diff_stat(&self) -> (String, String) {
        let range = match &self.trunk {
            Some((trunk, _)) => format!("{}...{}", trunk.base_branch, trunk.trunk_branch),
            None => "HEAD".to_owned(),
        };
        let stat = Command::new("git")
            .args(["diff", "--stat", &range])
            .current_dir(&self.target.path)
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned())
            .unwrap_or_default();
        (range, stat)
    }
}

/// The repository the agent named, else the only one its step may work in, else the only one.
fn target_to_check<'ws>(
    ws: &'ws WorkspaceConfig,
    requested: Option<&str>,
    snapshot: Option<&ContextSnapshot>,
) -> Result<&'ws TargetRepo, String> {
    let find = |name: &str| ws.targets.iter().find(|target| target.name == name);
    if let Some(name) = requested {
        return find(name).ok_or_else(|| {
            format!(
                "Target repository '{name}' not found in workspace '{}'",
                ws.id
            )
        });
    }
    let authorized: Vec<&str> = snapshot
        .iter()
        .flat_map(|snapshot| &snapshot.targets)
        .map(|target| target.repo.as_str())
        .filter(|repo| *repo != "*")
        .collect();
    if let [name] = authorized.as_slice() {
        return find(name).ok_or_else(|| {
            format!(
                "Authorized target repository '{name}' not found in workspace '{}'",
                ws.id
            )
        });
    }
    if let [only] = ws.targets.as_slice() {
        return Ok(only);
    }
    let available: Vec<&str> = ws.targets.iter().map(|t| t.name.as_str()).collect();
    Err(format!(
        "Specify `repo` when multiple workspace targets exist (available: {})",
        available.join(", ")
    ))
}

fn render_report(
    asker: &Asker<'_>,
    epoch: u32,
    subject: &Subject<'_>,
    command: &str,
    result: &CheckRun,
    (diff_label, diff_stat): (&str, &str),
) -> String {
    let branch = subject
        .trunk
        .as_ref()
        .map_or("(base checkout)", |(trunk, _)| trunk.trunk_branch.as_str());
    let verdict = if result.passed { "PASSED" } else { "FAILED" };
    let exit_code = result
        .exit_code
        .map_or_else(|| "none".to_owned(), |code| code.to_string());
    let or_placeholder = |text: &str, placeholder: &str| {
        if text.is_empty() {
            placeholder.to_owned()
        } else {
            text.to_owned()
        }
    };
    format!(
        "# Verification Report\n\n\
         - Node: `{}` (attempt {}, epoch {epoch})\n\
         - Repository: `{}`\n\
         - Branch: `{branch}`\n\
         - Command: `{command}`\n\
         - Result: **{verdict}** (exit code `{exit_code}`)\n\n\
         ## Diff Summary (`git diff --stat {diff_label}`)\n```\n{}\n```\n\n\
         ## Command Output\n```\n{}\n```\n",
        asker.node_id,
        asker.attempt,
        subject.target.name,
        or_placeholder(diff_stat, "(no diff)"),
        or_placeholder(&result.output, "(no output)"),
    )
}
