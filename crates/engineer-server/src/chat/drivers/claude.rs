use std::collections::HashMap;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};

use base64::Engine as _;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{ChildStdin, Command};
use tokio::sync::mpsc;

use crate::chat::agent_title;
use crate::chat::transport::{join_prompt_with_attachments, write_json_line};
use crate::chat::{
    apply_common_env, now_timestamp, should_auto_approve, ApprovalQuestion, ApprovalQuestionOption,
    ChatAttachmentRef, ChatBlock, ChatEmitter, ChatLaunchConfig, ChatMessage, DriverCommand,
    EffortOption, ModelOption, PendingApproval,
};

pub(crate) fn parse_claude_models(arr: &[Value]) -> Vec<ModelOption> {
    arr.iter()
        .filter_map(|m| {
            let id = m
                .get("value")
                .or_else(|| m.get("id"))
                .or_else(|| m.get("model"))
                .and_then(|v| v.as_str())?
                .to_string();
            let name = m
                .get("displayName")
                .or_else(|| m.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or(&id)
                .to_string();
            let efforts: Vec<EffortOption> = m
                .get("supportedEffortLevels")
                .and_then(|v| v.as_array())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| {
                            if let Some(s) = item.as_str() {
                                return Some(EffortOption {
                                    value: s.to_string(),
                                    label: String::new(),
                                    order: 0,
                                });
                            }
                            let value = item
                                .get("value")
                                .or_else(|| item.get("reasoningEffort"))
                                .and_then(|v| v.as_str())?
                                .to_string();
                            let label = item
                                .get("name")
                                .or_else(|| item.get("description"))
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
            Some(ModelOption::with_efforts(id, name, efforts))
        })
        .collect()
}

async fn write_ndjson(stdin: &mut ChildStdin, val: &Value) -> Result<(), String> {
    write_json_line(stdin, val, "claude").await
}

fn build_user_message_json(text: &str, attachments: &[ChatAttachmentRef]) -> Value {
    let mut blocks = Vec::new();
    let mut extra_refs = Vec::new();
    for att in attachments {
        if att.is_image {
            if let Ok(bytes) = std::fs::read(&att.path) {
                let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
                blocks.push(json!({
                    "type": "image",
                    "source": {
                        "type": "base64",
                        "media_type": att.mime_type,
                        "data": encoded,
                    }
                }));
                continue;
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
    json!({
        "type": "user",
        "message": {
            "role": "user",
            "content": blocks,
        }
    })
}

fn parse_ask_questions(input: &Value) -> Vec<ApprovalQuestion> {
    let Some(arr) = input.get("questions").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    arr.iter()
        .enumerate()
        .map(|(i, q)| {
            let options = q
                .get("options")
                .and_then(|v| v.as_array())
                .map(|opts| {
                    opts.iter()
                        .filter_map(|o| {
                            let label = o.get("label")?.as_str()?.to_string();
                            let description = o
                                .get("description")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            Some(ApprovalQuestionOption { label, description })
                        })
                        .collect()
                })
                .unwrap_or_default();
            ApprovalQuestion {
                id: q
                    .get("id")
                    .and_then(|v| v.as_str())
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("q-{i}")),
                header: q
                    .get("header")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Question")
                    .to_string(),
                question: q
                    .get("question")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                multi_select: q
                    .get("multiSelect")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false),
                options,
            }
        })
        .collect()
}

/// Extracts a user-facing error from a Claude `result` event, if it failed.
fn result_error_message(val: &Value) -> Option<String> {
    let is_error = val
        .get("is_error")
        .and_then(Value::as_bool)
        .unwrap_or(false)
        || val
            .get("subtype")
            .and_then(Value::as_str)
            .is_some_and(|subtype| subtype.starts_with("error"));
    if !is_error {
        return None;
    }
    val.get("errors")
        .and_then(Value::as_array)
        .and_then(|errors| {
            errors
                .iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .find(|text| !text.is_empty())
        })
        .or_else(|| {
            val.get("result")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|text| !text.is_empty())
        })
        .or_else(|| val.get("startup_failure_reason").and_then(Value::as_str))
        .map(str::to_string)
}

fn configure_resume(cmd: &mut Command, resume: bool, agent_session_id: Option<&str>) {
    if let (true, Some(session_id)) = (resume, agent_session_id.filter(|id| !id.is_empty())) {
        cmd.args(["--resume", session_id]);
    }
}

/// Claude's stream-json host must ask for a session title; the CLI does not
/// generate one on its own in this mode.
fn title_request_payload(request_id: &str, description: &str) -> Value {
    json!({
        "type": "control_request",
        "request_id": request_id,
        "request": {
            "subtype": "generate_session_title",
            "description": description,
            "persist": true,
        }
    })
}

fn generated_title(control_response: &Value) -> Option<&str> {
    if control_response.get("subtype").and_then(Value::as_str) == Some("error") {
        return None;
    }
    let payload = control_response.get("response").unwrap_or(control_response);
    payload
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|title| !title.is_empty())
}

fn title_description_seed(text: &str) -> String {
    const MAX_CHARS: usize = 2000;
    let trimmed = text.trim();
    if trimmed.chars().count() <= MAX_CHARS {
        trimmed.to_string()
    } else {
        trimmed.chars().take(MAX_CHARS).collect()
    }
}

pub async fn run_claude_driver(
    cfg: ChatLaunchConfig,
    emitter: ChatEmitter,
    mut cmd_rx: mpsc::UnboundedReceiver<DriverCommand>,
) -> Result<(), String> {
    let mut cmd = Command::new("claude");
    cmd.args([
        "--output-format",
        "stream-json",
        "--input-format",
        "stream-json",
        "--permission-prompt-tool=stdio",
        "--include-partial-messages",
        "--verbose",
    ]);
    configure_resume(&mut cmd, cfg.resume, cfg.agent_session_id.as_deref());
    if let Some(model) = &cfg.model {
        cmd.args(["--model", model]);
    }
    if let Some(level) = crate::chat::sanitize_thinking_level(cfg.thinking_level.as_deref()) {
        cmd.args(["--effort", &level]);
    }
    for dir in std::iter::once(&cfg.item_dir).chain(&cfg.extra_source_dirs) {
        if *dir != cfg.cwd {
            cmd.arg("--add-dir");
            cmd.arg(dir);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        let mcp_cfg = json!({
            "mcpServers": {
                "engineer": {
                    "command": exe.to_string_lossy(),
                    "args": ["mcp"],
                    "env": {
                        "ENGINEER_WORKSPACE": cfg.workspace,
                        "ENGINEER_ITEM": cfg.item_id
                    }
                }
            }
        });
        cmd.args(["--mcp-config", &mcp_cfg.to_string()]);
    }
    apply_common_env(&mut cmd, &cfg);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn `claude`: {e}"))?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "Failed to capture claude stdin".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to capture claude stdout".to_string())?;
    let stderr = child.stderr.take();

    if let Some(stderr) = stderr {
        crate::chat::forward_stderr_errors(stderr, emitter.clone(), "claude".to_string());
    }

    let next_id = AtomicU64::new(1);
    let init_id = format!("eng-{}", next_id.fetch_add(1, Ordering::Relaxed));
    write_ndjson(
        &mut stdin,
        &json!({
            "type": "control_request",
            "request_id": init_id,
            "request": { "subtype": "initialize" }
        }),
    )
    .await?;

    if let Some(seed) = &cfg.seed_prompt {
        let msg = ChatMessage {
            id: format!("user-seed-{}", chrono::Local::now().timestamp_millis()),
            role: "user".to_string(),
            blocks: vec![ChatBlock::Text {
                text: seed.clone(),
                citations: Vec::new(),
            }],
            created_at: now_timestamp(),
        };
        emitter.push_user_message(msg).await;
        write_ndjson(&mut stdin, &build_user_message_json(seed, &[])).await?;
    } else {
        emitter.set_turn_active(false, "idle").await;
    }

    let mut stdout_lines = BufReader::new(stdout).lines();
    let mut agent_session_reported = false;
    let mut agent_session_id = cfg.agent_session_id.clone();
    let mut title_requested = false;
    let mut pending_title_req: Option<String> = None;
    let mut interrupt_pending = false;
    let mut pending_permissions: HashMap<String, (String, Value)> = HashMap::new();
    let mut tool_names: HashMap<String, String> = HashMap::new();
    let mut selected_model: Option<String> = cfg.model.clone();
    let mut usage_model = None;
    let mut pending_set_model_reqs: HashMap<String, (String, Option<String>)> = HashMap::new();

    loop {
        tokio::select! {
            maybe_cmd = cmd_rx.recv() => {
                let Some(cmd) = maybe_cmd else { break; };
                match cmd {
                    DriverCommand::SendPrompt {
                        id: _,
                        text,
                        wire_text,
                        attachments,
                        ..
                    } => {
                        let mut title_description: Option<String> = None;
                        if !title_requested {
                            title_requested = true;
                            let has_existing_title = emitter.has_agent_title()
                                || agent_session_id.as_deref().is_some_and(|id| {
                                    agent_title::lookup_agent_title("claude", id, &cfg.cwd)
                                        .is_some()
                                });
                            if !has_existing_title {
                                let seed = emitter
                                    .first_user_text()
                                    .await
                                    .unwrap_or_else(|| text.clone());
                                let seed = title_description_seed(&seed);
                                if !seed.is_empty() {
                                    title_description = Some(seed);
                                }
                            }
                        }
                        let mut blocks = Vec::new();
                        for att in &attachments {
                            blocks.push(ChatBlock::Image { attachment: att.clone() });
                        }
                        if !text.trim().is_empty() {
                            blocks.push(ChatBlock::Text {
                                text: text.clone(),
                                citations: Vec::new(),
                            });
                        }
                        let msg = ChatMessage {
                            id: format!("user-{}", chrono::Local::now().timestamp_millis()),
                            role: "user".to_string(),
                            blocks,
                            created_at: now_timestamp(),
                        };
                        emitter.push_user_message(msg).await;
                        let prompt_text = wire_text.as_deref().unwrap_or(&text);
                        write_ndjson(&mut stdin, &build_user_message_json(prompt_text, &attachments)).await?;
                        if let Some(description) = title_description {
                            let req_id = format!("eng-{}", next_id.fetch_add(1, Ordering::Relaxed));
                            pending_title_req = Some(req_id.clone());
                            write_ndjson(
                                &mut stdin,
                                &title_request_payload(&req_id, &description),
                            )
                            .await?;
                        }
                    }
                    DriverCommand::AnswerApproval { request_id, decision, answers } => {
                        if let Some((tool_name, orig_input)) = pending_permissions.remove(&request_id) {
                            let resp = if decision == "deny" {
                                json!({
                                    "type": "control_response",
                                    "response": {
                                        "subtype": "success",
                                        "request_id": request_id,
                                        "response": {
                                            "behavior": "deny",
                                            "message": "Denied by user in Engineer UI"
                                        }
                                    }
                                })
                            } else {
                                let mut updated = orig_input;
                                if tool_name == "AskUserQuestion" {
                                    if let (Some(ans), Some(obj)) = (answers, updated.as_object_mut()) {
                                        obj.insert("answers".to_string(), ans);
                                    }
                                }
                                json!({
                                    "type": "control_response",
                                    "response": {
                                        "subtype": "success",
                                        "request_id": request_id,
                                        "response": {
                                            "behavior": "allow",
                                            "updatedInput": updated
                                        }
                                    }
                                })
                            };
                            write_ndjson(&mut stdin, &resp).await?;
                            emitter.resolve_approval(&request_id, &decision).await;
                        }
                    }
                    DriverCommand::SetModel { model } => {
                        let req_id = format!("eng-{}", next_id.fetch_add(1, Ordering::Relaxed));
                        let prev_model = selected_model.clone();
                        selected_model = Some(model.clone());
                        pending_set_model_reqs.insert(req_id.clone(), (model.clone(), prev_model));
                        write_ndjson(
                            &mut stdin,
                            &json!({
                                "type": "control_request",
                                "request_id": req_id,
                                "request": {
                                    "subtype": "set_model",
                                    "model": model,
                                }
                            }),
                        )
                        .await?;
                        emitter.set_current_model(Some(model)).await;
                    }
                    DriverCommand::SetThinkingLevel { level } => {
                        // --effort is spawn-only; applied on next launch.
                        let _ = level;
                    }
                    DriverCommand::RemoveQueuedPrompt { .. } => {}
                    DriverCommand::Interrupt => {
                        let req_id = format!("eng-{}", next_id.fetch_add(1, Ordering::Relaxed));
                        interrupt_pending = write_ndjson(
                            &mut stdin,
                            &json!({
                                "type": "control_request",
                                "request_id": req_id,
                                "request": { "subtype": "interrupt" }
                            }),
                        ).await.is_ok();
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
                        emitter.push_error(format!("Claude stdout read error: {e}")).await;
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
                if !agent_session_reported {
                    if let Some(sid) = val.get("session_id").and_then(|v| v.as_str()) {
                        agent_session_reported = true;
                        agent_session_id = Some(sid.to_string());
                        emitter.set_agent_session_id(sid.to_string()).await;
                    }
                }
                let kind = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
                match kind {
                    "control_response" => {
                        if let Some(resp) = val.get("response") {
                            let req_id = resp.get("request_id").and_then(|v| v.as_str()).unwrap_or("");
                            if req_id == init_id {
                                let payload = resp.get("response").unwrap_or(resp);
                                if let Some(arr) = payload.get("models").and_then(|v| v.as_array()) {
                                    let models = parse_claude_models(arr);
                                    if selected_model.is_none() {
                                        selected_model = payload
                                            .get("model")
                                            .and_then(|v| v.as_str())
                                            .map(str::to_string)
                                            .or_else(|| models.first().map(|m| m.id.clone()));
                                    }
                                    emitter.set_models(selected_model.clone(), models).await;
                                }
                            } else if let Some((requested, prev_model)) =
                                pending_set_model_reqs.remove(req_id)
                            {
                                if resp.get("subtype").and_then(|v| v.as_str()) == Some("error") {
                                    let err = resp
                                        .get("error")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("unknown error");
                                    emitter
                                        .push_error(format!(
                                            "Failed to switch Claude model to `{requested}`: {err}"
                                        ))
                                        .await;
                                    if selected_model.as_deref() == Some(requested.as_str()) {
                                        selected_model = prev_model.clone();
                                        emitter.set_current_model(prev_model).await;
                                    }
                                }
                            } else if pending_title_req.as_deref() == Some(req_id) {
                                pending_title_req = None;
                                if let Some(title) = generated_title(resp) {
                                    emitter.set_agent_title(title).await;
                                }
                            }
                        }
                    }
                    "system" => {
                        if selected_model.is_none() {
                            if let Some(m) = val.get("model").and_then(|v| v.as_str()) {
                                emitter.set_current_model(Some(m.to_string())).await;
                            }
                        }
                    }
                    "stream_event" => {
                        if let Some(ev) = val.get("event") {
                            if ev.get("type").and_then(|v| v.as_str()) == Some("content_block_delta") {
                                if let Some(delta) = ev.get("delta") {
                                    match delta.get("type").and_then(|v| v.as_str()) {
                                        Some("text_delta") => {
                                            if let Some(t) = delta.get("text").and_then(|v| v.as_str()) {
                                                emitter.push_delta("text", t).await;
                                            }
                                        }
                                        Some("thinking_delta") => {
                                            if let Some(t) = delta.get("thinking").and_then(|v| v.as_str()) {
                                                emitter.push_delta("reasoning", t).await;
                                            }
                                        }
                                        _ => {}
                                    }
                                }
                            }
                        }
                    }
                    "assistant" => {
                        if let Some(model) = val.pointer("/message/model").and_then(Value::as_str) {
                            usage_model = Some(model.to_string());
                            if selected_model.is_none() {
                                emitter.set_current_model(usage_model.clone()).await;
                            }
                        }
                        if let Some(content) = val.pointer("/message/content").and_then(|v| v.as_array()) {
                            let mut blocks = Vec::new();
                            for item in content {
                                match item.get("type").and_then(|v| v.as_str()) {
                                    Some("thinking") => {
                                        if let Some(t) = item.get("thinking").and_then(|v| v.as_str()) {
                                            if !t.is_empty() {
                                                blocks.push(ChatBlock::Reasoning { text: t.to_string() });
                                            }
                                        }
                                    }
                                    Some("text") => {
                                        if let Some(t) = item.get("text").and_then(|v| v.as_str()) {
                                            if !t.is_empty() {
                                                blocks.push(ChatBlock::Text {
                                                    text: t.to_string(),
                                                    citations: Vec::new(),
                                                });
                                            }
                                        }
                                    }
                                    Some("tool_use") => {
                                        let call_id = item.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                                        let name = item.get("name").and_then(|v| v.as_str()).unwrap_or("tool").to_string();
                                        let input = match item.get("input") {
                                            Some(Value::String(s)) => serde_json::from_str::<Value>(s)
                                                .unwrap_or_else(|_| Value::String(s.clone())),
                                            Some(v) => v.clone(),
                                            None => Value::Null,
                                        };
                                        if !call_id.is_empty() {
                                            tool_names.insert(call_id.clone(), name.clone());
                                        }
                                        emitter.push_tool_call(call_id, name, input).await;
                                    }
                                    _ => {}
                                }
                            }
                            if !blocks.is_empty() {
                                let msg_id = val
                                    .pointer("/message/id")
                                    .and_then(|v| v.as_str())
                                    .map(str::to_string)
                                    .unwrap_or_else(|| format!("asst-{}", chrono::Local::now().timestamp_millis()));
                                emitter
                                    .push_assistant_message(ChatMessage {
                                        id: msg_id,
                                        role: "assistant".to_string(),
                                        blocks,
                                        created_at: now_timestamp(),
                                    })
                                    .await;
                            }
                        }
                    }
                    "user" => {
                        if let Some(content) = val.pointer("/message/content").and_then(|v| v.as_array()) {
                            for item in content {
                                if item.get("type").and_then(|v| v.as_str()) == Some("tool_result") {
                                    let call_id = item.get("tool_use_id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                                    let name = tool_names.get(&call_id).cloned().unwrap_or_else(|| "tool".to_string());
                                    let is_error = item.get("is_error").and_then(|v| v.as_bool()).unwrap_or(false);
                                    let output = match item.get("content") {
                                        Some(Value::String(s)) => s.clone(),
                                        Some(Value::Array(arr)) => arr
                                            .iter()
                                            .filter_map(|b| b.get("text").and_then(|v| v.as_str()))
                                            .collect::<Vec<_>>()
                                            .join("\n"),
                                        _ => String::new(),
                                    };
                                    emitter.push_tool_result(call_id, name, output, is_error, Vec::new()).await;
                                }
                            }
                        }
                    }
                    "result" => {
                        let interrupted = std::mem::take(&mut interrupt_pending);
                        if !interrupted {
                            if let Some(message) = result_error_message(&val) {
                                emitter.push_error(message).await;
                            }
                        }
                        if let Some(u) = val.get("usage") {
                            let input_tokens = u.get("input_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
                            let output_tokens = u.get("output_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
                            let cache_read_tokens = u.get("cache_read_input_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
                            let cache_write_tokens = u.get("cache_creation_input_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
                            let cost_usd = val.get("total_cost_usd").and_then(|v| v.as_f64()).unwrap_or(0.0);
                            if input_tokens + output_tokens + cache_read_tokens + cache_write_tokens > 0 {
                                emitter
                                    .record_usage(crate::usage::StoredSessionUsage {
                                        model: usage_model.take().or_else(|| selected_model.clone()),
                                        input_tokens,
                                        output_tokens,
                                        cache_read_tokens,
                                        cache_write_tokens,
                                        reasoning_tokens: 0,
                                        cost_usd,
                                    })
                                    .await;
                            }
                        }
                        let status = if interrupted { "interrupted" } else { "idle" };
                        emitter.set_turn_active(false, status).await;
                    }
                    "control_request" => {
                        let request_id = val.get("request_id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                        if let Some(req) = val.get("request") {
                            if req.get("subtype").and_then(|v| v.as_str()) == Some("can_use_tool") {
                                let tool_name = req.get("tool_name").and_then(|v| v.as_str()).unwrap_or("tool").to_string();
                                let input = req.get("input").cloned().unwrap_or_else(|| json!({}));
                                let level = emitter.approval_level().await;
                                if tool_name != "AskUserQuestion" && should_auto_approve(level, &tool_name) {
                                    let resp = json!({
                                        "type": "control_response",
                                        "response": {
                                            "subtype": "success",
                                            "request_id": request_id,
                                            "response": {
                                                "behavior": "allow",
                                                "updatedInput": input
                                            }
                                        }
                                    });
                                    write_ndjson(&mut stdin, &resp).await?;
                                } else {
                                    let is_question = tool_name == "AskUserQuestion";
                                    let questions = if is_question { parse_ask_questions(&input) } else { Vec::new() };
                                    let summary = input
                                        .get("command")
                                        .or_else(|| input.get("file_path"))
                                        .or_else(|| input.get("path"))
                                        .and_then(|v| v.as_str())
                                        .map(str::to_string)
                                        .unwrap_or_else(|| format!("Allow {tool_name}?"));
                                    pending_permissions.insert(request_id.clone(), (tool_name.clone(), input.clone()));
                                    emitter
                                        .push_approval_request(PendingApproval {
                                            request_id,
                                            kind: if is_question { "question".to_string() } else { "permission".to_string() },
                                            tool_name,
                                            summary,
                                            input,
                                            questions,
                                        })
                                        .await;
                                }
                            }
                        }
                    }
                    _ => {}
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
    fn resumes_only_the_saved_claude_session() {
        let session_id = "e283926e-e475-4eae-8e61-ab467730aeeb";
        let mut cmd = Command::new("claude");
        configure_resume(&mut cmd, true, None);
        configure_resume(&mut cmd, false, Some(session_id));
        assert_eq!(cmd.as_std().get_args().count(), 0);

        configure_resume(&mut cmd, true, Some(session_id));
        assert!(cmd.as_std().get_args().eq(["--resume", session_id]));
    }

    #[test]
    fn result_error_message_reads_startup_failures_and_ignores_success() {
        let failure = json!({
            "type": "result",
            "subtype": "error_during_execution",
            "is_error": true,
            "errors": ["No conversation found with session ID: c4dc43fa-79e2-425b-ba01-fec219c3a4e3"],
            "startup_failure_reason": "resume_target_not_found"
        });
        assert_eq!(
            result_error_message(&failure).as_deref(),
            Some("No conversation found with session ID: c4dc43fa-79e2-425b-ba01-fec219c3a4e3")
        );

        let success = json!({
            "type": "result",
            "subtype": "success",
            "is_error": false,
            "result": "All done."
        });
        assert_eq!(result_error_message(&success), None);

        let failure_without_errors = json!({
            "type": "result",
            "subtype": "error_during_execution",
            "result": "Request failed."
        });
        assert_eq!(
            result_error_message(&failure_without_errors).as_deref(),
            Some("Request failed.")
        );
    }

    #[test]
    fn title_request_payload_persists_generated_title() {
        let payload = title_request_payload("eng-2", "which section is for checking api key?");
        assert_eq!(payload["type"], "control_request");
        assert_eq!(payload["request_id"], "eng-2");
        assert_eq!(payload["request"]["subtype"], "generate_session_title");
        assert_eq!(
            payload["request"]["description"],
            "which section is for checking api key?"
        );
        assert_eq!(payload["request"]["persist"], true);
    }

    #[test]
    fn generated_title_reads_success_and_ignores_errors() {
        let ok = json!({
            "subtype": "success",
            "request_id": "eng-2",
            "response": { "title": "API key check location" }
        });
        assert_eq!(generated_title(&ok), Some("API key check location"));

        let error = json!({
            "subtype": "error",
            "request_id": "eng-2",
            "error": "title generation failed"
        });
        assert_eq!(generated_title(&error), None);

        let empty = json!({
            "subtype": "success",
            "request_id": "eng-2",
            "response": { "title": "  " }
        });
        assert_eq!(generated_title(&empty), None);
    }

    #[test]
    fn title_description_seed_truncates_long_prompts() {
        let long = "é".repeat(2100);
        let seed = title_description_seed(&long);
        assert_eq!(seed.chars().count(), 2000);
        assert_eq!(title_description_seed("  hello \n"), "hello");
    }

    #[test]
    fn parse_claude_models_carries_supported_effort_levels() {
        let arr = json!([
            {
                "value": "opus",
                "displayName": "Opus",
                "supportedEffortLevels": ["low", "medium", "high", "xhigh", "max"]
            },
            {
                "value": "haiku",
                "displayName": "Haiku",
                "supportedEffortLevels": [{ "value": "low", "name": "Low" }]
            },
            { "value": "bare", "displayName": "Bare" }
        ]);
        let models = parse_claude_models(arr.as_array().unwrap());
        assert_eq!(models.len(), 3);

        let values: Vec<&str> = models[0].efforts.iter().map(|e| e.value.as_str()).collect();
        assert_eq!(values, vec!["low", "medium", "high", "xhigh", "max"]);

        assert_eq!(models[1].efforts.len(), 1);
        assert_eq!(models[1].efforts[0].label, "Low");

        assert!(models[2].efforts.is_empty());
    }
}
