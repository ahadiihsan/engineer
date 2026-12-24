//! Chat runner driver contract and concrete runner adapters (`claude`, `codex`, `acp`).

pub(crate) mod acp;
pub(crate) mod claude;
pub(crate) mod codex;
pub(crate) mod queue;

pub(crate) use acp::acp_tool_call_input;

use std::future::Future;
use std::pin::Pin;

use tokio::sync::mpsc;

use super::{ChatEmitter, ChatLaunchConfig, DriverCommand};

pub(crate) type DriverFuture = Pin<Box<dyn Future<Output = Result<(), String>> + Send>>;

/// Unified execution contract implemented by all structured chat runners.
pub(crate) trait ChatDriver: Send + Sync {
    fn run(
        &self,
        cfg: ChatLaunchConfig,
        emitter: ChatEmitter,
        cmd_rx: mpsc::UnboundedReceiver<DriverCommand>,
    ) -> DriverFuture;
}

pub(crate) struct ClaudeDriver;
pub(crate) struct CodexDriver;
pub(crate) struct AcpDriver;

impl ChatDriver for ClaudeDriver {
    fn run(
        &self,
        cfg: ChatLaunchConfig,
        emitter: ChatEmitter,
        cmd_rx: mpsc::UnboundedReceiver<DriverCommand>,
    ) -> DriverFuture {
        Box::pin(claude::run_claude_driver(cfg, emitter, cmd_rx))
    }
}

impl ChatDriver for CodexDriver {
    fn run(
        &self,
        cfg: ChatLaunchConfig,
        emitter: ChatEmitter,
        cmd_rx: mpsc::UnboundedReceiver<DriverCommand>,
    ) -> DriverFuture {
        Box::pin(codex::run_codex_driver(cfg, emitter, cmd_rx))
    }
}

impl ChatDriver for AcpDriver {
    fn run(
        &self,
        cfg: ChatLaunchConfig,
        emitter: ChatEmitter,
        cmd_rx: mpsc::UnboundedReceiver<DriverCommand>,
    ) -> DriverFuture {
        Box::pin(acp::run_acp_driver(cfg, emitter, cmd_rx))
    }
}

/// Resolves the concrete `ChatDriver` implementation for a runner name.
pub(crate) fn driver_for_runner(runner: &str) -> Option<&'static dyn ChatDriver> {
    static CLAUDE: ClaudeDriver = ClaudeDriver;
    static CODEX: CodexDriver = CodexDriver;
    static ACP: AcpDriver = AcpDriver;

    match runner {
        "claude" => Some(&CLAUDE),
        "codex" => Some(&CODEX),
        "agy" | "opencode" | "commandcode" => Some(&ACP),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_all_supported_chat_drivers() {
        for runner in ["claude", "codex", "agy", "opencode", "commandcode"] {
            assert!(
                driver_for_runner(runner).is_some(),
                "expected driver for {runner}"
            );
        }
        assert!(driver_for_runner("unknown").is_none());
    }
}
mod codex_activity;
