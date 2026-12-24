//! What ecplane saw when it verified a work item, and whether that is enough to deliver it.

use std::collections::BTreeMap;
use std::path::Path;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::config::{TargetRepo, WorkspaceConfig};
use crate::error::{EngineerError, Result};
use crate::state::WorkItem;
use crate::work_location::{find_work, RepositoryWork};

/// Written only by ecplane. Agents write about their own review in `verification-report.md`.
pub const VERIFICATION_STATE_FILE: &str = "verification_state.yaml";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VerificationOutcome {
    Passed,
    Failed,
    /// The repository has no verification command, so nothing was run.
    NoCommand,
}

/// The latest check of one repository.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VerificationRecord {
    pub outcome: VerificationOutcome,
    /// The Git tree that was checked. The result only counts for exactly these files.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    pub checked_at: DateTime<Utc>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct VerificationState {
    #[serde(default)]
    repositories: BTreeMap<String, VerificationRecord>,
}

/// The command that checks a repository, if there is one.
pub(crate) fn verification_command(target: &TargetRepo) -> Option<&str> {
    target
        .verify_cmd
        .as_deref()
        .map(str::trim)
        .filter(|command| !command.is_empty())
}

/// Refuses delivery unless the work as it is now passed the current command of every
/// repository. Returns the repositories that have no command, because nothing checked them.
pub fn ensure_verified(ws: &WorkspaceConfig, item: &WorkItem) -> Result<Vec<String>> {
    let records = load(&item.dir)?.repositories;
    let mut unchecked = Vec::new();
    for work in find_work(ws, item)? {
        work.ensure_tickets_are_merged()?;
        let name = &work.target.name;
        let Some(command) = verification_command(work.target) else {
            unchecked.push(name.clone());
            continue;
        };
        ensure_passed(&work, command, records.get(name))?;
    }
    Ok(unchecked)
}

fn ensure_passed(
    work: &RepositoryWork<'_>,
    command: &str,
    record: Option<&VerificationRecord>,
) -> Result<()> {
    let name = &work.target.name;
    let content = work.content()?;
    let latest = record.filter(|record| record.command.as_deref() == Some(command));
    if latest.is_some_and(|record| record.content != content) {
        return Err(EngineerError::NotVerified(format!(
            "The files in `{name}` changed since they were verified. Verify again. If the check itself writes files, add them to `.gitignore`."
        )));
    }
    let problem = match latest.map(|record| record.outcome) {
        Some(VerificationOutcome::Passed) => return Ok(()),
        Some(VerificationOutcome::Failed) => {
            format!("Verification failed for `{name}`. Fix it and verify again.")
        }
        Some(VerificationOutcome::NoCommand) | None => {
            format!("The latest work in `{name}` has not been verified. Run verification first.")
        }
    };
    Err(EngineerError::NotVerified(problem))
}

pub(crate) fn save_record(
    item_dir: &Path,
    repository: &str,
    record: VerificationRecord,
) -> Result<()> {
    let mut repositories = load(item_dir)?.repositories;
    repositories.insert(repository.to_owned(), record);
    let yaml = serde_yaml::to_string(&VerificationState { repositories })?;
    crate::config::write_atomic(&item_dir.join(VERIFICATION_STATE_FILE), yaml.as_bytes())
}

fn load(item_dir: &Path) -> Result<VerificationState> {
    let path = item_dir.join(VERIFICATION_STATE_FILE);
    if !path.exists() {
        return Ok(VerificationState::default());
    }
    let raw =
        std::fs::read_to_string(&path).map_err(|source| EngineerError::Io { path, source })?;
    Ok(serde_yaml::from_str(&raw)?)
}
