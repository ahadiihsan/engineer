//! What the last check of a run trunk says about the code that is on it now.

use std::collections::BTreeMap;

use engineer_core::config::WorkspaceConfig;
use engineer_icm::model::{RunExecutionState, TrunkState, VerificationOutcome};
use engineer_icm::IcmStore;
use serde::Serialize;

use crate::http::ApiError;
use crate::icm::git::branch_commit;
use crate::AppState;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum TrunkCheck {
    NotChecked,
    /// The repository has no verification command to run.
    NoCommand,
    Running,
    Passed,
    Failed,
    /// The trunk or the command changed since the check, or the branch cannot be read.
    Outdated,
}

impl TrunkCheck {
    /// The check of every trunk of a run, by repository.
    pub(crate) fn of_run(
        state: &AppState,
        ws: &WorkspaceConfig,
        store: &IcmStore,
        (work_item_id, run_id): (&str, &str),
        execution: &RunExecutionState,
    ) -> BTreeMap<String, Self> {
        let running = state.icm.checks.repos(store, work_item_id, run_id);
        let check = |(repo, trunk): (&String, &TrunkState)| {
            let is_running = running.contains(repo);
            (repo.clone(), Self::of(trunk, ws, is_running))
        };
        execution.trunks.iter().map(check).collect()
    }

    pub(crate) fn of(trunk: &TrunkState, ws: &WorkspaceConfig, is_running: bool) -> Self {
        if is_running {
            return Self::Running;
        }
        let Some(command) = command_of(ws, &trunk.repo) else {
            return Self::NoCommand;
        };
        let result = trunk
            .verification
            .as_ref()
            .filter(|check| check.outcome != VerificationOutcome::NoCommand);
        let Some(check) = result else {
            return Self::NotChecked;
        };
        let mut targets = ws.targets.iter();
        let is_current = targets
            .find(|target| target.name == trunk.repo)
            .and_then(|target| branch_commit(&target.path, &trunk.trunk_branch).ok())
            .is_some_and(|head| head == check.commit)
            && check
                .command
                .as_deref()
                .is_none_or(|checked| checked == command);
        match check.outcome {
            _ if !is_current => Self::Outdated,
            VerificationOutcome::Passed => Self::Passed,
            VerificationOutcome::Failed => Self::Failed,
            VerificationOutcome::NoCommand => Self::NoCommand,
        }
    }

    /// Refuses a trunk whose current code did not pass its check, for workspaces that ask for it.
    pub(crate) fn ensure_passed(self, trunk_branch: &str) -> Result<(), ApiError> {
        let problem = match self {
            Self::Passed => return Ok(()),
            Self::NotChecked => "is not checked yet; run the check",
            Self::Running => "is being checked; wait for the result",
            Self::Failed => "failed its check; fix the code and run the check again",
            Self::Outdated => {
                "has other code or another check command since its check; run the check again"
            }
            Self::NoCommand => {
                "has no check command; set one for the repository in the workspace settings"
            }
        };
        Err(ApiError::conflict(format!(
            "'{trunk_branch}' {problem}, or turn off 'Require a passing check before integrating' \
             in the workspace settings"
        )))
    }
}

/// The verification command of a repository, if it is in the workspace and has one.
pub(crate) fn command_of<'ws>(ws: &'ws WorkspaceConfig, repo: &str) -> Option<&'ws str> {
    ws.targets
        .iter()
        .find(|target| target.name == repo)?
        .check_command()
}
