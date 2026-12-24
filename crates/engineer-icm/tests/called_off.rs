//! Which attempts no longer count, and finding runs whose files are damaged. The server uses both
//! to decide which agents to stop.

mod common;

use std::collections::BTreeMap;
use std::fs;

use chrono::Utc;
use common::{
    cancel_node, complete_node, fail_node, reopen_node, request_revision, retry_node, start_node,
    work_item,
};
use engineer_icm::engine::{start_run, CompleteNodeInput};
use engineer_icm::model::{RunExecutionState, WorkflowDef, WorkflowRun};
use engineer_icm::IcmStore;
use serde_json::json;
use tempfile::TempDir;

/// `start > spec > dev > end`, where `dev` can send work back to `spec`, with `spec` started.
fn spec_and_dev() -> (WorkflowDef, WorkflowRun) {
    let node = |id: &str, kind: &str| json!({ "id": id, "name": id, "kind": { "type": kind }, "requires_repo": false });
    let wf: WorkflowDef = serde_json::from_value(json!({
        "id": "w", "name": "w", "scope": "workspace", "version": 1,
        "nodes": [node("start", "start"), node("spec", "task"), node("dev", "task"), node("end", "end")],
        "edges": [
            { "id": "a", "from": "start", "to": "spec" },
            { "id": "b", "from": "spec", "to": "dev" },
            { "id": "c", "from": "dev", "to": "end" },
            { "id": "back", "from": "dev", "to": "spec", "kind": "revision" },
        ],
    }))
    .expect("valid workflow");
    let item = work_item("feature");
    let mut run =
        start_run("run-1".into(), &item, &wf, BTreeMap::new(), Utc::now()).expect("start");
    start_node(&mut run, &wf, "spec", 1, &[], Utc::now()).expect("start spec");
    (wf, run)
}

fn finish(run: &mut WorkflowRun, wf: &WorkflowDef, node_id: &str, attempt: u32) {
    let submission = CompleteNodeInput {
        outcome: "ok".into(),
        data: BTreeMap::new(),
        actor_id: None,
        actor_role: None,
        summary: String::new(),
    };
    let item = work_item("feature");
    let none = BTreeMap::new();
    let now = Utc::now();
    complete_node(
        run,
        wf,
        &item,
        &[],
        node_id,
        attempt,
        submission,
        &none,
        now,
    )
    .expect("finish");
}

fn send_back_to_spec(run: &mut WorkflowRun, wf: &WorkflowDef, attempt: u32) {
    let nothing = RunExecutionState::default();
    let (why, who) = ("unclear".into(), "ada".into());
    let now = Utc::now();
    request_revision(
        run,
        wf,
        &mut [],
        &nothing,
        "dev",
        attempt,
        "spec",
        why,
        who,
        now,
    )
    .expect("send back");
}

#[test]
fn sending_work_back_calls_off_the_attempts_it_replaces() {
    let (wf, mut run) = spec_and_dev();
    assert!(!run.is_called_off("spec", 1));
    finish(&mut run, &wf, "spec", 1);
    start_node(&mut run, &wf, "dev", 1, &[], Utc::now()).expect("start dev");
    assert!(
        !run.is_called_off("spec", 1),
        "finished work is not called off"
    );

    send_back_to_spec(&mut run, &wf, 1);
    assert!(run.is_called_off("spec", 1));
    assert!(run.is_called_off("dev", 1));
    assert!(!run.is_called_off("spec", 2));
    assert!(!run.is_called_off("dev", 7), "an unknown attempt");
}

#[test]
fn a_retry_continues_a_failed_attempt_but_not_a_cancelled_one() {
    let (wf, mut run) = spec_and_dev();
    cancel_node(&mut run, &wf, "spec", 1, Utc::now()).expect("cancel");
    assert!(run.is_called_off("spec", 1));
    retry_node(&mut run, &wf, "spec", 1, Utc::now()).expect("retry");
    assert!(run.is_called_off("spec", 1));
    assert!(!run.is_called_off("spec", 2));

    // The tasks of a failed attempt carry on in the next one, so their agents may too.
    start_node(&mut run, &wf, "spec", 2, &[], Utc::now()).expect("start");
    fail_node(&mut run, &wf, "spec", 2, "broke".into(), Utc::now()).expect("fail");
    retry_node(&mut run, &wf, "spec", 2, Utc::now()).expect("retry");
    assert!(!run.is_called_off("spec", 2));

    start_node(&mut run, &wf, "spec", 3, &[], Utc::now()).expect("start");
    finish(&mut run, &wf, "spec", 3);
    start_node(&mut run, &wf, "dev", 1, &[], Utc::now()).expect("start dev");
    assert!(!run.is_called_off("spec", 2));
    send_back_to_spec(&mut run, &wf, 1);
    assert!(run.is_called_off("spec", 2), "sent back with its retry");
}

#[test]
fn reopening_a_step_continues_its_work_until_that_is_sent_back() {
    let (wf, mut run) = spec_and_dev();
    finish(&mut run, &wf, "spec", 1);
    reopen_node(&mut run, &wf, "spec", 1, Utc::now()).expect("reopen");
    assert!(!run.is_called_off("spec", 1));

    start_node(&mut run, &wf, "spec", 2, &[], Utc::now()).expect("start");
    finish(&mut run, &wf, "spec", 2);
    start_node(&mut run, &wf, "dev", 1, &[], Utc::now()).expect("start dev");
    send_back_to_spec(&mut run, &wf, 1);
    assert!(run.is_called_off("spec", 1));
    assert!(run.is_called_off("spec", 2));
    assert!(!run.is_called_off("spec", 3));
}

#[test]
fn every_run_is_found_even_beside_damaged_files() {
    let tmp = TempDir::new().expect("tempdir");
    let store = IcmStore::new(tmp.path().join("global"), tmp.path().join("artifacts"));
    assert!(store.work_item_ids().expect("no items yet").is_empty());

    let (_, run) = spec_and_dev();
    store.save_work_item(&work_item("feature")).expect("item");
    store.save_run(&run).expect("run");
    let damaged = store.run_dir("damaged", "run-9").expect("dir");
    fs::create_dir_all(&damaged).expect("mkdir");
    fs::write(damaged.join("run.yaml"), "id: [").expect("write");
    let item_dir = store.work_item_dir("damaged").expect("dir");
    fs::write(item_dir.join("work_item.yaml"), "id: [").expect("write");
    let root = item_dir.parent().expect("root");
    fs::write(root.join(".DS_Store"), "").expect("write");
    fs::create_dir_all(root.join("..hidden")).expect("mkdir");

    assert!(store.list_work_items().is_err());
    assert_eq!(store.work_item_ids().expect("ids"), ["WI-1", "damaged"]);
    assert_eq!(store.run_ids("damaged").expect("ids"), ["run-9"]);
    assert_eq!(store.run_ids("WI-1").expect("ids"), ["run-1"]);
}
