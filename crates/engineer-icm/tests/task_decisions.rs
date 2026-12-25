//! What a person is asked about merged work after a run was sent back: one question for each task.

mod common;

use std::collections::{BTreeMap, BTreeSet};

use chrono::Utc;
use common::work_item;
use engineer_icm::engine::{start_run, CompleteNodeInput, NodeAction, RunCommand, TaskDecision};
use engineer_icm::model::{
    CancelReason, EdgeState, EnforcementLevel, ManagedTaskStatus, NodeExecStatus, NodeKind,
    PolicyScope, ReconciliationItem, RunExecutionState, RunStatus, TaskExecStatus, WorkflowDef,
};
use engineer_icm::{IcmError, IcmStore, NewTask, OpenRun, Result, TaskChanges, Workplace};
use serde_json::json;
use tempfile::TempDir;

const WAIT_MS: u64 = 50;

/// A run of `plan > build > end` with the task `t-1` in `build`, whose work is merged.
fn merged_run() -> (TempDir, IcmStore) {
    let tmp = TempDir::new().expect("tempdir");
    let store = IcmStore::new(tmp.path().join("global"), tmp.path().join("artifacts"));
    let agent = json!({ "kind": "agent", "runner": "claude" });
    let system = json!({ "kind": "system" });
    let node = |id: &str, kind: NodeKind, participant: &serde_json::Value| json!({ "id": id, "name": id, "kind": kind, "requires_repo": false, "participant": participant });
    let mut build = node("build", NodeKind::Task, &agent);
    build["profile"] = json!("execution");
    build["targets"] =
        json!([{ "repo": "app", "mode": "read_write", "allowed_paths": ["src/**"] }]);
    build["task_policy"] = json!({ "managed_tasks": {
        "task_group": "coding", "completion_rule": { "mode": "explicit_complete" },
    } });
    let wf: WorkflowDef = serde_json::from_value(json!({
        "id": "w", "name": "w", "scope": "workspace",
        "nodes": [
            node("start", NodeKind::Start, &system),
            node("plan", NodeKind::Task, &agent),
            build,
            node("end", NodeKind::End, &system),
        ],
        "edges": [
            { "id": "a", "from": "start", "to": "plan" },
            { "id": "b", "from": "plan", "to": "build" },
            { "id": "c", "from": "build", "to": "end" },
            { "id": "r", "from": "build", "to": "plan", "kind": "revision" },
        ],
    }))
    .expect("valid workflow");
    store.save_workflow_draft(&wf).expect("save draft");
    let wf = store
        .publish_workflow(PolicyScope::Workspace, "w")
        .expect("publish");
    let item = work_item("feature");
    let run = start_run("run-1".into(), &item, &wf, BTreeMap::new(), Utc::now()).expect("start");
    store.save_work_item(&item).expect("save item");
    store.save_run(&run).expect("save run");

    let mut open = open(&store);
    finish(&mut open, "plan");
    on_node(&mut open, "build", NodeAction::Start { inputs: vec![] });
    let task: NewTask = serde_json::from_value(json!({
        "id": "t-1", "title": "First", "executor_node_id": "build",
        "target_repo": "app", "target_paths": ["src/**"],
    }))
    .expect("valid task");
    open.create_tasks(&workplace(), "build", None, vec![task], Utc::now())
        .expect("create");
    set_merged(&mut open);
    let mut task = open.required_task("t-1").expect("task").clone();
    task.meta.status = ManagedTaskStatus::Done;
    open.save_task(&task).expect("save task");
    drop(open);
    (tmp, store)
}

fn workplace() -> Workplace {
    Workplace {
        artifacts_dir: "/nowhere".into(),
        repo_roots: BTreeMap::new(),
        session_isolation: EnforcementLevel::Enforced,
    }
}

fn open(store: &IcmStore) -> OpenRun<'_> {
    store.open_run("WI-1", "run-1", WAIT_MS).expect("open")
}

fn set_merged(open: &mut OpenRun<'_>) {
    let execution: RunExecutionState = serde_json::from_value(json!({
        "active": false,
        "tasks": { "t-1": {
            "task_id": "t-1", "status": "merged", "task_exec_attempt": 1, "executor_attempt": 1,
            "repo": "app",
        } },
        "trunks": { "app": {
            "repo": "app", "base_branch": "main", "trunk_branch": "icm/trunk/run-1",
            "merged_tasks": ["t-1"],
        } },
    }))
    .expect("valid execution");
    open.save_execution(execution).expect("save execution");
}

fn run(open: &mut OpenRun<'_>, command: RunCommand) -> Result<()> {
    let applied = open.apply(command, Utc::now())?;
    open.commit(&applied)
}

fn on_node(open: &mut OpenRun<'_>, node_id: &str, action: NodeAction) {
    let latest = open.run.latest_execution(node_id).expect("attempt");
    let command = RunCommand::node(node_id, latest.attempt, action);
    run(open, command).expect(node_id);
}

fn finish(open: &mut OpenRun<'_>, node_id: &str) {
    on_node(open, node_id, NodeAction::Start { inputs: vec![] });
    let action = NodeAction::Complete {
        submission: CompleteNodeInput::default(),
        artifact_digests: BTreeMap::new(),
    };
    on_node(open, node_id, action);
}

/// Sends the work in `build` back to `plan`, and does `plan` again.
fn send_back(open: &mut OpenRun<'_>) {
    let action = NodeAction::Revise {
        target_node_id: "plan".into(),
        reason: "The plan was wrong".into(),
        actor_id: "alice".into(),
    };
    on_node(open, "build", action);
    finish(open, "plan");
}

fn decide(open: &mut OpenRun<'_>, decision: TaskDecision) -> Result<()> {
    let command = RunCommand::DecideTask {
        task_id: "t-1".into(),
        decision,
        actor_id: "alice".into(),
    };
    run(open, command)
}

/// What still has to be resolved before the run can complete.
fn questions<'r>(open: &'r OpenRun<'_>) -> Vec<&'r ReconciliationItem> {
    let items = open.run.reconciliation_items.iter();
    items.filter(|item| !item.resolved).collect()
}

fn status(open: &OpenRun<'_>) -> ManagedTaskStatus {
    open.required_task("t-1").expect("task").meta.status
}

#[test]
fn keeping_merged_work_answers_everything_about_it() {
    let (_tmp, store) = merged_run();
    let mut open = open(&store);
    send_back(&mut open);
    assert_eq!(questions(&open).len(), 1);

    decide(&mut open, TaskDecision::Retain).expect("retain");
    assert_eq!(status(&open), ManagedTaskStatus::Done);
    assert!(questions(&open).is_empty());
    let item = &open.run.reconciliation_items[0];
    assert_eq!(item.resolved_by.as_deref(), Some("alice"));

    finish(&mut open, "build");
    assert_eq!(open.run.status, RunStatus::Completed);
    let stored = store.load_run("WI-1", "run-1").expect("stored");
    assert_eq!(stored, open.run);
}

#[test]
fn doing_merged_work_again_answers_everything_about_it() {
    let (_tmp, store) = merged_run();
    let mut open = open(&store);
    send_back(&mut open);
    decide(&mut open, TaskDecision::Rework).expect("rework");
    assert_eq!(status(&open), ManagedTaskStatus::Open);
    assert!(questions(&open).is_empty());
}

#[test]
fn cancelling_merged_work_asks_what_to_do_with_its_code() {
    let (_tmp, store) = merged_run();
    let mut open = open(&store);
    send_back(&mut open);
    decide(&mut open, TaskDecision::Cancel).expect("cancel");
    assert_eq!(status(&open), ManagedTaskStatus::Cancelled);
    let asked = questions(&open);
    assert_eq!(asked.len(), 1);
    assert_eq!(asked[0].task_id.as_deref(), Some("t-1"));
    assert!(asked[0].description.contains("cancelled"), "{asked:?}");

    finish(&mut open, "build");
    assert_ne!(open.run.status, RunStatus::Completed);
}

#[test]
fn a_task_is_asked_about_once_however_often_the_run_is_sent_back() {
    let (_tmp, store) = merged_run();
    let mut open = open(&store);
    send_back(&mut open);
    send_back(&mut open);
    assert_eq!(questions(&open).len(), 1, "nobody decided in between");
    decide(&mut open, TaskDecision::Cancel).expect("cancel");
    assert_eq!(questions(&open).len(), 1);

    let item_id = questions(&open)[0].id.clone();
    let resolve = RunCommand::ResolveReconciliation {
        item_id,
        actor_id: "alice".into(),
        note: "The code can stay".into(),
    };
    run(&mut open, resolve).expect("resolve");
    send_back(&mut open);
    assert!(questions(&open).is_empty(), "that was answered already");
}

#[test]
fn work_that_was_kept_is_asked_about_again_after_the_next_send_back() {
    let (_tmp, store) = merged_run();
    let mut open = open(&store);
    send_back(&mut open);
    decide(&mut open, TaskDecision::Retain).expect("retain");
    send_back(&mut open);
    assert_eq!(status(&open), ManagedTaskStatus::ReconciliationRequired);
    assert_eq!(questions(&open).len(), 1);
}

#[test]
fn cancelling_a_task_that_is_done_again_asks_about_its_old_code() {
    let (_tmp, store) = merged_run();
    let mut open = open(&store);
    send_back(&mut open);
    decide(&mut open, TaskDecision::Rework).expect("rework");
    let mut execution = open.execution.clone();
    let record = execution.tasks.get_mut("t-1").expect("record");
    record.status = TaskExecStatus::Idle;
    open.save_execution(execution).expect("save");

    let cancel = TaskChanges {
        status: Some(ManagedTaskStatus::Cancelled),
        ..TaskChanges::default()
    };
    open.change_task(&workplace(), "t-1", cancel, Utc::now())
        .expect("cancel");
    assert_eq!(questions(&open).len(), 1);
    let answered = open.run.reconciliation_items.iter().filter(|i| i.resolved);
    assert_eq!(
        answered.count(),
        1,
        "who asked for the rework is still known"
    );
    let ids: BTreeSet<&str> = open
        .run
        .reconciliation_items
        .iter()
        .map(|i| i.id.as_str())
        .collect();
    assert_eq!(ids.len(), 2);
    let stored = store.load_run("WI-1", "run-1").expect("stored");
    assert_eq!(stored, open.run, "the question is stored");
}

#[test]
fn work_reopened_in_a_finished_step_still_holds_the_run() {
    let (_tmp, store) = merged_run();
    let mut open = open(&store);
    send_back(&mut open);
    finish(&mut open, "build");
    assert_eq!(open.run.status, RunStatus::WaitingHuman);
    decide(&mut open, TaskDecision::Rework).expect("rework");
    assert_ne!(open.run.status, RunStatus::Completed);
    assert_eq!(questions(&open).len(), 1);
}

#[test]
fn a_task_that_waits_for_no_decision_cannot_be_decided() {
    let (_tmp, store) = merged_run();
    let mut open = open(&store);
    let refused = decide(&mut open, TaskDecision::Cancel);
    assert!(matches!(refused, Err(IcmError::InvalidTransition(_))));
    assert_eq!(status(&open), ManagedTaskStatus::Done);
}

#[test]
fn work_reopened_in_a_branch_the_run_went_on_without_still_holds_the_run() {
    let (_tmp, store) = merged_run();
    let mut open = open(&store);
    send_back(&mut open);
    // What is left when a join took another branch and gave this one up.
    let build = open.run.latest_execution_mut("build").expect("build");
    build.status = NodeExecStatus::Cancelled;
    build.cancel_reason = Some(CancelReason::JoinSatisfied);
    for edge in open.workflow.edges.iter_mut().filter(|edge| edge.id == "c") {
        open.run
            .edge_states
            .insert(edge.id.clone(), EdgeState::NotTaken);
    }
    decide(&mut open, TaskDecision::Rework).expect("rework");
    assert_eq!(questions(&open).len(), 1);
}
