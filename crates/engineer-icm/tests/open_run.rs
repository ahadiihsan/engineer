//! What a run opened for a change promises about its files.

mod common;

use std::collections::BTreeMap;
use std::fs;

use chrono::Utc;
use common::work_item;
use engineer_icm::engine::{start_run, CompleteNodeInput, NodeAction, RunCommand};
use engineer_icm::model::{
    NodeExecStatus, NodeKind, PolicyScope, RunExecutionState, RunStatus, WorkflowDef,
};
use engineer_icm::{IcmError, IcmStore};
use serde_json::json;
use tempfile::TempDir;

const WAIT_MS: u64 = 50;

/// A store with one run of `start > work > end`, whose step is ready.
fn stored_run() -> (TempDir, IcmStore) {
    let tmp = TempDir::new().expect("tempdir");
    let store = IcmStore::new(tmp.path().join("global"), tmp.path().join("artifacts"));
    let node = |id: &str, kind: NodeKind, participant: serde_json::Value| json!({ "id": id, "name": id, "kind": kind, "requires_repo": false, "participant": participant });
    let system = json!({ "kind": "system" });
    let wf: WorkflowDef = serde_json::from_value(json!({
        "id": "w", "name": "w", "scope": "workspace",
        "nodes": [
            node("start", NodeKind::Start, system.clone()),
            node("work", NodeKind::Task, json!({ "kind": "agent", "runner": "claude" })),
            node("end", NodeKind::End, system),
        ],
        "edges": [
            { "id": "a", "from": "start", "to": "work" },
            { "id": "b", "from": "work", "to": "end" },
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
    store
        .save_execution_state(&item.id, &run.id, &RunExecutionState::default())
        .expect("save execution");
    (tmp, store)
}

#[test]
fn nobody_else_can_open_a_run_that_is_being_changed() {
    let (_tmp, store) = stored_run();
    let open = store.open_run("WI-1", "run-1", WAIT_MS).expect("open");
    assert!(matches!(
        store.open_run("WI-1", "run-1", WAIT_MS),
        Err(IcmError::LockBusy(_))
    ));
    drop(open);
    assert!(store.open_run("WI-1", "run-1", WAIT_MS).is_ok());
}

#[test]
fn a_command_changes_nothing_until_it_is_committed() {
    let (_tmp, store) = stored_run();
    let mut open = store.open_run("WI-1", "run-1", WAIT_MS).expect("open");
    let before = open.run.clone();
    let start = RunCommand::node("work", 1, NodeAction::Start { inputs: vec![] });
    let applied = open.apply(start, Utc::now()).expect("start");
    assert_eq!(open.run, before);
    assert_eq!(store.load_run("WI-1", "run-1").expect("load"), before);

    open.commit(&applied).expect("commit");
    assert_eq!(open.run, applied.run);
    assert_eq!(store.load_run("WI-1", "run-1").expect("load"), applied.run);
}

#[test]
fn a_result_that_cannot_be_stored_leaves_the_step_open() {
    let (_tmp, store) = stored_run();
    let mut open = store.open_run("WI-1", "run-1", WAIT_MS).expect("open");
    let start = RunCommand::node("work", 1, NodeAction::Start { inputs: vec![] });
    let applied = open.apply(start, Utc::now()).expect("start");
    open.commit(&applied).expect("commit");
    store
        .write_artifact("WI-1", "run-1", "work", 1, "notes.md", b"done")
        .expect("write");
    let applied = open
        .complete("work", 1, CompleteNodeInput::default(), Utc::now())
        .expect("complete");
    let (_, _, result) = applied.recorded_result().expect("a result");
    assert!(result.artifact_digests.contains_key("notes.md"));

    // A folder in the way of the result file makes the write fail.
    let attempt_dir = store
        .attempt_dir("WI-1", "run-1", "work", 1)
        .expect("attempt dir");
    let result_file = attempt_dir.join("result.yaml");
    fs::create_dir_all(result_file.join("in-the-way")).expect("block the file");
    assert!(open.commit(&applied).is_err());
    let stored = store.load_run("WI-1", "run-1").expect("load");
    assert_eq!(
        stored.latest_execution("work").expect("work").status,
        NodeExecStatus::Running
    );

    fs::remove_dir_all(&result_file).expect("clear the way");
    open.commit(&applied).expect("the same command again");
    let stored = store.load_run("WI-1", "run-1").expect("load");
    assert_eq!(stored.status, RunStatus::Completed);
}
