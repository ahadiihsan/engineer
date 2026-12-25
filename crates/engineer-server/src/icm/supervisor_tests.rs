//! What happens to the agents of a run when the run changes, whoever changed it.

use std::fs;
use std::future::Future;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::body::{to_bytes, Body};
use axum::http::{header, Request, StatusCode};
use chrono::Utc;
use engineer_core::config::{init_workspace, WorkspaceConfig};
use engineer_icm::engine::{start_run, CompleteNodeInput, NodeAction, RunCommand};
use engineer_icm::model::{
    ManagedTaskStatus, NodeExecStatus, PolicyScope, RunExecutionState, TaskExecRecord,
    TaskExecStatus, WorkflowDef,
};
use engineer_icm::{IcmStore, NewTask, OpenRun, TaskChanges};
use serde_json::{json, Value};
use tempfile::TempDir;
use tokio::sync::broadcast;
use tower::ServiceExt as _;

use crate::chat::test_support::{chat_in_a_turn, end_turn};
use crate::icm::chat_sessions::AgentChoice;
use crate::icm::git::task_worktree_dir;
use crate::icm::recover_interrupted_tasks;
use crate::icm::supervisor::{register_agent, schedule, Agent, AgentGuard, RunKey, Schedule};
use crate::icm::task_turns::{follow_task_session, TaskSession};
use crate::icm::workplace_of;
use crate::AppState;

const WAIT_MS: u64 = 5_000;

struct Env {
    tmp: TempDir,
    state: Arc<AppState>,
    ws: WorkspaceConfig,
    key: RunKey,
}

/// `start > spec > split > {build, review} > first one wins > end`, with `build` and `review`
/// started. Both can send work back to `spec`.
fn setup() -> Env {
    let tmp = TempDir::new().expect("tempdir");
    let config = tmp.path().join("config.yaml");
    let repo = tmp.path().join("repo");
    fs::create_dir_all(&repo).expect("repo");
    let artifacts = tmp.path().join("artifacts");
    let ws =
        init_workspace("demo", &artifacts, "app", &repo, "main", None, &config).expect("workspace");
    let state = crate::app_state(config);
    let env = Env {
        key: RunKey::new("demo", "wi-1", "run-1"),
        tmp,
        state,
        ws,
    };

    let store = env.store();
    store.save_workflow_draft(&workflow()).expect("draft");
    let wf = store
        .publish_workflow(PolicyScope::Workspace, "w")
        .expect("publish");
    let item = serde_json::from_value(json!({
        "id": "wi-1", "title": "Item", "objective": "", "work_type": "feature",
        "created_at": Utc::now(), "updated_at": Utc::now(),
    }))
    .expect("item");
    store.save_work_item(&item).expect("save item");
    let run = start_run("run-1".into(), &item, &wf, Default::default(), Utc::now()).expect("run");
    store.save_run(&run).expect("save run");
    env.change(|open| start(open, &env.ws, "spec", 1));
    env.change(|open| finish(open, "spec", 1));
    env.change(|open| start(open, &env.ws, "build", 1));
    env.change(|open| start(open, &env.ws, "review", 1));
    env
}

fn workflow() -> WorkflowDef {
    let node = |id: &str, kind: Value, more: Value| {
        let mut node = json!({ "id": id, "name": id, "kind": kind, "requires_repo": false });
        let fields = node.as_object_mut().expect("object");
        fields.extend(more.as_object().expect("object").clone());
        node
    };
    let step = || json!({ "type": "task" });
    let first_wins =
        json!({ "type": "join", "policy": { "mode": "any", "cancel_remaining": true } });
    serde_json::from_value(json!({
        "id": "w", "name": "w", "scope": "workspace",
        "nodes": [
            node("start", json!({ "type": "start" }), json!({ "participant": { "kind": "system" } })),
            node("spec", step(), json!({})),
            node("split", json!({ "type": "split" }), json!({ "participant": { "kind": "system" } })),
            node("build", step(), json!({
                "profile": "execution",
                "task_policy": { "managed_tasks": {
                    "executes_tasks": true, "max_parallel_tasks": 2,
                    "completion_rule": { "mode": "all_done", "allow_zero_done": true },
                } },
            })),
            node("review", step(), json!({})),
            node("join", first_wins, json!({ "participant": { "kind": "system" } })),
            node("end", json!({ "type": "end" }), json!({ "participant": { "kind": "system" } })),
        ],
        "edges": [
            { "id": "a", "from": "start", "to": "spec" },
            { "id": "b", "from": "spec", "to": "split" },
            { "id": "c", "from": "split", "to": "build" },
            { "id": "d", "from": "split", "to": "review" },
            { "id": "e", "from": "build", "to": "join" },
            { "id": "f", "from": "review", "to": "join" },
            { "id": "g", "from": "join", "to": "end" },
            { "id": "h", "from": "build", "to": "spec", "kind": "revision" },
            { "id": "i", "from": "review", "to": "spec", "kind": "revision" },
        ],
    }))
    .expect("valid workflow")
}

fn start(open: &mut OpenRun<'_>, ws: &WorkspaceConfig, node_id: &str, attempt: u32) {
    open.start_node(&workplace_of(ws), node_id, attempt, Utc::now())
        .expect("start step");
}

fn finish(open: &mut OpenRun<'_>, node_id: &str, attempt: u32) {
    let submission = CompleteNodeInput {
        outcome: "ok".into(),
        data: Default::default(),
        actor_id: None,
        actor_role: None,
        summary: String::new(),
    };
    let applied = open.complete(node_id, attempt, submission, Utc::now());
    open.commit(&applied.expect("finish step")).expect("commit");
}

fn send_back(open: &mut OpenRun<'_>, node_id: &str, attempt: u32) {
    send_back_as("mcp", open, node_id, attempt);
}

fn send_back_as(who: &str, open: &mut OpenRun<'_>, node_id: &str, attempt: u32) {
    let action = NodeAction::Revise {
        target_node_id: "spec".into(),
        reason: "unclear".into(),
        actor_id: who.into(),
    };
    let command = RunCommand::node(node_id, attempt, action);
    let applied = open.apply(command, Utc::now()).expect("send back");
    open.commit(&applied).expect("commit");
}

impl Env {
    fn store(&self) -> IcmStore {
        let icm = &self.state.icm;
        icm.store_for(&self.state.global_config_path, &self.ws)
    }

    /// Changes the run the way the MCP server does: from outside, without telling anybody here.
    fn change(&self, change: impl FnOnce(&mut OpenRun<'_>)) {
        let store = self.store();
        let mut open = store.open_run("wi-1", "run-1", WAIT_MS).expect("open run");
        change(&mut open);
    }

    fn records(&self) -> RunExecutionState {
        self.store()
            .load_execution_state("wi-1", "run-1")
            .expect("records")
    }

    fn worktree(&self, task_id: &str) -> PathBuf {
        task_worktree_dir(&self.tmp.path().join("repo"), "run-1", task_id)
    }

    /// Puts an agent to work, on a task of `build` or on a step itself.
    fn agent(&self, node_id: &str, task_id: Option<&str>) -> (AgentGuard, String) {
        let session_id = match task_id {
            Some(id) => format!("run-1:{node_id}:{id}:exec-1"),
            None => format!("run-1:{node_id}:attempt-1"),
        };
        let item_dir = self.store().run_dir("wi-1", "run-1").expect("dir");
        let hub = &self.state.chat_hub;
        chat_in_a_turn(hub, "demo", "wi-1", &session_id, &item_dir, "claude");
        let agent = Agent {
            node_id: node_id.to_owned(),
            attempt: 1,
            task_id: task_id.map(str::to_owned),
            session_id: session_id.clone(),
            item_dir,
        };
        (register_agent(&self.state, &self.key, agent), session_id)
    }

    /// Creates a task that `build` is working on, with a file in its worktree.
    fn running_task(&self, task_id: &str) {
        let new_task: NewTask = serde_json::from_value(json!({
            "id": task_id, "title": "Task", "executor_node_id": "build",
        }))
        .expect("task");
        let worktree = self.worktree(task_id);
        fs::create_dir_all(&worktree).expect("worktree");
        fs::write(worktree.join("work.txt"), "unsaved").expect("work");
        let record: TaskExecRecord = serde_json::from_value(json!({
            "task_id": task_id, "status": "running", "task_exec_attempt": 1,
            "executor_attempt": 1, "executor_node_id": "build",
            "worktree_path": worktree,
        }))
        .expect("record");
        self.change(|open| {
            let place = workplace_of(&self.ws);
            let made = open.create_tasks(&place, "spec", None, vec![new_task], Utc::now());
            let mut task = made.expect("create task").remove(0);
            task.meta.status = ManagedTaskStatus::InProgress;
            open.save_task(&task).expect("save task");
            let mut records = open.execution.clone();
            records.tasks.insert(task_id.to_owned(), record);
            records.active = true;
            open.save_execution(records).expect("save record");
        });
    }

    fn is_alive(&self, session_id: &str) -> bool {
        self.state.chat_hub.is_alive(&self.key.chat_key(session_id))
    }

    async fn post(&self, path: &str, body: Value) -> (StatusCode, Value) {
        let request = Request::builder()
            .method("POST")
            .uri(format!("/api/icm/workspaces/demo/runs/run-1/{path}"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .expect("request");
        let router = crate::http::router::routes(Arc::clone(&self.state));
        let response = router.oneshot(request).await.expect("response");
        let status = response.status();
        let bytes = to_bytes(response.into_body(), usize::MAX).await;
        let body = serde_json::from_slice(&bytes.expect("body")).unwrap_or(Value::Null);
        (status, body)
    }
}

async fn eventually<F: Future<Output = bool>>(what: &str, mut is_so: impl FnMut() -> F) {
    for _ in 0..100 {
        if is_so().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("never happened: {what}");
}

/// Longer than the pause between two checks.
async fn after_a_check() {
    tokio::time::sleep(Duration::from_millis(1_300)).await;
}

#[tokio::test]
async fn work_sent_back_by_another_process_stops_its_agents_and_keeps_what_they_wrote() {
    let env = setup();
    env.running_task("t-1");
    let (_task, task_chat) = env.agent("build", Some("t-1"));
    let (_step, step_chat) = env.agent("build", None);
    after_a_check().await;
    assert!(env.is_alive(&task_chat) && env.is_alive(&step_chat));
    assert_eq!(env.records().tasks["t-1"].status, TaskExecStatus::Running);

    env.change(|open| send_back(open, "review", 1));

    eventually("both agents are stopped", || async {
        !env.is_alive(&task_chat) && !env.is_alive(&step_chat)
    })
    .await;
    eventually("the worktree is set aside", || async {
        !env.worktree("t-1").exists()
    })
    .await;
    eventually("the record says so", || async { !env.records().active }).await;
    let record = env.records().tasks["t-1"].clone();
    assert_eq!(record.status, TaskExecStatus::Interrupted);
    assert!(record
        .last_error
        .is_some_and(|why| why.contains("called off")));
    let moved = PathBuf::from(record.worktree_path.expect("path"));
    assert_eq!(
        fs::read_to_string(moved.join("work.txt")).expect("kept"),
        "unsaved"
    );

    // Opening the run again leaves what was set aside where it is.
    let (status, reply) = env
        .post("nodes/spec/start", json!({ "expected_attempt": 2 }))
        .await;
    assert_eq!(status, StatusCode::OK, "{reply}");
    assert!(moved.exists());
}

#[tokio::test]
async fn an_agent_that_sends_its_own_step_back_may_finish_its_reply() {
    let env = setup();
    let (_guard, chat) = env.agent("review", None);
    let (_other, sibling) = env.agent("build", None);
    env.change(|open| send_back(open, "review", 1));

    eventually("the other agent is stopped", || async {
        !env.is_alive(&sibling)
    })
    .await;
    after_a_check().await;
    assert!(
        env.is_alive(&chat),
        "it was cut off in the middle of a turn"
    );

    let hub_key = env.key.chat_key(&chat);
    let running = env.state.chat_hub.get(&hub_key).expect("running");
    end_turn(&running).await;
    eventually("it stops after its turn", || async { !env.is_alive(&chat) }).await;
}

#[tokio::test]
async fn a_branch_that_is_no_longer_needed_loses_its_agents_but_not_its_worktree() {
    let env = setup();
    env.running_task("t-1");
    let (_guard, chat) = env.agent("build", Some("t-1"));

    let (status, reply) = env
        .post(
            "nodes/review/complete",
            json!({ "expected_attempt": 1, "outcome": "ok" }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{reply}");

    // The page already gets the new state in the answer.
    assert!(!env.is_alive(&chat));
    let task = &reply["execution_state"]["tasks"]["t-1"];
    assert_eq!(task["status"], "interrupted", "{reply}");
    assert!(env.worktree("t-1").exists());
}

#[tokio::test]
async fn a_cancelled_task_loses_its_agent_and_others_go_on() {
    let env = setup();
    env.running_task("t-1");
    env.running_task("t-2");
    let (_first, cancelled) = env.agent("build", Some("t-1"));
    let (_second, other) = env.agent("build", Some("t-2"));
    env.change(|open| {
        let changes = TaskChanges {
            status: Some(ManagedTaskStatus::Cancelled),
            ..TaskChanges::default()
        };
        let place = workplace_of(&env.ws);
        open.change_task(&place, "t-1", changes, Utc::now())
            .expect("cancel");
    });

    eventually("its agent is stopped", || async {
        !env.is_alive(&cancelled)
    })
    .await;
    eventually("its record says so", || async {
        env.records().tasks["t-1"].status == TaskExecStatus::Interrupted
    })
    .await;
    assert!(env.is_alive(&other));
    let records = env.records();
    assert_eq!(records.tasks["t-2"].status, TaskExecStatus::Running);
    assert!(records.active);
}

#[tokio::test]
async fn agents_are_stopped_while_the_run_is_held_or_a_file_is_damaged() {
    let env = setup();
    env.running_task("t-1");
    env.running_task("t-2");
    let (_guard, chat) = env.agent("build", Some("t-1"));
    env.change(|open| send_back(open, "review", 1));
    let store = env.store();
    let held = store.acquire_run_lock("wi-1", "run-1", 0).expect("lock");
    eventually("the agent is stopped", || async { !env.is_alive(&chat) }).await;
    assert!(env.worktree("t-1").exists(), "records need the lock");
    drop(held);
    eventually("the rest follows", || async {
        !env.worktree("t-1").exists()
    })
    .await;

    let env = setup();
    env.running_task("t-1");
    env.running_task("t-2");
    let (_guard, chat) = env.agent("build", Some("t-1"));
    env.change(|open| send_back(open, "review", 1));
    let tasks = env.store().run_dir("wi-1", "run-1").expect("dir");
    fs::write(tasks.join("tasks/t-2.md"), "---\nid: [\n---\n").expect("damage");
    eventually("the agent is stopped", || async { !env.is_alive(&chat) }).await;
}

#[tokio::test]
async fn only_the_worktree_of_the_task_itself_is_ever_moved() {
    let env = setup();
    env.running_task("t-1");
    env.running_task("t-2");
    let repo = env.tmp.path().join("repo");
    let elsewhere = env.tmp.path().join("elsewhere");
    fs::create_dir_all(&elsewhere).expect("mkdir");
    // t-1 names the repository itself, and the worktree of t-2 was replaced by a link.
    fs::remove_dir_all(env.worktree("t-2")).expect("remove");
    std::os::unix::fs::symlink(&elsewhere, env.worktree("t-2")).expect("link");
    env.change(|open| {
        let mut records = open.execution.clone();
        let record = records.tasks.get_mut("t-1").expect("record");
        record.worktree_path = Some(repo.to_string_lossy().into_owned());
        open.save_execution(records).expect("save");
        send_back(open, "review", 1);
    });
    let (status, _) = env
        .post("nodes/spec/start", json!({ "expected_attempt": 2 }))
        .await;
    assert_eq!(status, StatusCode::OK);
    assert!(repo.exists() && env.worktree("t-1").exists());
    assert!(env.worktree("t-2").is_symlink() && elsewhere.exists());
    let records = env.records();
    assert_eq!(records.tasks["t-1"].status, TaskExecStatus::Interrupted);
}

#[tokio::test]
async fn a_person_who_sends_a_step_back_stops_its_agent_at_once() {
    let env = setup();
    let (_guard, chat) = env.agent("review", None);
    env.change(|open| send_back_as("ada", open, "review", 1));
    eventually("it is stopped", || async { !env.is_alive(&chat) }).await;
}

#[cfg(unix)]
#[tokio::test]
async fn a_record_that_could_not_be_saved_is_saved_later() {
    use std::os::unix::fs::PermissionsExt as _;
    let env = setup();
    env.running_task("t-1");
    let run_dir = env.store().run_dir("wi-1", "run-1").expect("dir");
    let allow = |mode| fs::set_permissions(&run_dir, fs::Permissions::from_mode(mode));
    let (guard, _) = env.agent("build", Some("t-1"));
    allow(0o500).expect("forbid writing");
    drop(guard);
    after_a_check().await;
    allow(0o700).expect("allow writing");
    assert_eq!(env.records().tasks["t-1"].status, TaskExecStatus::Running);
    eventually("its record is corrected", || async {
        env.records().tasks["t-1"].status == TaskExecStatus::Interrupted
    })
    .await;
}

#[tokio::test]
async fn an_agent_cannot_put_off_its_end_by_keeping_its_turn_going() {
    let env = setup();
    env.change(|open| send_back(open, "review", 1));
    let store = env.store();
    let mut run = store.load_run("wi-1", "run-1").expect("run");
    run.revisions[0].requested_at -= chrono::TimeDelta::minutes(6);
    store.save_run(&run).expect("save");
    let (_guard, chat) = env.agent("review", None);
    eventually("it is stopped", || async { !env.is_alive(&chat) }).await;
}

#[tokio::test]
async fn stop_reaches_every_chat_even_while_the_run_is_held() {
    let env = setup();
    env.running_task("t-1");
    let (_guard, agent) = env.agent("build", Some("t-1"));
    let item_dir = env.store().run_dir("wi-1", "run-1").expect("dir");
    let opened = "run-1:build:attempt-0";
    let hub = &env.state.chat_hub;
    chat_in_a_turn(hub, "demo", "wi-1", opened, &item_dir, "claude");

    let store = env.store();
    let held = store.acquire_run_lock("wi-1", "run-1", 0).expect("lock");
    let (state, key) = (Arc::clone(&env.state), env.key.clone());
    let holder = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(500));
        let is_alive = |id: &str| state.chat_hub.is_alive(&key.chat_key(id));
        let left = [agent.as_str(), opened].map(is_alive);
        drop(held);
        left
    });
    let (status, reply) = env
        .post("execution/stop", json!({ "node_id": "build" }))
        .await;
    let still_alive = holder.join().expect("holder");
    assert_eq!(still_alive, [false, false], "agent, opened chat");
    assert_eq!(status, StatusCode::OK, "{reply}");
}

#[tokio::test]
async fn a_task_that_counts_as_running_without_an_agent_can_run_again() {
    let env = setup();
    env.running_task("t-1");

    let (status, reply) = env.post("execution/start", json!({})).await;
    assert_eq!(status, StatusCode::OK, "{reply}");
    assert_eq!(reply["scheduled_tasks"], json!(["t-1"]), "{reply}");
}

#[tokio::test]
async fn the_end_of_a_turn_is_recorded_once_the_damaged_file_is_repaired() {
    let env = setup();
    env.running_task("t-1");
    let item_dir = env.store().run_dir("wi-1", "run-1").expect("dir");
    let session = TaskSession {
        run: env.key.clone(),
        task_id: "t-1".into(),
        node_id: "build".into(),
        node_attempt: 1,
        task_exec_attempt: 1,
        session_id: "run-1:build:t-1:exec-1".into(),
        item_dir: item_dir.clone(),
    };
    let (turns, receiver) = broadcast::channel(8);
    follow_task_session(Arc::clone(&env.state), session, true, receiver);

    let file = item_dir.join("tasks/t-1.md");
    let intact = fs::read(&file).expect("read");
    fs::write(&file, "---\nid: [\n---\n").expect("damage");
    turns.send((false, "idle".to_owned())).expect("send");
    tokio::time::sleep(Duration::from_millis(500)).await;
    // The session ending must not make finished work look interrupted.
    turns.send((false, "closed".to_owned())).expect("send");
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(env.records().tasks["t-1"].status, TaskExecStatus::Running);

    fs::write(&file, intact).expect("repair");
    eventually("the turn is recorded", || async {
        env.records().tasks["t-1"].status == TaskExecStatus::AwaitingReview
    })
    .await;
}

#[tokio::test]
async fn an_agent_that_left_without_a_word_does_not_count_as_running() {
    let env = setup();
    env.running_task("t-1");
    let (guard, _) = env.agent("build", Some("t-1"));
    drop(guard);
    eventually("its record is corrected", || async {
        env.records().tasks["t-1"].status == TaskExecStatus::Interrupted
    })
    .await;
}

#[tokio::test]
async fn stopping_a_step_leaves_the_others_alone() {
    let env = setup();
    env.running_task("t-1");
    let (_build, build) = env.agent("build", Some("t-1"));
    let (_review, review) = env.agent("review", None);

    let (status, reply) = env
        .post("execution/stop", json!({ "node_id": "build" }))
        .await;
    assert_eq!(status, StatusCode::OK, "{reply}");
    assert_eq!(reply["active"], false);
    assert!(!env.is_alive(&build));
    assert!(env.is_alive(&review));

    let (status, _) = env.post("execution/stop", json!({})).await;
    assert_eq!(status, StatusCode::OK);
    assert!(!env.is_alive(&review));
}

#[tokio::test]
async fn nobody_looks_after_a_run_that_has_nothing_left_to_do() {
    let env = setup();
    let supervisor = &env.state.icm.supervisor;
    let (guard, _) = env.agent("review", None);
    after_a_check().await;
    assert!(supervisor.is_watching(&env.key));
    drop(guard);
    eventually("the last agent is gone", || async {
        !supervisor.is_watching(&env.key)
    })
    .await;

    // A step without tasks to start is finished with at once.
    let nothing_asked = Schedule {
        attempt: 1,
        agent: AgentChoice::default(),
    };
    schedule(&env.state, &env.key, "build", nothing_asked);
    assert!(supervisor.is_watching(&env.key));
    eventually("nothing is left to start", || async {
        !supervisor.is_watching(&env.key)
    })
    .await;
}

#[tokio::test]
async fn a_step_that_is_not_running_cannot_be_executed() {
    let env = setup();
    let (status, reply) = env
        .post("execution/start", json!({ "node_id": "review" }))
        .await;
    assert_eq!(
        status,
        StatusCode::CONFLICT,
        "not an execution step: {reply}"
    );
    env.change(|open| finish(open, "review", 1));
    let (status, reply) = env
        .post("execution/start", json!({ "node_id": "build" }))
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "{reply}");
    assert!(!env.records().active);
}

#[tokio::test]
async fn a_restart_marks_running_tasks_as_interrupted_even_beside_damaged_items() {
    let env = setup();
    env.running_task("t-1");
    env.running_task("t-2");
    env.change(|open| {
        let mut records = open.execution.clone();
        records.tasks.get_mut("t-2").expect("record").status = TaskExecStatus::Merged;
        open.save_execution(records).expect("save");
    });
    // "a" and "run-0" are read before the run that has to be recovered.
    let store = env.store();
    let damaged_item = store.work_item_dir("a-damaged").expect("dir");
    fs::create_dir_all(&damaged_item).expect("mkdir");
    fs::write(damaged_item.join("work_item.yaml"), "id: [").expect("damage");
    let damaged_run = store.run_dir("wi-1", "run-0").expect("dir");
    fs::create_dir_all(&damaged_run).expect("mkdir");
    fs::write(damaged_run.join("execution_state.yaml"), "tasks: [").expect("damage");

    recover_interrupted_tasks(&env.state);

    let records = env.records();
    assert!(!records.active);
    assert_eq!(records.tasks["t-1"].status, TaskExecStatus::Interrupted);
    let why = records.tasks["t-1"].last_error.as_deref();
    assert!(why.is_some_and(|why| why.contains("ecplane stopped")));
    assert_eq!(records.tasks["t-2"].status, TaskExecStatus::Merged);
    assert!(env.worktree("t-1").exists());
}

impl Env {
    /// Merges a task of `build`, has `review` send the work back to `spec`, and finishes `spec`
    /// again, so that `build` can start its second attempt with `t-1` still to be reconciled.
    async fn sent_back_after_a_merge(&self) {
        self.running_task("t-1");
        self.change(|open| {
            let mut task = open.required_task("t-1").expect("task").clone();
            task.meta.status = ManagedTaskStatus::Done;
            open.save_task(&task).expect("save task");
            let mut records = open.execution.clone();
            records.active = false;
            records.tasks.get_mut("t-1").expect("record").status = TaskExecStatus::Merged;
            let trunk = json!({
                "repo": "app", "base_branch": "main", "trunk_branch": "icm/run-1/trunk",
                "merged_tasks": ["t-1"],
            });
            let trunk = serde_json::from_value(trunk).expect("trunk");
            records.trunks.insert("app".to_owned(), trunk);
            open.save_execution(records).expect("save record");
            send_back(open, "review", 1);
        });
        self.change(|open| start(open, &self.ws, "spec", 2));
        self.change(|open| finish(open, "spec", 2));
    }

    async fn keep(&self, task_id: &str) {
        let body = json!({ "action": "retain", "actor_id": "alice" });
        let (status, reply) = self.post(&format!("tasks/{task_id}/reconcile"), body).await;
        assert_eq!(status, StatusCode::OK, "{reply}");
        assert_eq!(reply["meta"]["status"], "done");
    }

    async fn start_build(&self) {
        let (status, reply) = self
            .post("nodes/build/start", json!({ "expected_attempt": 2 }))
            .await;
        assert_eq!(status, StatusCode::OK, "{reply}");
    }

    fn build_status(&self) -> NodeExecStatus {
        let run = self.store().load_run("wi-1", "run-1").expect("run");
        run.latest_execution("build").expect("build").status
    }
}

#[tokio::test]
async fn a_step_with_only_kept_work_finishes_by_itself() {
    let kept_last = setup();
    kept_last.sent_back_after_a_merge().await;
    kept_last.start_build().await;
    assert_eq!(kept_last.build_status(), NodeExecStatus::Running);
    kept_last.keep("t-1").await;
    assert_eq!(kept_last.build_status(), NodeExecStatus::Completed);

    let kept_first = setup();
    kept_first.sent_back_after_a_merge().await;
    kept_first.keep("t-1").await;
    kept_first.start_build().await;
    assert_eq!(kept_first.build_status(), NodeExecStatus::Completed);
}

#[tokio::test]
async fn a_step_that_was_itself_sent_back_waits_for_a_change() {
    let env = setup();
    env.sent_back_after_a_merge().await;
    env.change(|open| {
        let mut run = open.run.clone();
        let build = run.latest_execution_mut("build").expect("build");
        build.revision_reason = Some("a test is missing".to_owned());
        env.store().save_run(&run).expect("save run");
    });
    env.start_build().await;
    env.keep("t-1").await;
    assert_eq!(env.build_status(), NodeExecStatus::Running);
}

#[tokio::test]
async fn a_step_that_is_tried_again_does_not_finish_without_a_decision_to_keep_its_work() {
    let env = setup();
    env.sent_back_after_a_merge().await;
    env.change(|open| {
        let mut task = open.required_task("t-1").expect("task").clone();
        task.meta.status = ManagedTaskStatus::Done;
        open.save_task(&task).expect("save task");
    });
    env.start_build().await;
    assert_eq!(env.build_status(), NodeExecStatus::Running);
}
