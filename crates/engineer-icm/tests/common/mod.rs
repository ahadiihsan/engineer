//! One function per engine command, so that tests read like the story they tell. Every one goes
//! through [`apply`], the only way to change a run.
#![allow(dead_code, clippy::too_many_arguments)]

use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use engineer_icm::engine::{
    apply, Applied, CompleteNodeInput, NodeAction, RunCommand, RunEffect, RunFacts, Waiver,
};
use engineer_icm::model::{
    ApprovalDecision, ApprovalRecord, IcmWorkItem, InternalTaskStatus, ManagedTask, ResolvedInput,
    RunExecutionState, TrunkState, WorkflowDef, WorkflowRun,
};
use engineer_icm::{IcmError, Result};

pub fn work_item(work_type: &str) -> IcmWorkItem {
    let at: DateTime<Utc> = "2026-12-19T12:00:00Z".parse().expect("valid timestamp");
    IcmWorkItem {
        id: "WI-1".into(),
        title: "Test Work Item".into(),
        objective: "Verify runtime invariants".into(),
        work_type: work_type.into(),
        tags: vec![],
        metadata: BTreeMap::new(),
        active_run_id: Some("run-1".into()),
        created_at: at,
        updated_at: at,
    }
}

/// Applies a command that needs nothing but the workflow.
fn change(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    command: RunCommand,
    now: DateTime<Utc>,
) -> Result<Applied> {
    let facts = RunFacts {
        workflow: wf,
        work_item: &work_item("feature"),
        tasks: &[],
        execution: &RunExecutionState::default(),
    };
    change_with(run, &facts, command, now)
}

fn change_with(
    run: &mut WorkflowRun,
    facts: &RunFacts<'_>,
    command: RunCommand,
    now: DateTime<Utc>,
) -> Result<Applied> {
    let applied = apply(run, facts, command, now)?;
    *run = applied.run.clone();
    Ok(applied)
}

pub fn start_node(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    node_id: &str,
    attempt: u32,
    inputs: &[ResolvedInput],
    now: DateTime<Utc>,
) -> Result<()> {
    let action = NodeAction::Start {
        inputs: inputs.to_vec(),
    };
    let applied = change(run, wf, RunCommand::node(node_id, attempt, action), now)?;
    match applied.blocked_reason() {
        Some(reason) => Err(IcmError::InputBlocked(reason.to_owned())),
        None => Ok(()),
    }
}

pub fn request_human_input(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    node_id: &str,
    attempt: u32,
    now: DateTime<Utc>,
) -> Result<()> {
    let command = RunCommand::node(node_id, attempt, NodeAction::RequestHumanInput);
    change(run, wf, command, now).map(drop)
}

pub fn submit_human_input(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    node_id: &str,
    attempt: u32,
    now: DateTime<Utc>,
) -> Result<()> {
    let command = RunCommand::node(node_id, attempt, NodeAction::SubmitHumanInput);
    change(run, wf, command, now).map(drop)
}

pub fn update_internal_task(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    node_id: &str,
    attempt: u32,
    task_id: &str,
    status: InternalTaskStatus,
    waiver: Waiver,
    now: DateTime<Utc>,
) -> Result<()> {
    let action = NodeAction::UpdateInternalTask {
        task_id: task_id.to_owned(),
        status,
        waiver,
    };
    change(run, wf, RunCommand::node(node_id, attempt, action), now).map(drop)
}

pub fn complete_node(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    work_item: &IcmWorkItem,
    tasks: &[ManagedTask],
    node_id: &str,
    attempt: u32,
    submission: CompleteNodeInput,
    artifact_digests: &BTreeMap<String, String>,
    now: DateTime<Utc>,
) -> Result<Vec<String>> {
    complete_node_with_trunks(
        run,
        wf,
        work_item,
        tasks,
        &BTreeMap::new(),
        node_id,
        attempt,
        submission,
        artifact_digests,
        now,
    )
}

pub fn complete_node_with_trunks(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    work_item: &IcmWorkItem,
    tasks: &[ManagedTask],
    trunks: &BTreeMap<String, TrunkState>,
    node_id: &str,
    attempt: u32,
    submission: CompleteNodeInput,
    artifact_digests: &BTreeMap<String, String>,
    now: DateTime<Utc>,
) -> Result<Vec<String>> {
    let action = NodeAction::Complete {
        submission,
        artifact_digests: artifact_digests.clone(),
    };
    finish(
        run, wf, work_item, tasks, trunks, node_id, attempt, action, now,
    )
}

pub fn decide_node(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    work_item: &IcmWorkItem,
    tasks: &[ManagedTask],
    trunks: &BTreeMap<String, TrunkState>,
    node_id: &str,
    attempt: u32,
    artifact_digests: &BTreeMap<String, String>,
    record: ApprovalRecord,
    now: DateTime<Utc>,
) -> Result<Vec<String>> {
    let sent_back_to = match &record.decision {
        ApprovalDecision::RevisionRequested { target_node_id, .. } => Some(target_node_id.clone()),
        _ => None,
    };
    let action = NodeAction::Decide {
        record,
        artifact_digests: artifact_digests.clone(),
    };
    let ready = finish(
        run, wf, work_item, tasks, trunks, node_id, attempt, action, now,
    )?;
    Ok(sent_back_to.into_iter().chain(ready).collect())
}

fn finish(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    work_item: &IcmWorkItem,
    tasks: &[ManagedTask],
    trunks: &BTreeMap<String, TrunkState>,
    node_id: &str,
    attempt: u32,
    action: NodeAction,
    now: DateTime<Utc>,
) -> Result<Vec<String>> {
    let execution = RunExecutionState {
        trunks: trunks.clone(),
        ..RunExecutionState::default()
    };
    let facts = RunFacts {
        workflow: wf,
        work_item,
        tasks,
        execution: &execution,
    };
    let command = RunCommand::node(node_id, attempt, action);
    Ok(change_with(run, &facts, command, now)?.ready_nodes())
}

pub fn retry_node(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    node_id: &str,
    attempt: u32,
    now: DateTime<Utc>,
) -> Result<u32> {
    let command = RunCommand::node(node_id, attempt, NodeAction::Retry);
    let applied = change(run, wf, command, now)?;
    Ok(applied.new_attempt().expect("a retry has a new attempt"))
}

pub fn reopen_node(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    node_id: &str,
    attempt: u32,
    now: DateTime<Utc>,
) -> Result<u32> {
    let command = RunCommand::node(node_id, attempt, NodeAction::Reopen);
    let applied = change(run, wf, command, now)?;
    Ok(applied
        .new_attempt()
        .expect("a reopened node has a new attempt"))
}

pub fn fail_node(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    node_id: &str,
    attempt: u32,
    reason: String,
    now: DateTime<Utc>,
) -> Result<()> {
    let command = RunCommand::node(node_id, attempt, NodeAction::Fail { reason });
    change(run, wf, command, now).map(drop)
}

pub fn cancel_node(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    node_id: &str,
    attempt: u32,
    now: DateTime<Utc>,
) -> Result<()> {
    let command = RunCommand::node(node_id, attempt, NodeAction::Cancel);
    change(run, wf, command, now).map(drop)
}

/// Sends the run back to an earlier node and puts the changed tasks into `tasks`.
pub fn request_revision(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    tasks: &mut [ManagedTask],
    execution: &RunExecutionState,
    from_node_id: &str,
    attempt: u32,
    target_node_id: &str,
    reason: String,
    actor_id: String,
    now: DateTime<Utc>,
) -> Result<u32> {
    let action = NodeAction::Revise {
        target_node_id: target_node_id.to_owned(),
        reason,
        actor_id,
    };
    let applied = change_with(
        run,
        &RunFacts {
            workflow: wf,
            work_item: &work_item("feature"),
            tasks,
            execution,
        },
        RunCommand::node(from_node_id, attempt, action),
        now,
    )?;
    for effect in &applied.effects {
        if let RunEffect::TaskChanged { task } = effect {
            let old = tasks
                .iter_mut()
                .find(|t| t.meta.id == task.meta.id)
                .expect("a changed task was given");
            *old = (**task).clone();
        }
    }
    Ok(applied.new_attempt().expect("a revision has a new attempt"))
}

pub fn resolve_reconciliation(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    item_id: &str,
    actor_id: &str,
    note: String,
    now: DateTime<Utc>,
) -> Result<()> {
    let command = RunCommand::ResolveReconciliation {
        item_id: item_id.to_owned(),
        actor_id: actor_id.to_owned(),
        note,
    };
    change(run, wf, command, now).map(drop)
}
