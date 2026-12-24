use std::collections::HashMap;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{ChildStdin, Command};
use tokio::sync::mpsc;

use crate::chat::agent_title;
use crate::chat::transport::{join_prompt_with_attachments, write_json_line};
use crate::chat::{
    apply_common_env, now_timestamp, should_auto_approve, ApprovalQuestion, ApprovalQuestionOption,
    ChatApprovalLevel, ChatAttachmentRef, ChatBlock, ChatEmitter, ChatLaunchConfig, ChatMessage,
    DriverCommand, EffortOption, ModelOption, PendingApproval,
};

pub(crate) fn parse_codex_models(arr: &[Value]) -> (Vec<ModelOption>, HashMap<String, String>) {
    let mut defaults: HashMap<String, String> = HashMap::new();
    let models = arr
        .iter()
        .filter_map(|m| {
            let id = m
                .get("model")
                .or_else(|| m.get("id"))
                .and_then(|v| v.as_str())?
                .to_string();
            let name = m
                .get("displayName")
                .or_else(|| m.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or(&id)
                .to_string();
            if let Some(def) = m
                .get("defaultReasoningEffort")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                defaults.insert(id.clone(), def.to_string());
            }
            let efforts: Vec<EffortOption> = m
                .get("supportedReasoningEfforts")
                .and_then(|v| v.as_array())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| {
                            let value = item
                                .get("reasoningEffort")
                                .or_else(|| item.get("value"))
                                .and_then(|v| v.as_str())?
                                .to_string();
                            let label = item
                                .get("name")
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
        .collect();
    (models, defaults)
}

async fn write_rpc(stdin: &mut ChildStdin, val: &Value) -> Result<(), String> {
    write_json_line(stdin, val, "codex").await
}

fn build_codex_input(text: &str, attachments: &[ChatAttachmentRef]) -> Vec<Value> {
    let mut input = Vec::new();
    let mut extra_refs = Vec::new();
    for att in attachments {
        if att.is_image {
            input.push(json!({
                "type": "localImage",
                "path": att.path,
            }));
        } else {
            extra_refs.push(format!("[Attachment ({}) : {}]", att.filename, att.path));
        }
    }
    let full_text = join_prompt_with_attachments(text, &extra_refs);
    if !full_text.is_empty() || input.is_empty() {
        input.push(json!({
            "type": "text",
            "text": full_text,
        }));
    }
    input
}

fn codex_title_seed(text: &str) -> String {
    const MAX_CHARS: usize = 2000;
    let trimmed = text.trim();
    if trimmed.chars().count() <= MAX_CHARS {
        trimmed.to_string()
    } else {
        trimmed.chars().take(MAX_CHARS).collect()
    }
}

fn codex_title_prompt(seed: &str) -> String {
    format!(
        "Generate a concise, single-line task title of at most 48 characters and under five words where possible. \
         Start with an imperative verb when the request is imperative. \
         Capitalize only the first word unless the user's language, proper nouns, acronyms, or code terms require otherwise. \
         Preserve ticket references exactly. Write in the user's language. \
         Do not use quotes, markdown, or trailing punctuation. Do not answer the request. Output only the title.\n\n\
         User prompt:\n{seed}"
    )
}

fn clean_codex_title(raw: &str) -> Option<String> {
    let line = raw.lines().map(str::trim).find(|line| !line.is_empty())?;
    let trimmed = line
        .trim_matches(|ch: char| matches!(ch, '"' | '\'' | '`' | '*' | '#'))
        .trim()
        .trim_end_matches(['.', '!', ':', ';'])
        .trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.chars().take(80).collect())
    }
}

fn codex_title_thread_start_payload(request_id: u64, cwd: &std::path::Path) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": request_id,
        "method": "thread/start",
        "params": {
            "cwd": cwd,
            "approvalPolicy": "never",
            "sandbox": "read-only",
            "ephemeral": true,
        }
    })
}

fn codex_tool_call_input(item: &Value, kind: &str) -> Value {
    if kind == "mcpToolCall" {
        if let Some(raw) = item
            .get("arguments")
            .or_else(|| item.get("input"))
            .filter(|v| !v.is_null())
        {
            if let Some(s) = raw.as_str() {
                if let Ok(parsed) = serde_json::from_str::<Value>(s) {
                    return parsed;
                }
            }
            return raw.clone();
        }
    }
    item.clone()
}

fn codex_tool_call_details(item: &Value, kind: &str) -> (String, String) {
    let name = if kind == "mcpToolCall" {
        item.get("tool")
            .or_else(|| item.get("name"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or(kind)
            .to_string()
    } else {
        kind.to_string()
    };
    let output = item
        .get("aggregatedOutput")
        .or_else(|| item.get("output"))
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| {
            item.get("result")
                .filter(|result| !result.is_null())
                .and_then(|result| serde_json::to_string(result).ok())
        })
        .unwrap_or_default();
    (name, output)
}

fn parse_codex_questions(params: &Value) -> Vec<ApprovalQuestion> {
    let Some(arr) = params.get("questions").and_then(|v| v.as_array()) else {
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

struct ClassifiedServerRequest {
    kind: &'static str,
    tool_name: String,
    summary: String,
    questions: Vec<ApprovalQuestion>,
    allow_auto_approve: bool,
    auto_approve_key: String,
}

fn elicitation_tool_hint(params: &Value) -> Option<&str> {
    params
        .pointer("/_meta/tool_title")
        .or_else(|| params.pointer("/_meta/tool_name"))
        .or_else(|| params.pointer("/_meta/toolName"))
        .or_else(|| params.pointer("/_meta/tool"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn parse_mcp_elicitation_questions(params: &Value) -> Vec<ApprovalQuestion> {
    let mode = params.get("mode").and_then(|v| v.as_str()).unwrap_or("");
    if !matches!(mode, "form" | "openai/form" | "openaiForm") {
        return Vec::new();
    }
    if params
        .pointer("/_meta/codex_approval_kind")
        .and_then(|v| v.as_str())
        == Some("mcp_tool_call")
    {
        return Vec::new();
    }
    let Some(props) = params
        .pointer("/requestedSchema/properties")
        .and_then(|v| v.as_object())
    else {
        return Vec::new();
    };
    if props.is_empty() {
        return Vec::new();
    }

    props
        .iter()
        .map(|(key, prop)| {
            let header = prop
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or(key)
                .to_string();
            let question = prop
                .get("description")
                .or_else(|| prop.get("title"))
                .and_then(|v| v.as_str())
                .unwrap_or(key)
                .to_string();

            let mut options = Vec::new();
            let mut multi_select = false;
            if let Some(arr) = prop.get("enum").and_then(|v| v.as_array()) {
                let names = prop.get("enumNames").and_then(|v| v.as_array());
                for (i, item) in arr.iter().enumerate() {
                    if let Some(val) = item.as_str() {
                        let desc = names
                            .and_then(|n| n.get(i))
                            .and_then(|v| v.as_str())
                            .filter(|s| *s != val)
                            .unwrap_or("")
                            .to_string();
                        options.push(ApprovalQuestionOption {
                            label: val.to_string(),
                            description: desc,
                        });
                    }
                }
            } else if let Some(arr) = prop.get("oneOf").and_then(|v| v.as_array()) {
                for item in arr {
                    if let Some(val) = item.get("const").and_then(|v| v.as_str()) {
                        let desc = item
                            .get("title")
                            .and_then(|v| v.as_str())
                            .filter(|s| *s != val)
                            .unwrap_or("")
                            .to_string();
                        options.push(ApprovalQuestionOption {
                            label: val.to_string(),
                            description: desc,
                        });
                    }
                }
            } else if prop.get("type").and_then(|v| v.as_str()) == Some("boolean") {
                options.push(ApprovalQuestionOption {
                    label: "true".to_string(),
                    description: String::new(),
                });
                options.push(ApprovalQuestionOption {
                    label: "false".to_string(),
                    description: String::new(),
                });
            } else if prop.get("type").and_then(|v| v.as_str()) == Some("array") {
                multi_select = true;
                if let Some(arr) = prop.pointer("/items/enum").and_then(|v| v.as_array()) {
                    for item in arr {
                        if let Some(val) = item.as_str() {
                            options.push(ApprovalQuestionOption {
                                label: val.to_string(),
                                description: String::new(),
                            });
                        }
                    }
                } else if let Some(arr) = prop.pointer("/items/anyOf").and_then(|v| v.as_array()) {
                    for item in arr {
                        if let Some(val) = item.get("const").and_then(|v| v.as_str()) {
                            let desc = item
                                .get("title")
                                .and_then(|v| v.as_str())
                                .filter(|s| *s != val)
                                .unwrap_or("")
                                .to_string();
                            options.push(ApprovalQuestionOption {
                                label: val.to_string(),
                                description: desc,
                            });
                        }
                    }
                }
            }

            ApprovalQuestion {
                id: key.clone(),
                header,
                question,
                multi_select,
                options,
            }
        })
        .collect()
}

fn classify_codex_server_request(method: &str, params: &Value) -> ClassifiedServerRequest {
    match method {
        "item/commandExecution/requestApproval" | "execCommandApproval" => {
            ClassifiedServerRequest {
                kind: "permission",
                tool_name: "shell".to_string(),
                summary: params
                    .get("command")
                    .or_else(|| params.get("reason"))
                    .and_then(|v| v.as_str())
                    .map(str::to_string)
                    .unwrap_or_else(|| "Allow shell command?".to_string()),
                questions: Vec::new(),
                allow_auto_approve: true,
                auto_approve_key: "shell".to_string(),
            }
        }
        "item/fileChange/requestApproval" | "applyPatchApproval" => ClassifiedServerRequest {
            kind: "permission",
            tool_name: "edit".to_string(),
            summary: params
                .get("reason")
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .unwrap_or_else(|| "Allow file change?".to_string()),
            questions: Vec::new(),
            allow_auto_approve: true,
            auto_approve_key: "edit".to_string(),
        },
        "item/permissions/requestApproval" => ClassifiedServerRequest {
            kind: "permission",
            tool_name: "permissions".to_string(),
            summary: params
                .get("reason")
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .unwrap_or_else(|| "Allow additional sandbox or network permissions?".to_string()),
            questions: Vec::new(),
            allow_auto_approve: true,
            auto_approve_key: "permissions".to_string(),
        },
        "item/tool/requestUserInput" => ClassifiedServerRequest {
            kind: "question",
            tool_name: "AskUserQuestion".to_string(),
            summary: "Allow AskUserQuestion?".to_string(),
            questions: parse_codex_questions(params),
            allow_auto_approve: false,
            auto_approve_key: "AskUserQuestion".to_string(),
        },
        "mcpServer/elicitation/request" => {
            let server_name = params
                .get("serverName")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or("mcp");
            let tool_hint = elicitation_tool_hint(params);
            let tool_name = match tool_hint {
                Some(t) => format!("mcp:{server_name}/{t}"),
                None => format!("mcp:{server_name}"),
            };
            let mode = params.get("mode").and_then(|v| v.as_str()).unwrap_or("");
            let questions = parse_mcp_elicitation_questions(params);
            let is_question = !questions.is_empty();
            let mut summary = params
                .get("message")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| format!("Allow {tool_name}?"));
            if mode == "url" {
                if let Some(url) = params.get("url").and_then(|v| v.as_str()) {
                    if !url.trim().is_empty() {
                        summary = format!("{summary}\n{url}");
                    }
                }
            }
            let allow_auto = !is_question && mode != "url";
            let auto_key = tool_hint.unwrap_or(&tool_name).to_string();
            ClassifiedServerRequest {
                kind: if is_question {
                    "question"
                } else {
                    "permission"
                },
                tool_name,
                summary,
                questions,
                allow_auto_approve: allow_auto,
                auto_approve_key: auto_key,
            }
        }
        _ => ClassifiedServerRequest {
            kind: "permission",
            tool_name: method.to_string(),
            summary: params
                .get("message")
                .or_else(|| params.get("command"))
                .or_else(|| params.get("reason"))
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .unwrap_or_else(|| format!("Allow {method}?")),
            questions: Vec::new(),
            allow_auto_approve: false,
            auto_approve_key: method.to_string(),
        },
    }
}

fn can_auto_approve_codex_request(
    level: ChatApprovalLevel,
    info: &ClassifiedServerRequest,
) -> bool {
    info.allow_auto_approve && should_auto_approve(level, &info.auto_approve_key)
}

fn normalize_codex_user_input_answers(params: &Value, answers: Option<&Value>) -> Value {
    let Some(raw) = answers.and_then(|v| v.as_object()) else {
        return json!({});
    };
    let mut out = serde_json::Map::new();
    if let Some(questions) = params.get("questions").and_then(|v| v.as_array()) {
        for (i, q) in questions.iter().enumerate() {
            let qid = q
                .get("id")
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .unwrap_or_else(|| format!("q-{i}"));
            let qtext = q.get("question").and_then(|v| v.as_str()).unwrap_or("");
            let multi = q
                .get("multiSelect")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let val = raw.get(&qid).or_else(|| {
                if qtext.is_empty() {
                    None
                } else {
                    raw.get(qtext)
                }
            });
            let Some(v) = val else {
                continue;
            };
            if v.get("answers").and_then(|a| a.as_array()).is_some() {
                out.insert(qid, v.clone());
            } else if let Some(arr) = v.as_array() {
                let items: Vec<Value> = arr
                    .iter()
                    .filter_map(|x| x.as_str().map(|s| json!(s)))
                    .collect();
                out.insert(qid, json!({ "answers": items }));
            } else if let Some(s) = v.as_str() {
                let items: Vec<String> = if multi {
                    s.split(',')
                        .map(str::trim)
                        .filter(|p| !p.is_empty())
                        .map(str::to_string)
                        .collect()
                } else if s.is_empty() {
                    Vec::new()
                } else {
                    vec![s.to_string()]
                };
                out.insert(qid, json!({ "answers": items }));
            }
        }
    }
    if out.is_empty() {
        for (k, v) in raw {
            if v.get("answers").and_then(|a| a.as_array()).is_some() {
                out.insert(k.clone(), v.clone());
            } else if let Some(s) = v.as_str() {
                out.insert(k.clone(), json!({ "answers": [s] }));
            }
        }
    }
    Value::Object(out)
}

fn coerce_elicitation_field(prop_schema: &Value, raw_str: &str) -> Value {
    match prop_schema.get("type").and_then(|v| v.as_str()) {
        Some("boolean") => json!(matches!(
            raw_str.trim().to_ascii_lowercase().as_str(),
            "true" | "yes" | "1"
        )),
        Some("integer") => raw_str
            .trim()
            .parse::<i64>()
            .map(|n| json!(n))
            .unwrap_or_else(|_| json!(raw_str)),
        Some("number") => raw_str
            .trim()
            .parse::<f64>()
            .ok()
            .and_then(|n| serde_json::Number::from_f64(n).map(Value::Number))
            .unwrap_or_else(|| json!(raw_str)),
        Some("array") => {
            let items: Vec<Value> = raw_str
                .split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| json!(s))
                .collect();
            Value::Array(items)
        }
        _ => json!(raw_str),
    }
}

fn build_elicitation_content(params: &Value, answers: Option<&Value>) -> Option<Value> {
    let mode = params.get("mode").and_then(|v| v.as_str()).unwrap_or("");
    if !matches!(mode, "form" | "openai/form" | "openaiForm") {
        return None;
    }
    if params
        .pointer("/_meta/codex_approval_kind")
        .and_then(|v| v.as_str())
        == Some("mcp_tool_call")
    {
        return None;
    }
    let props = params
        .pointer("/requestedSchema/properties")
        .and_then(|v| v.as_object())?;
    let mut content = serde_json::Map::new();
    let ans_obj = answers.and_then(|v| v.as_object());
    for (key, prop) in props {
        let lookup_key_desc = prop
            .get("description")
            .or_else(|| prop.get("title"))
            .and_then(|v| v.as_str())
            .unwrap_or(key);
        let raw_val = ans_obj.and_then(|m| {
            m.get(key).or_else(|| m.get(lookup_key_desc)).or_else(|| {
                prop.get("title")
                    .and_then(|t| t.as_str())
                    .and_then(|t| m.get(t))
            })
        });
        if let Some(v) = raw_val {
            if let Some(s) = v.as_str() {
                content.insert(key.clone(), coerce_elicitation_field(prop, s));
            } else {
                content.insert(key.clone(), v.clone());
            }
        } else if let Some(def) = prop.get("default") {
            if !def.is_null() {
                content.insert(key.clone(), def.clone());
            }
        }
    }
    Some(Value::Object(content))
}

fn build_codex_server_response(
    method: &str,
    params: &Value,
    decision: &str,
    answers: Option<&Value>,
) -> Result<Value, (i64, String)> {
    match method {
        "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => {
            let d = match decision {
                "deny" => "decline",
                "cancel" => "cancel",
                "allow_session" => "acceptForSession",
                _ => "accept",
            };
            Ok(json!({ "decision": d }))
        }
        "applyPatchApproval" | "execCommandApproval" => {
            let d = if matches!(decision, "deny" | "cancel") {
                "denied"
            } else {
                "approved"
            };
            Ok(json!({ "decision": d }))
        }
        "item/permissions/requestApproval" => {
            if matches!(decision, "deny" | "cancel") {
                Ok(json!({ "permissions": {}, "scope": "turn" }))
            } else {
                let perms = params
                    .get("permissions")
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                let scope = if decision == "allow_session" {
                    "session"
                } else {
                    "turn"
                };
                Ok(json!({ "permissions": perms, "scope": scope }))
            }
        }
        "item/tool/requestUserInput" => {
            let normalized = if matches!(decision, "deny" | "cancel") {
                json!({})
            } else {
                normalize_codex_user_input_answers(params, answers)
            };
            Ok(json!({ "answers": normalized }))
        }
        "mcpServer/elicitation/request" => match decision {
            "deny" => Ok(json!({ "action": "decline" })),
            "cancel" => Ok(json!({ "action": "cancel" })),
            _ => {
                if let Some(content) = build_elicitation_content(params, answers) {
                    Ok(json!({ "action": "accept", "content": content }))
                } else {
                    Ok(json!({ "action": "accept" }))
                }
            }
        },
        "item/tool/call" => Ok(json!({
            "contentItems": [{
                "type": "inputText",
                "text": "Dynamic tool calls are not supported by this client."
            }],
            "success": false
        })),
        other => Err((
            -32601,
            format!("Unsupported Codex server request method: {other}"),
        )),
    }
}

pub async fn run_codex_driver(
    cfg: ChatLaunchConfig,
    emitter: ChatEmitter,
    cmd_rx: mpsc::UnboundedReceiver<DriverCommand>,
) -> Result<(), String> {
    let mut cmd = Command::new("codex");
    // This tool is opt-in on Codex 0.179. Scope the setting to this process.
    cmd.args([
        "app-server",
        "--stdio",
        "-c",
        "tools.update_plan.enabled=true",
    ]);
    if let Ok(exe) = std::env::current_exe() {
        let exe_str = exe
            .to_string_lossy()
            .replace('\\', "\\\\")
            .replace('"', "\\\"");
        cmd.args([
            "-c",
            &format!("mcp_servers.engineer.command=\"{exe_str}\""),
            "-c",
            "mcp_servers.engineer.args=[\"mcp\"]",
            "-c",
            "mcp_servers.engineer.env_vars=[\"ENGINEER_WORKSPACE\",\"ENGINEER_ITEM\"]",
        ]);
    }
    apply_common_env(&mut cmd, &cfg);
    run_app_server(cmd, cfg, emitter, cmd_rx).await
}

pub(in crate::chat) async fn run_app_server(
    mut cmd: Command,
    cfg: ChatLaunchConfig,
    emitter: ChatEmitter,
    mut cmd_rx: mpsc::UnboundedReceiver<DriverCommand>,
) -> Result<(), String> {
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn `codex app-server`: {e}"))?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "Failed to capture codex stdin".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to capture codex stdout".to_string())?;
    let stderr = child.stderr.take();

    if let Some(stderr) = stderr {
        crate::chat::forward_stderr_errors(stderr, emitter.clone(), "codex".to_string());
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
                "clientInfo": { "name": "engineer", "version": "0.1.0" }
            }
        }),
    )
    .await?;

    let mut stdout_lines = BufReader::new(stdout).lines();
    let mut thread_id: Option<String> = None;
    let mut active_turn_id: Option<String> = None;
    let mut thread_start_req_id: Option<u64> = None;
    let mut model_list_req_id: Option<u64> = None;
    let mut selected_model: Option<String> = cfg.model.clone();
    let mut selected_effort: Option<String> =
        crate::chat::sanitize_thinking_level(cfg.thinking_level.as_deref());
    let mut effort_explicit = selected_effort.is_some();
    let mut pending_server_reqs: HashMap<String, (Value, String, Value)> = HashMap::new();
    let mut activities = super::codex_activity::TurnActivities::default();
    let mut batch = tokio::time::interval(std::time::Duration::from_millis(80));
    batch.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut buffered_thinking = String::new();
    let mut sent_seed = false;
    let mut pending_prompts: Vec<(String, Vec<ChatAttachmentRef>)> = Vec::new();
    let mut title_requested = false;
    let mut title_seed: Option<String> = None;
    let mut title_start_req_id: Option<u64> = None;
    let mut title_turn_req_id: Option<u64> = None;
    let mut title_name_req_id: Option<u64> = None;
    let mut title_thread_id: Option<String> = None;
    let mut title_done = false;

    loop {
        tokio::select! {
            _ = batch.tick(), if activities.has_pending() => { activities.flush(&emitter, false).await; }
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
                        if !title_requested {
                            title_requested = true;
                            let has_existing_title = emitter.has_agent_title()
                                || thread_id.as_deref().is_some_and(|tid| {
                                    agent_title::lookup_codex_title(tid).is_some()
                                });
                            if !has_existing_title {
                                let seed = emitter
                                    .first_user_text()
                                    .await
                                    .unwrap_or_else(|| text.clone());
                                let seed = codex_title_seed(&seed);
                                if !seed.is_empty() {
                                    title_seed = Some(seed);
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
                        emitter.push_user_message(ChatMessage {
                            id: format!("user-{}", chrono::Local::now().timestamp_millis()),
                            role: "user".to_string(),
                            blocks,
                            created_at: now_timestamp(),
                        }).await;
                        let prompt_text = wire_text.unwrap_or(text);
                        let Some(tid) = &thread_id else {
                            pending_prompts.push((prompt_text, attachments));
                            emitter.set_turn_active(true, "starting").await;
                            continue;
                        };
                        activities.text.clear();
                        buffered_thinking.clear();
                        let req_id = next_id.fetch_add(1, Ordering::Relaxed);
                        let mut turn_params = json!({
                            "threadId": tid,
                            "input": build_codex_input(&prompt_text, &attachments),
                        });
                        if let Some(m) = &selected_model {
                            if let Some(obj) = turn_params.as_object_mut() {
                                obj.insert("model".to_string(), json!(m));
                            }
                        }
                        if let Some(e) = &selected_effort {
                            if let Some(obj) = turn_params.as_object_mut() {
                                obj.insert("effort".to_string(), json!(e));
                            }
                        }
                        write_rpc(
                            &mut stdin,
                            &json!({
                                "jsonrpc": "2.0",
                                "id": req_id,
                                "method": "turn/start",
                                "params": turn_params,
                            }),
                        ).await?;
                        if title_start_req_id.is_none()
                            && !title_done
                            && title_seed.is_some()
                        {
                            let req_id = next_id.fetch_add(1, Ordering::Relaxed);
                            title_start_req_id = Some(req_id);
                            write_rpc(
                                &mut stdin,
                                &codex_title_thread_start_payload(req_id, &cfg.cwd),
                            )
                            .await?;
                        }
                    }
                    DriverCommand::AnswerApproval { request_id, decision, answers } => {
                        if let Some((rpc_id, method, req_params)) = pending_server_reqs.remove(&request_id) {
                            let rpc_payload = match build_codex_server_response(
                                &method,
                                &req_params,
                                &decision,
                                answers.as_ref(),
                            ) {
                                Ok(result) => json!({
                                    "jsonrpc": "2.0",
                                    "id": rpc_id,
                                    "result": result,
                                }),
                                Err((code, message)) => json!({
                                    "jsonrpc": "2.0",
                                    "id": rpc_id,
                                    "error": { "code": code, "message": message },
                                }),
                            };
                            write_rpc(&mut stdin, &rpc_payload).await?;
                            emitter.resolve_approval(&request_id, &decision).await;
                        }
                    }
                    DriverCommand::SetModel { model } => {
                        selected_model = Some(model.clone());
                        emitter.set_current_model(Some(model)).await;
                    }
                    DriverCommand::SetThinkingLevel { level } => {
                        effort_explicit = level.is_some();
                        selected_effort = level;
                    }
                    DriverCommand::RemoveQueuedPrompt { .. } => {}
                    DriverCommand::Interrupt => {
                        if let (Some(tid), Some(turn_id)) = (&thread_id, &active_turn_id) {
                            let req_id = next_id.fetch_add(1, Ordering::Relaxed);
                            let _ = write_rpc(
                                &mut stdin,
                                &json!({
                                    "jsonrpc": "2.0",
                                    "id": req_id,
                                    "method": "turn/interrupt",
                                    "params": { "threadId": tid, "turnId": turn_id }
                                }),
                            ).await;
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
                    Ok(None) => {
                        if active_turn_id.is_some() {
                            activities
                                .finish(&emitter, "failed", "Codex disconnected")
                                .await;
                        }
                        return Err("Codex app-server disconnected".into());
                    }
                    Err(e) => {
                        if active_turn_id.is_some() {
                            activities
                                .finish(&emitter, "failed", "Codex transport failed")
                                .await;
                        }
                        return Err(format!("Codex stdout read error: {e}"));
                    }
                };
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
                    continue;
                };

                // Response to our requests
                if let Some(id) = val.get("id") {
                    if val.get("method").is_none() {
                        if id.as_u64() == Some(init_id) {
                            if let Some(err) = val.get("error") {
                                return Err(format!("Codex initialize failed: {err}"));
                            }
                            write_rpc(
                                &mut stdin,
                                &json!({ "jsonrpc": "2.0", "method": "initialized", "params": {} }),
                            ).await?;
                            let list_id = next_id.fetch_add(1, Ordering::Relaxed);
                            model_list_req_id = Some(list_id);
                            write_rpc(
                                &mut stdin,
                                &json!({
                                    "jsonrpc": "2.0",
                                    "id": list_id,
                                    "method": "model/list",
                                    "params": { "limit": 50 }
                                }),
                            ).await?;
                            let req_id = next_id.fetch_add(1, Ordering::Relaxed);
                            thread_start_req_id = Some(req_id);
                            write_rpc(
                                &mut stdin,
                                &json!({
                                    "jsonrpc": "2.0",
                                    "id": req_id,
                                    "method": "thread/start",
                                    "params": {
                                        "cwd": cfg.cwd,
                                        "approvalPolicy": "on-request",
                                    }
                                }),
                            ).await?;
                        } else if id.as_u64() == model_list_req_id {
                            if let Some(arr) = val
                                .pointer("/result/data")
                                .or_else(|| val.pointer("/result/models"))
                                .and_then(|v| v.as_array())
                            {
                                let (models, effort_defaults) = parse_codex_models(arr);
                                let default_model = arr
                                    .iter()
                                    .find(|m| m.get("isDefault").and_then(|v| v.as_bool()) == Some(true))
                                    .and_then(|m| m.get("model").or_else(|| m.get("id")).and_then(|v| v.as_str()))
                                    .map(str::to_string)
                                    .or_else(|| models.first().map(|m| m.id.clone()));
                                if selected_model.is_none() {
                                    selected_model = default_model.clone();
                                }
                                if !effort_explicit {
                                    if let Some(def) = selected_model
                                        .as_deref()
                                        .and_then(|id| effort_defaults.get(id))
                                    {
                                        selected_effort = Some(def.clone());
                                    }
                                }
                                emitter.set_models(selected_model.clone(), models).await;
                            }
                        } else if id.as_u64() == thread_start_req_id {
                            if let Some(err) = val.get("error") {
                                return Err(format!("Codex thread/start failed: {err}"));
                            }
                            if selected_model.is_none() {
                                if let Some(m) = val
                                    .pointer("/result/model")
                                    .or_else(|| val.pointer("/result/thread/model"))
                                    .and_then(|v| v.as_str())
                                {
                                    selected_model = Some(m.to_string());
                                    emitter.set_current_model(Some(m.to_string())).await;
                                }
                            }
                            let tid = val
                                .pointer("/result/thread/id")
                                .or_else(|| val.pointer("/result/threadId"))
                                .and_then(|v| v.as_str())
                                .map(str::to_string);
                            thread_id = tid.clone();
                            if let Some(tid_val) = &tid {
                                emitter.set_agent_session_id(tid_val.clone()).await;
                            }
                            if title_start_req_id.is_none()
                                && !title_done
                                && title_seed.is_some()
                            {
                                let req_id = next_id.fetch_add(1, Ordering::Relaxed);
                                title_start_req_id = Some(req_id);
                                write_rpc(
                                    &mut stdin,
                                    &codex_title_thread_start_payload(req_id, &cfg.cwd),
                                )
                                .await?;
                            }
                            if !sent_seed {
                                sent_seed = true;
                                if let (Some(tid_val), Some(seed)) = (tid.as_deref(), &cfg.seed_prompt) {
                                    emitter.push_user_message(ChatMessage {
                                        id: format!("user-seed-{}", chrono::Local::now().timestamp_millis()),
                                        role: "user".to_string(),
                                        blocks: vec![ChatBlock::Text {
                                            text: seed.clone(),
                                            citations: Vec::new(),
                                        }],
                                        created_at: now_timestamp(),
                                    }).await;
                                    let req_id = next_id.fetch_add(1, Ordering::Relaxed);
                                    let mut params = json!({
                                        "threadId": tid_val,
                                        "input": build_codex_input(seed, &[]),
                                    });
                                    if let Some(m) = &selected_model {
                                        params["model"] = json!(m);
                                    }
                                    if let Some(e) = &selected_effort {
                                        params["effort"] = json!(e);
                                    }
                                    write_rpc(
                                        &mut stdin,
                                        &json!({
                                            "jsonrpc": "2.0",
                                            "id": req_id,
                                            "method": "turn/start",
                                            "params": params
                                        }),
                                    ).await?;
                                } else if let (Some(tid_val), false) = (tid.as_deref(), pending_prompts.is_empty()) {
                                    for (queued_text, queued_atts) in pending_prompts.drain(..) {
                                        activities.text.clear();
                                        buffered_thinking.clear();
                                        let req_id = next_id.fetch_add(1, Ordering::Relaxed);
                                        let mut params = json!({
                                            "threadId": tid_val,
                                            "input": build_codex_input(&queued_text, &queued_atts),
                                        });
                                        if let Some(m) = &selected_model {
                                            params["model"] = json!(m);
                                        }
                                        if let Some(e) = &selected_effort {
                                            params["effort"] = json!(e);
                                        }
                                        write_rpc(
                                            &mut stdin,
                                            &json!({
                                                "jsonrpc": "2.0",
                                                "id": req_id,
                                                "method": "turn/start",
                                                "params": params
                                            }),
                                        ).await?;
                                    }
                                } else {
                                    emitter.set_turn_active(false, "idle").await;
                                }
                            } else {
                                emitter.set_turn_active(false, "idle").await;
                            }
                        } else if id.as_u64() == title_start_req_id {
                            if val.get("error").is_some() {
                                title_done = true;
                            } else if let Some(eph_tid) = val
                                .pointer("/result/thread/id")
                                .or_else(|| val.pointer("/result/threadId"))
                                .and_then(|v| v.as_str())
                                .map(str::to_string)
                            {
                                title_thread_id = Some(eph_tid.clone());
                                let seed = title_seed.take().unwrap_or_default();
                                let req_id = next_id.fetch_add(1, Ordering::Relaxed);
                                title_turn_req_id = Some(req_id);
                                write_rpc(
                                    &mut stdin,
                                    &json!({
                                        "jsonrpc": "2.0",
                                        "id": req_id,
                                        "method": "turn/start",
                                        "params": {
                                            "threadId": eph_tid,
                                            "input": build_codex_input(&codex_title_prompt(&seed), &[]),
                                        }
                                    }),
                                ).await?;
                            } else {
                                title_done = true;
                            }
                        } else if id.as_u64() == title_turn_req_id {
                            if val.get("error").is_some() {
                                title_done = true;
                                title_thread_id = None;
                            }
                        } else if id.as_u64() == title_name_req_id {
                            title_name_req_id = None;
                        } else if let Some(error) = val.get("error") {
                            emitter.push_error(format!("Codex request failed: {error}")).await;
                            if active_turn_id.is_none() { emitter.set_turn_active(false, "failed").await; }
                        }
                        continue;
                    }
                }

                // Server-initiated request or notification
                let method = val.get("method").and_then(|v| v.as_str()).unwrap_or("");
                let params = val.get("params").cloned().unwrap_or(Value::Null);
                if let Some(rpc_id) = val.get("id").cloned() {
                    if title_thread_id
                        .as_deref()
                        .is_some_and(|tid| params["threadId"].as_str() == Some(tid))
                    {
                        if let Ok(result) =
                            build_codex_server_response(method, &params, "deny", None)
                        {
                            write_rpc(
                                &mut stdin,
                                &json!({
                                    "jsonrpc": "2.0",
                                    "id": rpc_id,
                                    "result": result,
                                }),
                            )
                            .await?;
                        } else {
                            write_rpc(
                                &mut stdin,
                                &json!({
                                    "jsonrpc": "2.0",
                                    "id": rpc_id,
                                    "error": {
                                        "code": -32601,
                                        "message": format!("Unsupported Codex server request method: {method}")
                                    },
                                }),
                            )
                            .await?;
                        }
                        continue;
                    }
                    let level = emitter.approval_level().await;
                    let info = classify_codex_server_request(method, &params);
                    if can_auto_approve_codex_request(level, &info) {
                        if let Ok(result) = build_codex_server_response(method, &params, "allow_once", None) {
                            write_rpc(
                                &mut stdin,
                                &json!({
                                    "jsonrpc": "2.0",
                                    "id": rpc_id,
                                    "result": result,
                                }),
                            ).await?;
                            continue;
                        }
                    }
                    if matches!(method, "account/chatgptAuthTokens/refresh" | "attestation/generate") {
                        write_rpc(
                            &mut stdin,
                            &json!({
                                "jsonrpc": "2.0",
                                "id": rpc_id,
                                "error": {
                                    "code": -32601,
                                    "message": format!("Unsupported Codex server request method: {method}")
                                },
                            }),
                        ).await?;
                        continue;
                    }
                    let req_key = format!("codex-{rpc_id}");
                    pending_server_reqs.insert(req_key.clone(), (rpc_id, method.to_string(), params.clone()));
                    emitter
                        .push_approval_request(PendingApproval {
                            request_id: req_key,
                            kind: info.kind.to_string(),
                            tool_name: info.tool_name,
                            summary: info.summary,
                            input: params,
                            questions: info.questions,
                        })
                        .await;
                    continue;
                }

                if method == "serverRequest/resolved" {
                    if let Some(id) = params.get("requestId") {
                        let key = format!("codex-{id}");
                        if pending_server_reqs.remove(&key).is_some() {
                            emitter.resolve_approval(&key, "resolved").await;
                        }
                    }
                    continue;
                }
                if let Some(tid) = params["threadId"].as_str() {
                    if Some(tid) == title_thread_id.as_deref() {
                        match method {
                            "item/completed" => {
                                if params["item"]["type"].as_str() == Some("agentMessage") {
                                    if let Some(title) = params["item"]["text"]
                                        .as_str()
                                        .and_then(clean_codex_title)
                                    {
                                        if let Some(real_tid) = thread_id.as_deref() {
                                            let req_id = next_id.fetch_add(1, Ordering::Relaxed);
                                            title_name_req_id = Some(req_id);
                                            let _ = write_rpc(
                                                &mut stdin,
                                                &json!({
                                                    "jsonrpc": "2.0",
                                                    "id": req_id,
                                                    "method": "thread/name/set",
                                                    "params": { "threadId": real_tid, "name": title }
                                                }),
                                            )
                                            .await;
                                        }
                                        emitter.set_agent_title(title).await;
                                        title_done = true;
                                        title_thread_id = None;
                                    }
                                }
                            }
                            "turn/completed" => {
                                title_done = true;
                                title_thread_id = None;
                            }
                            _ => {}
                        }
                        continue;
                    }
                    if Some(tid) != thread_id.as_deref() {
                        continue;
                    }
                }
                let incoming = params["turnId"]
                    .as_str()
                    .or_else(|| params.pointer("/turn/id").and_then(Value::as_str));
                if method == "turn/started" {
                    if active_turn_id.is_some() || incoming.is_none() {
                        continue;
                    }
                    activities.start(
                        thread_id.as_deref().unwrap_or_default(),
                        incoming.unwrap_or_default(),
                    );
                } else if incoming.is_some() && incoming != active_turn_id.as_deref() {
                    continue;
                }
                if active_turn_id.is_some() {
                    if method == "item/completed"
                        && params["item"]["id"]
                            .as_str()
                            .is_some_and(|id| activities.completed.contains(id))
                    {
                        continue;
                    }
                    activities.observe(method, &params);
                } else if matches!(
                    method,
                    "warning" | "configWarning" | "guardianWarning" | "error"
                ) {
                    let detail = params["message"]
                        .as_str()
                        .or(params["summary"].as_str())
                        .or(params["error"]["message"].as_str())
                        .unwrap_or_default();
                    emitter.diagnostic(detail).await;
                }
                match method {
                    "turn/started" => {
                        active_turn_id = params
                            .pointer("/turn/id")
                            .and_then(|v| v.as_str())
                            .map(str::to_string);
                        emitter.set_turn_active(true, "running").await;
                    }
                    "thread/name/updated" => {
                        if let Some(name) = params
                            .get("threadName")
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|name| !name.is_empty())
                        {
                            emitter.set_agent_title(name).await;
                        }
                    }
                    "item/agentMessage/delta" => {
                        if let Some(d) = params.get("delta").and_then(|v| v.as_str()) {
                            let id = params["itemId"].as_str().unwrap_or_default();
                            let delta = activities.text_delta(id, d);
                            emitter.push_delta("text", &delta).await;
                        }
                    }
                    "item/reasoning/summaryTextDelta" => {
                        if let Some(d) = params.get("delta").and_then(|v| v.as_str()) {
                            buffered_thinking.push_str(d);
                            emitter.push_delta("reasoning", d).await;
                        }
                    }
                    "item/started" => {
                        if let Some(item) = params.get("item") {
                            let kind = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
                            if matches!(kind, "commandExecution" | "fileChange" | "mcpToolCall") {
                                let call_id = item.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                                if !activities.completed.contains(&call_id)
                                    && activities.started.insert(call_id.clone())
                                {
                                    let (name, _) = codex_tool_call_details(item, kind);
                                    let input = codex_tool_call_input(item, kind);
                                    emitter
                                        .push_tool_call(activities.call_id(&call_id), name, input)
                                        .await;
                                }
                            }
                        }
                    }
                    "item/completed" => {
                        if let Some(item) = params.get("item") {
                            let kind = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
                            let id = item["id"].as_str().unwrap_or_default();
                            if !id.is_empty() && !activities.completed.insert(id.into()) { continue; }
                            match kind {
                                "agentMessage" => {
                                    let streamed = activities.text.remove(id).unwrap_or_default();
                                    let text = item
                                        .get("text")
                                        .and_then(|v| v.as_str())
                                        .map(str::to_string)
                                        .unwrap_or(streamed);
                                    let thinking = std::mem::take(&mut buffered_thinking);
                                    let mut blocks = Vec::new();
                                    if !thinking.trim().is_empty() {
                                        blocks.push(ChatBlock::Reasoning { text: thinking });
                                    }
                                    if let Some(questions) = activities.questions(item, &text) {
                                        blocks.push(ChatBlock::Questions { text, questions });
                                    } else if !text.trim().is_empty() && !activities.is_question_echo(&text) {
                                        blocks.push(ChatBlock::Text {
                                            text,
                                            citations: Vec::new(),
                                        });
                                    }
                                    if !blocks.is_empty() {
                                        emitter
                                            .push_assistant_message(ChatMessage {
                                                id: item
                                                    .get("id")
                                                    .and_then(|v| v.as_str())
                                                    .map(str::to_string)
                                                    .unwrap_or_else(|| format!("asst-{}", chrono::Local::now().timestamp_millis())),
                                                role: "assistant".to_string(),
                                                blocks,
                                                created_at: now_timestamp(),
                                            })
                                            .await;
                                    }
                                }
                                "commandExecution" | "fileChange" | "mcpToolCall" => {
                                    let call_id = item.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                                    let (name, mut output) = codex_tool_call_details(item, kind);
                                    let progress = activities.take_output(&call_id);
                                    if kind == "fileChange" && output.is_empty() {
                                        output = super::codex_activity::patch(item);
                                    }
                                    if let Some(err) = item["error"]["message"].as_str() {
                                        output = err.into();
                                    }
                                    if output.is_empty() {
                                        output = progress;
                                    }
                                    if let Some(code) = item["exitCode"].as_i64() {
                                        output.push_str(&format!("\nExit code {code}"));
                                    }
                                    if let Some(ms) = item["durationMs"]
                                        .as_i64()
                                        .filter(|_| kind == "commandExecution")
                                    {
                                        output.push_str(&format!(" · {ms} ms"));
                                    }
                                    let is_error = matches!(
                                        item["status"].as_str(),
                                        Some("failed" | "declined" | "interrupted")
                                    ) || item["exitCode"].as_i64().is_some_and(|c| c != 0);
                                    let key = activities.call_id(&call_id);
                                    let has_mcp_args = kind == "mcpToolCall"
                                        && item
                                            .get("arguments")
                                            .or_else(|| item.get("input"))
                                            .is_some_and(|v| !v.is_null());
                                    if !activities.started.contains(&call_id) || has_mcp_args {
                                        let input = codex_tool_call_input(item, kind);
                                        emitter
                                            .push_tool_call(key.clone(), name.clone(), input)
                                            .await;
                                    }
                                    emitter
                                        .push_tool_result(key, name, output, is_error, Vec::new())
                                        .await;
                                }
                                _ => {}
                            }
                        }
                    }
                    "thread/tokenUsage/updated" => {
                        if let Some(last) = params.pointer("/tokenUsage/last") {
                            let input_tokens = last.get("inputTokens").and_then(|v| v.as_u64()).unwrap_or(0);
                            let cache_read_tokens = last.get("cachedInputTokens").and_then(|v| v.as_u64()).unwrap_or(0);
                            let output_tokens = last.get("outputTokens").and_then(|v| v.as_u64()).unwrap_or(0);
                            let reasoning_tokens = last.get("reasoningOutputTokens").and_then(|v| v.as_u64()).unwrap_or(0);
                            if input_tokens + output_tokens + cache_read_tokens + reasoning_tokens > 0 {
                                emitter
                                    .record_usage(crate::usage::StoredSessionUsage {
                                        model: selected_model.clone(),
                                        input_tokens,
                                        output_tokens,
                                        cache_read_tokens,
                                        cache_write_tokens: 0,
                                        reasoning_tokens,
                                        cost_usd: 0.0,
                                    })
                                    .await;
                            }
                        }
                    }
                    "turn/completed" => {
                        if active_turn_id.is_none() { continue; }
                        let mut buffered_text = std::mem::take(&mut activities.text).into_values().collect::<Vec<_>>().join("\n");
                        if activities.is_question_echo(&buffered_text) {
                            buffered_text.clear();
                        }
                        if !buffered_text.trim().is_empty() || !buffered_thinking.trim().is_empty() {
                            let mut blocks = Vec::new();
                            let thinking = std::mem::take(&mut buffered_thinking);
                            let text = std::mem::take(&mut buffered_text);
                            if !thinking.trim().is_empty() {
                                blocks.push(ChatBlock::Reasoning { text: thinking });
                            }
                            if !text.trim().is_empty() {
                                blocks.push(ChatBlock::Text {
                                    text,
                                    citations: Vec::new(),
                                });
                            }
                            emitter
                                .push_assistant_message(ChatMessage {
                                    id: format!("asst-{}", chrono::Local::now().timestamp_millis()),
                                    role: "assistant".to_string(),
                                    blocks,
                                    created_at: now_timestamp(),
                                })
                                .await;
                        }
                        let status = params["turn"]["status"].as_str().unwrap_or("completed");
                        let unresolved: Vec<_> = pending_server_reqs
                            .iter()
                            .filter(|(_, (_, _, request))| {
                                request["turnId"].as_str() == active_turn_id.as_deref()
                            })
                            .map(|(key, _)| key.clone())
                            .collect();
                        for key in unresolved {
                            pending_server_reqs.remove(&key);
                            emitter.resolve_approval(&key, "expired").await;
                        }
                        let error = params["turn"]["error"]["message"]
                            .as_str()
                            .unwrap_or_default();
                        activities.finish(&emitter, status, error).await;
                        active_turn_id = None;
                        emitter
                            .set_turn_active(
                                false,
                                if status == "completed" {
                                    "idle"
                                } else {
                                    status
                                },
                            )
                            .await;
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
    fn codex_title_helpers_clean_and_bound_prompt_seed() {
        assert_eq!(
            clean_codex_title("\"Configure FastAPI Postgres Pooling\""),
            Some("Configure FastAPI Postgres Pooling".to_string())
        );
        assert_eq!(
            clean_codex_title("**Rename and deploy PMB.**\nextra detail"),
            Some("Rename and deploy PMB".to_string())
        );
        assert_eq!(clean_codex_title("   "), None);

        let long = "é".repeat(2100);
        assert_eq!(codex_title_seed(&long).chars().count(), 2000);

        let prompt = codex_title_prompt("which section is for checking api key?");
        assert!(prompt.contains("concise, single-line task title"));
        assert!(prompt.contains("User prompt:\nwhich section is for checking api key?"));

        let payload = codex_title_thread_start_payload(7, std::path::Path::new("/tmp/repo"));
        assert_eq!(payload["method"], "thread/start");
        assert_eq!(payload["params"]["ephemeral"], true);
        assert_eq!(payload["params"]["sandbox"], "read-only");
        assert_eq!(payload["params"]["approvalPolicy"], "never");
    }

    #[test]
    fn mcp_elicitation_mcp_tool_call_serializes_action_field() {
        let params = json!({
            "serverName": "engineer",
            "threadId": "thr_1",
            "turnId": "turn_1",
            "mode": "form",
            "message": "Allow engineer to call list_work_items?",
            "requestedSchema": { "type": "object", "properties": {} },
            "_meta": {
                "codex_approval_kind": "mcp_tool_call",
                "tool_name": "list_work_items"
            }
        });

        let info = classify_codex_server_request("mcpServer/elicitation/request", &params);
        assert_eq!(info.kind, "permission");
        assert_eq!(info.tool_name, "mcp:engineer/list_work_items");
        assert_eq!(info.summary, "Allow engineer to call list_work_items?");
        assert!(can_auto_approve_codex_request(
            ChatApprovalLevel::Auto,
            &info
        ));
        assert!(!can_auto_approve_codex_request(
            ChatApprovalLevel::Ask,
            &info
        ));

        let accept = build_codex_server_response(
            "mcpServer/elicitation/request",
            &params,
            "allow_once",
            None,
        )
        .unwrap();
        assert_eq!(accept, json!({ "action": "accept" }));

        let decline =
            build_codex_server_response("mcpServer/elicitation/request", &params, "deny", None)
                .unwrap();
        assert_eq!(decline, json!({ "action": "decline" }));
    }

    #[test]
    fn mcp_elicitation_form_and_url_modes_handle_questions_and_content() {
        let form_params = json!({
            "serverName": "custom",
            "threadId": "thr_1",
            "mode": "form",
            "message": "Provide connection details",
            "requestedSchema": {
                "type": "object",
                "properties": {
                    "env": {
                        "type": "string",
                        "title": "Environment",
                        "description": "Target environment",
                        "enum": ["staging", "prod"]
                    },
                    "confirm": {
                        "type": "boolean",
                        "description": "Confirm write?"
                    }
                }
            }
        });

        let info = classify_codex_server_request("mcpServer/elicitation/request", &form_params);
        assert_eq!(info.kind, "question");
        assert_eq!(info.questions.len(), 2);
        assert!(!can_auto_approve_codex_request(
            ChatApprovalLevel::Auto,
            &info
        ));

        let answers = json!({
            "Target environment": "staging",
            "Confirm write?": "true"
        });
        let resp = build_codex_server_response(
            "mcpServer/elicitation/request",
            &form_params,
            "allow_once",
            Some(&answers),
        )
        .unwrap();
        assert_eq!(
            resp,
            json!({
                "action": "accept",
                "content": { "env": "staging", "confirm": true }
            })
        );

        let url_params = json!({
            "serverName": "oauth",
            "threadId": "thr_1",
            "mode": "url",
            "elicitationId": "el_1",
            "message": "Sign in to continue",
            "url": "https://example.com/auth"
        });
        let url_info = classify_codex_server_request("mcpServer/elicitation/request", &url_params);
        assert_eq!(url_info.kind, "permission");
        assert!(url_info.summary.contains("https://example.com/auth"));
        assert!(!can_auto_approve_codex_request(
            ChatApprovalLevel::Auto,
            &url_info
        ));
    }

    #[test]
    fn codex_request_user_input_and_permissions_responses_match_protocol() {
        let q_params = json!({
            "questions": [
                {
                    "id": "scope_choice",
                    "header": "Scope",
                    "question": "Which scope should we use?",
                    "multiSelect": false
                }
            ]
        });
        let ui_answers = json!({ "Which scope should we use?": "Workspace" });
        let q_resp = build_codex_server_response(
            "item/tool/requestUserInput",
            &q_params,
            "allow_once",
            Some(&ui_answers),
        )
        .unwrap();
        assert_eq!(
            q_resp,
            json!({
                "answers": {
                    "scope_choice": { "answers": ["Workspace"] }
                }
            })
        );

        let perm_params = json!({
            "reason": "Need write access",
            "permissions": { "fileSystem": { "write": ["/tmp"] } }
        });
        let perm_resp = build_codex_server_response(
            "item/permissions/requestApproval",
            &perm_params,
            "allow_session",
            None,
        )
        .unwrap();
        assert_eq!(
            perm_resp,
            json!({
                "permissions": { "fileSystem": { "write": ["/tmp"] } },
                "scope": "session"
            })
        );
    }

    #[test]
    fn mcp_tool_call_item_preserves_tool_name_and_result_fallback() {
        let hits_payload = json!({
            "workspace": "ws",
            "query": "oauth",
            "hits": [{
                "resource_id": "res-1",
                "display_name": "auth-spec.md",
                "source_kind": "uploaded",
                "target_id": null,
                "path": ".workspace/resources/auth-spec.md",
                "chunk_index": 0,
                "start_line": 10,
                "end_line": 18,
                "content": "All endpoints require Bearer tokens.",
                "score": 0.9
            }]
        });
        let item = json!({
            "type": "mcpToolCall",
            "id": "call-1",
            "server": "engineer",
            "tool": "search_context_resources",
            "result": {
                "content": [{ "type": "text", "text": hits_payload.to_string() }],
                "isError": false
            },
            "status": "completed"
        });

        let (name, output) = codex_tool_call_details(&item, "mcpToolCall");
        assert_eq!(name, "search_context_resources");
        let serialized: Value = serde_json::from_str(&output).unwrap();
        assert_eq!(serialized["content"][0]["type"], "text");
        assert_eq!(serialized["isError"], false);
        let hits = crate::chat::citations::extract_search_hits(&name, &output);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].resource_id, "res-1");

        let named_item = json!({
            "type": "mcpToolCall",
            "id": "call-2",
            "name": "search_context_resources",
            "result": hits_payload,
            "status": "completed"
        });
        let (name, output) = codex_tool_call_details(&named_item, "mcpToolCall");
        assert_eq!(name, "search_context_resources");
        let hits = crate::chat::citations::extract_search_hits(&name, &output);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].resource_id, "res-1");

        let with_output = json!({
            "type": "mcpToolCall",
            "tool": "search_context_resources",
            "output": "plain output",
            "result": { "hits": [] }
        });
        let (_, output) = codex_tool_call_details(&with_output, "mcpToolCall");
        assert_eq!(output, "plain output");

        let fallback_name = json!({
            "type": "mcpToolCall",
            "result": { "hits": [] }
        });
        let (name, _) = codex_tool_call_details(&fallback_name, "mcpToolCall");
        assert_eq!(name, "mcpToolCall");
    }

    #[test]
    fn mcp_tool_call_input_unwraps_arguments_object_and_json_string() {
        let obj_item = json!({
            "type": "mcpToolCall",
            "id": "call-3",
            "server": "engineer",
            "tool": "propose_work_items",
            "arguments": {
                "source_summary": "UI test",
                "items": [{
                    "id": "BUG-002",
                    "kind": "ISSUE",
                    "title": "Dummy work item",
                    "description": "Test description"
                }]
            }
        });
        let input = codex_tool_call_input(&obj_item, "mcpToolCall");
        assert_eq!(input["source_summary"], "UI test");
        assert_eq!(input["items"][0]["id"], "BUG-002");

        let str_item = json!({
            "type": "mcpToolCall",
            "id": "call-4",
            "tool": "propose_work_items",
            "arguments": "{\"items\":[{\"id\":\"FEAT-001\"}]}"
        });
        let parsed = codex_tool_call_input(&str_item, "mcpToolCall");
        assert_eq!(parsed["items"][0]["id"], "FEAT-001");

        let cmd_item = json!({
            "type": "commandExecution",
            "id": "call-5",
            "command": "ls -la"
        });
        assert_eq!(
            codex_tool_call_input(&cmd_item, "commandExecution"),
            cmd_item
        );
    }

    #[test]
    fn parse_codex_models_carries_advertised_efforts_and_default() {
        let arr = json!([
            {
                "model": "gpt-x",
                "displayName": "GPT X",
                "defaultReasoningEffort": "high",
                "supportedReasoningEfforts": [
                    { "reasoningEffort": "max", "description": "Maximum" },
                    { "reasoningEffort": "low", "description": "Fastest" },
                    { "reasoningEffort": "ultra", "description": "Deepest" },
                    { "reasoningEffort": "medium", "description": "Balanced" },
                    { "reasoningEffort": "high", "description": "Thorough" },
                    { "reasoningEffort": "xhigh", "description": "Very thorough" }
                ]
            },
            { "id": "gpt-y", "name": "GPT Y" }
        ]);
        let (models, defaults) = parse_codex_models(arr.as_array().unwrap());
        assert_eq!(models.len(), 2);

        let x = &models[0];
        assert_eq!(x.id, "gpt-x");
        let values: Vec<&str> = x.efforts.iter().map(|e| e.value.as_str()).collect();
        assert_eq!(
            values,
            vec!["low", "medium", "high", "xhigh", "max", "ultra"]
        );
        assert!(x.efforts[0].label.is_empty());
        assert_eq!(x.efforts[0].order, 1);
        assert_eq!(defaults.get("gpt-x").map(String::as_str), Some("high"));

        assert!(models[1].efforts.is_empty());
        assert!(!defaults.contains_key("gpt-y"));
    }
}
