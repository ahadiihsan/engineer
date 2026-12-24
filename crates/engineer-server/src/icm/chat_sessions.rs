//! Saved ICM chats. Every chat is recorded before it starts, so its transcript, agent and model
//! are still there after a restart.

use std::path::Path;

use engineer_core::config::WorkspaceConfig;
use engineer_core::sessions::{
    open_chat_session, update_session_model, update_session_runner, validate_session_id,
    ChatSessionSettings, SessionRecord, SessionStatus,
};
use engineer_icm::model::{ContextSnapshot, ParticipantSpec};

use crate::chat::ChatApprovalLevel;
use crate::http::ApiError;

/// An agent with the settings that belong to it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct AgentChoice {
    /// Empty when the settings apply to whichever agent is used.
    pub runner: String,
    pub model: Option<String>,
    pub thinking_level: Option<String>,
}

impl AgentChoice {
    pub fn new(
        runner: Option<String>,
        model: Option<String>,
        thinking_level: Option<String>,
    ) -> Self {
        let filled = |value: Option<String>| value.filter(|v| !v.trim().is_empty());
        Self {
            runner: filled(runner).unwrap_or_default(),
            model: filled(model),
            thinking_level: filled(thinking_level),
        }
    }

    pub fn of_participant(participant: &ParticipantSpec) -> Self {
        match participant {
            ParticipantSpec::Agent {
                runner,
                model,
                thinking_level,
                ..
            }
            | ParticipantSpec::HumanAgent {
                runner,
                model,
                thinking_level,
                ..
            } => Self::new(Some(runner.clone()), model.clone(), thinking_level.clone()),
            _ => Self::default(),
        }
    }

    pub fn of_workspace(ws: &WorkspaceConfig) -> Self {
        let agent = &ws.dev_execution.default_agent;
        Self::new(
            Some(agent.agent.clone()),
            agent.model.clone(),
            agent.thinking_level.clone(),
        )
    }

    fn of_session(record: &SessionRecord) -> Self {
        Self::new(
            Some(record.runner.clone()),
            record.model.clone(),
            record.thinking_level.clone(),
        )
    }
}

/// Picks the agent for a chat: what was asked for, then what the saved chat last used, then the
/// first default. A model or thinking level only comes from a source that is about the same
/// agent, because models are not shared between agents.
pub(crate) fn choose_agent(
    asked: AgentChoice,
    saved: Option<&SessionRecord>,
    defaults: &[AgentChoice],
) -> AgentChoice {
    let saved = saved.map(AgentChoice::of_session);
    let runner = std::iter::once(&asked)
        .chain(saved.as_ref())
        .chain(defaults)
        .map(|choice| choice.runner.clone())
        .find(|runner| !runner.is_empty())
        .unwrap_or_default();
    // A saved chat already has its settings, even when they are "the agent's own default".
    let sources = match &saved {
        Some(saved) if saved.runner == runner => std::slice::from_ref(saved),
        _ => defaults,
    };
    let matching = || {
        sources
            .iter()
            .filter(|choice| choice.runner.is_empty() || choice.runner == runner)
    };
    AgentChoice {
        model: asked
            .model
            .or_else(|| matching().find_map(|choice| choice.model.clone())),
        thinking_level: asked
            .thinking_level
            .or_else(|| matching().find_map(|choice| choice.thinking_level.clone())),
        runner,
    }
}

/// The step's rules, as sent to a task agent with its first prompt.
pub(crate) fn constraints_instruction(snapshot: &ContextSnapshot) -> Option<String> {
    (!snapshot.instruction_constraints.is_empty())
        .then(|| snapshot.instruction_constraints.join("\n"))
}

/// Accepts a session ID only if it is safe to use as a file name.
pub(crate) fn parse_session_id(session_id: String) -> Result<String, ApiError> {
    validate_session_id(&session_id).map_err(|e| ApiError::bad_request(e.to_string()))?;
    Ok(session_id)
}

/// Records the chat, or reopens it if it was recorded before.
pub(crate) fn open_session(
    item_dir: &Path,
    session_id: &str,
    agent: &AgentChoice,
    approval_level: Option<ChatApprovalLevel>,
) -> Result<(), ApiError> {
    let settings = ChatSessionSettings {
        runner: &agent.runner,
        model: agent.model.as_deref(),
        thinking_level: agent.thinking_level.as_deref(),
        approval_level: approval_level.map(ChatApprovalLevel::as_str),
    };
    let save = || -> engineer_core::error::Result<()> {
        let record = open_chat_session(item_dir, session_id, settings)?;
        if record.runner != agent.runner {
            update_session_runner(item_dir, session_id, &agent.runner)?;
            update_session_model(item_dir, session_id, agent.model.as_deref())?;
        }
        Ok(())
    };
    save().map_err(|e| ApiError::internal(format!("Could not save this chat session: {e}")))
}

/// A session recorded as running has stopped if the server no longer holds it, for example after
/// a restart.
pub(crate) fn session_status(saved: SessionStatus, is_active: bool) -> &'static str {
    match saved {
        SessionStatus::Running if is_active => "running",
        _ => "closed",
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::time::Duration;

    use engineer_core::config::init_workspace;
    use engineer_core::sessions::{get_session_record, list_sessions};
    use tempfile::TempDir;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};

    use super::*;

    /// Opens a chat WebSocket and returns the socket and the HTTP status it was answered with.
    async fn open_socket(addr: std::net::SocketAddr, path: &str) -> (TcpStream, u16) {
        let mut socket = TcpStream::connect(addr).await.expect("connect");
        let request = format!(
            "GET {path} HTTP/1.1\r\nHost: {addr}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\
             Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n"
        );
        socket.write_all(request.as_bytes()).await.expect("request");
        let mut head = [0_u8; 12];
        tokio::time::timeout(Duration::from_secs(5), socket.read_exact(&mut head))
            .await
            .expect("answer in time")
            .expect("answer");
        let status = String::from_utf8_lossy(&head[9..12])
            .parse()
            .expect("status");
        (socket, status)
    }

    #[tokio::test]
    async fn chat_is_recorded_when_it_opens_and_unsafe_ids_are_refused() {
        let tmp = TempDir::new().expect("tempdir");
        let config = tmp.path().join("config.yaml");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).expect("repo");
        let ws = init_workspace(
            "demo",
            &tmp.path().join("artifacts"),
            "app",
            &repo,
            "main",
            None,
            &config,
        )
        .expect("workspace");
        let router = crate::http::router::routes(Arc::clone(&crate::app_state(config)));
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        tokio::spawn(async move { axum::serve(listener, router).await });
        let chat = "/api/icm/workspaces/demo/intake/chat?runner=not-an-agent&session_id=";

        let (_socket, status) = open_socket(addr, &format!("{chat}..%2F..%2Fescape")).await;
        assert_eq!(status, 400);
        let (_socket, status) = open_socket(addr, &format!("{chat}intake-1")).await;
        assert_eq!(status, 101);

        let saved = list_sessions(&ws.artifacts_dir.join("icm").join("intake-sessions"))
            .expect("saved sessions");
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].id, "intake-1");
    }

    fn agent(runner: &str, model: Option<&str>, thinking_level: Option<&str>) -> AgentChoice {
        AgentChoice::new(
            Some(runner.into()),
            model.map(str::to_owned),
            thinking_level.map(str::to_owned),
        )
    }

    #[test]
    fn a_model_is_never_given_to_another_agent() {
        let defaults = [
            agent("claude", None, Some("high")),
            agent("claude", Some("claude-model"), None),
        ];
        assert_eq!(
            choose_agent(AgentChoice::default(), None, &defaults),
            agent("claude", Some("claude-model"), Some("high"))
        );
        assert_eq!(
            choose_agent(agent("codex", None, None), None, &defaults),
            agent("codex", None, None)
        );
        // Settings without an agent apply to whichever one is used.
        assert_eq!(
            choose_agent(
                agent("codex", None, None),
                None,
                &[agent("", Some("any-model"), None)]
            ),
            agent("codex", Some("any-model"), None)
        );
    }

    #[test]
    fn a_reopened_chat_keeps_its_own_agent_and_settings() {
        let tmp = TempDir::new().expect("tempdir");
        let defaults = [agent("claude", Some("claude-model"), Some("high"))];
        let record = || get_session_record(tmp.path(), "chat-1").expect("record");

        open_session(
            tmp.path(),
            "chat-1",
            &agent("codex", Some("codex-model"), Some("low")),
            Some(ChatApprovalLevel::AutoEdits),
        )
        .expect("open");
        assert_eq!(record().approval_level.as_deref(), Some("auto_edits"));
        assert_eq!(
            choose_agent(AgentChoice::default(), Some(&record()), &defaults),
            agent("codex", Some("codex-model"), Some("low"))
        );

        // Switching agents saves no model; the step's Claude model must not fill the gap.
        update_session_model(tmp.path(), "chat-1", None).expect("clear model");
        assert_eq!(
            choose_agent(AgentChoice::default(), Some(&record()), &defaults).model,
            None
        );

        // Asking for another agent is remembered.
        open_session(tmp.path(), "chat-1", &defaults[0], None).expect("reopen");
        assert_eq!(record().runner, "claude");
        assert_eq!(record().model.as_deref(), Some("claude-model"));
    }

    #[test]
    fn a_session_the_server_no_longer_holds_is_closed() {
        assert_eq!(session_status(SessionStatus::Running, true), "running");
        assert_eq!(session_status(SessionStatus::Running, false), "closed");
        assert_eq!(session_status(SessionStatus::Closed, true), "closed");
    }
}
