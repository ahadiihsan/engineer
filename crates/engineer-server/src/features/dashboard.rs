//! HTTP routes for the Control Plane dashboard summary, agent quota limits, and SSE file-change stream.

use std::convert::Infallible;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Query, State};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::routing::get;
use axum::{Json, Router};
use engineer_core::config::{GlobalConfig, WorkspaceConfig};
use engineer_core::execution::{load_execution_state, ExecState};
use engineer_core::sessions::{list_sessions, SessionMode, SessionRecord, SessionStatus};
use engineer_core::state::{Gate, Stage, TicketStatus, WorkType};
use futures_util::stream::Stream;
use notify::{EventKind, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;

use crate::chat;
use crate::features::sessions::{workspace_sessions_root, WORKSPACE_SESSION_KEY};
use crate::features::work_items::list_board_items;
use crate::http::workspace::load_ws;
use crate::http::ApiError;
use crate::{usage, AppState};

pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/dashboard", get(get_dashboard))
        .route("/api/agents/limits", get(get_agent_limits))
        .route("/api/events", get(sse_events))
}

#[derive(Debug, Serialize)]
struct WorkspaceMetricsDto {
    id: String,
    active: bool,
    targets_count: usize,
    missing_targets_count: usize,
    work_items_total: usize,
    drafts_count: usize,
    archived_count: usize,
    awaiting_approval_count: usize,
    rewind_required_count: usize,
    tickets_total: usize,
    tickets_done: usize,
    tickets_in_progress: usize,
    tickets_awaiting_review: usize,
    tickets_blocked: usize,
    sessions_total: usize,
    sessions_running: usize,
    files_changed: usize,
    additions: usize,
    deletions: usize,
}

#[derive(Debug, Serialize)]
struct RunnerMetricsDto {
    runner: String,
    total_sessions: usize,
    running_sessions: usize,
    chat_sessions: usize,
    terminal_sessions: usize,
}

#[derive(Debug, Serialize)]
struct DashboardSessionDto {
    id: String,
    workspace: String,
    work_item_id: String,
    work_item_title: String,
    stage: Option<Stage>,
    ticket: Option<String>,
    runner: String,
    mode: SessionMode,
    status: SessionStatus,
    created_at: String,
}

#[derive(Debug, Serialize)]
struct DashboardAttentionDto {
    key: String,
    kind: String, // "gate" | "rewind" | "blocked" | "review"
    title: String,
    subtitle: String,
    badge: String,
    workspace: String,
    item_id: String,
}

#[derive(Debug, Serialize)]
struct DashboardSummaryDto {
    workspaces: Vec<WorkspaceMetricsDto>,
    runners: Vec<RunnerMetricsDto>,
    recent_sessions: Vec<DashboardSessionDto>,
    ai_usage: usage::AiUsageSummaryDto,
    features_count: usize,
    issues_count: usize,
    delivered_count: usize,
    tickets_running: usize,
    tickets_merged: usize,
    stage_counts: std::collections::BTreeMap<String, usize>,
    attention_queue: Vec<DashboardAttentionDto>,
}

async fn get_dashboard(
    State(state): State<Arc<AppState>>,
) -> Result<Json<DashboardSummaryDto>, ApiError> {
    let global = GlobalConfig::load(&state.global_config_path)?;
    let mut workspaces = Vec::new();
    let mut runner_map: std::collections::BTreeMap<String, RunnerMetricsDto> =
        std::collections::BTreeMap::new();
    let mut recent_sessions: Vec<DashboardSessionDto> = Vec::new();
    let mut usage_inputs: Vec<(String, String, String, PathBuf, SessionRecord)> = Vec::new();
    let mut features_count = 0usize;
    let mut issues_count = 0usize;
    let mut delivered_count = 0usize;
    let mut tickets_running = 0usize;
    let mut tickets_merged = 0usize;
    let mut stage_counts: std::collections::BTreeMap<String, usize> =
        std::collections::BTreeMap::new();
    let mut attention_queue: Vec<DashboardAttentionDto> = Vec::new();

    for (id, dir) in &global.workspaces {
        let Ok(ws) = WorkspaceConfig::load_from_dir(dir) else {
            continue;
        };
        let active = global.active_workspace.as_deref() == Some(id.as_str());
        let targets_count = ws.targets.len();
        let missing_targets_count = ws.targets.iter().filter(|t| !t.path.exists()).count();

        let mut work_items_total = 0usize;
        let mut drafts_count = 0usize;
        let mut archived_count = 0usize;
        let mut awaiting_approval_count = 0usize;
        let mut rewind_required_count = 0usize;
        let mut tickets_total = 0usize;
        let mut tickets_done = 0usize;
        let mut tickets_in_progress = 0usize;
        let mut tickets_awaiting_review = 0usize;
        let mut tickets_blocked = 0usize;
        let mut sessions_total = 0usize;
        let mut sessions_running = 0usize;
        let mut files_changed = 0usize;
        let mut additions = 0usize;
        let mut deletions = 0usize;

        if let Ok(board_items) = list_board_items(&ws) {
            for (item, archived) in board_items {
                if archived {
                    archived_count += 1;
                } else if item.readme.meta.draft {
                    drafts_count += 1;
                } else {
                    work_items_total += 1;
                    match item.readme.meta.work_type {
                        WorkType::Feature => features_count += 1,
                        WorkType::Issue => issues_count += 1,
                    }
                    if item.readme.meta.stage == Stage::Delivery {
                        delivered_count += 1;
                    }
                    let stage_key = serde_json::to_value(item.readme.meta.stage)
                        .ok()
                        .and_then(|v| v.as_str().map(str::to_string))
                        .unwrap_or_else(|| format!("{:?}", item.readme.meta.stage).to_lowercase());
                    *stage_counts.entry(stage_key).or_insert(0) += 1;

                    match item.readme.meta.gate {
                        Gate::AwaitingApproval => {
                            awaiting_approval_count += 1;
                            attention_queue.push(DashboardAttentionDto {
                                key: format!("gate-{id}-{}", item.readme.meta.id),
                                kind: "gate".to_string(),
                                title: if item.readme.meta.title.is_empty() {
                                    item.readme.meta.id.clone()
                                } else {
                                    item.readme.meta.title.clone()
                                },
                                subtitle: format!("{id} · {:?}", item.readme.meta.stage),
                                badge: "Approve gate".to_string(),
                                workspace: id.clone(),
                                item_id: item.readme.meta.id.clone(),
                            });
                        }
                        Gate::RewindRequired => {
                            rewind_required_count += 1;
                            attention_queue.push(DashboardAttentionDto {
                                key: format!("rewind-{id}-{}", item.readme.meta.id),
                                kind: "rewind".to_string(),
                                title: if item.readme.meta.title.is_empty() {
                                    item.readme.meta.id.clone()
                                } else {
                                    item.readme.meta.title.clone()
                                },
                                subtitle: format!("{id} · Rewind"),
                                badge: "Rewind".to_string(),
                                workspace: id.clone(),
                                item_id: item.readme.meta.id.clone(),
                            });
                        }
                        _ => {}
                    }
                }

                if !item.readme.meta.draft {
                    let exec_state_doc = load_execution_state(&item.dir).unwrap_or_default();
                    if let Ok(tickets) = item.read_tickets() {
                        for ticket in tickets.into_iter().filter_map(Result::ok) {
                            let (_, doc) = ticket;
                            tickets_total += 1;
                            match doc.meta.status {
                                TicketStatus::Done => tickets_done += 1,
                                TicketStatus::InProgress => tickets_in_progress += 1,
                                TicketStatus::Verification => tickets_awaiting_review += 1,
                                TicketStatus::Ready => {}
                            }
                            if let Some(t_exec) = exec_state_doc.tickets.get(&doc.meta.id) {
                                let title = doc
                                    .body
                                    .lines()
                                    .find_map(|l| l.trim().strip_prefix("# "))
                                    .unwrap_or(&doc.meta.id)
                                    .to_string();
                                match t_exec.exec_state {
                                    ExecState::Running | ExecState::Queued => {
                                        tickets_running += 1;
                                    }
                                    ExecState::Merged => {
                                        tickets_merged += 1;
                                    }
                                    ExecState::AwaitingReview => {
                                        if doc.meta.status != TicketStatus::Verification {
                                            tickets_awaiting_review += 1;
                                        }
                                        attention_queue.push(DashboardAttentionDto {
                                            key: format!(
                                                "review-{id}-{}-{}",
                                                item.readme.meta.id, doc.meta.id
                                            ),
                                            kind: "review".to_string(),
                                            title,
                                            subtitle: format!("{id} · {}", item.readme.meta.title),
                                            badge: "Review diff".to_string(),
                                            workspace: id.clone(),
                                            item_id: item.readme.meta.id.clone(),
                                        });
                                    }
                                    ExecState::NeedsCommit
                                    | ExecState::Failed
                                    | ExecState::Conflict
                                    | ExecState::Interrupted => {
                                        tickets_blocked += 1;
                                        let badge = match t_exec.exec_state {
                                            ExecState::NeedsCommit => "Needs commit",
                                            ExecState::Conflict => "Conflict",
                                            ExecState::Failed => "Failed",
                                            _ => "Interrupted",
                                        };
                                        attention_queue.push(DashboardAttentionDto {
                                            key: format!(
                                                "blocked-{id}-{}-{}",
                                                item.readme.meta.id, doc.meta.id
                                            ),
                                            kind: "blocked".to_string(),
                                            title,
                                            subtitle: format!("{id} · {}", item.readme.meta.title),
                                            badge: badge.to_string(),
                                            workspace: id.clone(),
                                            item_id: item.readme.meta.id.clone(),
                                        });
                                    }
                                    _ => {}
                                }
                                if let Some(diff) = &t_exec.diff_stats {
                                    files_changed += diff.files_changed as usize;
                                    additions += diff.additions as usize;
                                    deletions += diff.deletions as usize;
                                }
                            }
                        }
                    }
                }

                if let Ok(sessions) = list_sessions(&item.dir) {
                    for s in sessions {
                        usage_inputs.push((
                            id.clone(),
                            item.readme.meta.id.clone(),
                            item.readme.meta.title.clone(),
                            item.dir.clone(),
                            s.clone(),
                        ));
                        sessions_total += 1;
                        // Nothing runs in a terminal any more, whatever an old list says.
                        let is_running = s.is_chat() && s.status == SessionStatus::Running;
                        if is_running {
                            sessions_running += 1;
                        }
                        let entry = runner_map.entry(s.runner.clone()).or_insert_with(|| {
                            RunnerMetricsDto {
                                runner: s.runner.clone(),
                                total_sessions: 0,
                                running_sessions: 0,
                                chat_sessions: 0,
                                terminal_sessions: 0,
                            }
                        });
                        entry.total_sessions += 1;
                        if is_running {
                            entry.running_sessions += 1;
                        }
                        match s.mode {
                            SessionMode::Chat => entry.chat_sessions += 1,
                            SessionMode::Terminal => entry.terminal_sessions += 1,
                        }
                        recent_sessions.push(DashboardSessionDto {
                            id: s.id,
                            workspace: id.clone(),
                            work_item_id: item.readme.meta.id.clone(),
                            work_item_title: item.readme.meta.title.clone(),
                            stage: s.stage,
                            ticket: s.ticket,
                            runner: s.runner,
                            mode: s.mode,
                            status: s.status,
                            created_at: s.created_at,
                        });
                    }
                }
            }
        }

        let ws_sessions_root = workspace_sessions_root(&ws);
        if let Ok(sessions) = list_sessions(&ws_sessions_root) {
            for s in sessions {
                let live =
                    state
                        .chat_hub
                        .is_alive(&chat::ChatHub::key(id, WORKSPACE_SESSION_KEY, &s.id));
                let title = s
                    .title
                    .clone()
                    .filter(|title| !title.trim().is_empty())
                    .unwrap_or_else(|| "Workspace chat".to_string());
                usage_inputs.push((
                    id.clone(),
                    String::new(),
                    title,
                    ws_sessions_root.clone(),
                    s.clone(),
                ));
                sessions_total += 1;
                if live {
                    sessions_running += 1;
                }
                let entry =
                    runner_map
                        .entry(s.runner.clone())
                        .or_insert_with(|| RunnerMetricsDto {
                            runner: s.runner.clone(),
                            total_sessions: 0,
                            running_sessions: 0,
                            chat_sessions: 0,
                            terminal_sessions: 0,
                        });
                entry.total_sessions += 1;
                if live {
                    entry.running_sessions += 1;
                }
                match s.mode {
                    SessionMode::Chat => entry.chat_sessions += 1,
                    SessionMode::Terminal => entry.terminal_sessions += 1,
                }
            }
        }

        workspaces.push(WorkspaceMetricsDto {
            id: id.clone(),
            active,
            targets_count,
            missing_targets_count,
            work_items_total,
            drafts_count,
            archived_count,
            awaiting_approval_count,
            rewind_required_count,
            tickets_total,
            tickets_done,
            tickets_in_progress,
            tickets_awaiting_review,
            tickets_blocked,
            sessions_total,
            sessions_running,
            files_changed,
            additions,
            deletions,
        });
    }

    let mut runners: Vec<RunnerMetricsDto> = runner_map.into_values().collect();
    runners.sort_by(|a, b| {
        b.total_sessions
            .cmp(&a.total_sessions)
            .then_with(|| a.runner.cmp(&b.runner))
    });

    recent_sessions.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    recent_sessions.truncate(15);

    let usage_refs: Vec<usage::SessionUsageInput<'_>> = usage_inputs
        .iter()
        .map(
            |(ws_id, item_id, item_title, item_dir, rec)| usage::SessionUsageInput {
                workspace: ws_id,
                work_item_id: item_id,
                work_item_title: item_title,
                item_dir,
                record: rec,
            },
        )
        .collect();
    let ai_usage = usage::aggregate_engineer_usage(&usage_refs);

    Ok(Json(DashboardSummaryDto {
        workspaces,
        runners,
        recent_sessions,
        ai_usage,
        features_count,
        issues_count,
        delivered_count,
        tickets_running,
        tickets_merged,
        stage_counts,
        attention_queue,
    }))
}

#[derive(Debug, Deserialize)]
struct LimitsQuery {
    #[serde(default)]
    refresh: Option<bool>,
}

async fn get_agent_limits(
    State(state): State<Arc<AppState>>,
    Query(q): Query<LimitsQuery>,
) -> Result<Json<usage::AgentLimitsResponseDto>, ApiError> {
    let force = q.refresh.unwrap_or(false);
    if !force {
        let guard = state.limits_cache.lock().await;
        if let Some((fetched_at, cached)) = guard.as_ref() {
            if fetched_at.elapsed() < Duration::from_secs(60) {
                return Ok(Json(cached.clone()));
            }
        }
    }

    let global = GlobalConfig::load(&state.global_config_path)?;
    let fresh = usage::collect_all_agent_limits(&global).await;
    {
        let mut guard = state.limits_cache.lock().await;
        *guard = Some((std::time::Instant::now(), fresh.clone()));
    }
    Ok(Json(fresh))
}

#[derive(Deserialize)]
struct EventsQuery {
    workspace: String,
    #[serde(default)]
    icm: bool,
}

/// Tells the board when an agent begins or stops to wait for a person.
fn forward_waits(
    mut waits: broadcast::Receiver<String>,
    workspace: String,
    tx: broadcast::Sender<String>,
) {
    tokio::spawn(async move {
        loop {
            let is_ours = match waits.recv().await {
                Ok(changed) => changed == workspace,
                Err(broadcast::error::RecvError::Lagged(_)) => true,
                Err(broadcast::error::RecvError::Closed) => break,
            };
            let is_unwatched = tx.receiver_count() == 0;
            if is_unwatched || (is_ours && tx.send("change".to_string()).is_err()) {
                break;
            }
        }
    });
}

async fn sse_events(
    State(state): State<Arc<AppState>>,
    Query(q): Query<EventsQuery>,
) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, ApiError> {
    let ws = load_ws(&state, &q.workspace)?;
    let icm_work_items = q.icm.then(|| {
        state
            .icm
            .store_for(&state.global_config_path, &ws)
            .workspace_root()
            .join("work-items")
    });
    let watch_dirs = match &icm_work_items {
        // Watch the parent so a stream opened before the first ICM item can
        // observe creation as well as updates.
        Some(_) => vec![ws.artifacts_dir.clone()],
        None => vec![ws.active_work_dir(), ws.archive_dir()],
    };
    let (tx, mut rx) = broadcast::channel::<String>(32);
    let tx_exec = (!q.icm).then(|| tx.clone());
    if q.icm {
        forward_waits(state.chat_hub.subscribe_waits(), ws.id.clone(), tx.clone());
    }

    std::thread::spawn(move || {
        let tx_clone = tx.clone();
        let mut watcher =
            match notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
                if let Ok(ev) = res {
                    let relevant = icm_work_items.as_ref().is_none_or(|root| {
                        ev.paths.iter().any(|path| {
                            path.strip_prefix(root).is_ok_and(|relative| {
                                // Ignore transient files and resolved context
                                // written while serving a context read.
                                matches!(
                                    path.file_name().and_then(|name| name.to_str()),
                                    Some(
                                        "work_item.yaml"
                                            | "run.yaml"
                                            | "execution_state.yaml"
                                            | "decisions.md"
                                            | "context_snapshot.yaml"
                                    )
                                ) || relative.components().any(|part| {
                                    matches!(part.as_os_str().to_str(), Some("tasks" | "artifacts"))
                                })
                            })
                        })
                    });
                    if relevant && !matches!(ev.kind, EventKind::Access(_)) {
                        let _ = tx_clone.send("change".to_string());
                    }
                }
            }) {
                Ok(w) => w,
                Err(_) => return,
            };
        for dir in watch_dirs {
            if dir.exists() {
                let _ = watcher.watch(&dir, RecursiveMode::Recursive);
            }
        }
        // Keep thread alive while any SSE receiver is subscribed.
        while tx.receiver_count() > 0 {
            std::thread::sleep(Duration::from_millis(500));
        }
    });

    if let Some(tx_exec) = tx_exec {
        let mut exec_rx = state.orchestrator.subscribe();
        let ws_name = q.workspace;
        tokio::spawn(async move {
            loop {
                match exec_rx.recv().await {
                    Ok(ev) => {
                        if tx_exec.receiver_count() == 0 {
                            break;
                        }
                        if ev.workspace == ws_name
                            && tx_exec.send("execution_updated".to_string()).is_err()
                        {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        if tx_exec.receiver_count() == 0
                            || tx_exec.send("change".to_string()).is_err()
                        {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        });
    }

    let stream = async_stream::stream! {
        while let Ok(msg) = rx.recv().await {
            yield Ok(Event::default().data(msg));
        }
    };

    Ok(Sse::new(stream).keep_alive(KeepAlive::default()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app_state;
    use engineer_core::config::init_workspace;
    use engineer_core::sessions::create_session_with_mode;
    use tempfile::TempDir;

    #[tokio::test]
    async fn the_board_hears_only_of_agents_in_its_own_workspace() {
        let (waits, of_all) = broadcast::channel(8);
        let (tx, mut board) = broadcast::channel(8);
        forward_waits(of_all, "ours".to_owned(), tx);

        for workspace in ["theirs", "ours", "theirs"] {
            waits.send(workspace.to_owned()).expect("signal");
        }
        drop(waits);

        assert_eq!(board.recv().await.as_deref(), Ok("change"));
        // The stream ends with its source, so nothing else can still come.
        assert_eq!(board.recv().await, Err(broadcast::error::RecvError::Closed));
    }

    #[tokio::test]
    async fn dashboard_includes_workspace_chat_usage() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        let ws =
            init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg).unwrap();
        let root = workspace_sessions_root(&ws);
        let rec =
            create_session_with_mode(&root, None, None, "commandcode", SessionMode::Chat).unwrap();
        std::fs::write(
            root.join("sessions").join(format!("{}.chat.jsonl", rec.id)),
            r#"{"id":"u1","role":"user","blocks":[{"type":"text","text":"hello"}],"created_at":"21:00:00"}"#,
        )
        .unwrap();
        std::fs::write(
            root.join("sessions").join(format!("{}.usage.json", rec.id)),
            r#"{"model":"meta/muse-ember","input_tokens":1000000,"output_tokens":1000000,"cost_usd":0.6}"#,
        )
        .unwrap();

        let state = app_state(global_cfg);
        let summary = get_dashboard(State(state)).await.unwrap().0;
        assert_eq!(summary.workspaces[0].sessions_total, 1);
        assert_eq!(summary.runners[0].runner, "commandcode");
        assert_eq!(summary.runners[0].total_sessions, 1);
        assert_eq!(summary.ai_usage.totals.total_sessions, 1);
        assert_eq!(summary.ai_usage.totals.total_tokens, 2_000_000);
        assert!((summary.ai_usage.totals.estimated_cost_usd - 0.6).abs() < 1e-9);
        assert_eq!(summary.ai_usage.by_runner[0].runner, "commandcode");
        assert_eq!(summary.ai_usage.by_runner[0].sessions, 1);
        assert_eq!(summary.ai_usage.top_sessions[0].work_item_id, "");
        assert_eq!(
            summary.ai_usage.top_sessions[0].work_item_title,
            "Workspace chat"
        );
    }
}
