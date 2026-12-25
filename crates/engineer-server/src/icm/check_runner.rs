//! Runs the verification command of a run trunk in the background: by itself once everything that
//! was planned for it is merged, or because a person asked for it.
//!
//! The run stays free while a check runs, so work can be merged meanwhile. A check therefore goes
//! on until its result is about the code that is on the trunk.

use std::collections::{BTreeSet, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use chrono::Utc;
use engineer_core::check_command::{run_check, CheckRun};
use engineer_core::config::WorkspaceConfig;
use engineer_core::work_location::{branch_commit, CommitCheckout};
use engineer_icm::model::{
    ManagedTask, ManagedTaskStatus, RunExecutionState, RunStatus, TrunkState, TrunkVerification,
    VerificationOutcome,
};
use engineer_icm::{IcmStore, OpenRun};

use crate::http::{lock_unpoisoned, ApiError};
use crate::icm::supervisor::RunKey;
use crate::icm::task_recovery::wait_for_run_lock;
use crate::icm::trunk_check::command_of;
use crate::icm::{icm_err_to_api, IcmService};
use crate::{load_ws, AppState};

/// How long ecplane waits at its end for checks to stop and remove their copy of the code.
const STOP_TIMEOUT: Duration = Duration::from_secs(10);
const STOP_POLL_INTERVAL: Duration = Duration::from_millis(50);

/// The folder of a run and one of its repositories.
type Place = (PathBuf, String);

/// The checks that are running now.
#[derive(Debug, Default)]
pub(crate) struct CheckRunner {
    running: Mutex<HashSet<Place>>,
    is_stopping: Arc<AtomicBool>,
}

impl CheckRunner {
    /// The repositories of a run that are being checked.
    pub(crate) fn repos(
        &self,
        store: &IcmStore,
        work_item_id: &str,
        run_id: &str,
    ) -> BTreeSet<String> {
        let Ok(dir) = store.run_dir(work_item_id, run_id) else {
            return BTreeSet::new();
        };
        let running = lock_unpoisoned(&self.running);
        let of_run = running.iter().filter(|(run_dir, _)| *run_dir == dir);
        of_run.map(|(_, repo)| repo.clone()).collect()
    }

    /// Ends every check, without a result, and starts no more.
    pub(crate) async fn stop(&self) {
        self.is_stopping.store(true, Ordering::Relaxed);
        let is_idle = || lock_unpoisoned(&self.running).is_empty();
        let all_ended = async {
            while !is_idle() {
                tokio::time::sleep(STOP_POLL_INTERVAL).await;
            }
        };
        if tokio::time::timeout(STOP_TIMEOUT, all_ended).await.is_err() {
            eprintln!("icm: stopped before every check had removed its copy of the code");
        }
    }
}

/// Keeps a check on the books for as long as it lives.
struct Running {
    icm: Arc<IcmService>,
    place: Place,
}

impl Drop for Running {
    fn drop(&mut self) {
        lock_unpoisoned(&self.icm.checks.running).remove(&self.place);
    }
}

/// What a check needs to know. Read again for every try, because all of it can change.
struct Job {
    store: IcmStore,
    folder: PathBuf,
    trunk_branch: String,
    commit: String,
    command: String,
}

impl Job {
    fn find(state: &AppState, key: &RunKey, repo: &str) -> Result<Self, ApiError> {
        let ws = load_ws(state, &key.workspace)?;
        let store = state.icm.store_for(&state.global_config_path, &ws);
        let execution = store
            .load_execution_state(&key.work_item_id, &key.run_id)
            .map_err(icm_err_to_api)?;
        let trunk = execution.trunks.get(repo).ok_or_else(|| {
            ApiError::not_found(format!("nothing of this run is merged in '{repo}' yet"))
        })?;
        let target = ws
            .targets
            .iter()
            .find(|target| target.name == repo)
            .ok_or_else(|| ApiError::not_found(format!("'{repo}' is not in this workspace")))?;
        let command = target.check_command().ok_or_else(|| {
            ApiError::conflict(format!(
                "'{repo}' has no check command; set one in the workspace settings"
            ))
        })?;
        let commit = branch_commit(&target.path, &trunk.trunk_branch)?.ok_or_else(|| {
            ApiError::conflict(format!(
                "the branch '{}' does not exist",
                trunk.trunk_branch
            ))
        })?;
        Ok(Self {
            store,
            folder: target.path.clone(),
            trunk_branch: trunk.trunk_branch.clone(),
            commit,
            command: command.to_owned(),
        })
    }

    /// Returns none when the check was ended. A check that cannot run counts as failed, so that
    /// a person sees why and it is not tried over and over.
    fn run(&self, is_called_off: &dyn Fn() -> bool) -> Option<CheckRun> {
        let checked = CommitCheckout::create(&self.folder, &self.commit)
            .map_err(|err| err.to_string())
            .and_then(|checkout| {
                run_check(&self.command, checkout.path(), is_called_off)
                    .map_err(|err| err.to_string())
            });
        checked.unwrap_or_else(|why| {
            Some(CheckRun {
                passed: false,
                exit_code: None,
                output: format!("The check could not run: {why}"),
            })
        })
    }

    fn is_current(&self) -> bool {
        branch_commit(&self.folder, &self.trunk_branch)
            .is_ok_and(|now| now.as_ref() == Some(&self.commit))
    }

    fn record(&self, result: CheckRun) -> TrunkVerification {
        TrunkVerification {
            outcome: if result.passed {
                VerificationOutcome::Passed
            } else {
                VerificationOutcome::Failed
            },
            commit: self.commit.clone(),
            command: Some(self.command.clone()),
            exit_code: result.exit_code,
            output: Some(result.output),
            checked_at: Utc::now(),
        }
    }
}

/// Starts checking a trunk, unless that is going on already. The caller must hold the run's lock
/// inside this process, so that no check ends in between and misses what was merged just now.
pub(super) fn start_check(state: &Arc<AppState>, key: &RunKey, repo: &str) -> Result<(), ApiError> {
    let job = Job::find(state, key, repo)?;
    let run_dir = job
        .store
        .run_dir(&key.work_item_id, &key.run_id)
        .map_err(icm_err_to_api)?;
    let checks = &state.icm.checks;
    let place = (run_dir, repo.to_owned());
    if checks.is_stopping.load(Ordering::Relaxed)
        || !lock_unpoisoned(&checks.running).insert(place.clone())
    {
        return Ok(());
    }
    let running = Running {
        icm: Arc::clone(&state.icm),
        place,
    };
    let (state, key, repo) = (Arc::clone(state), key.clone(), repo.to_owned());
    tokio::spawn(async move {
        if let Err(why) = check(&state, &key, &repo, job, running).await {
            eprintln!(
                "icm: could not check '{repo}' of run '{}': {why}",
                key.run_id
            );
        }
    });
    Ok(())
}

async fn check(
    state: &Arc<AppState>,
    key: &RunKey,
    repo: &str,
    mut job: Job,
    running: Running,
) -> Result<(), String> {
    loop {
        let (finished, result) = tokio::sync::oneshot::channel();
        let is_stopping = Arc::clone(&state.icm.checks.is_stopping);
        // A thread of its own, because ecplane would wait for a blocking task when it ends.
        std::thread::spawn(move || {
            let result = job.run(&|| is_stopping.load(Ordering::Relaxed));
            let _ = finished.send((job, result));
        });
        let (done, result) = result.await.map_err(|_| "the check crashed".to_owned())?;
        let Some(result) = result else {
            return Ok(());
        };

        let lock = state.icm.run_lock(key).await;
        let (work_item_id, run_id) = (&key.work_item_id, &key.run_id);
        let _locked = wait_for_run_lock(lock, &done.store, work_item_id, run_id)
            .await
            .map_err(|err| err.to_string())?;
        if !done.is_current() {
            match Job::find(state, key, repo) {
                Ok(next) => {
                    job = next;
                    continue;
                }
                // What was found out is about older code, and the pages will say so.
                Err(why) => {
                    eprintln!("icm: could not check '{repo}' of run '{run_id}' again: {why}")
                }
            }
        }
        let execution = done
            .store
            .load_execution_state(work_item_id, run_id)
            .map_err(|err| err.to_string())?
            .with_trunk_check(repo, done.record(result));
        // Saving tells the pages to look again, and by then the check must be off the books.
        drop(running);
        return done
            .store
            .save_execution_state(work_item_id, run_id, &execution)
            .map_err(|err| err.to_string());
    }
}

/// Starts the checks that ecplane runs by itself. The caller must hold the run's lock inside this
/// process.
pub(super) fn start_due_checks(state: &Arc<AppState>, key: &RunKey, open: &OpenRun<'_>) {
    start_due(state, key, open.run.status, &open.tasks, &open.execution);
}

/// Starts the checks that are due when a person looks at a run. An agent can finish the last work
/// outside this process, a check ends without a result when ecplane stops, and a repository can
/// get its command later.
pub(super) async fn start_checks_when_seen(state: &Arc<AppState>, key: &RunKey, store: &IcmStore) {
    let (work_item_id, run_id) = (&key.work_item_id, &key.run_id);
    let execution = || store.load_execution_state(work_item_id, run_id);
    if !execution().is_ok_and(|execution| execution.trunks.values().any(is_unchecked)) {
        return;
    }
    let lock = state.icm.run_lock(key).await;
    // Whoever holds the run looks for due checks too.
    let Ok(_held) = lock.try_lock() else {
        return;
    };
    let (Ok(run), Ok(tasks), Ok(execution)) = (
        store.load_run(work_item_id, run_id),
        store.list_managed_tasks(work_item_id, run_id),
        execution(),
    ) else {
        return;
    };
    start_due(state, key, run.status, &tasks, &execution);
}

fn start_due(
    state: &Arc<AppState>,
    key: &RunKey,
    status: RunStatus,
    tasks: &[ManagedTask],
    execution: &RunExecutionState,
) {
    if status == RunStatus::Cancelled || !execution.trunks.values().any(is_unchecked) {
        return;
    }
    let Ok(ws) = load_ws(state, &key.workspace) else {
        return;
    };
    for repo in due_repos(&ws, tasks, execution) {
        if let Err(why) = start_check(state, key, repo) {
            eprintln!(
                "icm: could not check '{repo}' of run '{}': {why}",
                key.run_id
            );
        }
    }
}

/// Whether merged work waits for a check. Only a first check runs by itself: a result stays until
/// more is merged or a person asks again.
fn is_unchecked(trunk: &TrunkState) -> bool {
    let has_result = trunk
        .verification
        .as_ref()
        .is_some_and(|check| check.outcome != VerificationOutcome::NoCommand);
    !has_result && !trunk.merged_tasks.is_empty() && !trunk.is_delivered()
}

/// The repositories where everything is merged that was planned so far.
fn due_repos<'a>(
    ws: &WorkspaceConfig,
    tasks: &[ManagedTask],
    execution: &'a RunExecutionState,
) -> Vec<&'a str> {
    if !ws.dev_execution.check_automatically {
        return Vec::new();
    }
    // A task that does not say where it works could still change any of them.
    let may_change = |task: &ManagedTask, repo: &str| {
        let record = execution.tasks.get(&task.meta.id);
        let place = task
            .meta
            .target_repo
            .as_deref()
            .or_else(|| record.and_then(|record| record.repo.as_deref()));
        let is_over = matches!(
            task.meta.status,
            ManagedTaskStatus::Done | ManagedTaskStatus::Cancelled
        );
        !is_over && place.is_none_or(|place| place == repo)
    };
    execution
        .trunks
        .iter()
        .filter(|(_, trunk)| is_unchecked(trunk))
        .filter(|(repo, _)| command_of(ws, repo).is_some())
        .filter(|(repo, _)| !tasks.iter().any(|task| may_change(task, repo)))
        .map(|(repo, _)| repo.as_str())
        .collect()
}
