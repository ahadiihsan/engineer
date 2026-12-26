//! What a person gets to see of the agents that work on a run.

use serde_json::{json, Value};

use crate::chat::test_support::{answer, ask_permission, chat_in_a_turn, end_turn};
use crate::icm::chat_sessions::{open_session, AgentChoice};
use crate::icm::handlers_tasks::tests::{
    run_url, seed_exec_workflow_and_run, send_json, setup_task_env, TaskTestEnv,
};
use crate::load_ws;

async fn sessions(env: &TaskTestEnv, run_id: &str) -> Vec<Value> {
    let uri = run_url(env, run_id, "sessions");
    let (_, reply) = send_json(&env.router, "GET", &uri, None).await;
    reply.as_array().expect("a list of sessions").clone()
}

#[tokio::test]
async fn the_board_says_which_agents_wait_and_when_that_changes() {
    let env = setup_task_env();
    let (work_item_id, run_id) = seed_exec_workflow_and_run(&env, false).await;
    let ws = load_ws(&env.state, &env.ws_id).expect("ws");
    let store = env.state.icm.store_for(&env.state.global_config_path, &ws);
    let item_dir = store.run_dir(&work_item_id, &run_id).expect("run dir");
    let hub = &env.state.chat_hub;
    let start = |session_id: String| {
        chat_in_a_turn(
            hub,
            &env.ws_id,
            &work_item_id,
            &session_id,
            &item_dir,
            "claude",
        )
    };
    let step = start(format!("{run_id}:build:attempt-1"));
    let task = start(format!("{run_id}:build:t-1:exec-1"));
    let earlier_run = start("run-0:build:attempt-1".to_owned());
    let mut waits = hub.subscribe_waits();
    let waiting = async || {
        let uri = format!("/api/icm/workspaces/{}/board", env.ws_id);
        let (_, board) = send_json(&env.router, "GET", &uri, None).await;
        board["items"][0]["waiting"].clone()
    };
    assert_eq!(waiting().await, json!([]));

    ask_permission(&earlier_run).await;
    ask_permission(&task).await;
    assert_eq!(waits.recv().await.as_ref(), Ok(&env.ws_id));
    assert_eq!(
        waiting().await,
        json!([{ "node_id": "build", "task_id": "t-1" }])
    );

    let request = ask_permission(&step).await;
    assert_eq!(waiting().await.as_array().map(Vec::len), Some(2));
    answer(&step, request).await;
    assert_eq!(waiting().await.as_array().map(Vec::len), Some(1));

    // An agent that is stopped, alone or with its run, no longer waits.
    ask_permission(&step).await;
    while waits.try_recv().is_ok() {}
    let step_id = format!("{run_id}:build:attempt-1");
    let key = format!("{}:{work_item_id}:{step_id}", env.ws_id);
    assert!(hub.kill(&key, &item_dir, &step_id));
    assert_eq!(waits.recv().await.as_ref(), Ok(&env.ws_id));
    assert_eq!(waiting().await.as_array().map(Vec::len), Some(1));
    while waits.try_recv().is_ok() {}
    hub.kill_prefix(&format!("{}:{work_item_id}:{run_id}:", env.ws_id));
    assert_eq!(waits.recv().await.as_ref(), Ok(&env.ws_id));
    assert_eq!(waiting().await, json!([]));
}

#[tokio::test]
async fn a_session_says_what_its_agent_does() {
    let env = setup_task_env();
    let (work_item_id, run_id) = seed_exec_workflow_and_run(&env, false).await;
    let ws = load_ws(&env.state, &env.ws_id).expect("ws");
    let store = env.state.icm.store_for(&env.state.global_config_path, &ws);
    let item_dir = store.run_dir(&work_item_id, &run_id).expect("run dir");
    let session_id = format!("{run_id}:build:t-1:exec-1");
    let agent = AgentChoice::new(Some("claude".into()), None, None);
    open_session(&item_dir, &session_id, &agent, None).expect("record the session");

    let listed = sessions(&env, &run_id).await;
    assert!(listed.is_empty(), "nobody wrote in it yet: {listed:?}");

    let hub = &env.state.chat_hub;
    let chat = chat_in_a_turn(
        hub,
        &env.ws_id,
        &work_item_id,
        &session_id,
        &item_dir,
        "claude",
    );
    let working = &sessions(&env, &run_id).await[0];
    assert_eq!(working["task_id"], "t-1");
    assert_eq!(working["is_active"], true);
    assert_eq!(working["is_working"], true);
    assert_eq!(working["waits_for_person"], false);

    let request = ask_permission(&chat).await;
    assert_eq!(sessions(&env, &run_id).await[0]["waits_for_person"], true);

    answer(&chat, request).await;
    assert_eq!(sessions(&env, &run_id).await[0]["waits_for_person"], false);

    end_turn(&chat).await;
    let idle = &sessions(&env, &run_id).await[0];
    assert_eq!(idle["is_active"], true);
    assert_eq!(idle["is_working"], false);
}
