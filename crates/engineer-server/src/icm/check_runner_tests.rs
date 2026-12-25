//! When ecplane checks merged work by itself, and what a person gets to see of it.

use std::fs;
use std::path::PathBuf;
use std::time::Duration;

use axum::http::StatusCode;
use engineer_icm::model::{ManagedTaskStatus, NodeExecStatus};
use serde_json::{json, Value};

use crate::icm::git::{branch_commit, run_trunk_branch, task_worktree_dir};
use crate::icm::handlers_tasks::tests::{
    create_build_task, run_url, seed_exec_workflow_and_run, seed_task_branch_with_files, send_json,
    setup_task_env, TaskTestEnv,
};
use crate::load_ws;

struct Checked {
    env: TaskTestEnv,
    work_item_id: String,
    run_id: String,
}

impl Checked {
    /// A run whose step `build` has the tasks `t-1` to `t-<count>`, none of them merged.
    async fn new(command: Option<&str>, is_automatic: bool, task_count: u32) -> Self {
        let env = setup_task_env();
        let mut ws = load_ws(&env.state, &env.ws_id).expect("ws");
        ws.targets[0].verify_cmd = command.map(str::to_owned);
        ws.dev_execution.check_automatically = is_automatic;
        ws.save().expect("save workspace");
        let (work_item_id, run_id) = seed_exec_workflow_and_run(&env, false).await;
        for number in 1..=task_count {
            let file = format!("src/{number}.rs");
            create_build_task(&env, &run_id, &format!("t-{number}"), json!([file])).await;
        }
        Self {
            env,
            work_item_id,
            run_id,
        }
    }

    async fn send(&self, method: &str, path: &str, body: Value) -> (StatusCode, Value) {
        let uri = run_url(&self.env, &self.run_id, path);
        send_json(&self.env.router, method, &uri, Some(body)).await
    }

    /// Merges a task that adds `src/<number>.rs`, and returns the run as the page gets it.
    async fn merge(&self, number: u32) -> Value {
        let (id, file) = (format!("t-{number}"), format!("src/{number}.rs"));
        let files = [(file.as_str(), "pub fn new() {}\n")];
        let (item, run) = (&self.work_item_id, &self.run_id);
        seed_task_branch_with_files(&self.env, item, run, &id, &files, 1);
        let body = json!({
            "expected_attempt": 1, "expected_task_exec_attempt": 1,
            "actor_id": "alice", "actor_role": "lead",
        });
        let (status, reply) = self.send("POST", &format!("tasks/{id}/merge"), body).await;
        assert_eq!(status, StatusCode::OK, "merge: {reply}");
        reply["run"].clone()
    }

    async fn detail(&self) -> Value {
        let uri = run_url(&self.env, &self.run_id, "");
        let uri = uri.trim_end_matches('/');
        send_json(&self.env.router, "GET", uri, None).await.1
    }

    async fn state(&self) -> String {
        let detail = self.detail().await;
        detail["trunk_checks"]["app"]
            .as_str()
            .expect("a check state")
            .to_owned()
    }

    /// Waits until no check runs, and returns what the last one recorded.
    async fn result(&self) -> Value {
        for _ in 0..200 {
            if self.state().await != "running" {
                return self.detail().await["execution_state"]["trunks"]["app"]["verification"]
                    .clone();
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("the check never ended");
    }

    fn trunk_commit(&self) -> String {
        branch_commit(&self.env.repo, &run_trunk_branch(&self.run_id)).expect("trunk")
    }

    /// A file outside the repository that a check command can wait for.
    fn signal(&self) -> PathBuf {
        self.env.repo.parent().expect("parent").join("go")
    }
}

#[tokio::test]
async fn merged_work_is_checked_once_nothing_is_left_to_merge() {
    let run = Checked::new(Some("echo looked; test -f src/2.rs"), true, 2).await;
    run.merge(1).await;
    assert_eq!(run.state().await, "not_checked", "a task is still open");

    let page = run.merge(2).await;
    assert_ne!(page["trunk_checks"]["app"], "not_checked");
    let result = run.result().await;
    assert_eq!(run.state().await, "passed");
    assert_eq!(result["commit"], run.trunk_commit());
    assert_eq!(result["output"], "looked");
}

#[tokio::test]
async fn cancelling_the_last_open_task_starts_the_check_too() {
    let run = Checked::new(Some("true"), true, 2).await;
    run.merge(1).await;
    let (status, reply) = run
        .send("PATCH", "tasks/t-2", json!({ "status": "cancelled" }))
        .await;
    assert_eq!(status, StatusCode::OK, "{reply}");
    run.result().await;
    assert_eq!(run.state().await, "passed");
}

#[tokio::test]
async fn a_failed_check_says_why_and_is_not_repeated_by_itself() {
    let run = Checked::new(Some("echo tried; echo broken >&2; exit 4"), true, 1).await;
    run.merge(1).await;
    let result = run.result().await;
    assert_eq!(run.state().await, "failed");
    assert_eq!(result["exit_code"], 4);
    assert!(result["output"]
        .as_str()
        .expect("output")
        .contains("broken"));

    // Any change to the run looks for checks that are due.
    let task = json!({ "title": "Another name" });
    run.send("PATCH", "tasks/t-1", task).await;
    assert_eq!(run.state().await, "failed");
    assert_eq!(run.result().await["checked_at"], result["checked_at"]);
}

#[tokio::test]
async fn without_the_setting_a_check_only_runs_when_somebody_asks() {
    let run = Checked::new(Some("true"), false, 1).await;
    run.merge(1).await;
    assert_eq!(run.state().await, "not_checked");

    let (status, page) = run.send("POST", "trunks/app/check", json!({})).await;
    assert_eq!(status, StatusCode::OK, "{page}");
    run.result().await;
    assert_eq!(run.state().await, "passed");
}

#[tokio::test]
async fn a_repository_without_a_command_says_so_from_the_start() {
    let run = Checked::new(None, true, 1).await;
    run.merge(1).await;
    assert_eq!(run.state().await, "no_command");
    let (status, reply) = run.send("POST", "trunks/app/check", json!({})).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert!(reply.to_string().contains("no check command"), "{reply}");
    let (status, _) = run.send("POST", "trunks/other/check", json!({})).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn work_merged_during_a_check_is_checked_as_well() {
    let run = Checked::new(None, false, 2).await;
    let mut ws = load_ws(&run.env.state, &run.env.ws_id).expect("ws");
    let signal = run.signal();
    ws.targets[0].verify_cmd = Some(format!(
        "while [ ! -e '{}' ]; do sleep 0.05; done; test -f src/2.rs",
        signal.display()
    ));
    ws.dev_execution.require_passing_check = true;
    ws.save().expect("save");

    run.merge(1).await;
    run.send("POST", "trunks/app/check", json!({})).await;
    assert_eq!(run.state().await, "running");
    let integrate = json!({ "mode": "merge", "actor_id": "alice" });
    let (status, reply) = run
        .send("POST", "trunks/app/integrate", integrate.clone())
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert!(reply.to_string().contains("being checked"), "{reply}");

    run.merge(2).await;
    assert_eq!(run.state().await, "running", "merging does not wait for it");
    fs::write(signal, "").expect("signal");
    let result = run.result().await;
    assert_eq!(result["outcome"], "passed");
    assert_eq!(result["commit"], run.trunk_commit());
    let (status, reply) = run.send("POST", "trunks/app/integrate", integrate).await;
    assert_eq!(status, StatusCode::OK, "{reply}");
}

#[tokio::test]
async fn looking_at_a_run_starts_a_check_that_became_due_elsewhere() {
    let run = Checked::new(Some("true"), true, 2).await;
    run.merge(1).await;
    // An agent cancels the last open task through its own process.
    let ws = load_ws(&run.env.state, &run.env.ws_id).expect("ws");
    let config = &run.env.state.global_config_path;
    let store = run.env.state.icm.store_for(config, &ws);
    let (item, id) = (&run.work_item_id, &run.run_id);
    let mut task = store.load_managed_task(item, id, "t-2").expect("task");
    task.meta.status = ManagedTaskStatus::Cancelled;
    store.save_managed_task(item, id, &task).expect("save");

    assert_ne!(run.state().await, "not_checked");
    run.result().await;
    assert_eq!(run.state().await, "passed");
}

#[tokio::test]
async fn a_result_only_counts_for_the_command_that_gave_it() {
    let run = Checked::new(Some("true"), true, 1).await;
    run.merge(1).await;
    run.result().await;
    assert_eq!(run.state().await, "passed");
    for (command, state) in [(Some("exit 1"), "outdated"), (None, "no_command")] {
        let mut ws = load_ws(&run.env.state, &run.env.ws_id).expect("ws");
        ws.targets[0].verify_cmd = command.map(str::to_owned);
        ws.save().expect("save");
        assert_eq!(run.state().await, state);
    }
}

#[tokio::test]
async fn reworked_code_starts_from_the_trunk_and_is_checked_again() {
    let run = Checked::new(Some("grep -q better src/1.rs && test -f src/2.rs"), true, 2).await;
    run.merge(1).await;
    run.merge(2).await;
    run.result().await;
    assert_eq!(run.state().await, "failed");

    let ws = load_ws(&run.env.state, &run.env.ws_id).expect("ws");
    let config = &run.env.state.global_config_path;
    let store = run.env.state.icm.store_for(config, &ws);
    let (item, id) = (&run.work_item_id, &run.run_id);
    let mut task = store.load_managed_task(item, id, "t-1").expect("task");
    task.meta.status = ManagedTaskStatus::ReconciliationRequired;
    store.save_managed_task(item, id, &task).expect("save");
    let mut state = store.load_run(item, id).expect("run");
    let build = state.latest_execution_mut("build").expect("build");
    build.status = NodeExecStatus::Running;
    store.save_run(&state).expect("save");

    let rework = json!({ "action": "rework", "actor_id": "alice" });
    let (status, reply) = run.send("POST", "tasks/t-1/reconcile", rework).await;
    assert_eq!(status, StatusCode::OK, "{reply}");
    let files = [("src/1.rs", "pub fn better() {}\n")];
    seed_task_branch_with_files(&run.env, item, id, "t-1", &files, 2);
    let worktree = task_worktree_dir(&run.env.repo, id, "t-1");
    assert!(worktree.join("src/2.rs").exists(), "it lacks merged work");

    let body = json!({
        "expected_attempt": 1, "expected_task_exec_attempt": 2,
        "actor_id": "alice", "actor_role": "lead",
    });
    let (status, reply) = run.send("POST", "tasks/t-1/merge", body).await;
    assert_eq!(status, StatusCode::OK, "{reply}");
    run.result().await;
    assert_eq!(run.state().await, "passed");
    let old = format!("icm/{id}/t-1-merged-1");
    assert!(
        branch_commit(&run.env.repo, &old).is_ok(),
        "old work is lost"
    );
}

#[tokio::test]
async fn checks_end_without_a_result_when_ecplane_stops() {
    let run = Checked::new(Some("sleep 60"), true, 1).await;
    run.merge(1).await;
    assert_eq!(run.state().await, "running");
    run.env.state.icm.checks.stop().await;
    assert_eq!(run.state().await, "not_checked");
    assert_eq!(run.result().await, Value::Null);
    let worktrees = std::process::Command::new("git")
        .args(["worktree", "list"])
        .current_dir(&run.env.repo)
        .output()
        .expect("git");
    let listed = String::from_utf8_lossy(&worktrees.stdout).lines().count();
    assert_eq!(listed, 1, "the copy of the code is gone");
}
