#![cfg(unix)]
use engineer_core::{
    config::init_workspace,
    plugins::{events, Change, Registry},
    state::{
        advance_work_item, create_work_item, transition_ticket, Stage, TicketStatus, WorkType,
    },
    verify::run_layer1_verify,
};
use serde_json::Value;
use std::{fs, time::Duration};

#[tokio::test]
async fn only_ui_commits_emit_once_per_transition() {
    let tmp = tempfile::tempdir().unwrap();
    let global = tmp.path().join("config.yaml");
    let ws = init_workspace(
        "demo",
        &tmp.path().join("artifacts"),
        "app",
        tmp.path(),
        "main",
        Some("exit 1".into()),
        &global,
    )
    .unwrap();
    let source = tmp.path().join("source");
    fs::create_dir(&source).unwrap();
    let log = tmp.path().join("events");
    let mut raw = String::from(
        r#"id: notify
name: Events
version: '1'
permissions: {exec: true}
contributes:
  hooks:
    - { event: verify_finished, command: [sh, -c, "exit 7"] }
"#,
    );
    for event in [
        "stage_entered",
        "ticket_done",
        "verify_finished",
        "delivered",
    ] {
        raw.push_str(&format!(
            "    - {{ event: {event}, command: [sh, notify.sh] }}\n"
        ));
    }
    fs::write(source.join("plugin.yaml"), raw).unwrap();
    fs::write(
        source.join("notify.sh"),
        format!("cat >> '{}'\n", log.display()),
    )
    .unwrap();
    let mut registry = Registry::open(&global);
    let list = registry
        .change(Change::Install { path: source }, &[])
        .unwrap();
    registry
        .change(
            Change::Enable {
                id: "notify".into(),
                digest: list["plugins"][0]["digest"].as_str().unwrap().into(),
            },
            &[],
        )
        .unwrap();
    create_work_item(&ws, "OLD", "Existing", WorkType::Feature).unwrap();
    events::start(global);
    let mut item = create_work_item(&ws, "NEW", "New", WorkType::Feature).unwrap();
    item.save_readme().unwrap();
    fs::create_dir_all(item.dir.join("tickets")).unwrap();
    fs::write(
        item.dir.join("tickets/T1.md"),
        "---\nid: T1\nparent: NEW\nstatus: ready\ntarget_repo: app\n---\n",
    )
    .unwrap();
    for _ in 0..2 {
        transition_ticket(&mut item, "T1.md", TicketStatus::Done).unwrap();
    }
    assert!(!run_layer1_verify(&ws, &item).unwrap().layer1_passed);
    item.readme.meta.stage = Stage::Verification;
    advance_work_item(&ws, &mut item).unwrap();
    for _ in 0..100 {
        tokio::time::sleep(Duration::from_millis(30)).await;
        if fs::read_to_string(&log).unwrap_or_default().lines().count() >= 5
            && fs::read_to_string(tmp.path().join("plugin-audit.jsonl"))
                .unwrap_or_default()
                .contains("nonzero")
        {
            break;
        }
    }
    let audit = fs::read_to_string(tmp.path().join("plugin-audit.jsonl")).unwrap();
    assert!(audit.lines().any(|line| line.contains("nonzero")));
    let events: Vec<Value> = fs::read_to_string(log)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(events.len(), 5);
    assert!(events
        .iter()
        .all(|e| e["item_id"] == "NEW" && e["workspace"] == "demo"));
    assert_eq!(
        events
            .iter()
            .filter(|e| e["event"] == "stage_entered")
            .count(),
        2
    );
    assert!(events
        .iter()
        .any(|e| e["event"] == "verify_finished" && e["result"] == "failed"));
    assert!(events
        .iter()
        .any(|e| e["event"] == "ticket_done" && e["ticket_id"] == "T1"));
    assert!(events.iter().any(|e| e["event"] == "delivered"));
}
