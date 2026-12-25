//! Control Plane HTTP, SSE, and WebSocket server (`engineer-server`).
//!
//! This crate is organized as a thin composition root (`lib.rs` + `http/`) over
//! vertical feature slices (`features/`, `settings`, `embeddings`,
//! `context_resources`, `github`, `chat`).

use std::collections::HashSet;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

mod chat;
mod context_resources;
mod embeddings;
mod features;
mod git_worktree;
mod github;
mod github_project;
mod http;
mod icm;
mod instance;
mod mentions;
mod orchestrator;
mod pty;
mod settings;
mod usage;

pub(crate) use http::workspace::detect_git_branch;
pub(crate) use http::{load_ws, ApiError};

pub(crate) struct AppState {
    pub global_config_path: PathBuf,
    pub hub: Arc<pty::SessionHub>,
    pub terminal_hub: Arc<pty::TerminalHub>,
    pub chat_hub: Arc<chat::ChatHub>,
    pub orchestrator: Arc<orchestrator::Orchestrator>,
    pub icm: Arc<icm::IcmService>,
    pub model_cache: tokio::sync::Mutex<std::collections::HashMap<String, Vec<chat::ModelOption>>>,
    pub(crate) verification_runs: Arc<Mutex<HashSet<PathBuf>>>,
    pub(crate) mutations: Arc<Mutex<()>>,
    pub(crate) github_error: Mutex<Option<String>>,
    pub(crate) github_changed: tokio::sync::Notify,
    pub(crate) github_cursors: tokio::sync::Mutex<github::Cursors>,
    pub(crate) mention_issues: Arc<github::IssueCache>,
    pub(crate) limits_cache:
        tokio::sync::Mutex<Option<(std::time::Instant, usage::AgentLimitsResponseDto)>>,
    pub(crate) rag_sync_in_flight: Mutex<HashSet<String>>,
    pub(crate) embedding_runtime: Arc<embeddings::EmbeddingRuntime>,
}

/// The link that signs a browser in to the Control Plane at `addr`.
pub fn sign_in_link(
    global_config_path: &Path,
    addr: SocketAddr,
) -> engineer_core::error::Result<String> {
    Ok(http::access::Access::load(global_config_path, addr)?.link())
}

pub(crate) fn app_state(global_config_path: PathBuf) -> Arc<AppState> {
    let chat_hub = Arc::new(chat::ChatHub::default());
    let orchestrator = Arc::new(orchestrator::Orchestrator::new(
        global_config_path.clone(),
        Arc::clone(&chat_hub),
    ));
    Arc::new(AppState {
        global_config_path,
        hub: Arc::new(pty::SessionHub::default()),
        terminal_hub: Arc::new(pty::TerminalHub::default()),
        chat_hub,
        mutations: orchestrator.mutations(),
        orchestrator,
        icm: Arc::new(icm::IcmService::new()),
        model_cache: tokio::sync::Mutex::default(),
        verification_runs: Arc::new(Mutex::new(HashSet::new())),
        github_error: Mutex::new(None),
        github_changed: tokio::sync::Notify::new(),
        github_cursors: tokio::sync::Mutex::default(),
        mention_issues: Arc::new(github::IssueCache::default()),
        limits_cache: tokio::sync::Mutex::new(None),
        rag_sync_in_flight: Mutex::new(HashSet::new()),
        embedding_runtime: Arc::new(embeddings::EmbeddingRuntime::default()),
    })
}

/// Starts the local Control Plane HTTP + WebSocket server.
/// If another `engineer ui` instance is already listening on `addr`, it is stopped gracefully
/// so the latest terminal takes over cleanly.
pub async fn serve(global_config_path: PathBuf, addr: SocketAddr) -> Result<(), std::io::Error> {
    let access = http::access::Access::load(&global_config_path, addr)
        .map(Arc::new)
        .map_err(|err| std::io::Error::other(err.to_string()))?;
    let (listener, _pid_guard) = instance::bind_with_takeover(&global_config_path, addr).await?;
    println!("Control Plane UI running at {}", access.link());
    let state = app_state(global_config_path);
    state.orchestrator.recover_on_startup().await;
    icm::recover_interrupted_tasks(&state);
    let github_listener = tokio::spawn(github::listen(state.clone()));
    let icm = Arc::clone(&state.icm);

    let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();
    let mut server = tokio::spawn(async move {
        axum::serve(listener, http::router::build(state, access))
            .with_graceful_shutdown(async move {
                let _ = shutdown_rx.await;
            })
            .await
    });

    let result = tokio::select! {
        res = &mut server => {
            res.unwrap_or_else(|e| Err(std::io::Error::other(e.to_string())))
        }
        () = instance::shutdown_signal() => {
            let _ = shutdown_tx.send(());
            // Give in-flight requests a short window to finish, then force-close
            // long-lived SSE (/api/events) and WebSocket (/api/pty, /api/chat) connections.
            match tokio::time::timeout(Duration::from_millis(400), &mut server).await {
                Ok(res) => res.unwrap_or_else(|e| Err(std::io::Error::other(e.to_string()))),
                Err(_) => {
                    server.abort();
                    Ok(())
                }
            }
        }
    };

    github_listener.abort();
    icm.checks.stop().await;
    result
}

#[cfg(test)]
mod api_tests {
    use super::*;
    use axum::extract::{Path as AxumPath, Query, State};
    use axum::http::{header, StatusCode};
    use axum::Json;
    use base64::Engine as _;
    use engineer_core::config::{
        init_workspace, AgentProfile, DevExecutionConfig, GlobalConfig, MergeStrategy,
    };
    use engineer_core::sessions::{
        create_session_with_mode, list_sessions, resolve_workspace_file_path, set_session_archived,
        SessionMode,
    };
    use engineer_core::state::{
        create_work_item, load_work_item_for_review, Stage, TaskAgentConfig, TaskAgentMode,
        TicketPriority, TicketSeverity, TicketStatus, WorkItem, WorkType,
    };
    use features::sessions::{
        delete_workspace_session, prepare_session_launch, workspace_chat_preferences,
        workspace_sessions_root, PtyQuery, WORKSPACE_SESSION_KEY,
    };
    use features::work_items::{
        delete_attachment_handler, get_execution, get_tickets, patch_ticket_meta, post_attachment,
        post_ticket_status, PatchTicketMetaBody, TicketStatusBody,
    };
    use features::workspaces::{
        delete_workspace_attachment, delete_workspace_file_handler, get_workspace_attachment,
        get_workspace_file, get_workspace_files, get_workspaces, post_workspace_attachment,
    };
    use http::workspace::{UploadAttachmentBody, WorkspaceQuery};
    use tempfile::TempDir;

    #[test]
    fn resuming_work_chat_uses_saved_runner_model_and_effort() {
        use engineer_core::sessions::{update_session_model, update_session_thinking_level};

        let tmp = TempDir::new().unwrap();
        let config = tmp.path().join("config.yaml");
        let repo = tmp.path().join("repo");
        std::fs::create_dir(&repo).unwrap();
        for args in [
            &["init", "-b", "main"][..],
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "commit",
                "--allow-empty",
                "-m",
                "initial",
            ],
            &["checkout", "-b", "epic/square"],
        ] {
            let output = std::process::Command::new("git")
                .current_dir(&repo)
                .args(args)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        }
        let ws = init_workspace(
            "demo",
            &tmp.path().join("artifacts"),
            "app",
            &repo,
            "main",
            None,
            &config,
        )
        .unwrap();
        let mut global = GlobalConfig::load(&config).unwrap();
        global.agents.set_default_model("agy", Some("neon"));
        global
            .agents
            .set_default_thinking_level("agy", Some("high"));
        global.save(&config).unwrap();
        let state = app_state(config);
        let mut item = create_work_item(&ws, "FEAT-1", "Work chat", WorkType::Feature).unwrap();
        let session =
            create_session_with_mode(&item.dir, None, None, "agy", SessionMode::Chat).unwrap();
        update_session_model(&item.dir, &session.id, Some("gemini-4-hydrogen-low")).unwrap();
        update_session_thinking_level(&item.dir, &session.id, Some("low")).unwrap();

        let resume = |item: &mut WorkItem| {
            let query = serde_json::from_value(serde_json::json!({
                "workspace": "demo",
                "resume_session": session.id,
                "runner": "claude",
                "model": "neon",
                "thinking_level": "high",
            }))
            .unwrap();
            prepare_session_launch(
                &state,
                &ws,
                item,
                "FEAT-1".into(),
                query,
                SessionMode::Chat,
                "claude",
            )
            .unwrap()
        };
        let saved = resume(&mut item);
        assert_eq!(
            detect_git_branch(&saved.cwd).as_deref(),
            Some("work/FEAT-1")
        );
        assert_eq!(detect_git_branch(&repo).as_deref(), Some("epic/square"));
        assert_eq!(resume(&mut item).cwd, saved.cwd);
        let fresh_query = serde_json::from_value(serde_json::json!({
            "workspace": "demo",
            "work_scope": true,
        }))
        .unwrap();
        let fresh = prepare_session_launch(
            &state,
            &ws,
            &mut item,
            "FEAT-1".into(),
            fresh_query,
            SessionMode::Terminal,
            "shell",
        )
        .unwrap();
        assert_eq!(fresh.cwd, saved.cwd);
        let execution = engineer_core::execution::load_execution_state(&item.dir).unwrap();
        assert_eq!(execution.work_trunks["app"], "work/FEAT-1");
        assert_eq!(saved.session_id, session.id);
        assert_eq!(saved.runner, "agy");
        // The agent starts a new conversation, so it needs its instructions again.
        append_chat_message(&item.dir, &session.id);
        let resumed = resume(&mut item);
        assert!(resumed.resume);
        let cfg = resumed.into_chat_config(&ws, Arc::default(), Some("tasks/FEAT-1/T1"));
        let instruction = cfg.system_instruction.unwrap();
        for part in ["Work Item `FEAT-1`", "tasks/FEAT-1/T1", "being resumed"] {
            assert!(instruction.contains(part), "{part}: {instruction}");
        }
        assert_eq!(
            saved.effective_model.as_deref(),
            Some("gemini-4-hydrogen-low")
        );
        assert_eq!(saved.effective_thinking_level.as_deref(), Some("low"));

        update_session_thinking_level(&item.dir, &session.id, None).unwrap();
        assert_eq!(resume(&mut item).effective_thinking_level, None);
    }

    fn append_chat_message(item_dir: &std::path::Path, session_id: &str) {
        let line = serde_json::json!({
            "id": "u1", "role": "user", "created_at": "",
            "blocks": [{ "type": "text", "text": "Hello" }],
        });
        let path = item_dir
            .join("sessions")
            .join(format!("{session_id}.chat.jsonl"));
        std::fs::write(path, format!("{line}\n")).unwrap();
    }

    #[test]
    fn workspace_chat_uses_settings_defaults_for_every_chat_runner() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("config.yaml");
        let runners = [
            ("agy", "gemini-4-hydrogen-low"),
            ("claude", "claude-sonnet"),
            ("codex", "gpt-codex"),
            ("opencode", "provider/model"),
            ("commandcode", "command-model"),
        ];
        let mut global = GlobalConfig::default();
        for (runner, model) in runners {
            assert!(chat::supports_chat_mode(runner));
            global.agents.set_default_model(runner, Some(model));
            global
                .agents
                .set_default_thinking_level(runner, Some("low"));
        }
        global.save(&path).unwrap();
        let global = GlobalConfig::load(&path).unwrap();
        for (runner, model) in runners {
            let launch =
                serde_json::json!({ "workspace": "demo", "scope": "workspace", "runner": runner });
            let mut query: PtyQuery = serde_json::from_value(launch).unwrap();
            let expected = (Some(model.to_owned()), Some("low".to_owned()));
            assert_eq!(
                workspace_chat_preferences(&global, runner, &query, None),
                expected
            );
            query.model = Some("  ".into());
            query.thinking_level = Some("  ".into());
            assert_eq!(
                workspace_chat_preferences(&global, runner, &query, None),
                expected
            );

            let mut previous =
                create_session_with_mode(tmp.path(), None, None, runner, SessionMode::Chat)
                    .unwrap();
            previous.model = Some("previous-model".into());
            previous.thinking_level = Some("medium".into());
            assert_eq!(
                workspace_chat_preferences(&global, runner, &query, Some(&previous)),
                (previous.model.clone(), previous.thinking_level.clone()),
            );
            query.model = Some(" explicit-model ".into());
            query.thinking_level = Some(" high ".into());
            assert_eq!(
                workspace_chat_preferences(&global, runner, &query, Some(&previous)),
                (Some("explicit-model".into()), Some("high".into())),
            );
        }
    }

    #[tokio::test]
    async fn patch_ticket_meta_and_execution_and_workspace_dev_execution_endpoints() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        let ws =
            init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg).unwrap();
        let item = create_work_item(&ws, "FEAT-1", "API Test", WorkType::Feature).unwrap();
        std::fs::create_dir_all(item.dir.join("tickets")).unwrap();
        std::fs::write(
            item.dir.join("tickets/T1.md"),
            "---\nid: T1\nparent: FEAT-1\nstatus: ready\ntarget_repo: app\n---\n\n# T1: First\n",
        )
        .unwrap();

        let state = app_state(global_cfg);

        // 1. PATCH ticket meta
        let updated_meta = patch_ticket_meta(
            State(Arc::clone(&state)),
            AxumPath(("FEAT-1".to_string(), "T1.md".to_string())),
            Query(WorkspaceQuery {
                workspace: "demo".to_string(),
            }),
            Json(PatchTicketMetaBody {
                priority: Some(TicketPriority::Urgent),
                severity: Some(TicketSeverity::Critical),
                order: Some(1),
                auto_work: Some(false),
                depends_on: Some(vec!["T0".to_string()]),
                agent_config: Some(TaskAgentConfig {
                    mode: TaskAgentMode::Custom,
                    agent: Some("codex".to_string()),
                    model: Some("o3".to_string()),
                    thinking_level: Some("high".to_string()),
                }),
            }),
        )
        .await
        .unwrap();
        assert_eq!(updated_meta.0.priority, TicketPriority::Urgent);
        assert!(!updated_meta.0.auto_work);

        // 2. Enriched get_tickets includes new fields
        let cards = get_tickets(
            State(Arc::clone(&state)),
            Query(WorkspaceQuery {
                workspace: "demo".to_string(),
            }),
        )
        .await
        .unwrap();
        assert_eq!(cards.0[0].priority, TicketPriority::Urgent);
        assert_eq!(cards.0[0].severity, TicketSeverity::Critical);
        assert_eq!(cards.0[0].order, Some(1));
        assert!(!cards.0[0].auto_work);

        // 3. GET execution state
        let exec = get_execution(
            State(Arc::clone(&state)),
            AxumPath("FEAT-1".to_string()),
            Query(WorkspaceQuery {
                workspace: "demo".to_string(),
            }),
        )
        .await
        .unwrap();
        assert!(!exec.0.sequence_active);

        // 4. PUT workspace settings with dev_execution + GET workspaces
        settings::put_workspace_settings(
            State(Arc::clone(&state)),
            AxumPath("demo".to_string()),
            Json(settings::WorkspaceSettings {
                folders: vec![repo.clone()],
                projects: vec![],
                check_commands: [(repo.clone(), " npm test ".to_string())].into(),
                dev_execution: Some(DevExecutionConfig {
                    default_agent: AgentProfile {
                        agent: "codex".to_string(),
                        model: Some("gpt-5".to_string()),
                        thinking_level: Some("high".to_string()),
                    },
                    max_parallel_tasks: 4,
                    check_automatically: false,
                    merge_strategy: MergeStrategy::RebaseFf,
                    require_passing_check: true,
                }),
            }),
        )
        .await
        .unwrap();

        let workspaces = get_workspaces(State(Arc::clone(&state))).await.unwrap();
        assert_eq!(workspaces.0[0].dev_execution.max_parallel_tasks, 4);
        assert_eq!(
            workspaces.0[0].dev_execution.merge_strategy,
            MergeStrategy::RebaseFf
        );
        assert!(!workspaces.0[0].dev_execution.check_automatically);
        assert!(workspaces.0[0].dev_execution.require_passing_check);

        // 5. A folder that is not named keeps its check command, and an empty one removes it.
        let saved_command = |check_commands| {
            let settings = settings::WorkspaceSettings {
                folders: vec![repo.clone()],
                projects: vec![],
                check_commands,
                dev_execution: None,
            };
            let path = AxumPath("demo".to_string());
            let state = Arc::clone(&state);
            async move {
                settings::put_workspace_settings(State(Arc::clone(&state)), path, Json(settings))
                    .await
                    .unwrap();
                load_ws(&state, "demo").unwrap().targets[0]
                    .verify_cmd
                    .clone()
            }
        };
        assert_eq!(
            saved_command(Default::default()).await.as_deref(),
            Some("npm test")
        );
        let removed = [(repo.clone(), String::new())].into();
        assert_eq!(saved_command(removed).await, None);
    }

    #[tokio::test]
    async fn marking_last_ticket_done_advances_parent_to_delivery() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        let ws =
            init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg).unwrap();
        let mut item = create_work_item(&ws, "FEAT-2", "Auto deliver", WorkType::Feature).unwrap();
        item.readme.meta.stage = Stage::Dev;
        item.save_readme().unwrap();
        std::fs::create_dir_all(item.dir.join("tickets")).unwrap();
        std::fs::write(
            item.dir.join("tickets/T1.md"),
            "---\nid: T1\nparent: FEAT-2\nstatus: verification\ntarget_repo: app\n---\n\n# T1\n",
        )
        .unwrap();

        let state = app_state(global_cfg);
        let _ = post_ticket_status(
            State(Arc::clone(&state)),
            AxumPath(("FEAT-2".to_string(), "T1.md".to_string())),
            Query(WorkspaceQuery {
                workspace: "demo".to_string(),
            }),
            Json(TicketStatusBody {
                status: TicketStatus::Done,
            }),
        )
        .await
        .unwrap();

        let delivered = load_work_item_for_review(&ws, "FEAT-2").unwrap();
        assert_eq!(delivered.readme.meta.stage, Stage::Delivery);
    }

    #[tokio::test]
    async fn finished_tickets_are_not_delivered_until_the_check_passes() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        let ws = init_workspace(
            "demo",
            &tmp.path().join("artifacts"),
            "app",
            &repo,
            "main",
            Some("test -f ready".to_string()),
            &global_cfg,
        )
        .unwrap();
        let mut item = create_work_item(&ws, "FEAT-2", "Checked", WorkType::Feature).unwrap();
        item.readme.meta.stage = Stage::Dev;
        item.save_readme().unwrap();
        std::fs::create_dir_all(item.dir.join("tickets")).unwrap();
        std::fs::write(
            item.dir.join("tickets/T1.md"),
            "---\nid: T1\nparent: FEAT-2\nstatus: verification\ntarget_repo: app\n---\n\n# T1\n",
        )
        .unwrap();
        let state = app_state(global_cfg);
        let finish = || async {
            let reply = post_ticket_status(
                State(Arc::clone(&state)),
                AxumPath(("FEAT-2".to_string(), "T1.md".to_string())),
                Query(WorkspaceQuery {
                    workspace: "demo".to_string(),
                }),
                Json(TicketStatusBody {
                    status: TicketStatus::Done,
                }),
            )
            .await
            .unwrap();
            let stage = load_work_item_for_review(&ws, "FEAT-2")
                .unwrap()
                .readme
                .meta
                .stage;
            (stage, reply.0["message"].as_str().unwrap().to_owned())
        };
        let verify = || {
            let item = engineer_core::state::load_work_item(&ws, "FEAT-2").unwrap();
            engineer_core::verify::run_layer1_verify(&ws, &item).unwrap();
        };

        let (stage, message) = finish().await;
        assert_eq!(stage, Stage::Verification);
        assert!(message.contains("Not delivered"), "{message}");
        assert!(message.contains("`app` has not been verified"), "{message}");

        verify();
        let (stage, message) = finish().await;
        assert_eq!(stage, Stage::Verification);
        assert!(message.contains("failed for `app`"), "{message}");

        std::fs::write(repo.join("ready"), "").unwrap();
        verify();
        assert_eq!(finish().await.0, Stage::Delivery);
    }

    #[tokio::test]
    async fn deletes_only_archived_workspace_sessions_and_preserves_session_ids() {
        use engineer_core::sessions::{session_chat_path, session_handoff_path, session_log_path};

        let tmp = TempDir::new().unwrap();
        let config = tmp.path().join("config.yaml");
        let repo = tmp.path().join("repo");
        std::fs::create_dir(&repo).unwrap();
        let ws = init_workspace(
            "demo",
            &tmp.path().join("artifacts"),
            "app",
            &repo,
            "main",
            None,
            &config,
        )
        .unwrap();
        let state = app_state(config);
        let root = workspace_sessions_root(&ws);
        let other =
            create_session_with_mode(&root, None, None, "claude", SessionMode::Chat).unwrap();
        let session =
            create_session_with_mode(&root, None, None, "claude", SessionMode::Chat).unwrap();
        let log = session_log_path(&root, &session.id);
        let chat = session_chat_path(&root, &session.id);
        let handoff = session_handoff_path(&root, &session.id);
        let usage = root
            .join("sessions")
            .join(format!("{}.usage.json", session.id));
        for path in [&log, &chat, &handoff, &usage] {
            std::fs::write(path, "history").unwrap();
        }

        let delete = || {
            delete_workspace_session(
                State(Arc::clone(&state)),
                AxumPath(("demo".into(), session.id.clone())),
            )
        };
        assert_eq!(delete().await.unwrap_err().status(), StatusCode::CONFLICT);
        engineer_core::sessions::mark_session_closed(&root, &session.id).unwrap();
        assert_eq!(delete().await.unwrap_err().status(), StatusCode::CONFLICT);
        set_session_archived(&root, &session.id, true).unwrap();

        assert_eq!(delete().await.unwrap().0["id"], session.id);
        assert_eq!(delete().await.unwrap_err().status(), StatusCode::NOT_FOUND);
        assert_eq!(list_sessions(&root).unwrap(), vec![other.clone()]);
        assert!(session_chat_path(&root, &other.id).exists());
        for path in [&log, &chat, &handoff, &usage] {
            assert!(!path.exists());
        }

        let next =
            create_session_with_mode(&root, None, None, "claude", SessionMode::Chat).unwrap();
        assert_eq!(next.id, "sess-003");
    }

    #[tokio::test]
    async fn manages_workspace_attachment_files_and_safe_open_target() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        let ws =
            init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg).unwrap();
        let item = create_work_item(&ws, "FEAT-3", "Files test", WorkType::Feature).unwrap();
        let state = app_state(global_cfg);

        // Upload an attachment
        let payload = base64::engine::general_purpose::STANDARD.encode(b"hello world");
        let uploaded = post_attachment(
            State(Arc::clone(&state)),
            AxumPath("FEAT-3".to_string()),
            Query(WorkspaceQuery {
                workspace: "demo".to_string(),
            }),
            Json(UploadAttachmentBody {
                filename: "notes.txt".to_string(),
                data_base64: payload,
            }),
        )
        .await
        .unwrap();
        let saved_name = uploaded.0["filename"].as_str().unwrap().to_string();

        // Upload a workspace chat / PRD intake attachment
        let prd_payload = base64::engine::general_purpose::STANDARD.encode(b"# PRD");
        let prd_uploaded = post_workspace_attachment(
            State(Arc::clone(&state)),
            AxumPath("demo".to_string()),
            Json(UploadAttachmentBody {
                filename: "prd.md".to_string(),
                data_base64: prd_payload,
            }),
        )
        .await
        .unwrap();
        let prd_name = prd_uploaded.0["filename"].as_str().unwrap().to_string();

        // Direct workspace files (e.g. markdown produced by workspace chat in .workspace/)
        let ws_root = workspace_sessions_root(&ws);
        std::fs::create_dir_all(&ws_root).unwrap();
        std::fs::write(ws_root.join("trd-draft.md"), b"# TRD").unwrap();
        std::fs::write(ws_root.join(".DS_Store"), b"ignored").unwrap();

        // Workspace files list includes work item attachments, workspace chat attachments, and direct workspace files
        let files = get_workspace_files(State(Arc::clone(&state)), AxumPath("demo".to_string()))
            .await
            .unwrap();
        assert_eq!(files.0.files.len(), 3);
        assert!(files
            .0
            .files
            .iter()
            .any(|f| f.work_item_id == "FEAT-3" && f.filename == saved_name));
        assert!(files.0.files.iter().any(|f| {
            f.work_item_id == WORKSPACE_SESSION_KEY
                && f.filename == prd_name
                && f.relative_path == format!(".workspace/attachments/{prd_name}")
                && f.url == format!("/api/workspaces/demo/attachments/{prd_name}")
        }));
        assert!(files.0.files.iter().any(|f| {
            f.work_item_id == WORKSPACE_SESSION_KEY
                && f.filename == "trd-draft.md"
                && f.relative_path == ".workspace/trd-draft.md"
                && f.url == "/api/workspaces/demo/files/trd-draft.md"
                && f.mime_type == "text/markdown"
        }));
        assert!(!files.0.files.iter().any(|f| f.filename == ".DS_Store"));
        assert_eq!(files.0.total_size, 21);

        // Serving direct workspace file enforces sandbox headers; dotfiles and traversal are rejected
        let md_resp = get_workspace_file(
            State(Arc::clone(&state)),
            AxumPath(("demo".to_string(), "trd-draft.md".to_string())),
        )
        .await
        .unwrap();
        assert_eq!(
            md_resp.headers().get(header::CONTENT_TYPE).unwrap(),
            "text/markdown"
        );
        assert_eq!(
            md_resp.headers().get("x-content-type-options").unwrap(),
            "nosniff"
        );
        assert_eq!(
            md_resp.headers().get("content-security-policy").unwrap(),
            "default-src 'none'; sandbox"
        );
        assert!(resolve_workspace_file_path(&ws_root, ".DS_Store").is_err());
        assert!(resolve_workspace_file_path(&ws_root, "../workspace.yaml").is_err());
        assert!(resolve_workspace_file_path(&ws_root, "sessions/index.json").is_err());

        // Delete direct workspace file removes it
        let del_file_status = delete_workspace_file_handler(
            State(Arc::clone(&state)),
            AxumPath(("demo".to_string(), "trd-draft.md".to_string())),
        )
        .await
        .unwrap();
        assert_eq!(del_file_status, StatusCode::NO_CONTENT);
        assert!(!ws_root.join("trd-draft.md").exists());

        // Delete workspace chat attachment removes it
        let del_ws_status = delete_workspace_attachment(
            State(Arc::clone(&state)),
            AxumPath(("demo".to_string(), prd_name.clone())),
        )
        .await
        .unwrap();
        assert_eq!(del_ws_status, StatusCode::NO_CONTENT);

        // Safe open target resolves artifacts dir and rejects traversal
        assert!(settings::resolve_workspace_open_target(&ws.artifacts_dir, None).is_ok());
        assert!(
            settings::resolve_workspace_open_target(&ws.artifacts_dir, Some("active-work")).is_ok()
        );
        assert!(
            settings::resolve_workspace_open_target(&ws.artifacts_dir, Some("../repo")).is_err()
        );

        // Delete attachment removes it
        let status = delete_attachment_handler(
            State(Arc::clone(&state)),
            AxumPath(("FEAT-3".to_string(), saved_name.clone())),
            Query(WorkspaceQuery {
                workspace: "demo".to_string(),
            }),
        )
        .await
        .unwrap();
        assert_eq!(status, StatusCode::NO_CONTENT);
        assert!(!item.dir.join("attachments").join(&saved_name).exists());

        let after = get_workspace_files(State(Arc::clone(&state)), AxumPath("demo".to_string()))
            .await
            .unwrap();
        assert!(after.0.files.is_empty());
        assert_eq!(after.0.total_size, 0);
    }

    #[tokio::test]
    async fn workspace_and_work_item_attachments_enforce_sandbox_headers() {
        let tmp = TempDir::new().unwrap();
        let global_cfg = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        let ws =
            init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg).unwrap();
        let _item = create_work_item(&ws, "FEAT-4", "Headers test", WorkType::Feature).unwrap();
        let state = app_state(global_cfg);

        // Workspace SVG attachment must be forced to attachment + nosniff + sandbox CSP
        let svg_b64 = base64::engine::general_purpose::STANDARD
            .encode(b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");
        let uploaded_ws = post_workspace_attachment(
            State(Arc::clone(&state)),
            AxumPath("demo".to_string()),
            Json(UploadAttachmentBody {
                filename: "xss.svg".to_string(),
                data_base64: svg_b64,
            }),
        )
        .await
        .unwrap();
        let ws_name = uploaded_ws.0["filename"].as_str().unwrap().to_string();
        let resp = get_workspace_attachment(
            State(Arc::clone(&state)),
            AxumPath(("demo".to_string(), ws_name)),
        )
        .await
        .unwrap();
        assert_eq!(
            resp.headers().get(header::CONTENT_TYPE).unwrap(),
            "image/svg+xml"
        );
        assert_eq!(
            resp.headers().get(header::CONTENT_DISPOSITION).unwrap(),
            "attachment"
        );
        assert_eq!(
            resp.headers().get("x-content-type-options").unwrap(),
            "nosniff"
        );
        assert_eq!(
            resp.headers().get("content-security-policy").unwrap(),
            "default-src 'none'; sandbox"
        );

        // Safe PNG attachment can render inline while keeping nosniff + sandbox CSP
        let png_b64 = base64::engine::general_purpose::STANDARD
            .encode(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR");
        let uploaded_png = post_workspace_attachment(
            State(Arc::clone(&state)),
            AxumPath("demo".to_string()),
            Json(UploadAttachmentBody {
                filename: "pic.png".to_string(),
                data_base64: png_b64,
            }),
        )
        .await
        .unwrap();
        let png_name = uploaded_png.0["filename"].as_str().unwrap().to_string();
        let png_resp = get_workspace_attachment(
            State(Arc::clone(&state)),
            AxumPath(("demo".to_string(), png_name)),
        )
        .await
        .unwrap();
        assert_eq!(
            png_resp.headers().get(header::CONTENT_TYPE).unwrap(),
            "image/png"
        );
        assert_eq!(
            png_resp.headers().get(header::CONTENT_DISPOSITION).unwrap(),
            "inline"
        );
        assert_eq!(
            png_resp.headers().get("x-content-type-options").unwrap(),
            "nosniff"
        );
        assert_eq!(
            png_resp.headers().get("content-security-policy").unwrap(),
            "default-src 'none'; sandbox"
        );
    }
}
