//! Creating and changing the managed tasks of a run.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Deserializer};

use crate::engine::RunCommand;
use crate::error::{IcmError, Result};
use crate::model::{
    is_task_settings_locked, normalize_task_depends_on, validate_task_dependencies, ManagedTask,
    ManagedTaskAgentConfig, ManagedTaskMeta, ManagedTaskPriority, ManagedTaskSeverity,
    ManagedTaskStatus, RunStatus, TaskExecRecord, TaskExecStatus,
};
use crate::paths::validate_slug;
use crate::store::{OpenRun, Workplace};
use crate::task_scope::{owning_node, task_allowed_paths};

/// A task to create. Only the title is required.
#[derive(Debug, Clone, Deserialize)]
pub struct NewTask {
    #[serde(default)]
    pub id: Option<String>,
    pub title: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub priority: ManagedTaskPriority,
    #[serde(default)]
    pub severity: ManagedTaskSeverity,
    #[serde(default)]
    pub order: Option<u32>,
    #[serde(default = "starts_by_itself")]
    pub auto_work: bool,
    #[serde(default)]
    pub agent_config: ManagedTaskAgentConfig,
    #[serde(default)]
    pub executor_node_id: Option<String>,
    #[serde(default)]
    pub task_group: Option<String>,
    #[serde(default)]
    pub target_repo: Option<String>,
    #[serde(default)]
    pub target_paths: Vec<String>,
    #[serde(default)]
    pub depends_on: Vec<String>,
}

/// What to change on a task. A field that is left out stays as it is. In a field that can be
/// empty, `null` clears it.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct TaskChanges {
    pub title: Option<String>,
    pub body: Option<String>,
    pub status: Option<ManagedTaskStatus>,
    pub priority: Option<ManagedTaskPriority>,
    pub severity: Option<ManagedTaskSeverity>,
    #[serde(deserialize_with = "null_clears")]
    pub order: Option<Option<u32>>,
    pub auto_work: Option<bool>,
    pub agent_config: Option<ManagedTaskAgentConfig>,
    #[serde(deserialize_with = "null_clears")]
    pub executor_node_id: Option<Option<String>>,
    #[serde(deserialize_with = "null_clears")]
    pub task_group: Option<Option<String>>,
    pub depends_on: Option<Vec<String>>,
}

fn starts_by_itself() -> bool {
    true
}

fn null_clears<'de, T, D>(deserializer: D) -> std::result::Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

impl TaskChanges {
    /// Whether anything but the status changes. That is not allowed while somebody works on it.
    fn has_settings(&self) -> bool {
        self.title.is_some()
            || self.body.is_some()
            || self.priority.is_some()
            || self.severity.is_some()
            || self.order.is_some()
            || self.auto_work.is_some()
            || self.agent_config.is_some()
            || self.executor_node_id.is_some()
            || self.task_group.is_some()
            || self.depends_on.is_some()
    }

    fn apply_to(self, task: &ManagedTask, now: DateTime<Utc>) -> Result<ManagedTask> {
        let old = task.meta.clone();
        let meta = ManagedTaskMeta {
            title: self.title.map_or(Ok(old.title), |title| required(&title))?,
            status: self.status.unwrap_or(old.status),
            priority: self.priority.unwrap_or(old.priority),
            severity: self.severity.unwrap_or(old.severity),
            order: self.order.unwrap_or(old.order),
            auto_work: self.auto_work.unwrap_or(old.auto_work),
            agent_config: self.agent_config.map_or(Ok(old.agent_config), normalized)?,
            executor_node_id: self
                .executor_node_id
                .map_or(old.executor_node_id, not_blank),
            task_group: self.task_group.map_or(old.task_group, not_blank),
            depends_on: self
                .depends_on
                .map_or(old.depends_on, normalize_task_depends_on),
            updated_at: now,
            ..task.meta.clone()
        };
        let body = self.body.unwrap_or_else(|| task.body.clone());
        Ok(ManagedTask { meta, body })
    }
}

impl OpenRun<'_> {
    /// Creates tasks for the step `origin`, all of them or none. `attempt` has to be the latest
    /// one if it is given.
    pub fn create_tasks(
        &mut self,
        workplace: &Workplace,
        origin: &str,
        attempt: Option<u32>,
        new_tasks: Vec<NewTask>,
        now: DateTime<Utc>,
    ) -> Result<Vec<ManagedTask>> {
        self.workflow.required_node(origin)?;
        let attempt = match attempt {
            Some(expected) => self.run.latest_attempt(origin, expected)?.attempt,
            None => self.run.latest_execution(origin).map_or(1, |e| e.attempt),
        };
        let mut all = self.tasks.clone();
        for new_task in new_tasks {
            let task = self.build_task(new_task, origin, attempt, &all, now)?;
            self.check_scope(workplace, &task, now)?;
            all.push(task);
        }
        validate_task_dependencies(&all).map_err(IcmError::ContractViolation)?;

        let created = all.split_off(self.tasks.len());
        for task in &created {
            self.save_task(task)?;
        }
        Ok(created)
    }

    /// Changes a task and returns it as it is now.
    pub fn change_task(
        &mut self,
        workplace: &Workplace,
        task_id: &str,
        changes: TaskChanges,
        now: DateTime<Utc>,
    ) -> Result<ManagedTask> {
        let task = self.required_task(task_id)?;
        if changes.has_settings() {
            self.ensure_settings_open(task)?;
        }
        if let Some(status) = changes.status {
            self.ensure_status_allowed(task, status)?;
        }
        let changed = changes.apply_to(task, now)?;
        if changed.meta.depends_on != task.meta.depends_on {
            let others = self.tasks.iter().filter(|t| t.meta.id != task_id);
            let all: Vec<_> = others.chain([&changed]).cloned().collect();
            validate_task_dependencies(&all).map_err(IcmError::ContractViolation)?;
        }
        if changed.meta.executor_node_id != task.meta.executor_node_id
            || changed.meta.task_group != task.meta.task_group
        {
            self.check_scope(workplace, &changed, now)?;
        }
        let is_cancelled_now = changed.meta.status == ManagedTaskStatus::Cancelled
            && task.meta.status != ManagedTaskStatus::Cancelled;
        if is_cancelled_now && self.has_code_on_trunk(task_id) && !self.is_run_completed() {
            let task_id = task_id.to_owned();
            // Stored before the task, so that a failure in between cannot lose the question.
            let applied = self.apply(RunCommand::AskAboutCancelled { task_id }, now)?;
            self.commit(&applied)?;
        }
        self.save_task(&changed)?;
        Ok(changed)
    }

    /// Opens a task again because its work turned out to be wrong, and keeps `reason` with it.
    /// Merged work is on the trunk already, so that has to be sent back instead.
    pub fn fail_task(
        &mut self,
        task_id: &str,
        node_id: &str,
        attempt: u32,
        reason: &str,
        now: DateTime<Utc>,
    ) -> Result<ManagedTask> {
        let mut task = self.required_task(task_id)?.clone();
        self.ensure_status_allowed(&task, ManagedTaskStatus::Open)?;
        let mut execution = self.execution.clone();
        let record = execution
            .tasks
            .entry(task_id.to_owned())
            .or_insert_with(|| never_run(&task, attempt));
        if record.status == TaskExecStatus::Running {
            return Err(IcmError::InvalidTransition(format!(
                "cannot fail managed task '{task_id}' while its agent is running"
            )));
        }
        record.status = TaskExecStatus::Failed;
        record.last_error = Some(reason.to_owned());
        record.updated_at = Some(now);

        let note = format!(
            "### Verification Failed ({node_id} attempt {attempt} at {})\n\n{reason}\n",
            now.to_rfc3339()
        );
        task.body = match task.body.trim_end_matches('\n') {
            "" => note,
            body => format!("{body}\n\n{note}"),
        };
        task.meta.status = ManagedTaskStatus::Open;
        task.meta.updated_at = now;
        self.save_task(&task)?;
        self.save_execution(execution)?;
        Ok(task)
    }

    /// Whether the work of a task is on the trunk, and nobody asked to do it again.
    pub fn is_merged(&self, task_id: &str) -> bool {
        let record = self.execution.tasks.get(task_id);
        record.is_some_and(|record| record.status == TaskExecStatus::Merged)
    }

    /// Whether anything a task ever merged is on a trunk, even if it is being done again.
    fn has_code_on_trunk(&self, task_id: &str) -> bool {
        let mut merged = self.execution.trunks.values().flat_map(|t| &t.merged_tasks);
        merged.any(|id| id == task_id)
    }

    fn is_run_completed(&self) -> bool {
        self.run.status == RunStatus::Completed
    }

    pub fn required_task(&self, task_id: &str) -> Result<&ManagedTask> {
        let found = self.tasks.iter().find(|task| task.meta.id == task_id);
        found.ok_or_else(|| {
            IcmError::NotFound(format!(
                "task '{task_id}' not found in run '{}'",
                self.run.id
            ))
        })
    }

    fn build_task(
        &self,
        new_task: NewTask,
        origin: &str,
        attempt: u32,
        existing: &[ManagedTask],
        now: DateTime<Utc>,
    ) -> Result<ManagedTask> {
        // Each task is a file named after its ID, and many file systems ignore case.
        let is_same = |task: &ManagedTask, id: &str| task.meta.id.eq_ignore_ascii_case(id);
        let is_taken = |id: &str| existing.iter().any(|task| is_same(task, id));
        let id = match not_blank(new_task.id) {
            Some(id) => id,
            None => free_id(now, is_taken),
        };
        validate_slug(&id)?;
        if is_taken(&id) {
            return Err(IcmError::ContractViolation(format!(
                "task '{id}' already exists in run '{}'",
                self.run.id
            )));
        }
        let meta = ManagedTaskMeta {
            id,
            title: required(&new_task.title)?,
            status: ManagedTaskStatus::Open,
            priority: new_task.priority,
            severity: new_task.severity,
            order: new_task.order,
            auto_work: new_task.auto_work,
            agent_config: normalized(new_task.agent_config)?,
            origin_node_id: origin.to_owned(),
            origin_attempt: attempt,
            origin_epoch: self.run.epoch,
            executor_node_id: not_blank(new_task.executor_node_id),
            task_group: not_blank(new_task.task_group),
            target_repo: new_task.target_repo.map(|repo| repo.trim().to_owned()),
            target_paths: new_task
                .target_paths
                .iter()
                .map(|path| path.trim().to_owned())
                .collect(),
            depends_on: normalize_task_depends_on(new_task.depends_on),
            retained_in_epoch: None,
            scope_exceptions: Vec::new(),
            created_at: now,
            updated_at: now,
        };
        Ok(ManagedTask {
            meta,
            body: new_task.body,
        })
    }

    /// Refuses a task that names a step the workflow does not have, or that wants to write more
    /// than its step may.
    fn check_scope(
        &self,
        workplace: &Workplace,
        task: &ManagedTask,
        now: DateTime<Utc>,
    ) -> Result<()> {
        let owner = owning_node(&self.workflow, task)?;
        if task.meta.target_repo.is_none() && task.meta.target_paths.is_empty() {
            return Ok(());
        }
        let latest = self.run.latest_execution(&owner.id);
        let attempt = latest.map_or(1, |exec| exec.attempt);
        let context = self
            .store
            .node_context(workplace, &self.run, owner, attempt, now)?;
        task_allowed_paths(task, &context).map(|_| ())
    }

    fn ensure_settings_open(&self, task: &ManagedTask) -> Result<()> {
        let record = self.execution.tasks.get(&task.meta.id);
        if !is_task_settings_locked(task, record) {
            return Ok(());
        }
        let run_status =
            record.map_or(String::new(), |r| format!(" and its run is {:?}", r.status));
        Err(IcmError::InvalidTransition(format!(
            "cannot modify task '{}' settings while it is {:?}{run_status}; they can change while it is open, assigned or stopped",
            task.meta.id, task.meta.status
        )))
    }

    fn ensure_status_allowed(&self, task: &ManagedTask, status: ManagedTaskStatus) -> Result<()> {
        let id = &task.meta.id;
        let needs_reconciling = task.meta.status == ManagedTaskStatus::ReconciliationRequired;
        if needs_reconciling && status != ManagedTaskStatus::ReconciliationRequired {
            return Err(IcmError::InvalidTransition(format!(
                "task '{id}' has to be reconciled before its status can change"
            )));
        }
        if self.is_merged(id) && status != task.meta.status {
            let way_out = match task.meta.status {
                ManagedTaskStatus::Done => "send the work back to an earlier step to change it",
                ManagedTaskStatus::Cancelled => "create a new task to change it",
                // Older versions of ecplane left some merged tasks open. Those can be settled.
                _ => return Ok(()),
            };
            return Err(IcmError::InvalidTransition(format!(
                "the work of task '{id}' is already merged; {way_out}"
            )));
        }
        // A task may leave its repository out, but once an agent has a branch there is work to merge.
        let record = self.execution.tasks.get(id);
        let has_branch = record.is_some_and(|record| record.branch.is_some());
        if status == ManagedTaskStatus::Done && (task.meta.target_repo.is_some() || has_branch) {
            return Err(IcmError::InvalidTransition(format!(
                "coding task '{id}' is done once it is merged, which checks its scope and the trunk"
            )));
        }
        Ok(())
    }

    /// Stores a task as it is given.
    pub fn save_task(&mut self, task: &ManagedTask) -> Result<()> {
        self.store
            .save_managed_task(&self.run.work_item_id, &self.run.id, task)?;
        match self.tasks.iter_mut().find(|t| t.meta.id == task.meta.id) {
            Some(slot) => *slot = task.clone(),
            None => self.tasks.push(task.clone()),
        }
        Ok(())
    }
}

fn free_id(now: DateTime<Utc>, is_taken: impl Fn(&str) -> bool) -> String {
    let base = format!("task-{}", now.timestamp_millis());
    let mut id = base.clone();
    let mut next = 2;
    while is_taken(&id) {
        id = format!("{base}-{next}");
        next += 1;
    }
    id
}

fn required(title: &str) -> Result<String> {
    match title.trim() {
        "" => Err(IcmError::ValidationFailed("title must not be empty".into())),
        title => Ok(title.to_owned()),
    }
}

fn normalized(config: ManagedTaskAgentConfig) -> Result<ManagedTaskAgentConfig> {
    config.normalized().map_err(IcmError::ValidationFailed)
}

fn not_blank(value: Option<String>) -> Option<String> {
    value
        .map(|text| text.trim().to_owned())
        .filter(|text| !text.is_empty())
}

/// The record of a task that no agent has worked on.
fn never_run(task: &ManagedTask, attempt: u32) -> TaskExecRecord {
    TaskExecRecord {
        task_id: task.meta.id.clone(),
        status: TaskExecStatus::Idle,
        task_exec_attempt: 1,
        executor_attempt: attempt,
        executor_node_id: task.meta.executor_node_id.clone(),
        repo: task.meta.target_repo.clone(),
        branch: None,
        worktree_path: None,
        dirty_worktree: false,
        existing_commits: Vec::new(),
        scope_violations: Vec::new(),
        diff_stats: None,
        last_error: None,
        updated_at: None,
    }
}
