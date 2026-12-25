//! What creating and changing tasks promises, whoever asks for it.

mod common;

use std::collections::BTreeMap;
use std::fs;

use chrono::Utc;
use common::work_item;
use engineer_icm::engine::start_run;
use engineer_icm::model::{
    EnforcementLevel, ManagedTask, ManagedTaskStatus, NodeExecStatus, NodeKind, PolicyScope,
    RunExecutionState, TaskExecRecord, TaskExecStatus, WorkflowDef,
};
use engineer_icm::{IcmError, IcmStore, NewTask, OpenRun, Result, TaskChanges, Workplace};
use serde_json::{json, Value};
use tempfile::TempDir;

/// A run of `plan > build > end`, where `build` may write below `src` of the repo `app`.
fn planning_run() -> (TempDir, IcmStore) {
    let tmp = TempDir::new().expect("tempdir");
    let store = IcmStore::new(tmp.path().join("global"), tmp.path().join("artifacts"));
    let agent = json!({ "kind": "agent", "runner": "claude" });
    let system = json!({ "kind": "system" });
    let node = |id: &str, kind: NodeKind, participant: &Value| json!({ "id": id, "name": id, "kind": kind, "requires_repo": false, "participant": participant });
    let mut build = node("build", NodeKind::Task, &agent);
    build["profile"] = json!("execution");
    build["targets"] = json!([
        { "repo": "app", "mode": "read_write", "allowed_paths": ["src/**"] },
    ]);
    build["task_policy"] = json!({ "managed_tasks": { "task_group": "coding" } });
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
    (tmp, store)
}

/// These steps read no files, so it does not matter that this place does not exist.
fn workplace() -> Workplace {
    Workplace {
        artifacts_dir: "/nowhere".into(),
        repo_roots: BTreeMap::new(),
        session_isolation: EnforcementLevel::Enforced,
    }
}

fn open(store: &IcmStore) -> OpenRun<'_> {
    store.open_run("WI-1", "run-1", 50).expect("open")
}

fn create(open: &mut OpenRun<'_>, tasks: Value) -> Result<Vec<ManagedTask>> {
    let tasks: Vec<NewTask> = serde_json::from_value(tasks).expect("valid tasks");
    open.create_tasks(&workplace(), "plan", Some(1), tasks, Utc::now())
}

/// Stores what is known about the agent of task `t`.
fn save_record(store: &IcmStore, fields: Value) {
    let mut record = json!({ "task_id": "t", "task_exec_attempt": 1, "executor_attempt": 1 });
    for (key, value) in fields.as_object().expect("fields") {
        record[key] = value.clone();
    }
    let record: TaskExecRecord = serde_json::from_value(record).expect("valid record");
    let execution = RunExecutionState {
        tasks: BTreeMap::from([("t".to_owned(), record)]),
        ..RunExecutionState::default()
    };
    store
        .save_execution_state("WI-1", "run-1", &execution)
        .expect("save execution");
}

fn change(open: &mut OpenRun<'_>, id: &str, changes: Value) -> Result<ManagedTask> {
    let changes: TaskChanges = serde_json::from_value(changes).expect("valid changes");
    open.change_task(&workplace(), id, changes, Utc::now())
}

fn saved_ids(store: &IcmStore) -> Vec<String> {
    let tasks = store.list_managed_tasks("WI-1", "run-1").expect("list");
    tasks.into_iter().map(|t| t.meta.id).collect()
}

#[test]
fn created_tasks_are_stored_with_where_they_came_from() {
    let (_tmp, store) = planning_run();
    let mut run = open(&store);
    let created = create(
        &mut run,
        json!([{ "id": "one", "title": " First " }, { "title": "Second", "depends_on": ["one"] }]),
    )
    .expect("create");
    assert_eq!(created[0].meta.title, "First");
    assert_eq!(created[0].meta.origin_node_id, "plan");
    assert_eq!(created[0].meta.origin_attempt, 1);
    assert!(created[0].meta.auto_work);
    assert_eq!(run.tasks.len(), 2);
    assert_eq!(saved_ids(&store).len(), 2);
}

#[test]
fn tasks_without_an_id_never_share_one() {
    let (_tmp, store) = planning_run();
    let mut run = open(&store);
    for _ in 0..2 {
        create(&mut run, json!([{ "title": "A" }, { "title": "B" }])).expect("create");
    }
    assert_eq!(saved_ids(&store).len(), 4);
}

#[test]
fn nothing_is_created_when_one_task_is_not_allowed() {
    let (_tmp, store) = planning_run();
    let mut run = open(&store);
    let within = json!({
        "id": "taken", "title": "Taken", "task_group": "coding", "target_paths": ["src/a.rs"],
    });
    create(&mut run, json!([within])).expect("create");
    let good = json!({ "id": "good", "title": "Good" });
    let bad = [
        json!({ "title": "  " }),
        json!({ "id": "good", "title": "Same id twice" }),
        json!({ "id": "taken", "title": "Id in use" }),
        json!({ "id": "TAKEN", "title": "Same file on a Mac" }),
        json!({ "id": "Good", "title": "Same file as the one before" }),
        json!({ "id": "../up", "title": "Not an id" }),
        json!({ "title": "Waits for nothing", "depends_on": ["missing"] }),
        json!({ "title": "No such step", "executor_node_id": "missing" }),
        json!({ "title": "Custom without agent", "agent_config": { "mode": "custom" } }),
        json!({ "title": "Other repo", "task_group": "coding", "target_repo": "other" }),
        json!({ "title": "No repo", "task_group": "coding", "target_repo": " " }),
        json!({ "title": "Outside", "task_group": "coding", "target_paths": ["docs/a.md"] }),
    ];
    for task in bad {
        let result = create(&mut run, json!([good, task]));
        assert!(result.is_err(), "{task} was accepted");
        assert_eq!(saved_ids(&store), ["taken"], "{task} left something behind");
        assert_eq!(run.tasks.len(), 1);
    }
}

#[test]
fn a_task_is_refused_when_two_steps_could_run_it() {
    let (_tmp, store) = planning_run();
    let mut run = open(&store);
    let mut twin = run.workflow.required_node("build").expect("build").clone();
    twin.id = "build-too".to_owned();
    run.workflow.nodes.push(twin);
    let unclear = json!([{ "title": "T", "task_group": "coding" }]);
    let message = create(&mut run, unclear).expect_err("refused").to_string();
    assert!(message.contains("executor_node_id"), "{message}");
    let named = json!([{ "title": "T", "task_group": "coding", "executor_node_id": "build" }]);
    create(&mut run, named).expect("named");
}

#[test]
fn a_task_has_to_come_from_a_step_of_the_workflow() {
    let (_tmp, store) = planning_run();
    let task: NewTask = serde_json::from_value(json!({ "title": "Lost" })).expect("valid");
    let result = open(&store).create_tasks(&workplace(), "plam", None, vec![task], Utc::now());
    assert!(matches!(result, Err(IcmError::NotFound(_))), "{result:?}");
}

#[test]
fn spaces_around_a_repo_or_path_do_not_matter() {
    let (_tmp, store) = planning_run();
    let task = json!([{
        "title": "T", "task_group": "coding", "target_repo": " app ", "target_paths": [" src/a.rs "],
    }]);
    let created = create(&mut open(&store), task).expect("create");
    assert_eq!(created[0].meta.target_repo.as_deref(), Some("app"));
    assert_eq!(created[0].meta.target_paths, ["src/a.rs"]);
}

#[test]
fn a_task_for_an_older_attempt_is_refused() {
    let (_tmp, store) = planning_run();
    let task: NewTask = serde_json::from_value(json!({ "title": "Late" })).expect("valid");
    let result = open(&store).create_tasks(&workplace(), "plan", Some(2), vec![task], Utc::now());
    assert!(matches!(result, Err(IcmError::StaleAttempt { .. })));
}

#[test]
fn a_change_touches_only_what_it_names() {
    let (_tmp, store) = planning_run();
    let mut run = open(&store);
    let task = json!([{
        "id": "t", "title": "T", "body": "b", "order": 3, "task_group": "coding",
        "executor_node_id": "build",
    }]);
    create(&mut run, task).expect("create");

    let changed = change(&mut run, "t", json!({ "title": "New" })).expect("change");
    assert_eq!(changed.meta.title, "New");
    assert_eq!((changed.body.as_str(), changed.meta.order), ("b", Some(3)));
    assert_eq!(changed.meta.task_group.as_deref(), Some("coding"));

    let changed = change(&mut run, "t", json!({ "executor_node_id": "" })).expect("change");
    assert_eq!(changed.meta.executor_node_id, None);
    change(&mut run, "t", json!({ "executor_node_id": "build" })).expect("change");

    let cleared = json!({ "order": null, "task_group": null, "executor_node_id": null });
    let changed = change(&mut run, "t", cleared).expect("change");
    assert_eq!((changed.meta.order, changed.meta.task_group), (None, None));
    assert_eq!(changed.meta.executor_node_id, None);
    let stored = store.load_managed_task("WI-1", "run-1", "t").expect("load");
    assert_eq!(stored.meta.order, None);
}

#[test]
fn a_task_somebody_works_on_keeps_its_settings() {
    let (_tmp, store) = planning_run();
    create(&mut open(&store), json!([{ "id": "t", "title": "T" }])).expect("create");
    save_record(&store, json!({ "status": "running" }));
    let result = change(&mut open(&store), "t", json!({ "title": "New" }));
    assert!(matches!(result, Err(IcmError::InvalidTransition(_))));
}

#[test]
fn nothing_can_be_changed_while_the_record_of_running_tasks_is_damaged() {
    let (_tmp, store) = planning_run();
    create(&mut open(&store), json!([{ "id": "t", "title": "T" }])).expect("create");
    let dir = store.run_dir("WI-1", "run-1").expect("run dir");
    fs::write(dir.join("execution_state.yaml"), "tasks: [").expect("damage");
    assert!(store.open_run("WI-1", "run-1", 50).is_err());
}

#[test]
fn only_a_merge_finishes_a_coding_task() {
    let (_tmp, store) = planning_run();
    let mut run = open(&store);
    let tasks = json!([
        { "id": "code", "title": "Code", "task_group": "coding", "target_repo": "app" },
        { "id": "chore", "title": "Chore" },
    ]);
    create(&mut run, tasks).expect("create");
    let done = json!({ "status": "done" });
    assert!(change(&mut run, "code", done.clone()).is_err());
    let chore = change(&mut run, "chore", done).expect("done");
    assert_eq!(chore.meta.status, ManagedTaskStatus::Done);
}

#[test]
fn a_task_an_agent_worked_on_needs_a_merge_even_without_naming_its_repo() {
    let (_tmp, store) = planning_run();
    create(&mut open(&store), json!([{ "id": "t", "title": "T" }])).expect("create");
    save_record(
        &store,
        json!({ "status": "failed", "branch": "icm/run-1/t" }),
    );
    let result = change(&mut open(&store), "t", json!({ "status": "done" }));
    assert!(
        matches!(result, Err(IcmError::InvalidTransition(_))),
        "{result:?}"
    );
}

#[test]
fn a_change_cannot_make_tasks_wait_for_each_other() {
    let (_tmp, store) = planning_run();
    let mut run = open(&store);
    let tasks =
        json!([{ "id": "a", "title": "A" }, { "id": "b", "title": "B", "depends_on": ["a"] }]);
    create(&mut run, tasks).expect("create");
    assert!(change(&mut run, "a", json!({ "depends_on": ["b"] })).is_err());
    let stored = store.load_managed_task("WI-1", "run-1", "a").expect("load");
    assert!(stored.meta.depends_on.is_empty());
}

#[test]
fn moving_a_task_checks_that_the_new_step_may_do_it() {
    let (_tmp, store) = planning_run();
    let mut run = open(&store);
    let task =
        json!([{ "id": "t", "title": "T", "executor_node_id": "build", "target_repo": "app" }]);
    create(&mut run, task).expect("create");
    let result = change(&mut run, "t", json!({ "executor_node_id": "plan" }));
    assert!(
        matches!(result, Err(IcmError::ScopeViolation(_))),
        "{result:?}"
    );
}

#[test]
fn moving_a_task_to_another_group_checks_its_scope_too() {
    let (_tmp, store) = planning_run();
    let mut run = open(&store);
    let task = json!([{ "id": "t", "title": "T", "task_group": "coding", "target_repo": "app" }]);
    create(&mut run, task).expect("create");
    let result = change(&mut run, "t", json!({ "task_group": "writing" }));
    assert!(
        matches!(result, Err(IcmError::ScopeViolation(_))),
        "{result:?}"
    );
}

#[test]
fn a_started_step_keeps_its_context_when_things_change_around_it() {
    let (_tmp, store) = planning_run();
    let mut run = open(&store);
    let started = run
        .start_node(&workplace(), "plan", 1, Utc::now())
        .expect("start");
    let mut changed = run.workflow.required_node("plan").expect("plan").clone();
    changed.targets = run
        .workflow
        .required_node("build")
        .expect("build")
        .targets
        .clone();
    let context = |attempt| {
        store
            .node_context(&workplace(), &run.run, &changed, attempt, Utc::now())
            .expect("context")
    };
    assert_eq!(context(1), started);
    assert_eq!(
        context(2).targets.len(),
        1,
        "not started, so worked out now"
    );
}

#[test]
fn starting_a_step_keeps_what_it_was_started_with() {
    let (_tmp, store) = planning_run();
    let mut run = open(&store);
    let snapshot = run
        .start_node(&workplace(), "plan", 1, Utc::now())
        .expect("start");
    assert_eq!(
        run.run.latest_execution("plan").expect("plan").status,
        NodeExecStatus::Running
    );
    let stored = store
        .load_context_snapshot("WI-1", "run-1", "plan", 1)
        .expect("load");
    assert_eq!(stored, snapshot);
    let again = run.start_node(&workplace(), "plan", 1, Utc::now());
    assert!(matches!(again, Err(IcmError::InvalidTransition(_))));
}

/// Stores task `t` with this status, and its agent as somebody who already merged the work.
fn save_merged(store: &IcmStore, status: ManagedTaskStatus) {
    let mut run = open(store);
    let created = create(&mut run, json!([{ "id": "t", "title": "T", "body": "b" }]));
    let mut task = created.expect("create").remove(0);
    task.meta.status = status;
    run.save_task(&task).expect("save task");
    drop(run);
    save_record(
        store,
        json!({ "status": "merged", "branch": "icm/run-1/t" }),
    );
}

#[test]
fn a_failed_task_is_open_again_and_says_why() {
    let (_tmp, store) = planning_run();
    create(
        &mut open(&store),
        json!([{ "id": "t", "title": "T", "body": "b" }]),
    )
    .expect("create");
    let failed = open(&store).fail_task("t", "build", 1, "two tests fail", Utc::now());
    let failed = failed.expect("fail");
    assert_eq!(failed.meta.status, ManagedTaskStatus::Open);
    assert!(failed.body.starts_with("b\n\n### "), "{}", failed.body);
    assert!(failed.body.contains("two tests fail"));
    let record = &open(&store).execution.tasks["t"];
    assert_eq!(record.status, TaskExecStatus::Failed);
    assert_eq!(record.last_error.as_deref(), Some("two tests fail"));
}

#[test]
fn a_merged_task_is_not_opened_again_without_sending_work_back() {
    let (_tmp, store) = planning_run();
    save_merged(&store, ManagedTaskStatus::Done);
    let mut run = open(&store);
    let refused = [
        run.fail_task("t", "build", 1, "broken", Utc::now()),
        change(&mut run, "t", json!({ "status": "open" })),
        change(&mut run, "t", json!({ "status": "cancelled" })),
    ];
    for result in refused {
        let message = result.expect_err("refused").to_string();
        assert!(message.contains("already merged"), "{message}");
    }
    let stored = store.load_managed_task("WI-1", "run-1", "t").expect("load");
    assert_eq!(
        (stored.meta.status, stored.body.as_str()),
        (ManagedTaskStatus::Done, "b")
    );
    assert_eq!(run.execution.tasks["t"].status, TaskExecStatus::Merged);
}

#[test]
fn failing_a_task_does_not_answer_for_the_person_who_has_to_reconcile_it() {
    let (_tmp, store) = planning_run();
    save_merged(&store, ManagedTaskStatus::ReconciliationRequired);
    let result = open(&store).fail_task("t", "build", 1, "broken", Utc::now());
    let message = result.expect_err("refused").to_string();
    assert!(message.contains("reconciled"), "{message}");
}

#[test]
fn a_task_cannot_be_failed_while_its_agent_works_on_it() {
    let (_tmp, store) = planning_run();
    create(&mut open(&store), json!([{ "id": "t", "title": "T" }])).expect("create");
    save_record(&store, json!({ "status": "running" }));
    let result = open(&store).fail_task("t", "build", 1, "broken", Utc::now());
    let message = result.expect_err("refused").to_string();
    assert!(message.contains("running"), "{message}");
}

#[test]
fn a_cancelled_task_with_merged_work_stays_cancelled() {
    let (_tmp, store) = planning_run();
    save_merged(&store, ManagedTaskStatus::Cancelled);
    let result = change(&mut open(&store), "t", json!({ "status": "open" }));
    let message = result.expect_err("refused").to_string();
    assert!(message.contains("create a new task"), "{message}");
}

#[test]
fn a_merged_task_that_an_older_version_left_open_can_be_settled() {
    for status in ["done", "cancelled"] {
        let (_tmp, store) = planning_run();
        save_merged(&store, ManagedTaskStatus::Open);
        let changed = change(&mut open(&store), "t", json!({ "status": status }));
        let expected: ManagedTaskStatus = serde_json::from_value(json!(status)).expect("status");
        assert_eq!(changed.expect(status).meta.status, expected);
    }
}
