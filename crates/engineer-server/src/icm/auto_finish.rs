//! Finishes a coding step by itself once there is nothing left to do in it.

use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use engineer_icm::engine::{was_asked_again, CompleteNodeInput};
use engineer_icm::error::IcmError;
use engineer_icm::model::{ManagedTaskCompletionRule, ManagedTaskStatus, NodeDef, NodeExecStatus};
use engineer_icm::task_scope::is_owned_by;
use engineer_icm::OpenRun;

/// Who finished the step, and in what role if that is known.
pub(super) struct FinishedBy {
    pub(super) actor_id: String,
    pub(super) actor_role: Option<String>,
}

/// Finishes a running step once every task it owns is merged, if its rules say so. A step that
/// cannot finish yet, for example because a document is missing, stays open for its owner.
pub(super) fn complete_when_all_merged(
    open: &mut OpenRun<'_>,
    owner: &NodeDef,
    attempt: u32,
    by: FinishedBy,
    now: DateTime<Utc>,
) -> engineer_icm::Result<bool> {
    let is_running = open
        .run
        .latest_execution(&owner.id)
        .is_some_and(|exec| exec.status == NodeExecStatus::Running);
    let rule = owner.task_policy.managed_tasks.as_ref();
    let finishes_with_tasks = rule.is_some_and(|policy| {
        matches!(
            policy.completion_rule,
            ManagedTaskCompletionRule::AllDone { .. }
        )
    });
    let statuses: Vec<ManagedTaskStatus> = open
        .tasks
        .iter()
        .filter(|task| is_owned_by(&open.workflow, task, &owner.id))
        .map(|task| task.meta.status)
        .filter(|status| *status != ManagedTaskStatus::Cancelled)
        .collect();
    let is_all_done =
        !statuses.is_empty() && statuses.iter().all(|s| *s == ManagedTaskStatus::Done);
    if !is_running || !finishes_with_tasks || !is_all_done {
        return Ok(false);
    }

    let submission = CompleteNodeInput {
        outcome: "tasks_merged".to_owned(),
        data: BTreeMap::default(),
        actor_id: Some(by.actor_id),
        actor_role: by.actor_role,
        summary: format!(
            "All scoped managed tasks merged into run trunk ({} done)",
            statuses.len()
        ),
    };
    match open.complete(&owner.id, attempt, submission, now) {
        Ok(applied) => open.commit(&applied).map(|()| true),
        Err(IcmError::ContractViolation(_) | IcmError::InvalidTransition(_)) => Ok(false),
        Err(err) => Err(err),
    }
}

/// Whether a person decided to keep merged work of a step since the run was last sent back.
pub(super) fn has_kept_work(open: &OpenRun<'_>, node_id: &str) -> bool {
    open.tasks.iter().any(|task| {
        task.meta.status == ManagedTaskStatus::Done
            && task.meta.retained_in_epoch == Some(open.run.epoch)
            && is_owned_by(&open.workflow, task, node_id)
    })
}

/// Finishes a step whose merged work is all kept after something before it was sent back. A step
/// that was itself sent back or reopened stays open, because somebody expects a change in it.
pub(super) fn complete_when_all_kept(
    open: &mut OpenRun<'_>,
    node_id: &str,
    by: FinishedBy,
    now: DateTime<Utc>,
) -> engineer_icm::Result<bool> {
    if was_asked_again(&open.run, node_id) {
        return Ok(false);
    }
    let node = open.workflow.required_node(node_id)?.clone();
    let Some(attempt) = open.run.latest_execution(node_id).map(|exec| exec.attempt) else {
        return Ok(false);
    };
    complete_when_all_merged(open, &node, attempt, by, now)
}
