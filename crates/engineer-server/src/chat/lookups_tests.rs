use std::path::Path;

use chrono::Utc;
use engineer_icm::model::{ContextSnapshot, WorkflowRun};
use engineer_icm::store::IcmStore;
use serde_json::{json, Value};
use tempfile::TempDir;

use super::*;

/// The run `run-1` of `wi-1`: `plan` is finished, `build` is `status`, and `check` is ready.
fn saved_run(artifacts: &Path, status: &str) -> IcmStore {
    let now = Utc::now();
    let run: WorkflowRun = serde_json::from_value(json!({
        "id": "run-1", "work_item_id": "wi-1", "workflow_id": "w", "workflow_scope": "workspace",
        "workflow_version": 1, "epoch": 1, "created_at": now, "updated_at": now,
        "executions": [
            { "node_id": "plan", "attempt": 1, "epoch": 1, "status": "completed" },
            { "node_id": "build", "attempt": 1, "epoch": 1, "status": status },
            { "node_id": "check", "attempt": 1, "epoch": 1, "status": "ready" },
        ],
    }))
    .unwrap();
    let store = IcmStore::new(artifacts.join("global"), artifacts);
    store.save_run(&run).unwrap();
    store
}

/// Starting a step saves the context it starts with.
fn save_start_of_build(store: &IcmStore) {
    let context: ContextSnapshot = serde_json::from_value(json!({
        "node_id": "build", "attempt": 1, "epoch": 1, "fresh_session": true,
        "session_isolation": "enforced", "resolved_at": Utc::now(),
    }))
    .unwrap();
    store
        .save_context_snapshot("wi-1", "run-1", "build", 1, &context)
        .unwrap();
}

/// What an agent of the step `build` may look up.
fn of_build(artifacts: &Path, status: &str) -> Lookups {
    let store = saved_run(artifacts, status);
    save_start_of_build(&store);
    let run_dir = store.run_dir("wi-1", "run-1").unwrap();
    Lookups::new("demo", "wi-1", Some("build"), &run_dir, artifacts)
}

fn about(node_id: &str) -> Value {
    json!({ "work_item_id": "wi-1", "run_id": "run-1", "node_id": node_id })
}

fn with(mut input: Value, name: &str, value: &str) -> Value {
    input[name] = json!(value);
    input
}

const ABOUT_ONE_STEP: [&str; 2] = ["icm_get_node_context", "icm_read_reference"];

#[test]
fn an_agent_reads_the_assignment_and_documents_of_its_own_step() {
    let tmp = TempDir::new().unwrap();
    let lookups = of_build(tmp.path(), "running");
    for tool in ABOUT_ONE_STEP {
        assert!(lookups.allow(tool, &about("build")), "{tool}");
        assert!(lookups.allow(tool, &with(about("build"), "workspace", "demo")));
    }
}

#[test]
fn everything_about_another_step_run_item_or_workspace_needs_approval() {
    let tmp = TempDir::new().unwrap();
    let lookups = of_build(tmp.path(), "running");
    for tool in ABOUT_ONE_STEP {
        for input in [
            about("plan"),
            about("check"),
            with(about("build"), "run_id", "run-2"),
            with(about("build"), "work_item_id", "wi-2"),
            with(about("build"), "workspace", "other"),
            json!({ "node_id": "build" }),
            json!({ "work_item_id": "wi-1", "run_id": "run-1", "node_id": ["build"] }),
            Value::Null,
        ] {
            assert!(!lookups.allow(tool, &input), "{tool} {input}");
        }
    }
}

/// Asking for the assignment of a step that has not started yet starts it.
#[test]
fn starting_a_step_needs_approval() {
    let tmp = TempDir::new().unwrap();
    for status in ["ready", "blocked"] {
        let lookups = of_build(tmp.path(), status);
        assert!(!lookups.allow("icm_get_node_context", &about("build")));
    }
    for status in ["running", "waiting_human", "awaiting_approval", "completed"] {
        let lookups = of_build(tmp.path(), status);
        assert!(lookups.allow("icm_get_node_context", &about("build")));
    }
}

/// Its context would be worked out now, which writes files.
#[test]
fn a_step_that_never_started_needs_approval() {
    for status in ["pending", "running", "cancelled", "superseded", "skipped"] {
        let tmp = TempDir::new().unwrap();
        let store = saved_run(tmp.path(), status);
        let run_dir = store.run_dir("wi-1", "run-1").unwrap();
        let lookups = Lookups::new("demo", "wi-1", Some("build"), &run_dir, tmp.path());
        assert!(
            !lookups.allow("icm_get_node_context", &about("build")),
            "{status}"
        );
    }
}

#[test]
fn a_run_that_cannot_be_read_approves_nothing_about_its_steps() {
    let tmp = TempDir::new().unwrap();
    let lookups = of_build(tmp.path(), "running");
    let run_file = tmp.path().join("icm/work-items/wi-1/runs/run-1/run.yaml");
    std::fs::write(run_file, "not a run").unwrap();
    assert!(!lookups.allow("icm_get_node_context", &about("build")));
}

#[test]
fn any_chat_may_list_runs_and_propose_items_in_its_own_workspace() {
    let tmp = TempDir::new().unwrap();
    let chat = Lookups::new("demo", "__workspace__", None, tmp.path(), tmp.path());
    for tool in ["icm_list_runs", "icm_propose_work_items"] {
        assert!(chat.allow(tool, &json!({})), "{tool}");
        assert!(chat.allow(tool, &json!({ "workspace": "demo" })), "{tool}");
        assert!(
            !chat.allow(tool, &json!({ "workspace": "other" })),
            "{tool}"
        );
        assert!(!chat.allow(tool, &json!({ "workspace": 7 })), "{tool}");
    }
    for tool in ABOUT_ONE_STEP {
        assert!(!chat.allow(tool, &about("build")), "{tool}");
    }
}

/// A board item has stages as well, but no run.
#[test]
fn a_board_item_has_no_step_to_read() {
    let tmp = TempDir::new().unwrap();
    saved_run(tmp.path(), "running");
    let item_dir = tmp.path().join("active-work/run-1");
    let chat = Lookups::new("demo", "wi-1", Some("build"), &item_dir, tmp.path());
    assert!(!chat.allow("icm_get_node_context", &about("build")));
}

#[test]
fn tools_that_change_something_need_approval() {
    let tmp = TempDir::new().unwrap();
    let lookups = of_build(tmp.path(), "running");
    for tool in [
        "icm_submit_artifact",
        "icm_update_internal_task",
        "icm_create_managed_tasks",
        "icm_update_managed_task",
        "icm_request_human_input",
        "icm_complete_node",
        "icm_request_revision",
        "icm_run_verification",
        "icm_fail_managed_task",
        "query_sql",
        "mcp__engineer__icm_list_runs",
        "ICM_LIST_RUNS",
        "",
    ] {
        assert!(!lookups.allow(tool, &about("build")), "{tool}");
    }
}
