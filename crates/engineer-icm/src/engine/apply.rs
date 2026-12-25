//! The only way to change a run.

use std::collections::BTreeMap;

use chrono::{DateTime, Utc};

use crate::engine::command::{Applied, NodeAction, RunCommand, RunEffect, RunFacts, Waiver};
use crate::engine::finish::{complete_node, decide_node, record_sent_back};
use crate::engine::merged_work::{ask_about_cancelled, decide_task};
use crate::engine::next_actions::next_actions;
use crate::engine::redo::{
    reopen_completed_node, request_revision, retry_node, revive_cancelled_steps,
    revive_given_up_branches,
};
use crate::engine::status::{recompute_run_status, resolve_reconciliation};
use crate::engine::work::{
    cancel_node, fail_node, request_human_input, start_node, submit_human_input,
    update_internal_task,
};
use crate::error::{IcmError, Result};
use crate::model::{
    ApprovalDecision, ApprovalRecord, InternalTaskStatus, ManagedTask, RunStatus, WorkflowRun,
};

/// Works out what `command` does to `run`. The given run is never changed, so a refused command
/// leaves nothing behind.
///
/// Every accepted command leaves an unfinished run with at least one next action.
pub fn apply(
    run: &WorkflowRun,
    facts: &RunFacts<'_>,
    command: RunCommand,
    now: DateTime<Utc>,
) -> Result<Applied> {
    let mut next = run.clone();
    let mut effects = match command {
        RunCommand::Node {
            node_id,
            attempt,
            action,
        } => apply_to_node(&mut next, facts, &node_id, attempt, action, now)?,
        RunCommand::ResolveReconciliation {
            item_id,
            actor_id,
            note,
        } => {
            resolve_reconciliation(&mut next, &item_id, &actor_id, note, now)?;
            Vec::new()
        }
        RunCommand::DecideTask {
            task_id,
            decision,
            actor_id,
        } => decide_task(&mut next, facts, &task_id, decision, &actor_id, now)?,
        RunCommand::AskAboutCancelled { task_id } => {
            ask_about_cancelled(&mut next, facts.execution, &task_id);
            next.updated_at = now;
            Vec::new()
        }
    };
    effects.extend(nodes_ready(revive_given_up_branches(&mut next, facts, now)));
    recompute_run_status(&mut next, facts.workflow);
    ensure_next_action(&next, facts)?;
    Ok(Applied { run: next, effects })
}

fn apply_to_node(
    run: &mut WorkflowRun,
    facts: &RunFacts<'_>,
    node_id: &str,
    attempt: u32,
    action: NodeAction,
    now: DateTime<Utc>,
) -> Result<Vec<RunEffect>> {
    let wf = facts.workflow;
    match action {
        NodeAction::Start { inputs } => match start_node(run, wf, node_id, attempt, &inputs, now) {
            Ok(()) => Ok(Vec::new()),
            Err(IcmError::InputBlocked(reason)) => Ok(vec![RunEffect::NodeBlocked {
                node_id: node_id.to_owned(),
                reason,
            }]),
            Err(err) => Err(err),
        },
        NodeAction::RequestHumanInput => {
            request_human_input(run, node_id, attempt, now).map(|()| Vec::new())
        }
        NodeAction::SubmitHumanInput => {
            submit_human_input(run, node_id, attempt, now).map(|()| Vec::new())
        }
        NodeAction::UpdateInternalTask {
            task_id,
            status,
            waiver,
        } => {
            update_internal_task(run, node_id, attempt, &task_id, status, now)?;
            if status == InternalTaskStatus::Skipped {
                record_waiver(run, node_id, &task_id, waiver);
            }
            Ok(Vec::new())
        }
        NodeAction::Complete {
            submission,
            artifact_digests,
        } => {
            let ready = complete_node(
                run,
                facts,
                node_id,
                attempt,
                submission,
                &artifact_digests,
                now,
            )?;
            let result = run.latest_execution(node_id).and_then(|e| e.result.clone());
            Ok(result
                .map(|result| RunEffect::ResultRecorded {
                    node_id: node_id.to_owned(),
                    attempt,
                    result,
                })
                .into_iter()
                .chain(nodes_ready(ready))
                .collect())
        }
        NodeAction::Decide {
            record,
            artifact_digests,
        } => decide(run, facts, node_id, attempt, record, &artifact_digests, now),
        NodeAction::Revise {
            target_node_id,
            reason,
            actor_id,
        } => revise(
            run,
            facts,
            node_id,
            attempt,
            &target_node_id,
            reason,
            actor_id,
            now,
        ),
        NodeAction::Retry => {
            let (new_attempt, ready) = retry_node(run, facts, node_id, attempt, now)?;
            Ok(attempt_created(node_id, new_attempt)
                .into_iter()
                .chain(nodes_ready(ready))
                .collect())
        }
        NodeAction::Reopen => {
            let new_attempt = reopen_completed_node(run, wf, node_id, attempt, now)?;
            Ok(attempt_created(node_id, new_attempt)
                .into_iter()
                .chain(nodes_ready(revive_cancelled_steps(
                    run, facts, node_id, now,
                )))
                .collect())
        }
        NodeAction::Fail { reason } => fail_node(run, facts, node_id, attempt, reason, now)
            .map(|ready| nodes_ready(ready).collect()),
        NodeAction::Cancel => {
            cancel_node(run, facts, node_id, attempt, now).map(|ready| nodes_ready(ready).collect())
        }
    }
}

fn decide(
    run: &mut WorkflowRun,
    facts: &RunFacts<'_>,
    node_id: &str,
    attempt: u32,
    record: ApprovalRecord,
    artifact_digests: &BTreeMap<String, String>,
    now: DateTime<Utc>,
) -> Result<Vec<RunEffect>> {
    if let ApprovalDecision::RevisionRequested {
        target_node_id,
        reason,
    } = &record.decision
    {
        let (target, reason) = (target_node_id.clone(), reason.clone());
        let actor_id = record.actor_id.clone();
        record_sent_back(run, node_id, attempt, record)?;
        return revise(run, facts, node_id, attempt, &target, reason, actor_id, now);
    }
    decide_node(run, facts, node_id, attempt, record, artifact_digests, now)
        .map(|ready| nodes_ready(ready).collect())
}

#[allow(clippy::too_many_arguments)]
fn revise(
    run: &mut WorkflowRun,
    facts: &RunFacts<'_>,
    node_id: &str,
    attempt: u32,
    target_node_id: &str,
    reason: String,
    actor_id: String,
    now: DateTime<Utc>,
) -> Result<Vec<RunEffect>> {
    let mut tasks: Vec<ManagedTask> = facts.tasks.to_vec();
    let new_attempt = request_revision(
        run,
        facts.workflow,
        &mut tasks,
        facts.execution,
        node_id,
        attempt,
        target_node_id,
        reason,
        actor_id,
        now,
    )?;
    let changed = tasks
        .into_iter()
        .zip(facts.tasks)
        .filter(|(task, original)| task != *original)
        .map(|(task, _)| RunEffect::TaskChanged {
            task: Box::new(task),
        });
    let revived = nodes_ready(revive_cancelled_steps(run, facts, target_node_id, now));
    Ok(attempt_created(target_node_id, new_attempt)
        .into_iter()
        .chain(changed)
        .chain(revived)
        .collect())
}

fn record_waiver(run: &mut WorkflowRun, node_id: &str, task_id: &str, waiver: Waiver) {
    let task = run
        .latest_execution_mut(node_id)
        .and_then(|exec| exec.internal_tasks.iter_mut().find(|t| t.id == task_id));
    if let Some(task) = task {
        task.waiver_reason = waiver.reason;
        task.waived_by = waiver.waived_by;
    }
}

fn attempt_created(node_id: &str, attempt: u32) -> Vec<RunEffect> {
    vec![RunEffect::AttemptCreated {
        node_id: node_id.to_owned(),
        attempt,
    }]
}

fn nodes_ready(ids: Vec<String>) -> impl Iterator<Item = RunEffect> {
    ids.into_iter()
        .map(|node_id| RunEffect::NodeReady { node_id })
}

fn ensure_next_action(run: &WorkflowRun, facts: &RunFacts<'_>) -> Result<()> {
    if run.status == RunStatus::Completed || !next_actions(run, facts.workflow).is_empty() {
        return Ok(());
    }
    Err(IcmError::ContractViolation(
        "refused: nothing could be done on this run afterwards".to_owned(),
    ))
}
