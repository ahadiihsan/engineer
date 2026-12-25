use std::collections::HashMap;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};

use base64::Engine as _;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::mpsc;

use crate::chat::drivers::queue::{
    decide_intake, decide_startup_dispatch, decide_turn_boundary, should_cancel_at_step,
    BoundaryDecision, IntakeDecision, PendingPrompt, PromptQueue, StartupDispatch,
};
use crate::chat::transport::join_prompt_with_attachments;
use crate::chat::{
    apply_common_env, ecplane_tools_env, now_timestamp, sanitize_thinking_level,
    should_auto_approve_acp, AgentFolders, ApprovalKind, ChatAttachmentRef, ChatBlock, ChatEmitter,
    ChatLaunchConfig, ChatMessage, ChatRole, DriverCommand, EffortOption, ModelOption,
    PendingApproval, PromptMode,
};

async fn write_rpc<W: AsyncWrite + Unpin>(stdin: &mut W, val: &Value) -> Result<(), String> {
    let line = serde_json::to_string(val).map_err(|e| e.to_string())?;
    stdin
        .write_all(line.as_bytes())
        .await
        .map_err(|e| format!("Failed writing to ACP stdin: {e}"))?;
    stdin
        .write_all(b"\n")
        .await
        .map_err(|e| format!("Failed writing newline to ACP stdin: {e}"))?;
    stdin
        .flush()
        .await
        .map_err(|e| format!("Failed flushing ACP stdin: {e}"))
}

fn build_acp_prompt_blocks(text: &str, attachments: &[ChatAttachmentRef]) -> Vec<Value> {
    const MAX_INLINE_IMAGE_BYTES: usize = 10 * 1024 * 1024;
    let mut blocks = Vec::new();
    let mut extra_refs = Vec::new();
    for att in attachments {
        if att.is_image {
            if let Ok(bytes) = std::fs::read(&att.path) {
                if bytes.len() <= MAX_INLINE_IMAGE_BYTES {
                    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
                    blocks.push(json!({
                        "type": "image",
                        "data": encoded,
                        "mimeType": att.mime_type,
                    }));
                    continue;
                }
            }
        }
        extra_refs.push(format!("[Attachment ({}) : {}]", att.filename, att.path));
    }
    let full_text = join_prompt_with_attachments(text, &extra_refs);
    if !full_text.is_empty() || blocks.is_empty() {
        blocks.push(json!({
            "type": "text",
            "text": full_text,
        }));
    }
    blocks
}

fn prompt_user_message(prompt: &PendingPrompt) -> ChatMessage {
    let mut blocks = Vec::new();
    for attachment in &prompt.attachments {
        blocks.push(ChatBlock::Image {
            attachment: attachment.clone(),
        });
    }
    if !prompt.text.trim().is_empty() {
        blocks.push(ChatBlock::Text {
            text: prompt.text.clone(),
            citations: Vec::new(),
        });
    }
    if let Some(mode) = prompt.mode {
        blocks.push(ChatBlock::PromptDelivery { mode });
    }
    ChatMessage {
        id: format!("user-{}", chrono::Local::now().timestamp_millis()),
        role: ChatRole::User,
        blocks,
        created_at: now_timestamp(),
    }
}

#[derive(Default)]
struct AcpTurnState {
    active_prompt_req_id: Option<u64>,
    step_cancel_sent: bool,
    buffered_text: String,
    buffered_thinking: String,
    tool_titles: std::collections::HashMap<String, String>,
}

pub(crate) fn acp_tool_call_input(update: &Value) -> Option<Value> {
    let raw = update
        .get("rawInput")
        .or_else(|| update.get("arguments"))
        .or_else(|| update.get("input"))
        .filter(|v| !v.is_null())?;
    let parsed = if let Some(s) = raw.as_str() {
        let trimmed = s.trim();
        if trimmed.is_empty() {
            return None;
        }
        serde_json::from_str::<Value>(trimmed).unwrap_or_else(|_| raw.clone())
    } else {
        raw.clone()
    };
    if parsed.as_object().is_some_and(|obj| obj.is_empty()) {
        return None;
    }
    Some(parsed)
}

/// A permission the agent waits for: the id of its request, and its options to allow and to deny.
type PendingPermission = (Value, Option<String>, Option<String>);

/// Nobody answers a permission of a turn that was stopped. The agent still expects an answer to each.
async fn withdraw_permissions<W: AsyncWrite + Unpin>(
    stdin: &mut W,
    emitter: &ChatEmitter,
    pending: &mut HashMap<String, PendingPermission>,
) -> Result<(), String> {
    let withdrawn = std::mem::take(pending);
    for key in withdrawn.keys() {
        emitter.resolve_approval(key, "expired").await;
    }
    for (rpc_id, ..) in withdrawn.into_values() {
        write_rpc(
            stdin,
            &json!({
                "jsonrpc": "2.0",
                "id": rpc_id,
                "result": { "outcome": { "outcome": "cancelled" } },
            }),
        )
        .await?;
    }
    Ok(())
}

async fn write_session_prompt<W: AsyncWrite + Unpin>(
    stdin: &mut W,
    next_id: &AtomicU64,
    session_id: &str,
    turn: &mut AcpTurnState,
    prompt: &PendingPrompt,
) -> Result<(), String> {
    turn.buffered_text.clear();
    turn.buffered_thinking.clear();
    turn.step_cancel_sent = false;
    let req_id = next_id.fetch_add(1, Ordering::Relaxed);
    turn.active_prompt_req_id = Some(req_id);
    let prompt_text = prompt.wire_text.as_deref().unwrap_or(&prompt.text);
    write_rpc(
        stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "method": "session/prompt",
            "params": {
                "sessionId": session_id,
                "prompt": build_acp_prompt_blocks(prompt_text, &prompt.attachments),
            }
        }),
    )
    .await
}

async fn dispatch_acp_prompt<W: AsyncWrite + Unpin>(
    stdin: &mut W,
    next_id: &AtomicU64,
    emitter: &ChatEmitter,
    session_id: &str,
    turn: &mut AcpTurnState,
    prompt: PendingPrompt,
) -> Result<(), String> {
    emitter
        .push_user_message(prompt_user_message(&prompt))
        .await;
    write_session_prompt(stdin, next_id, session_id, turn, &prompt).await
}

pub(crate) struct AcpThinkingOption {
    pub config_id: String,
    pub current_value: Option<String>,
    pub options: Vec<EffortOption>,
}

fn usage_u64(usage: &Value, keys: &[&str]) -> u64 {
    keys.iter()
        .find_map(|key| usage.get(*key).and_then(Value::as_u64))
        .unwrap_or(0)
}

pub(super) fn extract_acp_turn_usage(
    result: &Value,
    input_includes_cache: bool,
) -> Option<crate::usage::StoredSessionUsage> {
    let usage = result
        .get("usage")
        .filter(|v| v.is_object())
        .or_else(|| result.pointer("/_meta/usage").filter(|v| v.is_object()))?;

    let raw_input = usage_u64(usage, &["inputTokens", "input_tokens"]);
    let output = usage_u64(usage, &["outputTokens", "output_tokens"]);
    let cache_read = usage_u64(
        usage,
        &[
            "cachedReadTokens",
            "cacheReadTokens",
            "cached_read_tokens",
            "cache_read_tokens",
        ],
    );
    let cache_write = usage_u64(
        usage,
        &[
            "cachedWriteTokens",
            "cacheWriteTokens",
            "cached_write_tokens",
            "cache_write_tokens",
        ],
    );
    let reasoning = usage_u64(
        usage,
        &[
            "reasoningTokens",
            "reasoning_tokens",
            "thoughtTokens",
            "thought_tokens",
            "reasoningOutputTokens",
            "reasoning_output_tokens",
        ],
    );
    if raw_input + output + cache_read + cache_write + reasoning == 0 {
        return None;
    }
    let input = if input_includes_cache {
        raw_input.saturating_sub(cache_read.saturating_add(cache_write))
    } else {
        raw_input
    };
    Some(crate::usage::StoredSessionUsage {
        model: None,
        input_tokens: input,
        output_tokens: output,
        cache_read_tokens: cache_read,
        cache_write_tokens: cache_write,
        reasoning_tokens: reasoning,
        cost_usd: 0.0,
    })
}

pub(super) fn extract_acp_cost_usd(update: &Value) -> Option<f64> {
    let cost = update.get("cost")?;
    let currency = cost
        .get("currency")
        .and_then(Value::as_str)
        .unwrap_or("USD");
    if !currency.eq_ignore_ascii_case("USD") {
        return None;
    }
    let amount = cost.get("amount").and_then(Value::as_f64)?;
    (amount.is_finite() && amount >= 0.0).then_some(amount)
}

pub(crate) fn extract_acp_thinking_option(container: &Value) -> Option<AcpThinkingOption> {
    let config_opts = container.get("configOptions").and_then(|v| v.as_array())?;
    let opt = config_opts.iter().find(|o| {
        let category = o.get("category").and_then(|v| v.as_str()).unwrap_or("");
        let id = o.get("id").and_then(|v| v.as_str()).unwrap_or("");
        matches!(category, "effort" | "thinking" | "thought" | "reasoning")
            || matches!(id, "effort" | "thinking" | "thought" | "reasoning")
    })?;
    let config_id = opt
        .get("id")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| "thinking".to_string());
    let current_value = opt
        .get("currentValue")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let options: Vec<EffortOption> = opt
        .get("options")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|o| {
                    let value = o
                        .get("value")
                        .or_else(|| o.get("id"))
                        .and_then(|v| v.as_str())?
                        .to_string();
                    let label = o
                        .get("name")
                        .or_else(|| o.get("description"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    Some(EffortOption {
                        value,
                        label,
                        order: 0,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    if options.is_empty() {
        return None;
    }
    Some(AcpThinkingOption {
        config_id,
        current_value,
        options: crate::chat::normalize_efforts(options),
    })
}

fn acp_model_option(container: &Value) -> Option<&Value> {
    container
        .get("configOptions")?
        .as_array()?
        .iter()
        .find(|opt| {
            opt.get("category").and_then(Value::as_str) == Some("model")
                || opt.get("id").and_then(Value::as_str) == Some("model")
        })
}

fn model_selection_request(
    id: u64,
    session_id: &str,
    model: &str,
    config_id: Option<&str>,
) -> Value {
    if let Some(config_id) = config_id {
        json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "session/set_config_option",
            "params": { "sessionId": session_id, "configId": config_id, "value": model }
        })
    } else {
        json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "session/set_model",
            "params": { "sessionId": session_id, "modelId": model }
        })
    }
}

pub(crate) fn extract_acp_models(container: &Value) -> Option<(Option<String>, Vec<ModelOption>)> {
    if let Some(models_obj) = container.get("models").filter(|v| !v.is_null()) {
        let cur = models_obj
            .get("currentModelId")
            .or_else(|| models_obj.get("currentModel"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let avail = models_obj
            .get("availableModels")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|m| {
                        let id = m
                            .get("modelId")
                            .or_else(|| m.get("id"))
                            .and_then(|v| v.as_str())?
                            .to_string();
                        let name = m
                            .get("name")
                            .and_then(|v| v.as_str())
                            .unwrap_or(&id)
                            .to_string();
                        Some(ModelOption::new(id, name))
                    })
                    .collect()
            })
            .unwrap_or_default();
        return Some((cur, avail));
    }

    if let Some(model_opt) = acp_model_option(container) {
        let cur = model_opt
            .get("currentValue")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let mut avail: Vec<ModelOption> = model_opt
            .get("options")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|m| {
                        let id = m
                            .get("value")
                            .or_else(|| m.get("id"))
                            .and_then(|v| v.as_str())?
                            .to_string();
                        let name = m
                            .get("name")
                            .and_then(|v| v.as_str())
                            .unwrap_or(&id)
                            .to_string();
                        Some(ModelOption::new(id, name))
                    })
                    .collect()
            })
            .unwrap_or_default();
        // Thinking tiers are session-wide; mirror them onto every model.
        if let Some(thinking) = extract_acp_thinking_option(container) {
            for model in &mut avail {
                if model.efforts.is_empty() {
                    model.efforts = thinking.options.clone();
                }
            }
        }
        return Some((cur, avail));
    }

    None
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AcpLoopExit {
    Completed,
    Shutdown,
}

pub async fn run_acp_driver(
    cfg: ChatLaunchConfig,
    emitter: ChatEmitter,
    cmd_rx: mpsc::UnboundedReceiver<DriverCommand>,
) -> Result<(), String> {
    let mut cmd = if cfg.runner == "opencode" {
        let mut c = Command::new("opencode");
        c.arg("acp");
        c
    } else if cfg.runner == "commandcode" {
        let mut c = Command::new("command-code");
        c.arg("acp");
        c
    } else {
        let mut c = Command::new("agy");
        c.args(["acp", "--stdio"]);
        for dir in std::iter::once(&cfg.item_dir).chain(&cfg.extra_source_dirs) {
            if *dir != cfg.cwd {
                c.arg("--add-dir");
                c.arg(dir);
            }
        }
        c
    };
    apply_common_env(&mut cmd, &cfg);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn `{} acp`: {e}", cfg.runner))?;
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "Failed to capture ACP stdin".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to capture ACP stdout".to_string())?;
    let stderr = child.stderr.take();

    if let Some(stderr) = stderr {
        crate::chat::forward_stderr_errors(stderr, emitter.clone(), cfg.runner.clone());
    }

    match run_acp_driver_loop(cfg, emitter, cmd_rx, stdin, stdout).await {
        Ok(AcpLoopExit::Shutdown) => {
            let _ = child.kill().await;
            let _ = child.wait().await;
            Ok(())
        }
        Ok(AcpLoopExit::Completed) => {
            let _ = child.wait().await;
            Ok(())
        }
        Err(err) => Err(err),
    }
}

async fn run_acp_driver_loop<W, R>(
    cfg: ChatLaunchConfig,
    emitter: ChatEmitter,
    mut cmd_rx: mpsc::UnboundedReceiver<DriverCommand>,
    mut stdin: W,
    stdout: R,
) -> Result<AcpLoopExit, String>
where
    W: AsyncWrite + Unpin,
    R: AsyncRead + Unpin,
{
    let folders = AgentFolders::of(&cfg);
    let next_id = AtomicU64::new(1);
    let init_id = next_id.fetch_add(1, Ordering::Relaxed);
    write_rpc(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": init_id,
            "method": "initialize",
            "params": {
                "protocolVersion": 1,
                "clientCapabilities": {},
                "clientInfo": { "name": "engineer", "version": "0.1.0" }
            }
        }),
    )
    .await?;

    let mut stdout_lines = BufReader::new(stdout).lines();
    let mut acp_session_id: Option<String> = None;
    let mut thinking_option: Option<AcpThinkingOption> = None;
    let mut selected_thinking: Option<String> =
        sanitize_thinking_level(cfg.thinking_level.as_deref());
    let mut thinking_explicit = selected_thinking.is_some();
    let mut selected_model: Option<String> = cfg.model.clone();
    let mut new_sess_req_id: Option<u64> = None;
    let mut startup_config_request = None;
    let mut apply_startup_effort = true;
    let mut model_config_id = None;
    let mut turn = AcpTurnState::default();
    let mut last_reported_cost_usd: f64 = 0.0;
    let mut pending_perms: HashMap<String, PendingPermission> = HashMap::new();
    let mut prompt_queue = PromptQueue::default();

    loop {
        tokio::select! {
            maybe_cmd = cmd_rx.recv() => {
                let Some(cmd) = maybe_cmd else { break; };
                match cmd {
                    DriverCommand::SendPrompt {
                        id,
                        text,
                        wire_text,
                        attachments,
                        mode,
                    } => {
                        let mut prompt = PendingPrompt {
                            id,
                            text,
                            wire_text,
                            attachments,
                            mode,
                        };
                        let session_ready =
                            acp_session_id.is_some() && startup_config_request.is_none();
                        match decide_intake(session_ready, turn.active_prompt_req_id.is_some()) {
                            IntakeDecision::DispatchImmediately => {
                                if prompt.mode == Some(PromptMode::Queue) {
                                    prompt.mode = None;
                                }
                                if let Some(sid) = acp_session_id.as_deref() {
                                    dispatch_acp_prompt(
                                        &mut stdin,
                                        &next_id,
                                        &emitter,
                                        sid,
                                        &mut turn,
                                        prompt,
                                    )
                                    .await?;
                                }
                            }
                            IntakeDecision::EnqueueStarting => {
                                prompt_queue.push(prompt);
                                emitter.set_queued_prompts(prompt_queue.snapshot()).await;
                                emitter.set_turn_active(true, "starting").await;
                            }
                            IntakeDecision::EnqueueActiveTurn => {
                                prompt_queue.push(prompt);
                                emitter.set_queued_prompts(prompt_queue.snapshot()).await;
                            }
                        }
                    }
                    DriverCommand::AnswerApproval { request_id, decision, .. } => {
                        if let Some((rpc_id, allow_opt, deny_opt)) = pending_perms.remove(&request_id) {
                            let outcome = if decision == "deny" {
                                if let Some(opt) = deny_opt {
                                    json!({ "outcome": "selected", "optionId": opt })
                                } else {
                                    json!({ "outcome": "cancelled" })
                                }
                            } else if let Some(opt) = allow_opt {
                                json!({ "outcome": "selected", "optionId": opt })
                            } else {
                                json!({ "outcome": "cancelled" })
                            };
                            write_rpc(
                                &mut stdin,
                                &json!({
                                    "jsonrpc": "2.0",
                                    "id": rpc_id,
                                    "result": { "outcome": outcome },
                                }),
                            ).await?;
                            emitter.resolve_approval(&request_id, &decision).await;
                        }
                    }
                    DriverCommand::SetModel { model } => {
                        selected_model = Some(model.clone());
                        emitter.set_current_model(Some(model.clone())).await;
                        if let Some(sid) = &acp_session_id {
                            let req_id = next_id.fetch_add(1, Ordering::Relaxed);
                            write_rpc(
                                &mut stdin,
                                &model_selection_request(req_id, sid, &model, model_config_id.as_deref()),
                            )
                            .await?;
                        }
                    }
                    DriverCommand::SetThinkingLevel { level } => {
                        thinking_explicit = level.is_some();
                        selected_thinking = level;
                        if let (Some(sid), Some(opt), Some(value)) = (
                            acp_session_id.as_deref(),
                            thinking_option.as_ref(),
                            selected_thinking.as_deref(),
                        ) {
                            let req_id = next_id.fetch_add(1, Ordering::Relaxed);
                            write_rpc(
                                &mut stdin,
                                &json!({
                                    "jsonrpc": "2.0",
                                    "id": req_id,
                                    "method": "session/set_config_option",
                                    "params": {
                                        "sessionId": sid,
                                        "configId": opt.config_id,
                                        "value": value,
                                    }
                                }),
                            )
                            .await?;
                        }
                    }
                    DriverCommand::RemoveQueuedPrompt { id } => {
                        if prompt_queue.remove(&id).is_some() {
                            emitter.set_queued_prompts(prompt_queue.snapshot()).await;
                        }
                    }
                    DriverCommand::Interrupt => {
                        prompt_queue.clear();
                        emitter.set_queued_prompts(Vec::new()).await;
                        if let Some(sid) = &acp_session_id {
                            let _ = write_rpc(
                                &mut stdin,
                                &json!({
                                    "jsonrpc": "2.0",
                                    "method": "session/cancel",
                                    "params": { "sessionId": sid }
                                }),
                            ).await;
                            withdraw_permissions(&mut stdin, &emitter, &mut pending_perms).await?;
                            if turn.active_prompt_req_id.is_none() {
                                emitter.set_turn_active(false, "interrupted").await;
                            }
                        } else {
                            emitter.set_turn_active(false, "interrupted").await;
                        }
                    }
                    DriverCommand::Shutdown => {
                        prompt_queue.clear();
                        return Ok(AcpLoopExit::Shutdown);
                    }
                }
            }
            maybe_line = stdout_lines.next_line() => {
                let line = match maybe_line {
                    Ok(Some(l)) => l,
                    Ok(None) => break,
                    Err(e) => {
                        emitter.push_error(format!("ACP stdout read error: {e}")).await;
                        break;
                    }
                };
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
                    continue;
                };

                if let Some(id) = val.get("id") {
                    if val.get("method").is_none() {
                        if id.as_u64() == Some(init_id) {
                            if let Some(err) = val.get("error") {
                                return Err(format!("ACP initialize failed: {err}"));
                            }
                            let req_id = next_id.fetch_add(1, Ordering::Relaxed);
                            new_sess_req_id = Some(req_id);
                            let mcp_servers = std::env::current_exe()
                                .ok()
                                .map(|exe| {
                                    json!([{
                                        "name": "engineer",
                                        "command": exe.to_string_lossy(),
                                        "args": ["mcp"],
                                        "env": ecplane_tools_env(&cfg)
                                            .into_iter()
                                            .map(|(name, value)| json!({ "name": name, "value": value }))
                                            .collect::<Vec<_>>(),
                                    }])
                                })
                                .unwrap_or_else(|| json!([]));
                            write_rpc(
                                &mut stdin,
                                &json!({
                                    "jsonrpc": "2.0",
                                    "id": req_id,
                                    "method": "session/new",
                                    "params": {
                                        "cwd": cfg.cwd,
                                        "mcpServers": mcp_servers,
                                    }
                                }),
                            ).await?;
                        } else if id.as_u64() == new_sess_req_id
                            || id.as_u64().is_some_and(|id| startup_config_request == Some(id))
                        {
                            if id.as_u64() == new_sess_req_id {
                                if let Some(err) = val.get("error") {
                                    return Err(format!("ACP session/new failed: {err}"));
                                }
                                let sid = val
                                    .pointer("/result/sessionId")
                                    .and_then(|v| v.as_str())
                                    .map(str::to_string);
                                let mut current_model_id: Option<String> = None;
                                if let Some(result) = val.get("result") {
                                    model_config_id = acp_model_option(result)
                                        .and_then(|option| option.get("id"))
                                        .and_then(Value::as_str)
                                        .map(str::to_owned);
                                    if let Some((cur, mut avail)) = extract_acp_models(result) {
                                        current_model_id = cur.clone();
                                        if avail.is_empty() && cfg.runner == "opencode" {
                                            avail = crate::chat::list_opencode_models().await;
                                        }
                                        if selected_model.is_none() {
                                            selected_model = cur;
                                        }
                                        emitter.set_models(selected_model.clone(), avail).await;
                                    } else if cfg.runner == "opencode" {
                                        let avail = crate::chat::list_opencode_models().await;
                                        if !avail.is_empty() {
                                            emitter.set_models(selected_model.clone(), avail).await;
                                        }
                                    }
                                }
                                acp_session_id = sid.clone();
                                if let Some(sid_val) = &sid {
                                    emitter.set_agent_session_id(sid_val.clone()).await;
                                }
                                if let Some(result) = val.get("result") {
                                    if let Some(opt) = extract_acp_thinking_option(result) {
                                        if !thinking_explicit {
                                            if let Some(cur) = opt.current_value.clone() {
                                                selected_thinking = Some(cur);
                                            }
                                        }
                                        thinking_option = Some(opt);
                                    }
                                }
                                let needs_model_switch = matches!(
                                    (&sid, &selected_model),
                                    (Some(_), Some(pref)) if current_model_id.as_deref() != Some(pref.as_str())
                                );
                                if needs_model_switch {
                                    if let (Some(sid), Some(pref)) = (&sid, &selected_model) {
                                        let req_id = next_id.fetch_add(1, Ordering::Relaxed);
                                        startup_config_request = Some(req_id);
                                        write_rpc(
                                            &mut stdin,
                                            &model_selection_request(req_id, sid, pref, model_config_id.as_deref()),
                                        )
                                        .await?;
                                        emitter.set_current_model(Some(pref.clone())).await;
                                    }
                                }
                            } else {
                                if let Some(err) = val.get("error") {
                                    return Err(format!("ACP rejected the initial model or effort: {err}"));
                                }
                                startup_config_request = None;
                                if let Some(option) = val.get("result").and_then(extract_acp_thinking_option) {
                                    thinking_option = Some(option);
                                }
                            }
                            if startup_config_request.is_some() {
                                continue;
                            }
                            if std::mem::take(&mut apply_startup_effort) && thinking_explicit {
                                if let (Some(sid), Some(option), Some(value)) = (
                                    acp_session_id.as_deref(),
                                    thinking_option.as_ref(),
                                    selected_thinking.as_deref(),
                                ) {
                                    if option.current_value.as_deref() != Some(value) {
                                        let req_id = next_id.fetch_add(1, Ordering::Relaxed);
                                        startup_config_request = Some(req_id);
                                        write_rpc(
                                            &mut stdin,
                                            &json!({
                                                "jsonrpc": "2.0",
                                                "id": req_id,
                                                "method": "session/set_config_option",
                                                "params": {
                                                    "sessionId": sid,
                                                    "configId": option.config_id,
                                                    "value": value,
                                                }
                                            }),
                                        ).await?;
                                        continue;
                                    }
                                }
                            }
                            match decide_startup_dispatch(
                                cfg.seed_prompt.is_some(),
                                prompt_queue.is_empty(),
                            ) {
                                StartupDispatch::Seed => {
                                    if let (Some(sid), Some(seed)) = (
                                        acp_session_id.as_deref(),
                                        cfg.seed_prompt.as_deref(),
                                    ) {
                                        emitter
                                            .push_user_message(ChatMessage {
                                                id: format!(
                                                    "user-seed-{}",
                                                    chrono::Local::now().timestamp_millis()
                                                ),
                                                role: ChatRole::User,
                                                blocks: vec![ChatBlock::Text {
                                                    text: seed.to_string(),
                                                    citations: Vec::new(),
                                                }],
                                                created_at: now_timestamp(),
                                            })
                                            .await;
                                        let seed_prompt = PendingPrompt {
                                            id: String::new(),
                                            text: seed.to_string(),
                                            wire_text: None,
                                            attachments: Vec::new(),
                                            mode: None,
                                        };
                                        write_session_prompt(
                                            &mut stdin,
                                            &next_id,
                                            sid,
                                            &mut turn,
                                            &seed_prompt,
                                        )
                                        .await?;
                                    } else {
                                        emitter.set_turn_active(false, "idle").await;
                                    }
                                }
                                StartupDispatch::Queued => {
                                    if let Some(sid) = acp_session_id.as_deref() {
                                        if let Some(mut next) = prompt_queue.pop_front() {
                                            if next.mode == Some(PromptMode::Queue) {
                                                next.mode = None;
                                            }
                                            dispatch_acp_prompt(
                                                &mut stdin,
                                                &next_id,
                                                &emitter,
                                                sid,
                                                &mut turn,
                                                next,
                                            )
                                            .await?;
                                            emitter
                                                .set_queued_prompts(prompt_queue.snapshot())
                                                .await;
                                        }
                                    }
                                }
                                StartupDispatch::Idle => {
                                    emitter.set_turn_active(false, "idle").await;
                                }
                            }
                        } else {
                            let boundary = decide_turn_boundary(
                                id.as_u64(),
                                turn.active_prompt_req_id,
                                prompt_queue.is_empty(),
                            );
                            if boundary != BoundaryDecision::NotABoundary {
                                if let Some(err) = val.get("error") {
                                    emitter.push_error(format!("Prompt error: {err}")).await;
                                } else if let Some(result) = val.get("result") {
                                    if let Some(usage) =
                                        extract_acp_turn_usage(result, cfg.runner == "commandcode")
                                    {
                                        emitter.record_usage(usage).await;
                                    }
                                }
                                emitter
                                    .flush_assistant_buffers(
                                        &mut turn.buffered_thinking,
                                        &mut turn.buffered_text,
                                    )
                                    .await;
                                turn.active_prompt_req_id = None;
                                withdraw_permissions(&mut stdin, &emitter, &mut pending_perms).await?;
                                emitter.set_turn_active(false, turn_end_status(&val)).await;
                                if boundary == BoundaryDecision::FinishAndDispatchNext {
                                    if let Some(sid) = acp_session_id.as_deref() {
                                        if let Some(next) = prompt_queue.pop_front() {
                                            dispatch_acp_prompt(
                                                &mut stdin,
                                                &next_id,
                                                &emitter,
                                                sid,
                                                &mut turn,
                                                next,
                                            )
                                            .await?;
                                            emitter
                                                .set_queued_prompts(prompt_queue.snapshot())
                                                .await;
                                        }
                                    }
                                }
                            }
                        }
                        continue;
                    }
                }

                let method = val.get("method").and_then(|v| v.as_str()).unwrap_or("");
                let params = val.get("params").cloned().unwrap_or(Value::Null);

                if let Some(rpc_id) = val.get("id").cloned() {
                    if method == "session/request_permission" {
                        let tool_name = params
                            .pointer("/toolCall/title")
                            .or_else(|| params.pointer("/toolCall/kind"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("tool")
                            .to_string();
                        let options = params.get("options").and_then(|v| v.as_array());
                        let allow_opt = options.and_then(|arr| {
                            arr.iter()
                                .find(|o| matches!(o.get("kind").and_then(|k| k.as_str()), Some("allow_once" | "allow_always")))
                                .and_then(|o| o.get("optionId").and_then(|v| v.as_str()))
                                .map(str::to_string)
                        });
                        let deny_opt = options.and_then(|arr| {
                            arr.iter()
                                .find(|o| matches!(o.get("kind").and_then(|k| k.as_str()), Some("reject_once" | "reject_always")))
                                .and_then(|o| o.get("optionId").and_then(|v| v.as_str()))
                                .map(str::to_string)
                        });

                        let level = emitter.approval_level().await;
                        if should_auto_approve_acp(level, &folders, &tool_name, &params["toolCall"]) {
                            if let Some(opt) = allow_opt {
                                write_rpc(
                                    &mut stdin,
                                    &json!({
                                        "jsonrpc": "2.0",
                                        "id": rpc_id,
                                        "result": { "outcome": { "outcome": "selected", "optionId": opt } }
                                    }),
                                ).await?;
                                continue;
                            }
                        }

                        let req_key = format!("acp-{rpc_id}");
                        pending_perms.insert(req_key.clone(), (rpc_id, allow_opt, deny_opt));
                        emitter
                            .push_approval_request(PendingApproval {
                                request_id: req_key,
                                kind: ApprovalKind::Permission,
                                tool_name: tool_name.clone(),
                                summary: tool_name,
                                input: params,
                                questions: Vec::new(),
                            })
                            .await;
                    }
                    continue;
                }

                if method == "session/update" {
                    let update = params.get("update").unwrap_or(&params);
                    let kind = update.get("sessionUpdate").and_then(|v| v.as_str()).unwrap_or("");
                    match kind {
                        "agent_message_chunk" => {
                            if let Some(t) = update.pointer("/content/text").and_then(|v| v.as_str()) {
                                turn.buffered_text.push_str(t);
                                emitter.push_delta("text", t).await;
                            }
                        }
                        "agent_thought_chunk" => {
                            if let Some(t) = update.pointer("/content/text").and_then(|v| v.as_str()) {
                                turn.buffered_thinking.push_str(t);
                                emitter.push_delta("reasoning", t).await;
                            }
                        }
                        "tool_call" => {
                            // ACP has no message-boundary event; flush before a tool call so
                            // separate assistant steps aren't concatenated into one message.
                            emitter
                                .flush_assistant_buffers(
                                    &mut turn.buffered_thinking,
                                    &mut turn.buffered_text,
                                )
                                .await;
                            let call_id = update.get("toolCallId").and_then(|v| v.as_str()).unwrap_or("").to_string();
                            let title = update
                                .get("title")
                                .or_else(|| update.get("kind"))
                                .and_then(|v| v.as_str())
                                .unwrap_or("tool")
                                .to_string();
                            if !call_id.is_empty() {
                                turn.tool_titles.insert(call_id.clone(), title.clone());
                            }
                            let input = acp_tool_call_input(update).unwrap_or(Value::Null);
                            emitter.push_tool_call(call_id, title, input).await;
                        }
                        "tool_call_update" => {
                            let call_id = update.get("toolCallId").and_then(|v| v.as_str()).unwrap_or("").to_string();
                            let title = update
                                .get("title")
                                .and_then(|v| v.as_str())
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(str::to_string)
                                .inspect(|t| {
                                    if !call_id.is_empty() {
                                        turn.tool_titles.insert(call_id.clone(), t.clone());
                                    }
                                })
                                .or_else(|| turn.tool_titles.get(&call_id).cloned())
                                .unwrap_or_else(|| "tool".to_string());
                            if let Some(input) = acp_tool_call_input(update) {
                                emitter.push_tool_call(call_id.clone(), title.clone(), input).await;
                            }
                            let status = update.get("status").and_then(|v| v.as_str()).unwrap_or("");
                            if matches!(status, "completed" | "failed") {
                                let output = update
                                    .get("content")
                                    .and_then(|v| v.as_array())
                                    .map(|arr| {
                                        arr.iter()
                                            .filter_map(|c| c.pointer("/content/text").or_else(|| c.get("text")).and_then(|v| v.as_str()))
                                            .collect::<Vec<_>>()
                                            .join("\n")
                                    })
                                    .unwrap_or_default();
                                emitter.push_tool_result(call_id, title, output, status == "failed", Vec::new()).await;
                                // ACP accepts one active prompt, so steering waits for a tool
                                // result before cancelling the turn and delivering the next prompt.
                                if should_cancel_at_step(
                                    prompt_queue.should_steer_next(),
                                    turn.active_prompt_req_id.is_some(),
                                    turn.step_cancel_sent,
                                ) {
                                    if let Some(sid) = acp_session_id.as_deref() {
                                        write_rpc(
                                            &mut stdin,
                                            &json!({
                                                "jsonrpc": "2.0",
                                                "method": "session/cancel",
                                                "params": { "sessionId": sid }
                                            }),
                                        )
                                        .await?;
                                        withdraw_permissions(&mut stdin, &emitter, &mut pending_perms).await?;
                                        turn.step_cancel_sent = true;
                                    }
                                }
                            }
                        }
                        "usage_update" => {
                            if let Some(amount) = extract_acp_cost_usd(update) {
                                let delta = amount - last_reported_cost_usd;
                                last_reported_cost_usd = amount;
                                if delta > 0.0 {
                                    emitter
                                        .record_usage(crate::usage::StoredSessionUsage {
                                            cost_usd: delta,
                                            ..Default::default()
                                        })
                                        .await;
                                }
                            }
                        }
                        "config_option_update" => {
                            if let Some(opt) = extract_acp_thinking_option(update) {
                                if !thinking_explicit {
                                    if let Some(cur) = opt.current_value.clone() {
                                        selected_thinking = Some(cur);
                                    }
                                }
                                thinking_option = Some(opt);
                            }
                            if let Some((cur, avail)) = extract_acp_models(update) {
                                let was_none = selected_model.is_none();
                                if was_none {
                                    selected_model = cur.clone();
                                }
                                if !avail.is_empty() {
                                    emitter.set_models(selected_model.clone(), avail).await;
                                } else if was_none && cur.is_some() {
                                    emitter.set_current_model(cur).await;
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
    }

    Ok(AcpLoopExit::Completed)
}

/// An ACP agent answers every prompt, also one it had to give up on or was told
/// to cancel, so an answer alone does not mean the work was finished.
fn turn_end_status(reply: &Value) -> &'static str {
    if reply.get("error").is_some() {
        "failed"
    } else if reply.pointer("/result/stopReason").and_then(Value::as_str) == Some("cancelled") {
        "interrupted"
    } else {
        "idle"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_prompt_that_failed_or_was_cancelled_is_not_reported_as_finished() {
        for (reply, expected) in [
            (
                json!({ "id": 1, "result": { "stopReason": "end_turn" } }),
                "idle",
            ),
            (
                json!({ "id": 1, "result": { "stopReason": "cancelled" } }),
                "interrupted",
            ),
            (
                json!({ "id": 1, "error": { "message": "out of credit" } }),
                "failed",
            ),
        ] {
            assert_eq!(turn_end_status(&reply), expected);
        }
    }
    use std::path::Path;
    use std::sync::atomic::AtomicBool;
    use std::sync::{Arc, Mutex as StdMutex};
    use std::time::Duration;

    use engineer_core::sessions::{create_session_with_mode, session_chat_path, SessionMode};
    use tempfile::TempDir;
    use tokio::io::{DuplexStream, Lines};
    use tokio::sync::{broadcast, Mutex};
    use tokio::task::JoinHandle;

    use crate::chat::{ChatApprovalLevel, ChatHub, ChatRuntimeState, RunningChat};

    #[test]
    fn startup_model_selection_uses_the_agent_model_option_when_advertised() {
        let session = json!({
            "configOptions": [{ "category": "model", "id": "provider-model" }]
        });
        let config_id = acp_model_option(&session)
            .and_then(|option| option.get("id"))
            .and_then(Value::as_str);
        let modern = model_selection_request(2, "session", "provider/model", config_id);
        assert_eq!(modern["method"], "session/set_config_option");
        assert_eq!(modern["params"]["configId"], "provider-model");
        assert_eq!(modern["params"]["value"], "provider/model");

        let legacy = model_selection_request(2, "session", "gemini-4-hydrogen-low", None);
        assert_eq!(legacy["method"], "session/set_model");
        assert_eq!(legacy["params"]["modelId"], "gemini-4-hydrogen-low");
    }

    #[test]
    fn extract_acp_models_reads_legacy_models_object() {
        let payload = json!({
            "sessionId": "s1",
            "models": {
                "currentModelId": "gemini-4-hydrogen-low",
                "availableModels": [
                    { "modelId": "gemini-4-hydrogen-low", "name": "Gemini 4 Hydrogen Low" },
                    { "id": "gemini-4-hydrogen-high" }
                ]
            }
        });
        let (cur, avail) = extract_acp_models(&payload).expect("should parse models");
        assert_eq!(cur.as_deref(), Some("gemini-4-hydrogen-low"));
        assert_eq!(avail.len(), 2);
        assert_eq!(avail[0].id, "gemini-4-hydrogen-low");
        assert_eq!(avail[0].name, "Gemini 4 Hydrogen Low");
        assert_eq!(avail[1].id, "gemini-4-hydrogen-high");
        assert_eq!(avail[1].name, "gemini-4-hydrogen-high");
    }

    #[test]
    fn extract_acp_models_reads_opencode_config_options() {
        let payload = json!({
            "sessionId": "s2",
            "configOptions": [
                {
                    "id": "mode",
                    "category": "mode",
                    "currentValue": "build",
                    "options": [{ "value": "build", "name": "build" }]
                },
                {
                    "id": "model",
                    "category": "model",
                    "currentValue": "9router/oc/deepseek-v4.1-flash-free",
                    "options": [
                        { "value": "opencode/big-pickle", "name": "OpenCode/Big Pickle" },
                        { "value": "9router/oc/deepseek-v4.1-flash-free", "name": "9Router/oc/deepseek-v4.1-flash-free" }
                    ]
                }
            ]
        });
        let (cur, avail) = extract_acp_models(&payload).expect("should parse configOptions");
        assert_eq!(cur.as_deref(), Some("9router/oc/deepseek-v4.1-flash-free"));
        assert_eq!(avail.len(), 2);
        assert_eq!(avail[0].id, "opencode/big-pickle");
        assert_eq!(avail[0].name, "OpenCode/Big Pickle");
    }

    #[test]
    fn extract_acp_turn_usage_reads_commandcode_payload_and_normalizes_cache() {
        let result = json!({
            "stopReason": "end_turn",
            "usage": {
                "totalTokens": 100,
                "inputTokens": 80,
                "outputTokens": 20,
                "cachedReadTokens": 50,
                "cachedWriteTokens": 10
            }
        });
        let usage = extract_acp_turn_usage(&result, true).expect("usage");
        assert_eq!(usage.input_tokens, 20);
        assert_eq!(usage.output_tokens, 20);
        assert_eq!(usage.cache_read_tokens, 50);
        assert_eq!(usage.cache_write_tokens, 10);
        assert_eq!(usage.reasoning_tokens, 0);
    }

    #[test]
    fn extract_acp_turn_usage_falls_back_to_meta_usage() {
        let result = json!({
            "stopReason": "end_turn",
            "_meta": {
                "usage": {
                    "inputTokens": 120,
                    "outputTokens": 30,
                    "cacheReadTokens": 100,
                    "cacheWriteTokens": 0
                }
            }
        });
        let usage = extract_acp_turn_usage(&result, true).expect("usage");
        assert_eq!(usage.input_tokens, 20);
        assert_eq!(usage.output_tokens, 30);
        assert_eq!(usage.cache_read_tokens, 100);
        assert!(extract_acp_turn_usage(&json!({ "usage": {} }), true).is_none());
    }

    #[test]
    fn extract_acp_cost_usd_reads_cumulative_usd_cost() {
        let update = json!({
            "sessionUpdate": "usage_update",
            "used": 1000,
            "size": 200000,
            "cost": { "amount": 0.0125, "currency": "USD" }
        });
        assert_eq!(extract_acp_cost_usd(&update), Some(0.0125));
        assert_eq!(
            extract_acp_cost_usd(&json!({ "cost": { "amount": 1.0, "currency": "credits" } })),
            None
        );
        assert_eq!(
            extract_acp_cost_usd(&json!({ "used": 10, "size": 20 })),
            None
        );
    }

    #[test]
    fn extract_acp_thinking_option_reads_effort_config_option() {
        let payload = json!({
            "configOptions": [
                { "id": "model", "category": "model", "currentValue": "m1", "options": [{ "value": "m1", "name": "M1" }] },
                {
                    "id": "thinking",
                    "category": "thinking",
                    "currentValue": "medium",
                    "options": [
                        { "value": "high", "name": "High" },
                        { "value": "low", "name": "Low" },
                        { "value": "ultra", "name": "Ultra" }
                    ]
                }
            ]
        });
        let opt = extract_acp_thinking_option(&payload).expect("should find thinking option");
        assert_eq!(opt.config_id, "thinking");
        assert_eq!(opt.current_value.as_deref(), Some("medium"));
        let values: Vec<&str> = opt.options.iter().map(|o| o.value.as_str()).collect();
        assert_eq!(values, vec!["low", "high", "ultra"]);

        let (_, avail) = extract_acp_models(&payload).expect("should parse models");
        assert_eq!(avail.len(), 1);
        assert_eq!(avail[0].efforts.len(), 3);
        assert_eq!(avail[0].efforts[2].value, "ultra");
    }

    fn test_launch_config(item_dir: &Path, session_id: &str, runner: &str) -> ChatLaunchConfig {
        ChatLaunchConfig {
            workspace: "ws".to_string(),
            cwd: item_dir.to_path_buf(),
            runner: runner.to_string(),
            session_id: session_id.to_string(),
            item_id: "item".to_string(),
            stage: None,
            item_dir: item_dir.to_path_buf(),
            artifacts_dir: item_dir.to_path_buf(),
            extra_source_dirs: Vec::new(),
            mention_targets: Vec::new(),
            mention_issue_cache: Arc::new(crate::github::IssueCache::default()),
            seed_prompt: None,
            system_instruction: None,
            resume: false,
            model: None,
            thinking_level: None,
            sql_mcp_enabled: false,
            sql_mcp_internal: false,
            agent_session_id: None,
        }
    }

    fn test_running_chat(
        item_dir: &Path,
        session_id: &str,
        cfg: &ChatLaunchConfig,
    ) -> (Arc<RunningChat>, ChatEmitter) {
        let hub = Arc::new(ChatHub::default());
        let key = ChatHub::key(&cfg.workspace, &cfg.item_id, session_id);
        let (tx, _rx) = broadcast::channel::<String>(64);
        let (turn_tx, _turn_rx) = broadcast::channel::<(bool, String)>(16);
        let mut base_cfg = cfg.clone();
        base_cfg.seed_prompt = None;
        base_cfg.system_instruction = None;
        let running = Arc::new(RunningChat {
            session_id: session_id.to_string(),
            item_dir: item_dir.to_path_buf(),
            base_cfg,
            hub: Arc::clone(&hub),
            key: key.clone(),
            driver: StdMutex::new(None),
            driver_lifecycle: Mutex::new(()),
            sending: Mutex::new(()),
            waiting: std::sync::Mutex::new(Vec::new()),
            pending_system_instruction: StdMutex::new(None),
            session_instruction: None,
            generation: AtomicU64::new(1),
            prompt_seq: AtomicU64::new(0),
            tx,
            turn_tx,
            state: Mutex::new(ChatRuntimeState {
                runner: cfg.runner.clone(),
                pending_handoff: false,
                handoff_from: None,
                messages: Vec::new(),
                pending_approvals: Vec::new(),
                queued_prompts: Vec::new(),
                approval_level: ChatApprovalLevel::Ask,
                current_model: cfg.model.clone(),
                current_thinking_level: cfg.thinking_level.clone(),
                available_models: Vec::new(),
                active_turn: false,
                live_thinking: String::new(),
                live_text: String::new(),
                live_citations: Vec::new(),
                status: "idle".to_string(),
                agent_session_id: None,
                title_sync_started: false,
                turn_diff_baseline: None,
            }),
            alive: AtomicBool::new(true),
            disk_writes: StdMutex::new(()),
            chat_path: session_chat_path(item_dir, session_id),
        });
        hub.insert(key, Arc::clone(&running));
        let emitter = ChatEmitter {
            running: Arc::clone(&running),
        };
        (running, emitter)
    }

    type RequestLines = Lines<BufReader<DuplexStream>>;

    struct AcpHarness {
        _tmp: TempDir,
        running: Arc<RunningChat>,
        cmd_tx: mpsc::UnboundedSender<DriverCommand>,
        stdout_writer: DuplexStream,
        requests: RequestLines,
        events: broadcast::Receiver<String>,
        driver: JoinHandle<Result<AcpLoopExit, String>>,
    }

    impl Drop for AcpHarness {
        fn drop(&mut self) {
            self.driver.abort();
        }
    }

    impl AcpHarness {
        fn new(seed_prompt: Option<&str>, model: Option<&str>, thinking: Option<&str>) -> Self {
            let tmp = TempDir::new().unwrap();
            let record =
                create_session_with_mode(tmp.path(), None, None, "commandcode", SessionMode::Chat)
                    .unwrap();
            let mut cfg = test_launch_config(tmp.path(), &record.id, "commandcode");
            cfg.seed_prompt = seed_prompt.map(str::to_string);
            cfg.model = model.map(str::to_string);
            cfg.thinking_level = thinking.map(str::to_string);
            let (running, emitter) = test_running_chat(tmp.path(), &record.id, &cfg);
            let events = running.tx.subscribe();

            let (driver_stdin, runner_stdin_reader) = tokio::io::duplex(1024 * 1024);
            let (driver_stdout, stdout_writer) = tokio::io::duplex(1024 * 1024);
            let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
            let driver = tokio::spawn(async move {
                run_acp_driver_loop(cfg, emitter, cmd_rx, driver_stdin, driver_stdout).await
            });

            Self {
                _tmp: tmp,
                running,
                cmd_tx,
                stdout_writer,
                requests: BufReader::new(runner_stdin_reader).lines(),
                events,
                driver,
            }
        }

        async fn next_request(&mut self) -> Value {
            let line = tokio::time::timeout(Duration::from_secs(2), self.requests.next_line())
                .await
                .expect("timed out waiting for ACP runner request")
                .expect("failed reading ACP runner request")
                .expect("ACP driver closed stdin");
            serde_json::from_str(&line).expect("ACP runner request should be JSON")
        }

        async fn expect_no_request(&mut self) {
            let result =
                tokio::time::timeout(Duration::from_millis(50), self.requests.next_line()).await;
            assert!(
                result.is_err(),
                "expected no additional ACP runner request, got {result:?}"
            );
        }

        async fn send_runner(&mut self, value: Value) {
            let line = serde_json::to_string(&value).unwrap();
            self.stdout_writer.write_all(line.as_bytes()).await.unwrap();
            self.stdout_writer.write_all(b"\n").await.unwrap();
            self.stdout_writer.flush().await.unwrap();
        }

        async fn next_event(&mut self) -> Value {
            let json = tokio::time::timeout(Duration::from_secs(2), self.events.recv())
                .await
                .expect("timed out waiting for chat event")
                .expect("chat event channel closed");
            serde_json::from_str(&json).expect("chat event should be JSON")
        }

        async fn expect_no_event(&mut self) {
            let result = tokio::time::timeout(Duration::from_millis(50), self.events.recv()).await;
            assert!(result.is_err(), "expected no chat event, got {result:?}");
        }

        async fn collect_events_until(
            &mut self,
            mut done: impl FnMut(&Value) -> bool,
        ) -> Vec<Value> {
            let mut events = Vec::new();
            loop {
                let event = self.next_event().await;
                let finished = done(&event);
                events.push(event);
                if finished {
                    return events;
                }
            }
        }

        async fn respond_to_initialize(&mut self) {
            let init = self.next_request().await;
            assert_eq!(init["method"], "initialize");
            let id = init["id"].clone();
            self.send_runner(json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {}
            }))
            .await;
        }

        async fn read_session_new(&mut self) -> Value {
            let request = self.next_request().await;
            assert_eq!(request["method"], "session/new");
            request
        }

        async fn become_ready(&mut self) {
            self.respond_to_initialize().await;
            let new_session = self.read_session_new().await;
            let id = new_session["id"].clone();
            self.send_runner(json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": { "sessionId": "sid-1" }
            }))
            .await;
            let events = self
                .collect_events_until(|event| {
                    event["type"] == "turn_state"
                        && event["active_turn"] == false
                        && event["status"] == "idle"
                })
                .await;
            assert!(events.iter().all(|event| event["type"] != "error"));
        }

        fn send_prompt(&self, id: &str, text: &str) {
            self.send_prompt_with(id, text, None, Vec::new());
        }

        fn send_prompt_with(
            &self,
            id: &str,
            text: &str,
            wire_text: Option<&str>,
            attachments: Vec<ChatAttachmentRef>,
        ) {
            self.send_prompt_with_mode(id, text, wire_text, attachments, None);
        }

        fn send_prompt_with_mode(
            &self,
            id: &str,
            text: &str,
            wire_text: Option<&str>,
            attachments: Vec<ChatAttachmentRef>,
            mode: Option<PromptMode>,
        ) {
            self.cmd_tx
                .send(DriverCommand::SendPrompt {
                    id: id.to_string(),
                    text: text.to_string(),
                    wire_text: wire_text.map(str::to_string),
                    attachments,
                    mode,
                })
                .expect("driver command channel closed");
        }

        fn remove_queued(&self, id: &str) {
            self.cmd_tx
                .send(DriverCommand::RemoveQueuedPrompt { id: id.to_string() })
                .expect("driver command channel closed");
        }

        fn interrupt(&self) {
            self.cmd_tx
                .send(DriverCommand::Interrupt)
                .expect("driver command channel closed");
        }

        async fn respond_prompt_result(&mut self, req_id: Value, usage: Option<Value>) {
            let result = match usage {
                Some(usage) => json!({ "stopReason": "end_turn", "usage": usage }),
                None => json!({ "stopReason": "end_turn" }),
            };
            self.send_runner(json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": result
            }))
            .await;
        }

        async fn send_update_chunk(&mut self, text: &str) {
            self.send_runner(json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "sid-1",
                    "update": {
                        "sessionUpdate": "agent_message_chunk",
                        "content": { "type": "text", "text": text }
                    }
                }
            }))
            .await;
        }

        async fn send_tool_result(&mut self, tool_call_id: &str, status: &str) {
            self.send_runner(json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "sid-1",
                    "update": {
                        "sessionUpdate": "tool_call_update",
                        "toolCallId": tool_call_id,
                        "status": status,
                        "content": [
                            { "type": "content", "content": { "type": "text", "text": "tool output" } }
                        ]
                    }
                }
            }))
            .await;
        }

        async fn respond_prompt_cancelled(&mut self, req_id: Value) {
            self.send_runner(json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": { "stopReason": "cancelled" }
            }))
            .await;
        }

        async fn state_messages(&self) -> Vec<ChatMessage> {
            self.running.state.lock().await.messages.clone()
        }

        async fn queued_prompts(&self) -> Vec<crate::chat::QueuedPrompt> {
            self.running.state.lock().await.queued_prompts.clone()
        }

        fn read_usage(&self) -> crate::usage::StoredSessionUsage {
            let path = self
                .running
                .item_dir
                .join("sessions")
                .join(format!("{}.usage.json", self.running.session_id));
            let raw = std::fs::read_to_string(path).expect("usage file should exist");
            serde_json::from_str(&raw).expect("usage file should parse")
        }
    }

    fn message_text(message: &ChatMessage) -> String {
        let mut parts = Vec::new();
        for block in &message.blocks {
            match block {
                ChatBlock::Text { text, .. } | ChatBlock::Questions { text, .. } => {
                    parts.push(text.clone())
                }
                ChatBlock::Reasoning { text } => parts.push(text.clone()),
                ChatBlock::ToolCall { name, .. } => parts.push(format!("tool:{name}")),
                ChatBlock::ToolResult { output, .. } => parts.push(output.clone()),
                ChatBlock::Image { .. } => parts.push("[image]".to_string()),
                ChatBlock::Activity { .. }
                | ChatBlock::FileChanges { .. }
                | ChatBlock::PromptDelivery { .. } => {}
            }
        }
        parts.join("\n")
    }

    fn queued_ids(event: &Value) -> Vec<String> {
        event["queued_prompts"]
            .as_array()
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| item["id"].as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default()
    }

    #[tokio::test]
    async fn mid_turn_prompt_queues_without_runner_write_or_error() {
        let mut harness = AcpHarness::new(None, None, None);
        harness.become_ready().await;

        harness.send_prompt("prompt-1", "turn A");
        let req_a = harness.next_request().await;
        assert_eq!(req_a["method"], "session/prompt");
        assert_eq!(req_a["params"]["sessionId"], "sid-1");
        assert_eq!(req_a["params"]["prompt"][0]["text"], "turn A");
        harness
            .collect_events_until(|event| {
                event["type"] == "turn_state" && event["active_turn"] == true
            })
            .await;

        harness.send_prompt("prompt-2", "prompt B");
        let event = harness.next_event().await;
        assert_eq!(event["type"], "queue_updated");
        assert_eq!(queued_ids(&event), vec!["prompt-2".to_string()]);
        let prompts = event["queued_prompts"].as_array().unwrap();
        assert_eq!(prompts[0]["text"], "prompt B");
        assert_eq!(prompts[0]["order"], 1);
        assert!(prompts[0].get("wire_text").is_none());

        harness.expect_no_event().await;
        harness.expect_no_request().await;

        let queued = harness.queued_prompts().await;
        assert_eq!(queued.len(), 1);
        assert_eq!(queued[0].id, "prompt-2");
        let messages = harness.state_messages().await;
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].role, ChatRole::User);
        assert!(message_text(&messages[0]).contains("turn A"));
        assert!(!message_text(&messages[0]).contains("prompt B"));
        let state = harness.running.state.lock().await;
        assert!(state.active_turn);
    }

    #[tokio::test]
    async fn boundary_result_records_usage_flushes_buffers_and_dispatches_next() {
        let mut harness = AcpHarness::new(None, None, None);
        harness.become_ready().await;

        harness.send_prompt("prompt-1", "turn A");
        let req_a = harness.next_request().await;
        let req_a_id = req_a["id"].clone();
        harness
            .collect_events_until(|event| {
                event["type"] == "turn_state" && event["active_turn"] == true
            })
            .await;

        harness.send_prompt("prompt-2", "prompt B");
        let event = harness.next_event().await;
        assert_eq!(event["type"], "queue_updated");
        assert_eq!(queued_ids(&event), vec!["prompt-2".to_string()]);
        assert!(!message_text(&harness.state_messages().await[0]).contains("prompt B"));

        harness.send_update_chunk("answer A").await;
        let delta = harness.next_event().await;
        assert_eq!(delta["type"], "assistant_delta");
        assert_eq!(delta["delta"], "answer A");

        harness
            .respond_prompt_result(
                req_a_id,
                Some(json!({
                    "inputTokens": 80,
                    "outputTokens": 20,
                    "cachedReadTokens": 50,
                    "cachedWriteTokens": 10
                })),
            )
            .await;

        let req_b = harness.next_request().await;
        assert_eq!(req_b["method"], "session/prompt");
        assert_eq!(req_b["params"]["sessionId"], "sid-1");
        assert_eq!(req_b["params"]["prompt"][0]["text"], "prompt B");
        assert_ne!(req_b["id"], req_a["id"]);

        let events = harness
            .collect_events_until(|event| {
                event["type"] == "queue_updated" && event["queued_prompts"] == json!([])
            })
            .await;
        assert!(events.iter().all(|event| event["type"] != "error"));
        assert!(events.iter().any(|event| {
            event["type"] == "assistant_message"
                && event["message"]["blocks"][0]["text"] == "answer A"
        }));
        assert!(events.iter().any(|event| {
            event["type"] == "turn_state"
                && event["active_turn"] == false
                && event["status"] == "idle"
        }));
        assert!(events.iter().any(|event| {
            event["type"] == "user_message" && event["message"]["blocks"][0]["text"] == "prompt B"
        }));
        assert!(events.iter().any(|event| {
            event["type"] == "turn_state"
                && event["active_turn"] == true
                && event["status"] == "running"
        }));

        assert!(harness.queued_prompts().await.is_empty());
        let messages = harness.state_messages().await;
        assert_eq!(messages.len(), 3);
        assert!(message_text(&messages[0]).contains("turn A"));
        assert_eq!(messages[1].role, ChatRole::Assistant);
        assert!(message_text(&messages[1]).contains("answer A"));
        assert_eq!(messages[2].role, ChatRole::User);
        assert!(message_text(&messages[2]).contains("prompt B"));

        let usage = harness.read_usage();
        assert_eq!(usage.input_tokens, 20);
        assert_eq!(usage.output_tokens, 20);
        assert_eq!(usage.cache_read_tokens, 50);
        assert_eq!(usage.cache_write_tokens, 10);
    }

    #[tokio::test]
    async fn multiple_queued_prompts_dispatch_one_per_boundary() {
        let mut harness = AcpHarness::new(None, None, None);
        harness.become_ready().await;

        harness.send_prompt("prompt-1", "turn A");
        let req_a = harness.next_request().await;
        let req_a_id = req_a["id"].clone();
        harness
            .collect_events_until(|event| {
                event["type"] == "turn_state" && event["active_turn"] == true
            })
            .await;

        harness.send_prompt("prompt-2", "prompt B");
        let event = harness.next_event().await;
        assert_eq!(event["type"], "queue_updated");
        assert_eq!(queued_ids(&event), vec!["prompt-2".to_string()]);

        harness.send_prompt("prompt-3", "prompt C");
        let event = harness.next_event().await;
        assert_eq!(event["type"], "queue_updated");
        assert_eq!(
            queued_ids(&event),
            vec!["prompt-2".to_string(), "prompt-3".to_string()]
        );
        assert_eq!(event["queued_prompts"][0]["order"], 1);
        assert_eq!(event["queued_prompts"][1]["order"], 2);
        harness.expect_no_request().await;

        harness.respond_prompt_result(req_a_id, None).await;
        let req_b = harness.next_request().await;
        assert_eq!(req_b["method"], "session/prompt");
        assert_eq!(req_b["params"]["prompt"][0]["text"], "prompt B");
        let req_b_id = req_b["id"].clone();
        harness
            .collect_events_until(|event| {
                event["type"] == "queue_updated"
                    && queued_ids(event) == vec!["prompt-3".to_string()]
            })
            .await;
        let queued = harness.queued_prompts().await;
        assert_eq!(queued.len(), 1);
        assert_eq!(queued[0].id, "prompt-3");
        let messages = harness.state_messages().await;
        assert_eq!(messages.len(), 2);
        assert!(message_text(&messages[1]).contains("prompt B"));
        harness.expect_no_request().await;

        harness.respond_prompt_result(req_b_id, None).await;
        let req_c = harness.next_request().await;
        assert_eq!(req_c["method"], "session/prompt");
        assert_eq!(req_c["params"]["prompt"][0]["text"], "prompt C");
        let events = harness
            .collect_events_until(|event| {
                event["type"] == "queue_updated" && event["queued_prompts"] == json!([])
            })
            .await;
        assert!(events.iter().all(|event| event["type"] != "error"));
        assert!(harness.queued_prompts().await.is_empty());
        let messages = harness.state_messages().await;
        assert_eq!(messages.len(), 3);
        assert!(message_text(&messages[2]).contains("prompt C"));
    }

    #[tokio::test]
    async fn idle_ready_prompt_dispatches_immediately_and_never_queues() {
        let mut harness = AcpHarness::new(None, None, None);
        harness.become_ready().await;

        let attachment = ChatAttachmentRef {
            id: "att-1".to_string(),
            filename: "note.txt".to_string(),
            mime_type: "text/plain".to_string(),
            is_image: false,
            url: "/attachments/note.txt".to_string(),
            path: "/tmp/note.txt".to_string(),
        };
        harness.send_prompt_with(
            "prompt-1",
            "raw text",
            Some("expanded text"),
            vec![attachment],
        );

        let req = harness.next_request().await;
        assert_eq!(req["method"], "session/prompt");
        assert_eq!(req["params"]["sessionId"], "sid-1");
        let prompt_text = req["params"]["prompt"][0]["text"].as_str().unwrap();
        assert!(prompt_text.contains("expanded text"));
        assert!(prompt_text.contains("[Attachment (note.txt) : /tmp/note.txt]"));
        assert!(!prompt_text.contains("raw text"));

        let events = harness
            .collect_events_until(|event| {
                event["type"] == "turn_state" && event["active_turn"] == true
            })
            .await;
        assert!(events.iter().any(|event| event["type"] == "user_message"));
        assert!(events.iter().all(|event| event["type"] != "queue_updated"));
        assert!(harness.queued_prompts().await.is_empty());
        let messages = harness.state_messages().await;
        assert_eq!(messages.len(), 1);
        assert!(message_text(&messages[0]).contains("raw text"));
        harness.expect_no_request().await;
    }

    #[tokio::test]
    async fn error_boundary_surfaces_error_and_dispatches_queued_prompt() {
        let mut harness = AcpHarness::new(None, None, None);
        harness.become_ready().await;

        harness.send_prompt("prompt-1", "turn A");
        let req_a = harness.next_request().await;
        let req_a_id = req_a["id"].clone();
        harness
            .collect_events_until(|event| {
                event["type"] == "turn_state" && event["active_turn"] == true
            })
            .await;
        harness.send_prompt("prompt-2", "prompt B");
        let event = harness.next_event().await;
        assert_eq!(event["type"], "queue_updated");
        assert_eq!(queued_ids(&event), vec!["prompt-2".to_string()]);

        harness
            .send_runner(json!({
                "jsonrpc": "2.0",
                "id": req_a_id,
                "error": { "code": -32000, "message": "runner boom" }
            }))
            .await;

        let req_b = harness.next_request().await;
        assert_eq!(req_b["method"], "session/prompt");
        assert_eq!(req_b["params"]["prompt"][0]["text"], "prompt B");
        let events = harness
            .collect_events_until(|event| {
                event["type"] == "queue_updated" && event["queued_prompts"] == json!([])
            })
            .await;
        assert!(events.iter().any(|event| {
            event["type"] == "error"
                && event["message"].as_str().is_some_and(|message| {
                    message.contains("Prompt error") && message.contains("runner boom")
                })
        }));
        assert!(events.iter().any(|event| {
            event["type"] == "turn_state"
                && event["active_turn"] == false
                && event["status"] == "failed"
        }));
        assert!(events.iter().any(|event| {
            event["type"] == "user_message" && event["message"]["blocks"][0]["text"] == "prompt B"
        }));
        assert!(harness.queued_prompts().await.is_empty());
        let messages = harness.state_messages().await;
        assert_eq!(messages.len(), 3);
        assert_eq!(messages[0].role, ChatRole::User);
        assert_eq!(messages[1].role, ChatRole::System);
        assert!(message_text(&messages[1]).contains("runner boom"));
        assert_eq!(messages[2].role, ChatRole::User);
        assert!(message_text(&messages[2]).contains("prompt B"));
    }

    #[tokio::test]
    async fn startup_queued_prompts_flush_one_per_turn_fifo() {
        let mut harness = AcpHarness::new(None, None, None);
        harness.respond_to_initialize().await;
        let session_new = harness.read_session_new().await;
        let session_new_id = session_new["id"].clone();

        harness.send_prompt("prompt-1", "startup B");
        let event = harness.next_event().await;
        assert_eq!(event["type"], "queue_updated");
        assert_eq!(queued_ids(&event), vec!["prompt-1".to_string()]);
        let event = harness.next_event().await;
        assert_eq!(event["type"], "turn_state");
        assert_eq!(event["active_turn"], true);
        assert_eq!(event["status"], "starting");

        harness.send_prompt("prompt-2", "startup C");
        let event = harness.next_event().await;
        assert_eq!(event["type"], "queue_updated");
        assert_eq!(
            queued_ids(&event),
            vec!["prompt-1".to_string(), "prompt-2".to_string()]
        );
        let event = harness.next_event().await;
        assert_eq!(event["type"], "turn_state");
        assert_eq!(event["active_turn"], true);
        assert_eq!(event["status"], "starting");
        harness.expect_no_request().await;
        assert!(harness.state_messages().await.is_empty());
        assert_eq!(harness.queued_prompts().await.len(), 2);

        harness
            .send_runner(json!({
                "jsonrpc": "2.0",
                "id": session_new_id,
                "result": { "sessionId": "sid-1" }
            }))
            .await;

        let req_b = harness.next_request().await;
        assert_eq!(req_b["method"], "session/prompt");
        assert_eq!(req_b["params"]["prompt"][0]["text"], "startup B");
        let req_b_id = req_b["id"].clone();
        let events = harness
            .collect_events_until(|event| {
                event["type"] == "queue_updated"
                    && queued_ids(event) == vec!["prompt-2".to_string()]
            })
            .await;
        assert!(events.iter().any(|event| {
            event["type"] == "user_message" && event["message"]["blocks"][0]["text"] == "startup B"
        }));
        assert!(events.iter().all(|event| event["type"] != "error"));
        assert_eq!(harness.state_messages().await.len(), 1);
        harness.expect_no_request().await;

        harness.respond_prompt_result(req_b_id, None).await;
        let req_c = harness.next_request().await;
        assert_eq!(req_c["method"], "session/prompt");
        assert_eq!(req_c["params"]["prompt"][0]["text"], "startup C");
        let events = harness
            .collect_events_until(|event| {
                event["type"] == "queue_updated" && event["queued_prompts"] == json!([])
            })
            .await;
        assert!(events.iter().any(|event| {
            event["type"] == "user_message" && event["message"]["blocks"][0]["text"] == "startup C"
        }));
        assert!(harness.queued_prompts().await.is_empty());
        assert_eq!(harness.state_messages().await.len(), 2);
    }

    #[tokio::test]
    async fn startup_seed_prompt_blocks_queued_prompt_until_boundary() {
        let mut harness = AcpHarness::new(Some("seed prompt"), None, None);
        harness.respond_to_initialize().await;
        let session_new = harness.read_session_new().await;
        let session_new_id = session_new["id"].clone();

        harness.send_prompt("prompt-1", "queued after seed");
        let event = harness.next_event().await;
        assert_eq!(event["type"], "queue_updated");
        assert_eq!(queued_ids(&event), vec!["prompt-1".to_string()]);
        let event = harness.next_event().await;
        assert_eq!(event["type"], "turn_state");
        assert_eq!(event["status"], "starting");
        assert!(harness.state_messages().await.is_empty());

        harness
            .send_runner(json!({
                "jsonrpc": "2.0",
                "id": session_new_id,
                "result": { "sessionId": "sid-1" }
            }))
            .await;

        let seed_req = harness.next_request().await;
        assert_eq!(seed_req["method"], "session/prompt");
        assert_eq!(seed_req["params"]["prompt"][0]["text"], "seed prompt");
        let seed_req_id = seed_req["id"].clone();
        let events = harness
            .collect_events_until(|event| {
                event["type"] == "turn_state"
                    && event["active_turn"] == true
                    && event["status"] == "running"
            })
            .await;
        assert!(events.iter().any(|event| {
            event["type"] == "user_message"
                && event["message"]["blocks"][0]["text"] == "seed prompt"
                && event["message"]["id"]
                    .as_str()
                    .is_some_and(|id| id.starts_with("user-seed-"))
        }));
        assert!(events.iter().all(|event| event["type"] != "queue_updated"));
        assert_eq!(harness.queued_prompts().await.len(), 1);
        assert_eq!(harness.state_messages().await.len(), 1);
        harness.expect_no_request().await;

        harness.respond_prompt_result(seed_req_id, None).await;
        let next_req = harness.next_request().await;
        assert_eq!(next_req["method"], "session/prompt");
        assert_eq!(next_req["params"]["prompt"][0]["text"], "queued after seed");
        let events = harness
            .collect_events_until(|event| {
                event["type"] == "queue_updated" && event["queued_prompts"] == json!([])
            })
            .await;
        assert!(events.iter().any(|event| {
            event["type"] == "user_message"
                && event["message"]["blocks"][0]["text"] == "queued after seed"
        }));
        assert!(harness.queued_prompts().await.is_empty());
        let messages = harness.state_messages().await;
        assert_eq!(messages.len(), 2);
        assert!(message_text(&messages[0]).contains("seed prompt"));
        assert!(message_text(&messages[1]).contains("queued after seed"));
    }

    #[tokio::test]
    async fn startup_config_pending_queues_prompts_until_config_completes() {
        let mut harness = AcpHarness::new(None, Some("preferred-model"), None);
        harness.respond_to_initialize().await;
        let session_new = harness.read_session_new().await;
        let session_new_id = session_new["id"].clone();
        harness
            .send_runner(json!({
                "jsonrpc": "2.0",
                "id": session_new_id,
                "result": {
                    "sessionId": "sid-1",
                    "configOptions": [{
                        "id": "provider-model",
                        "category": "model",
                        "currentValue": "other-model",
                        "options": [
                            { "value": "preferred-model", "name": "Preferred" },
                            { "value": "other-model", "name": "Other" }
                        ]
                    }]
                }
            }))
            .await;

        let config_req = harness.next_request().await;
        assert_eq!(config_req["method"], "session/set_config_option");
        assert_eq!(config_req["params"]["configId"], "provider-model");
        assert_eq!(config_req["params"]["value"], "preferred-model");
        let config_req_id = config_req["id"].clone();
        for _ in 0..2 {
            let event = harness.next_event().await;
            assert_eq!(event["type"], "models_updated");
            assert_eq!(event["current_model"], "preferred-model");
        }

        harness.send_prompt("prompt-1", "waiting on config");
        let event = harness.next_event().await;
        assert_eq!(event["type"], "queue_updated");
        assert_eq!(queued_ids(&event), vec!["prompt-1".to_string()]);
        let event = harness.next_event().await;
        assert_eq!(event["type"], "turn_state");
        assert_eq!(event["active_turn"], true);
        assert_eq!(event["status"], "starting");
        harness.expect_no_request().await;
        assert!(harness.state_messages().await.is_empty());

        harness
            .send_runner(json!({
                "jsonrpc": "2.0",
                "id": config_req_id,
                "result": {}
            }))
            .await;

        let prompt_req = harness.next_request().await;
        assert_eq!(prompt_req["method"], "session/prompt");
        assert_eq!(
            prompt_req["params"]["prompt"][0]["text"],
            "waiting on config"
        );
        harness
            .collect_events_until(|event| {
                event["type"] == "queue_updated" && event["queued_prompts"] == json!([])
            })
            .await;
        assert!(harness.queued_prompts().await.is_empty());
        assert_eq!(harness.state_messages().await.len(), 1);
    }

    #[tokio::test]
    async fn remove_queued_prompt_by_id_emits_and_leaves_active_turn_untouched() {
        let mut harness = AcpHarness::new(None, None, None);
        harness.become_ready().await;

        harness.send_prompt("prompt-1", "turn A");
        let req_a = harness.next_request().await;
        let req_a_id = req_a["id"].clone();
        harness
            .collect_events_until(|event| {
                event["type"] == "turn_state" && event["active_turn"] == true
            })
            .await;
        harness.send_prompt("prompt-2", "prompt B");
        let event = harness.next_event().await;
        assert_eq!(queued_ids(&event), vec!["prompt-2".to_string()]);
        harness.send_prompt("prompt-3", "prompt C");
        let event = harness.next_event().await;
        assert_eq!(
            queued_ids(&event),
            vec!["prompt-2".to_string(), "prompt-3".to_string()]
        );

        harness.remove_queued("prompt-2");
        let event = harness.next_event().await;
        assert_eq!(event["type"], "queue_updated");
        assert_eq!(queued_ids(&event), vec!["prompt-3".to_string()]);
        assert_eq!(event["queued_prompts"][0]["order"], 1);
        assert_eq!(event["queued_prompts"][0]["text"], "prompt C");
        let queued = harness.queued_prompts().await;
        assert_eq!(queued.len(), 1);
        assert_eq!(queued[0].id, "prompt-3");
        assert!(harness.running.state.lock().await.active_turn);
        harness.expect_no_request().await;
        harness.expect_no_event().await;

        harness.remove_queued("prompt-1");
        harness.remove_queued("missing");
        harness.expect_no_event().await;
        harness.expect_no_request().await;
        assert_eq!(harness.queued_prompts().await.len(), 1);
        assert!(harness.running.state.lock().await.active_turn);

        harness.respond_prompt_result(req_a_id, None).await;
        let req = harness.next_request().await;
        assert_eq!(req["method"], "session/prompt");
        assert_eq!(req["params"]["prompt"][0]["text"], "prompt C");
        harness
            .collect_events_until(|event| {
                event["type"] == "queue_updated" && event["queued_prompts"] == json!([])
            })
            .await;
        assert!(harness.queued_prompts().await.is_empty());
    }

    #[tokio::test]
    async fn interrupt_clears_queue_emits_empty_and_cancels_active_turn() {
        let mut harness = AcpHarness::new(None, None, None);
        harness.become_ready().await;

        harness.send_prompt("prompt-1", "turn A");
        let req_a = harness.next_request().await;
        let req_a_id = req_a["id"].clone();
        harness
            .collect_events_until(|event| {
                event["type"] == "turn_state" && event["active_turn"] == true
            })
            .await;
        harness.send_prompt("prompt-2", "prompt B");
        let event = harness.next_event().await;
        assert_eq!(queued_ids(&event), vec!["prompt-2".to_string()]);
        harness.send_prompt("prompt-3", "prompt C");
        let event = harness.next_event().await;
        assert_eq!(
            queued_ids(&event),
            vec!["prompt-2".to_string(), "prompt-3".to_string()]
        );

        harness.interrupt();
        let cancel = harness.next_request().await;
        assert_eq!(cancel["method"], "session/cancel");
        assert_eq!(cancel["params"]["sessionId"], "sid-1");
        let event = harness.next_event().await;
        assert_eq!(event["type"], "queue_updated");
        assert_eq!(event["queued_prompts"], json!([]));
        assert!(harness.queued_prompts().await.is_empty());
        harness.expect_no_request().await;

        harness.respond_prompt_result(req_a_id, None).await;
        let events = harness
            .collect_events_until(|event| {
                event["type"] == "turn_state"
                    && event["active_turn"] == false
                    && event["status"] == "idle"
            })
            .await;
        assert!(events.iter().all(|event| event["type"] != "error"));
        assert!(events.iter().all(|event| event["type"] != "queue_updated"));
        harness.expect_no_request().await;
        assert!(harness.queued_prompts().await.is_empty());
        assert_eq!(harness.state_messages().await.len(), 1);
    }

    /// Starts a turn in which the agent asks for permission. Returns the id of the turn's request.
    async fn turn_that_asks(harness: &mut AcpHarness) -> Value {
        harness.become_ready().await;
        harness.send_prompt("prompt-1", "turn A");
        let turn_id = harness.next_request().await["id"].clone();
        harness
            .send_runner(json!({
                "jsonrpc": "2.0",
                "id": 77,
                "method": "session/request_permission",
                "params": {
                    "sessionId": "sid-1",
                    "toolCall": { "title": "npm test" },
                    "options": [{ "optionId": "yes", "kind": "allow_once" }]
                }
            }))
            .await;
        harness
            .collect_events_until(|event| event["type"] == "approval_request")
            .await;
        assert!(harness.running.waits_for_person().await);
        turn_id
    }

    #[tokio::test]
    async fn stopping_a_turn_withdraws_its_open_permissions() {
        let mut harness = AcpHarness::new(None, None, None);
        turn_that_asks(&mut harness).await;

        harness.interrupt();
        assert_eq!(harness.next_request().await["method"], "session/cancel");
        let answer = harness.next_request().await;
        assert_eq!(answer["id"], 77);
        assert_eq!(answer["result"]["outcome"]["outcome"], "cancelled");
        harness
            .collect_events_until(|event| {
                event["type"] == "approval_resolved" && event["decision"] == "expired"
            })
            .await;
        assert!(!harness.running.waits_for_person().await);
    }

    #[tokio::test]
    async fn a_turn_that_ends_leaves_no_permission_open() {
        let mut harness = AcpHarness::new(None, None, None);
        let turn_id = turn_that_asks(&mut harness).await;

        harness.respond_prompt_result(turn_id, None).await;
        harness
            .collect_events_until(|event| {
                event["type"] == "turn_state" && event["active_turn"] == false
            })
            .await;
        assert!(!harness.running.waits_for_person().await);
    }

    #[tokio::test]
    async fn tool_result_boundary_cancels_active_turn_and_dispatches_queued_prompt() {
        let mut harness = AcpHarness::new(None, None, None);
        harness.become_ready().await;

        harness.send_prompt("prompt-1", "turn A");
        let req_a = harness.next_request().await;
        let req_a_id = req_a["id"].clone();
        harness
            .collect_events_until(|event| {
                event["type"] == "turn_state" && event["active_turn"] == true
            })
            .await;

        harness.send_prompt("prompt-2", "prompt B");
        let event = harness.next_event().await;
        assert_eq!(event["type"], "queue_updated");
        assert_eq!(queued_ids(&event), vec!["prompt-2".to_string()]);

        harness.send_tool_result("tool-1", "completed").await;
        let tool_event = harness.next_event().await;
        assert_eq!(tool_event["type"], "tool_result");

        let cancel = harness.next_request().await;
        assert_eq!(cancel["method"], "session/cancel");
        assert_eq!(cancel["params"]["sessionId"], "sid-1");

        harness.respond_prompt_cancelled(req_a_id).await;

        let req_b = harness.next_request().await;
        assert_eq!(req_b["method"], "session/prompt");
        assert_eq!(req_b["params"]["prompt"][0]["text"], "prompt B");
        let events = harness
            .collect_events_until(|event| {
                event["type"] == "queue_updated" && event["queued_prompts"] == json!([])
            })
            .await;
        assert!(events.iter().all(|event| event["type"] != "error"));
        assert!(events.iter().any(|event| {
            event["type"] == "user_message" && event["message"]["blocks"][0]["text"] == "prompt B"
        }));
        assert!(harness.queued_prompts().await.is_empty());
    }

    #[tokio::test]
    async fn explicit_queue_waits_and_explicit_steer_redirects_at_the_tool_boundary() {
        let mut harness = AcpHarness::new(None, None, None);
        harness.become_ready().await;
        harness.send_prompt("active", "initial turn");
        let original = harness.next_request().await;
        harness
            .collect_events_until(|event| {
                event["type"] == "turn_state" && event["active_turn"] == true
            })
            .await;

        harness.send_prompt_with_mode(
            "later",
            "queued follow-up",
            None,
            Vec::new(),
            Some(PromptMode::Queue),
        );
        let event = harness.next_event().await;
        assert_eq!(event["queued_prompts"][0]["mode"], "queue");
        harness.send_tool_result("tool-1", "completed").await;
        assert_eq!(harness.next_event().await["type"], "tool_result");
        harness.expect_no_request().await;

        harness.send_prompt_with_mode(
            "steer",
            "new direction",
            None,
            Vec::new(),
            Some(PromptMode::Steer),
        );
        let event = harness.next_event().await;
        assert_eq!(queued_ids(&event), vec!["steer", "later"]);
        assert_eq!(event["queued_prompts"][0]["mode"], "steer");

        harness.send_tool_result("tool-2", "completed").await;
        assert_eq!(harness.next_request().await["method"], "session/cancel");
        harness
            .respond_prompt_cancelled(original["id"].clone())
            .await;

        let steering = harness.next_request().await;
        assert_eq!(steering["params"]["prompt"][0]["text"], "new direction");
        let messages = harness.state_messages().await;
        assert!(matches!(
            messages.last().and_then(|message| message.blocks.last()),
            Some(ChatBlock::PromptDelivery {
                mode: PromptMode::Steer
            })
        ));

        harness
            .respond_prompt_result(steering["id"].clone(), None)
            .await;
        let next = harness.next_request().await;
        assert_eq!(next["params"]["prompt"][0]["text"], "queued follow-up");
        let messages = harness.state_messages().await;
        assert!(matches!(
            messages.last().and_then(|message| message.blocks.last()),
            Some(ChatBlock::PromptDelivery {
                mode: PromptMode::Queue
            })
        ));
    }

    #[tokio::test]
    async fn tool_result_with_empty_queue_does_not_cancel_turn() {
        let mut harness = AcpHarness::new(None, None, None);
        harness.become_ready().await;

        harness.send_prompt("prompt-1", "turn A");
        harness.next_request().await;
        harness
            .collect_events_until(|event| {
                event["type"] == "turn_state" && event["active_turn"] == true
            })
            .await;

        harness.send_tool_result("tool-1", "completed").await;
        let tool_event = harness.next_event().await;
        assert_eq!(tool_event["type"], "tool_result");
        harness.expect_no_request().await;
    }

    #[tokio::test]
    async fn step_cancel_fires_once_and_ignores_non_terminal_tool_updates() {
        let mut harness = AcpHarness::new(None, None, None);
        harness.become_ready().await;

        harness.send_prompt("prompt-1", "turn A");
        let req_a = harness.next_request().await;
        let req_a_id = req_a["id"].clone();
        harness
            .collect_events_until(|event| {
                event["type"] == "turn_state" && event["active_turn"] == true
            })
            .await;

        harness.send_prompt("prompt-2", "prompt B");
        let event = harness.next_event().await;
        assert_eq!(queued_ids(&event), vec!["prompt-2".to_string()]);

        harness.send_tool_result("tool-1", "in_progress").await;
        harness.expect_no_request().await;

        harness.send_tool_result("tool-1", "completed").await;
        let tool_event = harness.next_event().await;
        assert_eq!(tool_event["type"], "tool_result");
        let cancel = harness.next_request().await;
        assert_eq!(cancel["method"], "session/cancel");

        harness.send_tool_result("tool-2", "failed").await;
        let tool_event = harness.next_event().await;
        assert_eq!(tool_event["type"], "tool_result");
        assert_eq!(tool_event["is_error"], true);
        harness.expect_no_request().await;

        harness.respond_prompt_cancelled(req_a_id).await;
        let req_b = harness.next_request().await;
        assert_eq!(req_b["method"], "session/prompt");
        assert_eq!(req_b["params"]["prompt"][0]["text"], "prompt B");
        harness
            .collect_events_until(|event| {
                event["type"] == "queue_updated" && event["queued_prompts"] == json!([])
            })
            .await;
        assert!(harness.queued_prompts().await.is_empty());
    }

    #[tokio::test]
    async fn multiple_queued_prompts_dispatch_at_successive_step_boundaries() {
        let mut harness = AcpHarness::new(None, None, None);
        harness.become_ready().await;

        harness.send_prompt("prompt-1", "turn A");
        let req_a = harness.next_request().await;
        let req_a_id = req_a["id"].clone();
        harness
            .collect_events_until(|event| {
                event["type"] == "turn_state" && event["active_turn"] == true
            })
            .await;

        harness.send_prompt("prompt-2", "prompt B");
        let event = harness.next_event().await;
        assert_eq!(queued_ids(&event), vec!["prompt-2".to_string()]);
        harness.send_prompt("prompt-3", "prompt C");
        let event = harness.next_event().await;
        assert_eq!(
            queued_ids(&event),
            vec!["prompt-2".to_string(), "prompt-3".to_string()]
        );

        harness.send_tool_result("tool-1", "completed").await;
        let tool_event = harness.next_event().await;
        assert_eq!(tool_event["type"], "tool_result");
        let cancel = harness.next_request().await;
        assert_eq!(cancel["method"], "session/cancel");
        harness.respond_prompt_cancelled(req_a_id).await;

        let req_b = harness.next_request().await;
        assert_eq!(req_b["method"], "session/prompt");
        assert_eq!(req_b["params"]["prompt"][0]["text"], "prompt B");
        let req_b_id = req_b["id"].clone();
        harness
            .collect_events_until(|event| {
                event["type"] == "queue_updated"
                    && queued_ids(event) == vec!["prompt-3".to_string()]
            })
            .await;

        harness.send_tool_result("tool-2", "completed").await;
        let tool_event = harness.next_event().await;
        assert_eq!(tool_event["type"], "tool_result");
        let cancel = harness.next_request().await;
        assert_eq!(cancel["method"], "session/cancel");
        harness.respond_prompt_cancelled(req_b_id).await;

        let req_c = harness.next_request().await;
        assert_eq!(req_c["method"], "session/prompt");
        assert_eq!(req_c["params"]["prompt"][0]["text"], "prompt C");
        harness
            .collect_events_until(|event| {
                event["type"] == "queue_updated" && event["queued_prompts"] == json!([])
            })
            .await;
        assert!(harness.queued_prompts().await.is_empty());
    }
}
