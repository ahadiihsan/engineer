//! What the last check of a run trunk says about the code that is on it now.

use std::collections::BTreeMap;
use std::path::Path;

use engineer_core::config::WorkspaceConfig;
use engineer_icm::model::{RunExecutionState, TrunkState, VerificationOutcome};
use serde::Serialize;

use crate::http::ApiError;
use crate::icm::git::branch_commit;
use crate::icm::runner::resolve_ws_target;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum TrunkCheck {
    NotChecked,
    /// The repository had no verification command to run.
    NoCommand,
    Passed,
    Failed,
    /// The trunk moved after it was checked, or its branch cannot be read.
    Outdated,
}

impl TrunkCheck {
    pub(crate) fn of(trunk: &TrunkState, repo_path: &Path) -> Self {
        let Some(check) = &trunk.verification else {
            return Self::NotChecked;
        };
        let is_current =
            branch_commit(repo_path, &trunk.trunk_branch).is_ok_and(|head| head == check.commit);
        if !is_current {
            return Self::Outdated;
        }
        match check.outcome {
            VerificationOutcome::Passed => Self::Passed,
            VerificationOutcome::Failed => Self::Failed,
            VerificationOutcome::NoCommand => Self::NoCommand,
        }
    }

    /// Refuses a trunk whose current code did not pass its check, for workspaces that ask for it.
    pub(crate) fn ensure_passed(self, trunk_branch: &str) -> Result<(), ApiError> {
        let problem = match self {
            Self::Passed => return Ok(()),
            Self::NotChecked => {
                "is not checked yet; ask an agent of this run to run the verification"
            }
            Self::Failed => {
                "failed its check; fix the code and have an agent run the verification again"
            }
            Self::Outdated => "changed after its check; have an agent run the verification again",
            Self::NoCommand => {
                "has no verification command to check it with; set `verify_cmd` for the repository"
            }
        };
        Err(ApiError::conflict(format!(
            "'{trunk_branch}' {problem}, or turn off 'Require a passing check before integrating' \
             in the workspace settings"
        )))
    }
}

/// The check of every trunk of a run, by repository.
pub(crate) fn trunk_checks(
    ws: &WorkspaceConfig,
    execution: &RunExecutionState,
) -> BTreeMap<String, TrunkCheck> {
    let check = |(repo, trunk): (&String, &TrunkState)| {
        // A repository that left the workspace has nothing to compare the check with.
        let state = match resolve_ws_target(ws, repo) {
            Ok((repo_path, _)) => TrunkCheck::of(trunk, &repo_path),
            Err(_) if trunk.verification.is_some() => TrunkCheck::Outdated,
            Err(_) => TrunkCheck::NotChecked,
        };
        (repo.clone(), state)
    };
    execution.trunks.iter().map(check).collect()
}
