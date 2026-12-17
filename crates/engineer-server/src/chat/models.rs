//! Runner model discovery and probing (`claude`, `codex`, `acp`, `opencode`).

use super::drivers::{acp, claude, codex};
use super::{supports_chat_mode, ModelOption};

pub async fn list_opencode_models() -> Vec<ModelOption> {
    let Ok(output) = tokio::process::Command::new("opencode")
        .arg("models")
        .output()
        .await
    else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && line.contains('/'))
        .map(|line| ModelOption::new(line.to_string(), line.to_string()))
        .collect()
}

/// Probes a chat-capable runner (`claude`, `codex`, `agy`, `opencode`, `commandcode`) for its available models.
pub async fn probe_runner_models(runner: &str) -> Result<Vec<ModelOption>, String> {
    if !supports_chat_mode(runner) {
        return Ok(Vec::new());
    }
    if runner == "opencode" {
        let models =
            tokio::time::timeout(std::time::Duration::from_secs(8), list_opencode_models())
                .await
                .unwrap_or_default();
        if !models.is_empty() {
            return Ok(models);
        }
    }
    tokio::time::timeout(
        std::time::Duration::from_secs(8),
        probe_runner_models_inner(runner),
    )
    .await
    .map_err(|_| format!("Timed out probing models for `{runner}`"))?
}

async fn probe_runner_models_inner(runner: &str) -> Result<Vec<ModelOption>, String> {
    use std::process::Stdio;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::process::Command;

    let cwd = std::env::temp_dir();
    let mut cmd = match runner {
        "claude" => {
            let mut c = Command::new("claude");
            c.args([
                "--output-format",
                "stream-json",
                "--input-format",
                "stream-json",
                "--permission-prompt-tool=stdio",
                "--verbose",
            ]);
            c
        }
        "codex" => {
            let mut c = Command::new("codex");
            c.args(["app-server", "--stdio"]);
            c
        }
        "agy" => {
            let mut c = Command::new("agy");
            c.args(["acp", "--stdio"]);
            c
        }
        "opencode" => {
            let mut c = Command::new("opencode");
            c.arg("acp");
            c
        }
        "commandcode" => {
            let mut c = Command::new("command-code");
            c.arg("acp");
            c
        }
        other => return Err(format!("Unsupported runner `{other}`")),
    };
    cmd.current_dir(&cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn `{runner}`: {e}"))?;
    let mut stdin = child.stdin.take().ok_or("Missing stdin")?;
    let stdout = child.stdout.take().ok_or("Missing stdout")?;
    let mut lines = BufReader::new(stdout).lines();

    async fn send_probe_line(
        stdin: &mut tokio::process::ChildStdin,
        val: serde_json::Value,
    ) -> Result<(), String> {
        let s = serde_json::to_string(&val).map_err(|e| e.to_string())?;
        stdin
            .write_all(s.as_bytes())
            .await
            .map_err(|e| e.to_string())?;
        stdin.write_all(b"\n").await.map_err(|e| e.to_string())?;
        stdin.flush().await.map_err(|e| e.to_string())
    }

    match runner {
        "claude" => {
            let _ = stdin
                .write_all(
                    b"{\"type\":\"control_request\",\"request_id\":\"probe-1\",\"request\":{\"subtype\":\"initialize\"}}\n",
                )
                .await;
            let _ = stdin.flush().await;
            while let Ok(Some(line)) = lines.next_line().await {
                let Ok(val) = serde_json::from_str::<serde_json::Value>(line.trim()) else {
                    continue;
                };
                if val.get("type").and_then(|v| v.as_str()) == Some("control_response")
                    && val.pointer("/response/request_id").and_then(|v| v.as_str())
                        == Some("probe-1")
                {
                    let payload = val.pointer("/response/response").unwrap_or(&val);
                    let models = payload
                        .get("models")
                        .and_then(|v| v.as_array())
                        .map(|arr| claude::parse_claude_models(arr))
                        .unwrap_or_default();
                    let _ = child.kill().await;
                    return Ok(models);
                }
            }
        }
        "codex" => {
            let init = serde_json::json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": { "clientInfo": { "name": "engineer", "version": "0.1.0" } }
            });
            let _ = send_probe_line(&mut stdin, init).await;
            while let Ok(Some(line)) = lines.next_line().await {
                let Ok(val) = serde_json::from_str::<serde_json::Value>(line.trim()) else {
                    continue;
                };
                if val.get("id").and_then(|v| v.as_u64()) == Some(1) {
                    let inited = serde_json::json!({ "jsonrpc": "2.0", "method": "initialized", "params": {} });
                    let _ = stdin.write_all(format!("{inited}\n").as_bytes()).await;
                    let list = serde_json::json!({ "jsonrpc": "2.0", "id": 2, "method": "model/list", "params": { "limit": 50 } });
                    let _ = stdin.write_all(format!("{list}\n").as_bytes()).await;
                    let _ = stdin.flush().await;
                } else if val.get("id").and_then(|v| v.as_u64()) == Some(2) {
                    let models = val
                        .pointer("/result/data")
                        .or_else(|| val.pointer("/result/models"))
                        .and_then(|v| v.as_array())
                        .map(|arr| codex::parse_codex_models(arr).0)
                        .unwrap_or_default();
                    let _ = child.kill().await;
                    return Ok(models);
                }
            }
        }
        "agy" | "opencode" | "commandcode" => {
            let init = serde_json::json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": 1,
                    "clientCapabilities": {},
                    "clientInfo": { "name": "engineer", "version": "0.1.0" }
                }
            });
            let _ = send_probe_line(&mut stdin, init).await;
            while let Ok(Some(line)) = lines.next_line().await {
                let Ok(val) = serde_json::from_str::<serde_json::Value>(line.trim()) else {
                    continue;
                };
                if val.get("id").and_then(|v| v.as_u64()) == Some(1) {
                    let new_sess = serde_json::json!({
                        "jsonrpc": "2.0",
                        "id": 2,
                        "method": "session/new",
                        "params": { "cwd": cwd, "mcpServers": [] }
                    });
                    let _ = stdin.write_all(format!("{new_sess}\n").as_bytes()).await;
                    let _ = stdin.flush().await;
                } else if val.get("id").and_then(|v| v.as_u64()) == Some(2) {
                    let models = val
                        .get("result")
                        .and_then(acp::extract_acp_models)
                        .map(|(_, models)| models)
                        .unwrap_or_default();
                    let _ = child.kill().await;
                    return Ok(models);
                }
            }
        }
        _ => {}
    }

    let _ = child.kill().await;
    Ok(Vec::new())
}
