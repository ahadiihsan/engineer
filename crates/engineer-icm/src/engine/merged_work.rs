//! What becomes of tasks after a run was sent back, and of the code they already merged.
//!
//! Merged code stays on the trunk whatever is decided about its task. A task that is kept or done
//! again takes care of its own code. The code of a cancelled task belongs to nobody, so a person
//! has to say what to do with it before the run can complete.

use chrono::{DateTime, Utc};

use crate::engine::command::{RunEffect, RunFacts, TaskDecision};
use crate::engine::status::is_left_behind;
use crate::error::{IcmError, Result};
use crate::model::{
    ManagedTask, ManagedTaskStatus, NodeExecStatus, ReconciliationItem, RunExecutionState,
    TaskExecStatus, TrunkState, WorkflowRun,
};
use crate::task_scope::owning_node;

/// Settles a task that was sent back, together with the code it merged before.
pub(super) fn decide_task(
    run: &mut WorkflowRun,
    facts: &RunFacts<'_>,
    task_id: &str,
    decision: TaskDecision,
    actor_id: &str,
    now: DateTime<Utc>,
) -> Result<Vec<RunEffect>> {
    let mut task = find_task(facts, task_id)?.clone();
    if task.meta.status != ManagedTaskStatus::ReconciliationRequired {
        return Err(IcmError::InvalidTransition(format!(
            "cannot reconcile task '{task_id}' from status {:?}; expected ReconciliationRequired",
            task.meta.status
        )));
    }
    match decision {
        TaskDecision::Retain => {
            task.meta.status = status_when_kept(facts.execution, &task);
            task.meta.retained_in_epoch = Some(run.epoch);
            answer(run, task_id, "Retained", actor_id);
        }
        TaskDecision::Rework => {
            task.meta.status = ManagedTaskStatus::Open;
            task.meta.retained_in_epoch = Some(run.epoch);
            // Nothing else holds a run whose step went on without this task.
            if !is_step_over(run, facts, &task) {
                answer(run, task_id, "Reworked", actor_id);
            }
        }
        TaskDecision::Cancel => {
            task.meta.status = ManagedTaskStatus::Cancelled;
            task.meta.retained_in_epoch = None;
            ask_about_cancelled(run, facts.execution, task_id);
        }
    }
    task.meta.updated_at = now;
    run.updated_at = now;
    Ok(vec![RunEffect::TaskChanged {
        task: Box::new(task),
    }])
}

/// Asks about the merged work of a task that was sent back, unless that question is open already.
/// `is_cancelled` tasks change no more, so an answer about them holds for good.
pub(super) fn ask_about_sent_back(
    run: &mut WorkflowRun,
    trunk: &TrunkState,
    task_id: &str,
    is_cancelled: bool,
    target_node_id: &str,
) {
    let is_asked = |item: &ReconciliationItem| {
        is_about(item, task_id, &trunk.repo) && (is_cancelled || !item.resolved)
    };
    if run.reconciliation_items.iter().any(is_asked) {
        return;
    }
    let description = format!(
        "Task '{task_id}' was already merged into trunk '{}' (repo '{}') before revision to '{target_node_id}'",
        trunk.trunk_branch, trunk.repo
    );
    ask(run, &trunk.repo, task_id, description);
}

/// Asks what to do with the code of a task that is cancelled, if any of it is on a trunk.
pub(super) fn ask_about_cancelled(
    run: &mut WorkflowRun,
    execution: &RunExecutionState,
    task_id: &str,
) {
    let has_its_work = |trunk: &&TrunkState| trunk.merged_tasks.iter().any(|id| id == task_id);
    for trunk in execution.trunks.values().filter(has_its_work) {
        let description = format!(
            "Task '{task_id}' is cancelled, but its code is still on trunk '{}' (repo '{}'). \
             Leave it there, or take it out with a new task",
            trunk.trunk_branch, trunk.repo
        );
        ask(run, &trunk.repo, task_id, description);
    }
}

/// Puts one question about the work of a task in one repository, in place of an open one.
fn ask(run: &mut WorkflowRun, repo: &str, task_id: &str, description: String) {
    let items = &mut run.reconciliation_items;
    items.retain(|item| item.resolved || !is_about(item, task_id, repo));
    // Names may contain the same dashes, and an answered question keeps its ID.
    let base = format!("reconcile-e{}-{repo}-{task_id}", run.epoch);
    let numbered = (2..).map(|number| format!("{base}-{number}"));
    let id = std::iter::once(base.clone())
        .chain(numbered)
        .find(|id| items.iter().all(|item| item.id != *id))
        .unwrap_or(base);
    items.push(ReconciliationItem {
        id,
        epoch: run.epoch,
        kind: "merged_commit".to_owned(),
        task_id: Some(task_id.to_owned()),
        repo: Some(repo.to_owned()),
        description,
        resolved: false,
        resolution_note: None,
        resolved_by: None,
    });
}

fn answer(run: &mut WorkflowRun, task_id: &str, note: &str, actor_id: &str) {
    let is_open =
        |item: &&mut ReconciliationItem| !item.resolved && item.task_id.as_deref() == Some(task_id);
    for item in run.reconciliation_items.iter_mut().filter(is_open) {
        item.resolved = true;
        item.resolution_note = Some(note.to_owned());
        item.resolved_by = Some(actor_id.to_owned());
    }
}

fn is_about(item: &ReconciliationItem, task_id: &str, repo: &str) -> bool {
    item.task_id.as_deref() == Some(task_id) && item.repo.as_deref() == Some(repo)
}

/// Merged work that is kept is still on the trunk, so there is nothing left to merge.
fn status_when_kept(execution: &RunExecutionState, task: &ManagedTask) -> ManagedTaskStatus {
    let record = execution.tasks.get(&task.meta.id);
    if record.is_some_and(|record| record.status == TaskExecStatus::Merged) {
        ManagedTaskStatus::Done
    } else if task.meta.executor_node_id.is_some() {
        ManagedTaskStatus::Assigned
    } else {
        ManagedTaskStatus::Open
    }
}

/// Whether the run went on without this task, so that nobody would do it again.
fn is_step_over(run: &WorkflowRun, facts: &RunFacts<'_>, task: &ManagedTask) -> bool {
    let Ok(step) = owning_node(facts.workflow, task) else {
        return false;
    };
    let is_done = run.latest_execution(&step.id).is_some_and(|exec| {
        matches!(
            exec.status,
            NodeExecStatus::Completed | NodeExecStatus::Skipped
        )
    });
    is_done || is_left_behind(run, facts.workflow, &step.id)
}

fn find_task<'f>(facts: &RunFacts<'f>, task_id: &str) -> Result<&'f ManagedTask> {
    let mut tasks = facts.tasks.iter();
    tasks
        .find(|task| task.meta.id == task_id)
        .ok_or_else(|| IcmError::NotFound(format!("task '{task_id}' not found in the run")))
}
