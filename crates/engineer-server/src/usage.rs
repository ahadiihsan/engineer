use std::collections::{BTreeMap, HashMap};
use std::path::Path;

use chrono::{Duration, Local, NaiveDate};
use engineer_core::config::GlobalConfig;
use engineer_core::sessions::{SessionMode, SessionRecord};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::chat::ChatMessage;
use crate::settings::build_agents_dto;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StoredSessionUsage {
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub input_tokens: u64,
    #[serde(default)]
    pub output_tokens: u64,
    #[serde(default)]
    pub cache_read_tokens: u64,
    #[serde(default)]
    pub cache_write_tokens: u64,
    #[serde(default)]
    pub reasoning_tokens: u64,
    #[serde(default)]
    pub cost_usd: f64,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct AiUsageTotalsDto {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    pub reasoning_tokens: u64,
    pub total_tokens: u64,
    pub estimated_cost_usd: f64,
    pub total_sessions: usize,
    pub total_messages: usize,
    pub total_tool_calls: usize,
    pub has_estimated_sessions: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct DailyUsagePointDto {
    pub date: String,
    pub sessions: usize,
    pub tokens: u64,
    pub cost_usd: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct RunnerUsageDto {
    pub runner: String,
    pub sessions: usize,
    pub messages: usize,
    pub tool_calls: usize,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    pub reasoning_tokens: u64,
    pub total_tokens: u64,
    pub cost_usd: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SessionUsageRowDto {
    pub session_id: String,
    pub workspace: String,
    pub work_item_id: String,
    pub work_item_title: String,
    pub runner: String,
    pub mode: SessionMode,
    pub model: Option<String>,
    pub messages: usize,
    pub tool_calls: usize,
    pub total_tokens: u64,
    pub cost_usd: f64,
    pub is_estimated: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AiUsageSummaryDto {
    pub totals: AiUsageTotalsDto,
    pub daily: Vec<DailyUsagePointDto>,
    pub by_runner: Vec<RunnerUsageDto>,
    pub top_sessions: Vec<SessionUsageRowDto>,
}

/// Persists (accumulates) exact token usage and cost for an Engineer session.
pub fn record_session_usage(item_dir: &Path, session_id: &str, delta: StoredSessionUsage) {
    let usage_path = item_dir.join("sessions").join(format!("{session_id}.usage.json"));
    let mut current = std::fs::read_to_string(&usage_path)
        .ok()
        .and_then(|raw| serde_json::from_str::<StoredSessionUsage>(&raw).ok())
        .unwrap_or_default();

    if delta.model.is_some() {
        current.model = delta.model;
    }
    current.input_tokens = current.input_tokens.saturating_add(delta.input_tokens);
    current.output_tokens = current.output_tokens.saturating_add(delta.output_tokens);
    current.cache_read_tokens = current.cache_read_tokens.saturating_add(delta.cache_read_tokens);
    current.cache_write_tokens = current.cache_write_tokens.saturating_add(delta.cache_write_tokens);
    current.reasoning_tokens = current.reasoning_tokens.saturating_add(delta.reasoning_tokens);
    current.cost_usd += delta.cost_usd;

    if let Ok(json) = serde_json::to_string_pretty(&current) {
        let _ = std::fs::write(usage_path, json);
    }
}

fn estimate_cost_usd(
    runner: &str,
    model: Option<&str>,
    input: u64,
    output: u64,
    cache_read: u64,
    cache_write: u64,
    reasoning: u64,
) -> f64 {
    let m = model.unwrap_or("").to_ascii_lowercase();
    // Standard per-million token rates (inspired by ai-usage-analyzer's pricing table)
    let (in_rate, out_rate, cr_rate, cw_rate) = if m.contains("opus") {
        (15.0, 75.0, 1.5, 18.75)
    } else if m.contains("haiku") {
        (0.8, 4.0, 0.08, 1.0)
    } else if runner == "claude" || m.contains("sonnet") || m.contains("claude") {
        (3.0, 15.0, 0.3, 3.75)
    } else if runner == "codex" || m.contains("gpt") || m.contains("codex") || m.contains("o3") || m.contains("o4") {
        (2.0, 8.0, 0.5, 0.0)
    } else if runner == "deepseek" || m.contains("deepseek") {
        (0.27, 1.1, 0.07, 0.0)
    } else {
        (2.5, 10.0, 0.25, 0.0)
    };
    let effective_output = output.saturating_add(reasoning);
    (input as f64 * in_rate
        + effective_output as f64 * out_rate
        + cache_read as f64 * cr_rate
        + cache_write as f64 * cw_rate)
        / 1_000_000.0
}

fn parse_session_date(created_at: &str) -> Option<NaiveDate> {
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(created_at) {
        return Some(dt.with_timezone(&Local).date_naive());
    }
    if created_at.len() >= 10 {
        if let Ok(d) = NaiveDate::parse_from_str(&created_at[..10], "%Y-%m-%d") {
            return Some(d);
        }
    }
    None
}

pub struct SessionUsageInput<'a> {
    pub workspace: &'a str,
    pub work_item_id: &'a str,
    pub work_item_title: &'a str,
    pub item_dir: &'a Path,
    pub record: &'a SessionRecord,
}

pub fn aggregate_engineer_usage(sessions: &[SessionUsageInput<'_>]) -> AiUsageSummaryDto {
    let mut totals = AiUsageTotalsDto::default();
    let mut by_runner: BTreeMap<String, RunnerUsageDto> = BTreeMap::new();
    let mut daily_map: BTreeMap<NaiveDate, (usize, u64, f64)> = BTreeMap::new();
    let mut session_rows: Vec<SessionUsageRowDto> = Vec::new();

    for entry in sessions {
        let s = entry.record;
        let mut msg_count = 0usize;
        let mut tool_calls = 0usize;

        let chat_path = entry.item_dir.join("sessions").join(format!("{}.chat.jsonl", s.id));
        let mut est_input_chars = 0u64;
        let mut est_output_chars = 0u64;
        let mut est_reasoning_chars = 0u64;

        if chat_path.exists() {
            if let Ok(raw) = std::fs::read_to_string(&chat_path) {
                for line in raw.lines() {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    if let Ok(msg) = serde_json::from_str::<ChatMessage>(trimmed) {
                        msg_count += 1;
                        for block in &msg.blocks {
                            match block {
                                crate::chat::ChatBlock::Text { text } => {
                                    if msg.role == "user" {
                                        est_input_chars += text.len() as u64;
                                    } else {
                                        est_output_chars += text.len() as u64;
                                    }
                                }
                                crate::chat::ChatBlock::Reasoning { text } => {
                                    est_reasoning_chars += text.len() as u64;
                                }
                                crate::chat::ChatBlock::ToolCall { input, .. } => {
                                    tool_calls += 1;
                                    est_output_chars += input.to_string().len() as u64;
                                }
                                crate::chat::ChatBlock::ToolResult { output, .. } => {
                                    est_input_chars += output.len() as u64;
                                }
                                crate::chat::ChatBlock::Image { .. } => {}
                            }
                        }
                    }
                }
            }
        } else if s.mode == SessionMode::Terminal {
            let log_path = entry.item_dir.join("sessions").join(&s.log_file);
            if let Ok(meta) = std::fs::metadata(&log_path) {
                // Estimate terminal session tokens conservatively from log byte size
                est_output_chars = meta.len().min(2_000_000);
                if meta.len() > 0 {
                    msg_count = 1;
                }
            }
        }

        let usage_path = entry.item_dir.join("sessions").join(format!("{}.usage.json", s.id));
        let stored = std::fs::read_to_string(&usage_path)
            .ok()
            .and_then(|raw| serde_json::from_str::<StoredSessionUsage>(&raw).ok());

        let (input_tokens, output_tokens, cache_read, cache_write, reasoning_tokens, cost_usd, model, is_estimated) =
            if let Some(u) = stored {
                let total_u = u.input_tokens + u.output_tokens + u.cache_read_tokens + u.cache_write_tokens + u.reasoning_tokens;
                if total_u > 0 {
                    let cost = if u.cost_usd > 0.0 {
                        u.cost_usd
                    } else {
                        estimate_cost_usd(
                            &s.runner,
                            u.model.as_deref(),
                            u.input_tokens,
                            u.output_tokens,
                            u.cache_read_tokens,
                            u.cache_write_tokens,
                            u.reasoning_tokens,
                        )
                    };
                    (
                        u.input_tokens,
                        u.output_tokens,
                        u.cache_read_tokens,
                        u.cache_write_tokens,
                        u.reasoning_tokens,
                        cost,
                        u.model,
                        false,
                    )
                } else {
                    let inp = est_input_chars / 4;
                    let out = est_output_chars / 4;
                    let rsn = est_reasoning_chars / 4;
                    let cost = estimate_cost_usd(&s.runner, None, inp, out, 0, 0, rsn);
                    (inp, out, 0, 0, rsn, cost, None, true)
                }
            } else {
                let inp = est_input_chars / 4;
                let out = est_output_chars / 4;
                let rsn = est_reasoning_chars / 4;
                let cost = estimate_cost_usd(&s.runner, None, inp, out, 0, 0, rsn);
                (inp, out, 0, 0, rsn, cost, None, true)
            };

        let session_total = input_tokens + output_tokens + cache_read + cache_write + reasoning_tokens;

        totals.total_sessions += 1;
        totals.total_messages += msg_count;
        totals.total_tool_calls += tool_calls;
        totals.input_tokens += input_tokens;
        totals.output_tokens += output_tokens;
        totals.cache_read_tokens += cache_read;
        totals.cache_write_tokens += cache_write;
        totals.reasoning_tokens += reasoning_tokens;
        totals.total_tokens += session_total;
        totals.estimated_cost_usd += cost_usd;
        if is_estimated && session_total > 0 {
            totals.has_estimated_sessions = true;
        }

        let r_entry = by_runner.entry(s.runner.clone()).or_insert_with(|| RunnerUsageDto {
            runner: s.runner.clone(),
            sessions: 0,
            messages: 0,
            tool_calls: 0,
            input_tokens: 0,
            output_tokens: 0,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            reasoning_tokens: 0,
            total_tokens: 0,
            cost_usd: 0.0,
        });
        r_entry.sessions += 1;
        r_entry.messages += msg_count;
        r_entry.tool_calls += tool_calls;
        r_entry.input_tokens += input_tokens;
        r_entry.output_tokens += output_tokens;
        r_entry.cache_read_tokens += cache_read;
        r_entry.cache_write_tokens += cache_write;
        r_entry.reasoning_tokens += reasoning_tokens;
        r_entry.total_tokens += session_total;
        r_entry.cost_usd += cost_usd;

        if let Some(date) = parse_session_date(&s.created_at) {
            let d_entry = daily_map.entry(date).or_insert((0, 0, 0.0));
            d_entry.0 += 1;
            d_entry.1 += session_total;
            d_entry.2 += cost_usd;
        }

        session_rows.push(SessionUsageRowDto {
            session_id: s.id.clone(),
            workspace: entry.workspace.to_string(),
            work_item_id: entry.work_item_id.to_string(),
            work_item_title: entry.work_item_title.to_string(),
            runner: s.runner.clone(),
            mode: s.mode,
            model,
            messages: msg_count,
            tool_calls,
            total_tokens: session_total,
            cost_usd,
            is_estimated,
            created_at: s.created_at.clone(),
        });
    }

    let today = Local::now().date_naive();
    let mut daily = Vec::with_capacity(14);
    for offset in (0..14).rev() {
        let date = today - Duration::days(offset);
        let (sessions_cnt, tokens, cost_usd) = daily_map.get(&date).copied().unwrap_or((0, 0, 0.0));
        daily.push(DailyUsagePointDto {
            date: date.format("%Y-%m-%d").to_string(),
            sessions: sessions_cnt,
            tokens,
            cost_usd,
        });
    }

    let mut runner_list: Vec<RunnerUsageDto> = by_runner.into_values().collect();
    runner_list.sort_by(|a, b| b.total_tokens.cmp(&a.total_tokens).then_with(|| b.sessions.cmp(&a.sessions)));

    session_rows.sort_by(|a, b| b.total_tokens.cmp(&a.total_tokens).then_with(|| b.created_at.cmp(&a.created_at)));
    session_rows.truncate(8);

    AiUsageSummaryDto {
        totals,
        daily,
        by_runner: runner_list,
        top_sessions: session_rows,
    }
}

// ---------------------------------------------------------------------------
// Live Agent Remaining Usage Limits (inspired by ai-usage-analyzer's quota.js)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct AgentQuotaWindowDto {
    pub label: String,
    pub used_percent: f64,
    pub remaining_percent: f64,
    pub resets_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentLimitDto {
    pub id: String,
    pub label: String,
    pub available: bool,
    pub enabled: bool,
    pub status: String, // "ok" | "unavailable" | "error" | "unsupported"
    pub plan: Option<String>,
    pub windows: Vec<AgentQuotaWindowDto>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentLimitsResponseDto {
    pub fetched_at: String,
    pub agents: Vec<AgentLimitDto>,
}

async fn read_claude_oauth_token() -> Result<String, String> {
    if let Ok(tok) = std::env::var("TOKCAT_CLAUDE_OAUTH_TOKEN")
        .or_else(|_| std::env::var("CODEXBAR_CLAUDE_OAUTH_TOKEN"))
    {
        if !tok.trim().is_empty() {
            return Ok(tok);
        }
    }

    let mut raw: Option<String> = None;
    if cfg!(target_os = "macos") {
        if let Ok(output) = tokio::process::Command::new("/usr/bin/security")
            .args(["find-generic-password", "-s", "Claude Code-credentials", "-w"])
            .output()
            .await
        {
            if output.status.success() {
                let s = String::from_utf8_lossy(&output.stdout).trim().to_string();
                if !s.is_empty() {
                    raw = Some(s);
                }
            }
        }
    }

    if raw.is_none() {
        let base = std::env::var("CLAUDE_HOME")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|_| {
                std::env::var_os("HOME")
                    .map(std::path::PathBuf::from)
                    .unwrap_or_default()
                    .join(".claude")
            });
        let cred_path = base.join(".credentials.json");
        raw = tokio::fs::read_to_string(&cred_path).await.ok();
    }

    let raw = raw.ok_or_else(|| "Claude OAuth credentials not found".to_string())?;
    let parsed: Value = serde_json::from_str(&raw).map_err(|_| "Invalid Claude credentials JSON".to_string())?;
    let oauth = parsed.get("claudeAiOauth").unwrap_or(&parsed);
    let token = oauth
        .get("accessToken")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Claude OAuth accessToken missing".to_string())?;
    Ok(token.to_string())
}

/// Formats curl header lines for `--config -` on stdin so secrets never appear in process arguments.
fn format_curl_header_config(headers: &[(&str, &str)]) -> Result<String, String> {
    let mut config = String::new();
    for (name, value) in headers {
        if value.chars().any(|c| c == '\r' || c == '\n' || c == '\0') {
            return Err(format!("Invalid control character in {name} header"));
        }
        let escaped = value.replace('\\', "\\\\").replace('"', "\\\"");
        config.push_str(&format!("header = \"{name}: {escaped}\"\n"));
    }
    Ok(config)
}

async fn run_curl_with_headers(url: &str, headers: &[(&str, &str)]) -> Result<(u16, String), String> {
    use std::process::Stdio;
    use tokio::io::AsyncWriteExt;

    let config_body = format_curl_header_config(headers)?;
    let mut child = tokio::process::Command::new("curl")
        .args(["-sS", "-m", "10", "-w", "\n%{http_code}", "--config", "-", url])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("Failed running curl: {e}"))?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(config_body.as_bytes())
            .await
            .map_err(|e| format!("Failed writing curl config: {e}"))?;
    }

    let output = child
        .wait_with_output()
        .await
        .map_err(|e| format!("Failed waiting for curl: {e}"))?;
    if !output.status.success() {
        return Err("Quota request failed".to_string());
    }
    let body = String::from_utf8_lossy(&output.stdout);
    let (json_str, code_str) = body.rsplit_once('\n').unwrap_or((&body, "0"));
    let code: u16 = code_str.trim().parse().unwrap_or(0);
    Ok((code, json_str.to_string()))
}

async fn fetch_claude_limits() -> Result<(Vec<AgentQuotaWindowDto>, Option<String>), String> {
    let token = read_claude_oauth_token().await?;
    let auth_header = format!("Bearer {token}");
    let (code, json_str) = run_curl_with_headers(
        "https://api.anthropic.com/api/oauth/usage",
        &[
            ("Authorization", &auth_header),
            ("Accept", "application/json"),
            ("anthropic-beta", "oauth-2025-04-20"),
            ("User-Agent", "claude-code/2.1.0"),
        ],
    )
    .await
    .map_err(|_| "Claude quota request failed".to_string())?;

    if code == 401 || code == 403 {
        return Err("Claude login expired; run `claude` to re-authenticate".to_string());
    }
    if !(200..300).contains(&code) {
        return Err(format!("Claude quota HTTP {code}"));
    }
    let data: Value = serde_json::from_str(&json_str).map_err(|_| "Invalid Claude quota JSON".to_string())?;
    let mut windows = Vec::new();
    for (field, label) in [
        ("five_hour", "Session (5h)"),
        ("seven_day", "Weekly (7d)"),
        ("seven_day_sonnet", "Sonnet (7d)"),
        ("seven_day_opus", "Opus (7d)"),
    ] {
        if let Some(w) = data.get(field) {
            if let Some(util) = w.get("utilization").and_then(|v| v.as_f64()) {
                let used = util.clamp(0.0, 100.0);
                windows.push(AgentQuotaWindowDto {
                    label: label.to_string(),
                    used_percent: used,
                    remaining_percent: (100.0 - used).clamp(0.0, 100.0),
                    resets_at: w.get("resets_at").and_then(|v| v.as_str()).map(str::to_string),
                });
            }
        }
    }
    Ok((windows, None))
}

async fn fetch_codex_limits() -> Result<(Vec<AgentQuotaWindowDto>, Option<String>), String> {
    let base = std::env::var("CODEX_HOME")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| {
            std::env::var_os("HOME")
                .map(std::path::PathBuf::from)
                .unwrap_or_default()
                .join(".codex")
        });
    let auth_path = base.join("auth.json");
    let raw = tokio::fs::read_to_string(&auth_path)
        .await
        .map_err(|_| "Codex auth.json not found".to_string())?;
    let auth: Value = serde_json::from_str(&raw).map_err(|_| "Invalid Codex auth.json".to_string())?;
    if auth.get("OPENAI_API_KEY").and_then(|v| v.as_str()).is_some() {
        return Err("Using API key (usage limits require `codex login`)".to_string());
    }
    let token = auth
        .pointer("/tokens/access_token")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Codex OAuth token missing".to_string())?;
    let account_id = auth.pointer("/tokens/account_id").and_then(|v| v.as_str());

    let auth_header = format!("Bearer {token}");
    let mut headers = vec![
        ("Authorization", auth_header.as_str()),
        ("Accept", "application/json"),
    ];
    if let Some(acc) = account_id {
        headers.push(("ChatGPT-Account-Id", acc));
    }

    let (code, json_str) = run_curl_with_headers(
        "https://chatgpt.com/backend-api/wham/usage",
        &headers,
    )
    .await
    .map_err(|_| "Codex quota request failed".to_string())?;

    if code == 401 || code == 403 {
        return Err("Codex login expired; run `codex login`".to_string());
    }
    if !(200..300).contains(&code) {
        return Err(format!("Codex quota HTTP {code}"));
    }
    let data: Value = serde_json::from_str(&json_str).map_err(|_| "Invalid Codex quota JSON".to_string())?;
    let mut windows = Vec::new();

    let push_rate = |rate: &Value, prefix: &str, out: &mut Vec<AgentQuotaWindowDto>| {
        for w in [rate.get("primary_window"), rate.get("secondary_window")].into_iter().flatten() {
            if let Some(used_raw) = w.get("used_percent").and_then(|v| v.as_f64()) {
                let dur = w.get("limit_window_seconds").and_then(|v| v.as_i64()).unwrap_or(0);
                let name = match dur {
                    18000 => "Session (5h)",
                    604800 => "Weekly (7d)",
                    _ => "Limit",
                };
                let label = if prefix.is_empty() {
                    name.to_string()
                } else {
                    format!("{prefix} {name}")
                };
                let used = used_raw.clamp(0.0, 100.0);
                let resets_at = w
                    .get("reset_at")
                    .and_then(|v| v.as_i64())
                    .and_then(|secs| chrono::DateTime::from_timestamp(secs, 0))
                    .map(|dt| dt.to_rfc3339());
                out.push(AgentQuotaWindowDto {
                    label,
                    used_percent: used,
                    remaining_percent: (100.0 - used).clamp(0.0, 100.0),
                    resets_at,
                });
            }
        }
    };

    if let Some(rate) = data.get("rate_limit") {
        push_rate(rate, "", &mut windows);
    }
    if let Some(extras) = data.get("additional_rate_limits").and_then(|v| v.as_array()) {
        for extra in extras {
            let name = extra
                .get("limit_name")
                .or_else(|| extra.get("metered_feature"))
                .and_then(|v| v.as_str())
                .unwrap_or("Additional");
            let prefix = if name.to_ascii_lowercase().contains("spark") {
                "Spark"
            } else {
                name
            };
            if let Some(rate) = extra.get("rate_limit") {
                push_rate(rate, prefix, &mut windows);
            }
        }
    }

    let plan = data.get("plan_type").and_then(|v| v.as_str()).map(str::to_string);
    Ok((windows, plan))
}

async fn fetch_agy_limits(binary: &str) -> Result<(Vec<AgentQuotaWindowDto>, Option<String>), String> {
    let bin = if binary.is_empty() { "agy" } else { binary };
    let fut = tokio::process::Command::new(bin)
        .args(["usage", "--json"])
        .output();
    let output = tokio::time::timeout(std::time::Duration::from_secs(10), fut)
        .await
        .map_err(|_| "agy usage timed out".to_string())?
        .map_err(|e| format!("Failed running {bin} usage: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "agy usage failed".to_string()
        } else {
            stderr
        });
    }

    let raw = String::from_utf8_lossy(&output.stdout);
    let data: Value = serde_json::from_str(&raw).map_err(|_| "Invalid agy usage JSON".to_string())?;
    if data.get("status").and_then(|v| v.as_str()) != Some("SUCCESS") {
        return Err("agy usage did not succeed".to_string());
    }

    let groups = data
        .pointer("/command/data/groups")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "Missing groups in agy usage output".to_string())?;

    let mut windows = Vec::new();
    for group in groups {
        let group_name = group.get("name").and_then(|v| v.as_str()).unwrap_or("Models");
        let short_group = if group_name.to_ascii_lowercase().contains("gemini") {
            "Gemini"
        } else if group_name.to_ascii_lowercase().contains("claude") {
            "3P"
        } else {
            group_name
        };

        let Some(buckets) = group.get("buckets").and_then(|v| v.as_array()) else {
            continue;
        };
        // Put 5h window before weekly within each group for quick scanning
        let mut ordered: Vec<&Value> = buckets.iter().collect();
        ordered.sort_by_key(|b| match b.get("window").and_then(|v| v.as_str()) {
            Some("5h") => 0,
            Some("weekly") => 1,
            _ => 2,
        });

        for bucket in ordered {
            let Some(rem_frac) = bucket.get("remaining_fraction").and_then(|v| v.as_f64()) else {
                continue;
            };
            let win_label = match bucket.get("window").and_then(|v| v.as_str()) {
                Some("5h") => "5h",
                Some("weekly") => "7d",
                Some(other) => other,
                None => "limit",
            };
            let remaining_percent = (rem_frac * 100.0).clamp(0.0, 100.0);
            let used_percent = (100.0 - remaining_percent).clamp(0.0, 100.0);
            let resets_at = bucket
                .get("reset_time")
                .and_then(|v| v.as_str())
                .map(str::to_string);

            windows.push(AgentQuotaWindowDto {
                label: format!("{short_group} ({win_label})"),
                used_percent,
                remaining_percent,
                resets_at,
            });
        }
    }

    Ok((windows, None))
}

pub async fn collect_all_agent_limits(global: &GlobalConfig) -> AgentLimitsResponseDto {
    let agents_cfg = build_agents_dto(global);
    let mut results = Vec::with_capacity(agents_cfg.len());

    // Fetch Claude, Codex, and Antigravity quotas concurrently
    let has_claude = agents_cfg.iter().any(|a| a.id == "claude" && a.available);
    let has_codex = agents_cfg.iter().any(|a| a.id == "codex" && a.available);
    let agy_cfg = agents_cfg.iter().find(|a| a.id == "agy" && a.available);
    let agy_bin = agy_cfg.map(|a| a.binary.clone());

    let (claude_res, codex_res, agy_res) = tokio::join!(
        async {
            if has_claude {
                Some(fetch_claude_limits().await)
            } else {
                None
            }
        },
        async {
            if has_codex {
                Some(fetch_codex_limits().await)
            } else {
                None
            }
        },
        async {
            if let Some(bin) = agy_bin {
                Some(fetch_agy_limits(&bin).await)
            } else {
                None
            }
        }
    );

    let mut quota_map: HashMap<&str, Result<(Vec<AgentQuotaWindowDto>, Option<String>), String>> =
        HashMap::new();
    if let Some(res) = claude_res {
        quota_map.insert("claude", res);
    }
    if let Some(res) = codex_res {
        quota_map.insert("codex", res);
    }
    if let Some(res) = agy_res {
        quota_map.insert("agy", res);
    }

    for agent in agents_cfg {
        if !agent.available {
            results.push(AgentLimitDto {
                id: agent.id,
                label: agent.label,
                available: false,
                enabled: agent.enabled,
                status: "unavailable".to_string(),
                plan: None,
                windows: Vec::new(),
                note: Some("CLI not installed".to_string()),
            });
            continue;
        }
        if !agent.enabled {
            results.push(AgentLimitDto {
                id: agent.id,
                label: agent.label,
                available: true,
                enabled: false,
                status: "unavailable".to_string(),
                plan: None,
                windows: Vec::new(),
                note: Some("Disabled in settings".to_string()),
            });
            continue;
        }

        if let Some(res) = quota_map.remove(agent.id.as_str()) {
            match res {
                Ok((windows, plan)) => {
                    results.push(AgentLimitDto {
                        id: agent.id,
                        label: agent.label,
                        available: true,
                        enabled: true,
                        status: "ok".to_string(),
                        plan,
                        windows,
                        note: None,
                    });
                }
                Err(err) => {
                    results.push(AgentLimitDto {
                        id: agent.id,
                        label: agent.label,
                        available: true,
                        enabled: true,
                        status: "error".to_string(),
                        plan: None,
                        windows: Vec::new(),
                        note: Some(err),
                    });
                }
            }
        } else {
            results.push(AgentLimitDto {
                id: agent.id,
                label: agent.label,
                available: true,
                enabled: true,
                status: "unsupported".to_string(),
                plan: None,
                windows: Vec::new(),
                note: Some("No live quota API".to_string()),
            });
        }
    }

    AgentLimitsResponseDto {
        fetched_at: Local::now().to_rfc3339(),
        agents: results,
    }
}

#[cfg(test)]
mod tests {
    use super::format_curl_header_config;

    #[test]
    fn curl_header_config_escapes_quotes_and_rejects_newlines() {
        let cfg = format_curl_header_config(&[
            ("Authorization", "Bearer tok\"with\\chars"),
            ("Accept", "application/json"),
        ])
        .unwrap();
        assert_eq!(
            cfg,
            "header = \"Authorization: Bearer tok\\\"with\\\\chars\"\nheader = \"Accept: application/json\"\n"
        );

        assert!(format_curl_header_config(&[("Authorization", "Bearer bad\nheader")]).is_err());
        assert!(format_curl_header_config(&[("Authorization", "Bearer bad\r")]).is_err());
        assert!(format_curl_header_config(&[("Authorization", "Bearer bad\0")]).is_err());
    }
}
