//! A run opened for a change: locked, loaded with everything the engine reads, and saved in an
//! order that never leaves a run pointing at work that was not stored.

use std::collections::BTreeMap;
use std::path::PathBuf;

use chrono::{DateTime, Utc};

use crate::context::sha256_digest;
use crate::engine::{apply, Applied, CompleteNodeInput, NodeAction, RunCommand, RunFacts};
use crate::error::Result;
use crate::model::{IcmWorkItem, ManagedTask, RunExecutionState, WorkflowDef, WorkflowRun};
use crate::store::{IcmStore, RunFileLock};

/// Holds the run's lock for as long as it lives.
#[derive(Debug)]
pub struct OpenRun<'s> {
    pub run: WorkflowRun,
    pub workflow: WorkflowDef,
    pub work_item: IcmWorkItem,
    pub tasks: Vec<ManagedTask>,
    pub execution: RunExecutionState,
    pub(super) store: &'s IcmStore,
    _lock: RunFileLock,
}

impl IcmStore {
    /// Locks a run and loads it. Fails when somebody else holds the lock for `timeout_ms`.
    pub fn open_run(
        &self,
        work_item_id: &str,
        run_id: &str,
        timeout_ms: u64,
    ) -> Result<OpenRun<'_>> {
        let lock = self.acquire_run_lock(work_item_id, run_id, timeout_ms)?;
        let run = self.load_run(work_item_id, run_id)?;
        Ok(OpenRun {
            workflow: self.load_workflow_version(
                run.workflow_scope,
                &run.workflow_id,
                run.workflow_version,
            )?,
            work_item: self.load_work_item(work_item_id)?,
            tasks: self.list_managed_tasks(work_item_id, run_id)?,
            execution: self.load_execution_state(work_item_id, run_id)?,
            run,
            store: self,
            _lock: lock,
        })
    }

    /// SHA-256 digests of everything an attempt has written, by path.
    pub fn artifact_digests(
        &self,
        work_item_id: &str,
        run_id: &str,
        node_id: &str,
        attempt: u32,
    ) -> Result<BTreeMap<String, String>> {
        self.list_artifacts(work_item_id, run_id, node_id, attempt)?
            .into_iter()
            .map(|path| {
                let bytes = self.read_artifact(work_item_id, run_id, node_id, attempt, &path)?;
                Ok((path, sha256_digest(&bytes)))
            })
            .collect()
    }

    /// Stores what a command changed. The run comes last, so a failure on the way leaves the old
    /// run in place and the command can be given again.
    fn save_applied(&self, applied: &Applied) -> Result<()> {
        let (work_item_id, run_id) = (&applied.run.work_item_id, &applied.run.id);
        for task in applied.changed_tasks() {
            self.save_managed_task(work_item_id, run_id, task)?;
        }
        if let Some((node_id, attempt, result)) = applied.recorded_result() {
            self.save_node_result(work_item_id, run_id, node_id, attempt, result)?;
        }
        self.save_run(&applied.run)
    }
}

impl OpenRun<'_> {
    /// The folder that holds everything about this run.
    pub fn dir(&self) -> Result<PathBuf> {
        self.store.run_dir(&self.run.work_item_id, &self.run.id)
    }

    /// Works out what a command does. Nothing changes until [`OpenRun::commit`].
    pub fn apply(&self, command: RunCommand, now: DateTime<Utc>) -> Result<Applied> {
        let facts = RunFacts {
            workflow: &self.workflow,
            work_item: &self.work_item,
            tasks: &self.tasks,
            execution: &self.execution,
        };
        apply(&self.run, &facts, command, now)
    }

    /// Submits an attempt together with the artifacts it has written.
    pub fn complete(
        &self,
        node_id: &str,
        attempt: u32,
        submission: CompleteNodeInput,
        now: DateTime<Utc>,
    ) -> Result<Applied> {
        let action = NodeAction::Complete {
            submission,
            artifact_digests: self.artifact_digests(node_id, attempt)?,
        };
        self.apply(RunCommand::node(node_id, attempt, action), now)
    }

    /// Digests of what the latest attempt has written. Any other attempt is refused.
    pub fn artifact_digests(
        &self,
        node_id: &str,
        attempt: u32,
    ) -> Result<BTreeMap<String, String>> {
        self.run.latest_attempt(node_id, attempt)?;
        self.store
            .artifact_digests(&self.run.work_item_id, &self.run.id, node_id, attempt)
    }

    /// Stores what is known about the agents of this run.
    pub fn save_execution(&mut self, execution: RunExecutionState) -> Result<()> {
        self.store
            .save_execution_state(&self.run.work_item_id, &self.run.id, &execution)?;
        self.execution = execution;
        Ok(())
    }

    /// Stores what a command changed and carries on from there.
    pub fn commit(&mut self, applied: &Applied) -> Result<()> {
        self.store.save_applied(applied)?;
        self.run = applied.run.clone();
        for changed in applied.changed_tasks() {
            if let Some(task) = self.tasks.iter_mut().find(|t| t.meta.id == changed.meta.id) {
                *task = changed.clone();
            }
        }
        Ok(())
    }
}
