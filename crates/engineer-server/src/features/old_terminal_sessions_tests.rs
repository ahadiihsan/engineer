//! Sessions that ran in the terminal ecplane used to have: they can be read, not continued.

use std::path::PathBuf;
use std::sync::Arc;

use axum::body::Body;
use axum::extract::State;
use axum::http::{Request, StatusCode};
use axum::Router;
use engineer_core::config::{init_workspace, GlobalConfig, WorkspaceConfig};
use engineer_core::sessions::list_sessions;
use engineer_core::state::{create_work_item, WorkItem, WorkType};
use serde_json::{json, Value};
use tempfile::TempDir;
use tower::ServiceExt as _;

use super::dashboard;
use super::sessions::{latest_empty_session_for_launch, prepare_session_launch, routes, ChatQuery};
use crate::settings::get_settings;
use crate::{app_state, AppState};

const PRINTED: &[u8] = b"\x1b[31mhello\x1b[0m \xff world\r\n";

struct Fixture {
    _tmp: TempDir,
    config: PathBuf,
    state: Arc<AppState>,
    ws: WorkspaceConfig,
    item: WorkItem,
}

/// A work item whose list was written before chats existed (no mode) and by a later version.
fn fixture() -> Fixture {
    let tmp = TempDir::new().unwrap();
    let config = tmp.path().join("config.yaml");
    let repo = tmp.path().join("repo");
    std::fs::create_dir(&repo).unwrap();
    let artifacts = tmp.path().join("artifacts");
    let ws = init_workspace("demo", &artifacts, "app", &repo, "main", None, &config).unwrap();
    let item = create_work_item(&ws, "FEAT-1", "Old", WorkType::Feature).unwrap();
    let dir = item.dir.join("sessions");
    std::fs::create_dir_all(&dir).unwrap();
    let records = json!([
        { "id": "sess-001", "stage": "brief", "runner": "deepseek", "status": "running",
          "created_at": "2026-08-01 10:00:00", "log_file": "sess-001.log" },
        { "id": "sess-002", "stage": "brief", "runner": "claude", "status": "closed",
          "created_at": "2026-08-02 10:00:00", "log_file": "sess-002.log", "mode": "terminal" },
    ]);
    std::fs::write(dir.join("index.json"), records.to_string()).unwrap();
    std::fs::write(dir.join("sess-001.log"), PRINTED).unwrap();
    Fixture {
        state: app_state(config.clone()),
        config,
        ws,
        item,
        _tmp: tmp,
    }
}

async fn get(fixture: &Fixture, uri: &str) -> (StatusCode, Value) {
    let app: Router = routes()
        .merge(dashboard::routes())
        .with_state(Arc::clone(&fixture.state));
    let request = Request::get(uri).body(Body::empty()).unwrap();
    let answer = app.oneshot(request).await.unwrap();
    let status = answer.status();
    let body = axum::body::to_bytes(answer.into_body(), usize::MAX)
        .await
        .unwrap();
    (status, serde_json::from_slice(&body).unwrap())
}

#[tokio::test]
async fn they_are_listed_as_ended_with_the_agent_that_ran() {
    let (status, sessions) =
        get(&fixture(), "/api/work-items/FEAT-1/sessions?workspace=demo").await;

    assert_eq!(status, StatusCode::OK);
    let found: Vec<_> = sessions
        .as_array()
        .unwrap()
        .iter()
        .map(|s| {
            (
                s["id"].as_str().unwrap(),
                s["runner"].as_str().unwrap(),
                s["mode"].as_str().unwrap(),
                s["status"].as_str().unwrap(),
                s["empty"].as_bool().unwrap_or(false),
            )
        })
        .collect();
    assert_eq!(
        found,
        [
            ("sess-002", "claude", "terminal", "closed", true),
            ("sess-001", "deepseek", "terminal", "closed", false),
        ]
    );
}

#[tokio::test]
async fn their_transcript_can_be_read_even_if_it_is_not_all_text() {
    let (status, answer) = get(
        &fixture(),
        "/api/work-items/FEAT-1/sessions/sess-001/log?workspace=demo",
    )
    .await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(answer["log"], "\u{1b}[31mhello\u{1b}[0m \u{fffd} world\r\n");
}

#[test]
fn they_cannot_be_resumed_as_a_chat() {
    let mut fixture = fixture();
    let before = list_sessions(&fixture.item.dir).unwrap();

    for id in ["sess-001", "sess-002"] {
        let query: ChatQuery =
            serde_json::from_value(json!({ "workspace": "demo", "resume_session": id })).unwrap();
        let refused = prepare_session_launch(
            &fixture.state,
            &fixture.ws,
            &mut fixture.item,
            "FEAT-1".into(),
            query,
        );
        let Err(error) = refused else {
            panic!("{id} was resumed")
        };
        assert!(
            format!("{error:?}").contains("ran in the terminal"),
            "{error:?}"
        );
    }

    assert_eq!(list_sessions(&fixture.item.dir).unwrap(), before);
}

#[test]
fn a_new_chat_does_not_take_over_an_empty_one() {
    let fixture = fixture();
    let index = fixture.item.dir.join("sessions").join("index.json");
    let launch = |query: Value| {
        let query: ChatQuery = serde_json::from_value(query).unwrap();
        latest_empty_session_for_launch(&fixture.item.dir, &fixture.item, &query).map(|s| s.id)
    };
    let work_wide = json!({ "workspace": "demo", "work_scope": true });
    let empty = |mode: &str, log_file: &str| {
        json!([{ "id": "sess-003", "stage": null, "runner": "claude", "status": "closed",
                 "created_at": "2026-08-03 10:00:00", "log_file": log_file, "mode": mode }])
        .to_string()
    };

    std::fs::write(&index, empty("terminal", "sess-003.log")).unwrap();
    assert_eq!(launch(work_wide.clone()), None);

    std::fs::write(&index, empty("chat", "sess-003.chat.jsonl")).unwrap();
    assert_eq!(launch(work_wide).as_deref(), Some("sess-003"));
}

#[tokio::test]
async fn the_dashboard_counts_them_but_not_as_running() {
    let (_, summary) = get(&fixture(), "/api/dashboard").await;

    assert_eq!(summary["workspaces"][0]["sessions_total"], 2);
    assert_eq!(summary["workspaces"][0]["sessions_running"], 0);
}

/// The settings of someone who had switched the terminal-only agent off and given it a model.
#[tokio::test]
async fn settings_that_name_an_agent_that_is_gone_still_load() {
    let fixture = fixture();
    let mut global = GlobalConfig::load(&fixture.config).unwrap();
    global.agents.set_enabled("deepseek", false);
    global.agents.set_default_model("deepseek", Some("old"));
    global.save(&fixture.config).unwrap();

    let shown = get_settings(State(Arc::clone(&fixture.state)))
        .await
        .unwrap();

    let shown = serde_json::to_value(&shown.0).unwrap();
    let agents: Vec<_> = shown["agents"]
        .as_array()
        .unwrap()
        .iter()
        .map(|agent| agent["id"].as_str().unwrap())
        .collect();
    assert_eq!(
        agents,
        ["codex", "claude", "agy", "opencode", "commandcode"]
    );
}
