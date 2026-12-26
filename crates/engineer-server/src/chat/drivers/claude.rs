use std::collections::HashMap;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};

use base64::Engine as _;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{ChildStdin, Command};
use tokio::sync::mpsc;

use crate::chat::transport::{join_prompt_with_attachments, write_json_line};
use crate::chat::{
    apply_common_env, ecplane_tools_env, now_timestamp, should_auto_approve, AgentFolders,
    ApprovalKind, ApprovalQuestion, ApprovalQuestionOption, ChatAttachmentRef, ChatBlock,
    ChatEmitter, ChatLaunchConfig, ChatMessage, ChatRole, DriverCommand, EffortOption, Lookups,
    ModelOption, PendingApproval,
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

fn deny_json(request_id: &str, message: &str) -> Value {
    json!({
        "type": "control_response",
        "response": {
            "subtype": "success",
            "request_id": request_id,
            "response": { "behavior": "deny", "message": message }
        }
    })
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

fn configure_resume(cmd: &mut Command, resume: bool, agent_session_id: Option<&str>) {
    if let (true, Some(session_id)) = (resume, agent_session_id.filter(|id| !id.is_empty())) {
        cmd.args(["--resume", session_id]);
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
                    "env": ecplane_tools_env(&cfg)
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
            role: ChatRole::User,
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

    let folders = AgentFolders::of(&cfg);
    let lookups = Lookups::of(&cfg);
    let mut stdout_lines = BufReader::new(stdout).lines();
    let mut agent_session_reported = false;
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
                            role: ChatRole::User,
                            blocks,
                            created_at: now_timestamp(),
                        };
                        emitter.push_user_message(msg).await;
                        let prompt_text = wire_text.as_deref().unwrap_or(&text);
                        write_ndjson(&mut stdin, &build_user_message_json(prompt_text, &attachments)).await?;
                    }
                    DriverCommand::AnswerApproval { request_id, decision, answers } => {
                        if let Some((tool_name, orig_input)) = pending_permissions.remove(&request_id) {
                            let resp = if decision == "deny" {
                                deny_json(&request_id, "Denied by user in Engineer UI")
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
                        // Outside a turn there is nothing to interrupt, and the next turn must
                        // not be mistaken for an interrupted one.
                        let in_turn = emitter.running.active_turn().await;
                        interrupt_pending = in_turn && write_ndjson(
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
                                        role: ChatRole::Assistant,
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
                    // Claude no longer needs an answer, for example because its turn was stopped.
                    "control_cancel_request" => {
                        if let Some(id) = val.get("request_id").and_then(Value::as_str) {
                            if pending_permissions.remove(id).is_some() {
                                emitter.resolve_approval(id, "expired").await;
                            }
                        }
                    }
                    "result" => {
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
                        let status =
                            turn_end_status(&val, std::mem::take(&mut interrupt_pending));
                        // After a turn that finished, an agent in the background may still wait.
                        if status != "idle" {
                            for (request_id, _) in std::mem::take(&mut pending_permissions) {
                                emitter.resolve_approval(&request_id, "expired").await;
                                write_ndjson(&mut stdin, &deny_json(&request_id, "The turn was stopped")).await?;
                            }
                        }
                        emitter.set_turn_active(false, status).await;
                    }
                    "control_request" => {
                        let request_id = val.get("request_id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                        if let Some(req) = val.get("request") {
                            if req.get("subtype").and_then(|v| v.as_str()) == Some("can_use_tool") {
                                let tool_name = req.get("tool_name").and_then(|v| v.as_str()).unwrap_or("tool").to_string();
                                let input = req.get("input").cloned().unwrap_or_else(|| json!({}));
                                let level = emitter.approval_level().await;
                                if is_lookup(&lookups, &tool_name, &input)
                                    || tool_name != "AskUserQuestion" && should_auto_approve(level, &folders, &tool_name, &input)
                                {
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
                                            kind: if is_question { ApprovalKind::Question } else { ApprovalKind::Permission },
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

/// Claude puts the name of the server in front of a tool. A server of the same name that comes with
/// a repository is not started, because ecplane names its own on the command line.
fn is_lookup(lookups: &Lookups, tool_name: &str, input: &Value) -> bool {
    tool_name
        .strip_prefix("mcp__engineer__")
        .is_some_and(|tool| lookups.allow(tool, input))
}

/// Claude also reports a turn it had to abandon (out of credit, too many steps)
/// as a `result`, so finishing is not the same as succeeding.
fn turn_end_status(result: &Value, interrupted: bool) -> &'static str {
    if interrupted {
        "interrupted"
    } else if result.get("is_error").and_then(Value::as_bool) == Some(true) {
        "failed"
    } else {
        "idle"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_lookup_is_recognized_by_the_name_of_ecplanes_server() {
        let lookups = Lookups::in_workspace("demo");
        assert!(is_lookup(
            &lookups,
            "mcp__engineer__icm_list_runs",
            &json!({})
        ));
        for tool in [
            "icm_list_runs",
            "mcp__other__icm_list_runs",
            "mcp__engineer__icm_complete_node",
            "mcp__other__mcp__engineer__icm_list_runs",
            "mcp__engineer__mcp__engineer__icm_list_runs",
            "Bash",
        ] {
            assert!(!is_lookup(&lookups, tool, &json!({})), "{tool}");
        }
    }

    #[test]
    fn a_turn_claude_abandoned_is_not_reported_as_finished() {
        let ok = serde_json::json!({ "type": "result", "is_error": false });
        let abandoned = serde_json::json!({ "type": "result", "is_error": true });
        assert_eq!(turn_end_status(&ok, false), "idle");
        assert_eq!(turn_end_status(&abandoned, false), "failed");
        assert_eq!(turn_end_status(&abandoned, true), "interrupted");
    }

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
