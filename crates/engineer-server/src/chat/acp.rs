use std::collections::HashMap;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};

use base64::Engine as _;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{ChildStdin, Command};
use tokio::sync::mpsc;

use super::{
    apply_common_env, now_timestamp, sanitize_thinking_level, should_auto_approve,
    ChatAttachmentRef, ChatBlock, ChatEmitter, ChatLaunchConfig, ChatMessage, DriverCommand,
    EffortOption, ModelOption, PendingApproval,
};

async fn write_rpc(stdin: &mut ChildStdin, val: &Value) -> Result<(), String> {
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
    let full_text = if extra_refs.is_empty() {
        text.to_string()
    } else if text.trim().is_empty() {
        extra_refs.join("\n")
    } else {
        format!("{text}\n\n{}", extra_refs.join("\n"))
    };
    if !full_text.is_empty() || blocks.is_empty() {
        blocks.push(json!({
            "type": "text",
            "text": full_text,
        }));
    }
    blocks
}

pub(super) struct AcpThinkingOption {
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
    let currency = cost.get("currency").and_then(Value::as_str).unwrap_or("USD");
    if !currency.eq_ignore_ascii_case("USD") {
        return None;
    }
    let amount = cost.get("amount").and_then(Value::as_f64)?;
    (amount.is_finite() && amount >= 0.0).then_some(amount)
}

pub(super) fn extract_acp_thinking_option(container: &Value) -> Option<AcpThinkingOption> {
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
        options: super::normalize_efforts(options),
    })
}

fn acp_model_option(container: &Value) -> Option<&Value> {
    container.get("configOptions")?.as_array()?.iter().find(|opt| {
        opt.get("category").and_then(Value::as_str) == Some("model")
            || opt.get("id").and_then(Value::as_str) == Some("model")
    })
}

fn model_selection_request(id: u64, session_id: &str, model: &str, config_id: Option<&str>) -> Value {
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

pub(super) fn extract_acp_models(container: &Value) -> Option<(Option<String>, Vec<ModelOption>)> {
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

pub async fn run_acp_driver(
    cfg: ChatLaunchConfig,
    emitter: ChatEmitter,
    mut cmd_rx: mpsc::UnboundedReceiver<DriverCommand>,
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
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "Failed to capture ACP stdin".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to capture ACP stdout".to_string())?;
    let stderr = child.stderr.take();

    if let Some(stderr) = stderr {
        super::forward_stderr_errors(stderr, emitter.clone(), cfg.runner.clone());
    }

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
    let mut active_prompt_req_id: Option<u64> = None;
    let mut last_reported_cost_usd: f64 = 0.0;
    let mut pending_perms: HashMap<String, (Value, Option<String>, Option<String>)> = HashMap::new();
    let mut buffered_text = String::new();
    let mut buffered_thinking = String::new();
    let mut pending_prompts: Vec<(String, Vec<ChatAttachmentRef>)> = Vec::new();

    loop {
        tokio::select! {
            maybe_cmd = cmd_rx.recv() => {
                let Some(cmd) = maybe_cmd else { break; };
                match cmd {
                    DriverCommand::SendPrompt {
                        text,
                        wire_text,
                        attachments,
                    } => {
                        let mut blocks = Vec::new();
                        for att in &attachments {
                            blocks.push(ChatBlock::Image { attachment: att.clone() });
                        }
                        if !text.trim().is_empty() {
                            blocks.push(ChatBlock::Text { text: text.clone() });
                        }
                        emitter.push_user_message(ChatMessage {
                            id: format!("user-{}", chrono::Local::now().timestamp_millis()),
                            role: "user".to_string(),
                            blocks,
                            created_at: now_timestamp(),
                        }).await;
                        let prompt_text = wire_text.unwrap_or(text);
                        let Some(sid) = acp_session_id.as_ref().filter(|_| startup_config_request.is_none()) else {
                            pending_prompts.push((prompt_text, attachments));
                            emitter.set_turn_active(true, "starting").await;
                            continue;
                        };
                        buffered_text.clear();
                        buffered_thinking.clear();
                        let req_id = next_id.fetch_add(1, Ordering::Relaxed);
                        active_prompt_req_id = Some(req_id);
                        write_rpc(
                            &mut stdin,
                            &json!({
                                "jsonrpc": "2.0",
                                "id": req_id,
                                "method": "session/prompt",
                                "params": {
                                    "sessionId": sid,
                                    "prompt": build_acp_prompt_blocks(&prompt_text, &attachments),
                                }
                            }),
                        ).await?;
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
                    DriverCommand::Interrupt => {
                        pending_prompts.clear();
                        if let Some(sid) = &acp_session_id {
                            let _ = write_rpc(
                                &mut stdin,
                                &json!({
                                    "jsonrpc": "2.0",
                                    "method": "session/cancel",
                                    "params": { "sessionId": sid }
                                }),
                            ).await;
                            if active_prompt_req_id.is_none() {
                                emitter.set_turn_active(false, "interrupted").await;
                            }
                        } else {
                            emitter.set_turn_active(false, "interrupted").await;
                        }
                    }
                    DriverCommand::Shutdown => {
                        let _ = child.kill().await;
                        break;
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
                                        "env": [
                                            { "name": "ENGINEER_WORKSPACE", "value": cfg.workspace },
                                            { "name": "ENGINEER_ITEM", "value": cfg.item_id },
                                        ]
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
                                            avail = super::list_opencode_models().await;
                                        }
                                        if selected_model.is_none() {
                                            selected_model = cur;
                                        }
                                        emitter.set_models(selected_model.clone(), avail).await;
                                    } else if cfg.runner == "opencode" {
                                        let avail = super::list_opencode_models().await;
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
                            if let (Some(sid), Some(seed)) = (&acp_session_id, &cfg.seed_prompt) {
                                emitter.push_user_message(ChatMessage {
                                    id: format!("user-seed-{}", chrono::Local::now().timestamp_millis()),
                                    role: "user".to_string(),
                                    blocks: vec![ChatBlock::Text { text: seed.clone() }],
                                    created_at: now_timestamp(),
                                }).await;
                                let req_id = next_id.fetch_add(1, Ordering::Relaxed);
                                active_prompt_req_id = Some(req_id);
                                write_rpc(
                                    &mut stdin,
                                    &json!({
                                        "jsonrpc": "2.0",
                                        "id": req_id,
                                        "method": "session/prompt",
                                        "params": {
                                            "sessionId": sid,
                                            "prompt": build_acp_prompt_blocks(seed, &[]),
                                        }
                                    }),
                                ).await?;
                            } else if let (Some(sid), false) = (acp_session_id.as_deref(), pending_prompts.is_empty()) {
                                let (queued_text, queued_atts) = pending_prompts.remove(0);
                                buffered_text.clear();
                                buffered_thinking.clear();
                                let req_id = next_id.fetch_add(1, Ordering::Relaxed);
                                active_prompt_req_id = Some(req_id);
                                write_rpc(
                                    &mut stdin,
                                    &json!({
                                        "jsonrpc": "2.0",
                                        "id": req_id,
                                        "method": "session/prompt",
                                        "params": {
                                            "sessionId": sid,
                                            "prompt": build_acp_prompt_blocks(&queued_text, &queued_atts),
                                        }
                                    }),
                                ).await?;
                            } else {
                                emitter.set_turn_active(false, "idle").await;
                            }
                        } else if id.as_u64() == active_prompt_req_id {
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
                                .flush_assistant_buffers(&mut buffered_thinking, &mut buffered_text)
                                .await;
                            active_prompt_req_id = None;
                            emitter.set_turn_active(false, "idle").await;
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
                        if should_auto_approve(level, &tool_name) {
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
                                kind: "permission".to_string(),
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
                                buffered_text.push_str(t);
                                emitter.push_delta("text", t).await;
                            }
                        }
                        "agent_thought_chunk" => {
                            if let Some(t) = update.pointer("/content/text").and_then(|v| v.as_str()) {
                                buffered_thinking.push_str(t);
                                emitter.push_delta("reasoning", t).await;
                            }
                        }
                        "tool_call" => {
                            // ACP has no message-boundary event; flush before a tool call so
                            // separate assistant steps aren't concatenated into one message.
                            emitter
                                .flush_assistant_buffers(&mut buffered_thinking, &mut buffered_text)
                                .await;
                            let call_id = update.get("toolCallId").and_then(|v| v.as_str()).unwrap_or("").to_string();
                            let title = update
                                .get("title")
                                .or_else(|| update.get("kind"))
                                .and_then(|v| v.as_str())
                                .unwrap_or("tool")
                                .to_string();
                            let input = update.get("rawInput").cloned().unwrap_or_else(|| update.clone());
                            emitter.push_tool_call(call_id, title, input).await;
                        }
                        "tool_call_update" => {
                            let status = update.get("status").and_then(|v| v.as_str()).unwrap_or("");
                            if matches!(status, "completed" | "failed") {
                                let call_id = update.get("toolCallId").and_then(|v| v.as_str()).unwrap_or("").to_string();
                                let title = update
                                    .get("title")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("tool")
                                    .to_string();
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

    let _ = child.wait().await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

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
        assert_eq!(extract_acp_cost_usd(&json!({ "used": 10, "size": 20 })), None);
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
}
