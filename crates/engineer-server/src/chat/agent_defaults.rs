//! The model and thinking level an agent starts with, as chosen in Settings.

use std::path::PathBuf;

use engineer_core::config::GlobalConfig;

use super::ChatHub;

#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct AgentDefaults {
    pub model: Option<String>,
    pub thinking_level: Option<String>,
}

impl ChatHub {
    /// A hub whose chats follow the settings in this file.
    pub(crate) fn with_settings(config_path: PathBuf) -> Self {
        Self {
            config_path: Some(config_path),
            ..Self::default()
        }
    }

    /// Read at each call, because the settings can change while a chat is open.
    pub(super) fn agent_defaults(&self, runner: &str) -> AgentDefaults {
        let Some(path) = &self.config_path else {
            return AgentDefaults::default();
        };
        match GlobalConfig::load(path) {
            Ok(GlobalConfig { agents, .. }) => AgentDefaults {
                model: agents.default_model(runner).map(str::to_string),
                thinking_level: agents.default_thinking_level(runner).map(str::to_string),
            },
            Err(err) => {
                eprintln!("could not read the default model of {runner}: {err}");
                AgentDefaults::default()
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;
    use std::sync::Arc;

    use engineer_core::config::GlobalConfig;
    use engineer_core::sessions::{create_session_with_mode, get_session_record, SessionMode};
    use tempfile::TempDir;

    use super::super::test_support::chat_in_a_turn;
    use super::super::{ChatHub, RunningChat};
    use super::AgentDefaults;

    fn save_settings(dir: &Path) -> std::path::PathBuf {
        let path = dir.join("config.yaml");
        let mut settings = GlobalConfig::default();
        settings
            .agents
            .set_default_model("codex", Some("codex-model"));
        settings
            .agents
            .set_default_thinking_level("codex", Some("low"));
        settings.save(&path).unwrap();
        path
    }

    /// A chat with Claude that has its own model and thinking level.
    async fn claude_chat(dir: &Path) -> Arc<RunningChat> {
        let hub = Arc::new(ChatHub::with_settings(save_settings(dir)));
        let session =
            create_session_with_mode(dir, None, None, "claude", SessionMode::Chat).unwrap();
        let chat = chat_in_a_turn(&hub, "demo", "ITEM-1", &session.id, dir, "claude");
        chat.set_model("claude-model".to_string()).await;
        chat.set_thinking_level(Some("high".to_string())).await;
        chat
    }

    /// What the chat uses now, and what is saved for the next start.
    async fn in_use(chat: &RunningChat) -> [(Option<String>, Option<String>); 2] {
        let state = chat.state.lock().await;
        let saved = get_session_record(&chat.item_dir, &chat.session_id).unwrap();
        [
            (
                state.current_model.clone(),
                state.current_thinking_level.clone(),
            ),
            (saved.model, saved.thinking_level),
        ]
    }

    fn both(model: Option<&str>, level: Option<&str>) -> [(Option<String>, Option<String>); 2] {
        let one = (model.map(str::to_string), level.map(str::to_string));
        [one.clone(), one]
    }

    #[tokio::test]
    async fn a_switch_uses_the_defaults_of_the_new_agent() {
        let tmp = TempDir::new().unwrap();
        let chat = claude_chat(tmp.path()).await;
        let mut events = chat.tx.subscribe();

        chat.switch_runner("codex".to_string(), None).await.unwrap();

        assert_eq!(in_use(&chat).await, both(Some("codex-model"), Some("low")));
        let switched = std::iter::from_fn(|| events.try_recv().ok())
            .map(|json| serde_json::from_str::<serde_json::Value>(&json).unwrap())
            .find(|event| event["type"] == "runner_switched")
            .unwrap();
        assert_eq!(switched["current_thinking_level"], "low");
    }

    #[tokio::test]
    async fn a_model_asked_for_wins_over_the_default() {
        let tmp = TempDir::new().unwrap();
        let chat = claude_chat(tmp.path()).await;

        chat.switch_runner("codex".to_string(), Some("asked-model".to_string()))
            .await
            .unwrap();

        assert_eq!(in_use(&chat).await, both(Some("asked-model"), Some("low")));
    }

    #[tokio::test]
    async fn an_agent_without_defaults_does_not_keep_those_of_the_previous_one() {
        let tmp = TempDir::new().unwrap();
        let chat = claude_chat(tmp.path()).await;

        chat.switch_runner("opencode".to_string(), None)
            .await
            .unwrap();

        assert_eq!(in_use(&chat).await, both(None, None));
    }

    #[test]
    fn unreadable_settings_give_no_defaults() {
        let tmp = TempDir::new().unwrap();
        let path = save_settings(tmp.path());
        std::fs::write(&path, "agents: [not, a, map").unwrap();
        let hub = ChatHub::with_settings(path);
        assert_eq!(hub.agent_defaults("codex"), AgentDefaults::default());
    }
}
