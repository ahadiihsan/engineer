use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

use chrono::{Duration, Local, NaiveDate};
use engineer_core::config::GlobalConfig;
use engineer_core::sessions::{SessionMode, SessionRecord};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::chat::{ChatMessage, ChatRole};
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
    let usage_path = item_dir
        .join("sessions")
        .join(format!("{session_id}.usage.json"));
    let saved = match std::fs::read_to_string(&usage_path) {
        Ok(raw) if raw.trim().is_empty() => Ok(StoredSessionUsage::default()),
        Ok(raw) => serde_json::from_str::<StoredSessionUsage>(&raw).map_err(|err| err.to_string()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(StoredSessionUsage::default()),
        Err(err) => Err(err.to_string()),
    };
    let mut current = match saved {
        Ok(current) => current,
        // Saving now would replace the total with this turn alone.
        Err(err) => {
            eprintln!(
                "Usage not recorded, cannot read {}: {err}",
                usage_path.display()
            );
            return;
        }
    };

    if delta.model.is_some() {
        current.model = delta.model;
    }
    current.input_tokens = current.input_tokens.saturating_add(delta.input_tokens);
    current.output_tokens = current.output_tokens.saturating_add(delta.output_tokens);
    current.cache_read_tokens = current
        .cache_read_tokens
        .saturating_add(delta.cache_read_tokens);
    current.cache_write_tokens = current
        .cache_write_tokens
        .saturating_add(delta.cache_write_tokens);
    current.reasoning_tokens = current
        .reasoning_tokens
        .saturating_add(delta.reasoning_tokens);
    current.cost_usd += delta.cost_usd;

    let written = serde_json::to_string_pretty(&current)
        .map_err(|err| err.to_string())
        .and_then(|json| {
            engineer_core::config::write_document(&usage_path, json.as_bytes())
                .map_err(|err| err.to_string())
        });
    if let Err(err) = written {
        eprintln!("Usage not recorded in {}: {err}", usage_path.display());
    }
}

fn collect_commandcode_models(value: &Value, models: &mut HashMap<String, Value>) {
    let Some(data) = value.pointer("/body/data").and_then(Value::as_array) else {
        return;
    };
    for model in data {
        let Some(id) = model.get("id").and_then(Value::as_str) else {
            continue;
        };
        let Some(pricing) = model.get("pricing") else {
            continue;
        };
        models.insert(id.to_ascii_lowercase(), pricing.clone());
        if let Some(aliases) = model.get("aliases").and_then(Value::as_array) {
            for alias in aliases.iter().filter_map(Value::as_str) {
                models
                    .entry(alias.to_ascii_lowercase())
                    .or_insert_with(|| pricing.clone());
            }
        }
    }
}

fn collect_commandcode_catalog_dir(dir: &Path, models: &mut HashMap<String, Value>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_commandcode_catalog_dir(&path, models);
        } else if path.extension().and_then(|ext| ext.to_str()) == Some("json") {
            if let Ok(raw) = std::fs::read_to_string(&path) {
                if let Ok(value) = serde_json::from_str::<Value>(&raw) {
                    collect_commandcode_models(&value, models);
                }
            }
        }
    }
}

fn load_commandcode_pricing() -> HashMap<String, Value> {
    let mut models = HashMap::new();
    if let Some(home) = std::env::var_os("HOME") {
        let dir = PathBuf::from(home)
            .join(".commandcode")
            .join("cache")
            .join("model-catalog");
        collect_commandcode_catalog_dir(&dir, &mut models);
    }
    models
}

fn commandcode_rates(
    catalog: &HashMap<String, Value>,
    model: &str,
    context_tokens: u64,
) -> Option<(f64, f64, f64, f64)> {
    let pricing = catalog.get(&model.to_ascii_lowercase())?;
    let tier = pricing
        .get("contextTiers")
        .and_then(Value::as_array)
        .and_then(|tiers| {
            tiers.iter().find(|tier| {
                tier.get("maxContext")
                    .and_then(Value::as_u64)
                    .is_none_or(|max| context_tokens <= max)
            })
        });
    let rate = |key: &str| -> Option<f64> {
        tier.and_then(|t| t.get("rates"))
            .and_then(|rates| rates.get(key))
            .or_else(|| pricing.get(key))
            .and_then(Value::as_f64)
    };
    let input = rate("inputCost")?;
    let output = rate("outputCost")?;
    let cache_read = rate("cacheReadCost").unwrap_or(0.0);
    let cache_write = rate("cacheWriteCost")
        .or_else(|| rate("cacheWrite1hCost"))
        .unwrap_or(0.0);
    Some((input, output, cache_read, cache_write))
}

#[derive(Clone, Copy)]
struct UsageCounts {
    input: u64,
    output: u64,
    cache_read: u64,
    cache_write: u64,
    reasoning: u64,
}

fn estimate_cost_usd(
    runner: &str,
    model: Option<&str>,
    counts: UsageCounts,
    commandcode_pricing: &HashMap<String, Value>,
) -> f64 {
    let m = model.unwrap_or("").to_ascii_lowercase();
    let effective_output = counts.output.saturating_add(counts.reasoning);
    if runner == "commandcode" {
        if let Some(model) = model {
            let context_tokens = counts
                .input
                .saturating_add(counts.cache_read)
                .saturating_add(counts.cache_write);
            if let Some((in_rate, out_rate, cr_rate, cw_rate)) =
                commandcode_rates(commandcode_pricing, model, context_tokens)
            {
                return (counts.input as f64 * in_rate
                    + effective_output as f64 * out_rate
                    + counts.cache_read as f64 * cr_rate
                    + counts.cache_write as f64 * cw_rate)
                    / 1_000_000.0;
            }
        }
    }
    // Standard per-million token rates (inspired by ai-usage-analyzer's pricing table)
    let (in_rate, out_rate, cr_rate, cw_rate) = if m.contains("opus") {
        (15.0, 75.0, 1.5, 18.75)
    } else if m.contains("haiku") {
        (0.8, 4.0, 0.08, 1.0)
    } else if runner == "claude" || m.contains("sonnet") || m.contains("claude") {
        (3.0, 15.0, 0.3, 3.75)
    } else if runner == "codex"
        || m.contains("gpt")
        || m.contains("codex")
        || m.contains("o3")
        || m.contains("o4")
    {
        (2.0, 8.0, 0.5, 0.0)
    } else if runner == "deepseek" || m.contains("deepseek") {
        (0.27, 1.1, 0.07, 0.0)
    } else {
        (2.5, 10.0, 0.25, 0.0)
    };
    (counts.input as f64 * in_rate
        + effective_output as f64 * out_rate
        + counts.cache_read as f64 * cr_rate
        + counts.cache_write as f64 * cw_rate)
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

#[derive(Serialize)]
pub struct SessionUsageDto {
    #[serde(flatten)]
    usage: StoredSessionUsage,
    total_tokens: u64,
    is_estimated: bool,
    tokens_are_estimated: bool,
    messages: usize,
    tool_calls: usize,
}

pub fn session_usage(item_dir: &Path, s: &SessionRecord) -> SessionUsageDto {
    let commandcode_pricing = if s.runner == "commandcode" {
        load_commandcode_pricing()
    } else {
        HashMap::new()
    };
    session_usage_with_pricing(item_dir, s, &commandcode_pricing)
}

fn session_usage_with_pricing(
    item_dir: &Path,
    s: &SessionRecord,
    commandcode_pricing: &HashMap<String, Value>,
) -> SessionUsageDto {
    let mut msg_count = 0usize;
    let mut tool_calls = 0usize;

    let chat_path = item_dir
        .join("sessions")
        .join(format!("{}.chat.jsonl", s.id));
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
                            crate::chat::ChatBlock::Text { text, .. }
                            | crate::chat::ChatBlock::Questions { text, .. } => {
                                if msg.role == ChatRole::User {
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
                            crate::chat::ChatBlock::Image { .. }
                            | crate::chat::ChatBlock::Activity { .. }
                            | crate::chat::ChatBlock::PromptDelivery { .. }
                            | crate::chat::ChatBlock::FileChanges { .. } => {}
                        }
                    }
                }
            }
        }
    } else if s.mode == SessionMode::Terminal {
        let log_path = item_dir.join("sessions").join(&s.log_file);
        if let Ok(meta) = std::fs::metadata(&log_path) {
            // Estimate terminal session tokens conservatively from log byte size
            est_output_chars = meta.len().min(2_000_000);
            if meta.len() > 0 {
                msg_count = 1;
            }
        }
    }

    let usage_path = item_dir
        .join("sessions")
        .join(format!("{}.usage.json", s.id));
    let stored = std::fs::read_to_string(&usage_path)
        .ok()
        .and_then(|raw| serde_json::from_str::<StoredSessionUsage>(&raw).ok());
    let has_recorded_tokens = stored.as_ref().is_some_and(|u| {
        u.input_tokens > 0
            || u.output_tokens > 0
            || u.cache_read_tokens > 0
            || u.cache_write_tokens > 0
            || u.reasoning_tokens > 0
    });
    let mut usage = stored.unwrap_or_default();
    if usage.model.is_none() {
        usage.model = s.model.clone();
    }
    if !has_recorded_tokens {
        usage.input_tokens = est_input_chars / 4;
        usage.output_tokens = est_output_chars / 4;
        usage.reasoning_tokens = est_reasoning_chars / 4;
    } else if s.runner == "codex" {
        // Codex reports cached input and reasoning output as subsets.
        usage.input_tokens = usage
            .input_tokens
            .saturating_sub(usage.cache_read_tokens)
            .saturating_sub(usage.cache_write_tokens);
        usage.output_tokens = usage.output_tokens.saturating_sub(usage.reasoning_tokens);
    }

    let total_tokens = usage.input_tokens
        + usage.output_tokens
        + usage.cache_read_tokens
        + usage.cache_write_tokens
        + usage.reasoning_tokens;
    let is_estimated = usage.cost_usd <= 0.0 && total_tokens > 0;
    if is_estimated {
        usage.cost_usd = estimate_cost_usd(
            &s.runner,
            usage.model.as_deref(),
            UsageCounts {
                input: usage.input_tokens,
                output: usage.output_tokens,
                cache_read: usage.cache_read_tokens,
                cache_write: usage.cache_write_tokens,
                reasoning: usage.reasoning_tokens,
            },
            commandcode_pricing,
        );
    }
    SessionUsageDto {
        usage,
        total_tokens,
        is_estimated,
        tokens_are_estimated: !has_recorded_tokens && total_tokens > 0,
        messages: msg_count,
        tool_calls,
    }
}

pub fn aggregate_engineer_usage(sessions: &[SessionUsageInput<'_>]) -> AiUsageSummaryDto {
    let commandcode_pricing = if sessions
        .iter()
        .any(|entry| entry.record.runner == "commandcode")
    {
        load_commandcode_pricing()
    } else {
        HashMap::new()
    };
    aggregate_engineer_usage_with_pricing(sessions, &commandcode_pricing)
}

fn aggregate_engineer_usage_with_pricing(
    sessions: &[SessionUsageInput<'_>],
    commandcode_pricing: &HashMap<String, Value>,
) -> AiUsageSummaryDto {
    let mut totals = AiUsageTotalsDto::default();
    let mut by_runner: BTreeMap<String, RunnerUsageDto> = BTreeMap::new();
    let mut daily_map: BTreeMap<NaiveDate, (usize, u64, f64)> = BTreeMap::new();
    let mut session_rows: Vec<SessionUsageRowDto> = Vec::new();

    for entry in sessions {
        let s = entry.record;
        let SessionUsageDto {
            usage:
                StoredSessionUsage {
                    input_tokens,
                    output_tokens,
                    cache_read_tokens: cache_read,
                    cache_write_tokens: cache_write,
                    reasoning_tokens,
                    cost_usd,
                    model,
                },
            total_tokens: session_total,
            is_estimated,
            messages: msg_count,
            tool_calls,
            ..
        } = session_usage_with_pricing(entry.item_dir, s, commandcode_pricing);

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

        let r_entry = by_runner
            .entry(s.runner.clone())
            .or_insert_with(|| RunnerUsageDto {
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
    runner_list.sort_by(|a, b| {
        b.total_tokens
            .cmp(&a.total_tokens)
            .then_with(|| b.sessions.cmp(&a.sessions))
    });

    session_rows.sort_by(|a, b| {
        b.total_tokens
            .cmp(&a.total_tokens)
            .then_with(|| b.created_at.cmp(&a.created_at))
    });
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
            .args([
                "find-generic-password",
                "-s",
                "Claude Code-credentials",
                "-w",
            ])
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
    let parsed: Value =
        serde_json::from_str(&raw).map_err(|_| "Invalid Claude credentials JSON".to_string())?;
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

async fn run_curl_with_headers(
    url: &str,
    headers: &[(&str, &str)],
) -> Result<(u16, String), String> {
    use std::process::Stdio;
    use tokio::io::AsyncWriteExt;

    let config_body = format_curl_header_config(headers)?;
    let mut child = tokio::process::Command::new("curl")
        .args([
            "-sS",
            "-m",
            "10",
            "-w",
            "\n%{http_code}",
            "--config",
            "-",
            url,
        ])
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
    let data: Value =
        serde_json::from_str(&json_str).map_err(|_| "Invalid Claude quota JSON".to_string())?;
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
                    resets_at: w
                        .get("resets_at")
                        .and_then(|v| v.as_str())
                        .map(str::to_string),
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
    let auth: Value =
        serde_json::from_str(&raw).map_err(|_| "Invalid Codex auth.json".to_string())?;
    if auth
        .get("OPENAI_API_KEY")
        .and_then(|v| v.as_str())
        .is_some()
    {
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

    let (code, json_str) =
        run_curl_with_headers("https://chatgpt.com/backend-api/wham/usage", &headers)
            .await
            .map_err(|_| "Codex quota request failed".to_string())?;

    if code == 401 || code == 403 {
        return Err("Codex login expired; run `codex login`".to_string());
    }
    if !(200..300).contains(&code) {
        return Err(format!("Codex quota HTTP {code}"));
    }
    let data: Value =
        serde_json::from_str(&json_str).map_err(|_| "Invalid Codex quota JSON".to_string())?;
    let mut windows = Vec::new();

    let push_rate = |rate: &Value, prefix: &str, out: &mut Vec<AgentQuotaWindowDto>| {
        for w in [rate.get("primary_window"), rate.get("secondary_window")]
            .into_iter()
            .flatten()
        {
            if let Some(used_raw) = w.get("used_percent").and_then(|v| v.as_f64()) {
                let dur = w
                    .get("limit_window_seconds")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0);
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
    if let Some(extras) = data
        .get("additional_rate_limits")
        .and_then(|v| v.as_array())
    {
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

    let plan = data
        .get("plan_type")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    Ok((windows, plan))
}

const COMMANDCODE_API: &str = "https://api.commandcode.ai";

/// Command Code plans: id prefix, display name, monthly credits (USD). Longest prefix first,
/// so `individual-pro-v1` wins over `individual-pro`.
const COMMANDCODE_PLANS: &[(&str, &str, f64)] = &[
    ("individual-provider", "Provider", 15.0),
    ("individual-pro-v1", "Pro", 80.0),
    ("individual-goat", "GOAT", 70.0),
    ("individual-ultra", "Ultra", 300.0),
    ("individual-go-v1", "Go", 10.0),
    ("individual-max", "Max", 150.0),
    ("individual-pro", "Pro", 30.0),
    ("individual-go", "Go", 10.0),
    ("teams-pro", "Teams Pro", 40.0),
];

fn commandcode_plan(plan_id: &str) -> Option<(&'static str, f64)> {
    let norm = plan_id.to_ascii_lowercase().replace('_', "-");
    COMMANDCODE_PLANS
        .iter()
        .find(|(prefix, _, _)| norm.starts_with(prefix))
        .map(|(_, name, monthly)| (*name, *monthly))
}

fn commandcode_plan_label(plan_id: &str) -> String {
    commandcode_plan(plan_id).map_or_else(|| plan_id.to_string(), |(name, _)| name.to_string())
}

/// Monthly credit pool for an active subscription. The credits API reports only what remains,
/// so the pool is the plan's monthly allowance (or the remainder if that is somehow larger).
fn commandcode_monthly_window(
    credits: &Value,
    subscription: &Value,
) -> Option<AgentQuotaWindowDto> {
    let sub = subscription.get("data")?;
    if sub.get("status").and_then(|v| v.as_str()) != Some("active") {
        return None;
    }
    let (_, allowance) = commandcode_plan(sub.get("planId").and_then(|v| v.as_str())?)?;
    let remaining = credits
        .pointer("/credits/monthlyCredits")
        .and_then(|v| v.as_f64())?
        .max(0.0);
    let total = allowance.max(remaining);
    let used_percent = ((total - remaining) / total * 100.0).clamp(0.0, 100.0);
    Some(AgentQuotaWindowDto {
        label: "Monthly".to_string(),
        used_percent,
        remaining_percent: 100.0 - used_percent,
        resets_at: sub
            .get("currentPeriodEnd")
            .and_then(|v| v.as_str())
            .map(str::to_string),
    })
}

/// Maps the `windowLimits` of `/v1/billing/credits` (5-hour and weekly spend caps) to quota windows.
fn commandcode_quota_windows(credits: &Value) -> Vec<AgentQuotaWindowDto> {
    let mut windows = Vec::new();
    for (field, label) in [("fiveHour", "Session (5h)"), ("weekly", "Weekly (7d)")] {
        let Some(w) = credits.pointer(&format!("/windowLimits/{field}")) else {
            continue;
        };
        let (Some(used), Some(cap)) = (
            w.get("used").and_then(|v| v.as_f64()),
            w.get("cap").and_then(|v| v.as_f64()),
        ) else {
            continue;
        };
        if cap <= 0.0 {
            continue;
        }
        let used_percent = (used / cap * 100.0).clamp(0.0, 100.0);
        windows.push(AgentQuotaWindowDto {
            label: label.to_string(),
            used_percent,
            remaining_percent: 100.0 - used_percent,
            resets_at: w
                .get("resetAt")
                .and_then(|v| v.as_i64())
                .and_then(chrono::DateTime::from_timestamp_millis)
                .map(|dt| dt.to_rfc3339()),
        });
    }
    windows
}

async fn commandcode_get(path: &str, api_key: &str) -> Result<Value, String> {
    let auth_header = format!("Bearer {api_key}");
    let (code, body) = run_curl_with_headers(
        &format!("{COMMANDCODE_API}{path}"),
        &[
            ("Authorization", &auth_header),
            ("Accept", "application/json"),
        ],
    )
    .await
    .map_err(|_| "Command Code quota request failed".to_string())?;
    if code == 401 || code == 403 {
        return Err("Command Code login expired; run `command-code login`".to_string());
    }
    if !(200..300).contains(&code) {
        return Err(format!("Command Code quota HTTP {code}"));
    }
    serde_json::from_str(&body).map_err(|_| "Invalid Command Code quota JSON".to_string())
}

async fn fetch_commandcode_limits() -> Result<(Vec<AgentQuotaWindowDto>, Option<String>), String> {
    let auth_path = std::env::var_os("HOME")
        .map(std::path::PathBuf::from)
        .unwrap_or_default()
        .join(".commandcode")
        .join("auth.json");
    let raw = tokio::fs::read_to_string(&auth_path)
        .await
        .map_err(|_| "Command Code auth.json not found; run `command-code login`".to_string())?;
    let auth: Value =
        serde_json::from_str(&raw).map_err(|_| "Invalid Command Code auth.json".to_string())?;
    let api_key = auth
        .get("apiKey")
        .and_then(|v| v.as_str())
        .filter(|k| !k.is_empty())
        .ok_or_else(|| "Command Code API key missing; run `command-code login`".to_string())?;

    // Team accounts scope billing by org id; personal accounts have none.
    let whoami = commandcode_get("/v1/whoami?limits=1", api_key).await?;
    let query = whoami
        .pointer("/org/id")
        .and_then(|v| v.as_str())
        .filter(|id| {
            !id.is_empty()
                && id
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        })
        .map(|id| format!("?orgId={id}"))
        .unwrap_or_default();

    let credits_path = format!("/v1/billing/credits{query}");
    let subscription_path = format!("/v1/billing/subscriptions{query}");
    let (credits, subscription) = tokio::join!(
        commandcode_get(&credits_path, api_key),
        commandcode_get(&subscription_path, api_key),
    );
    let credits = credits?;
    let subscription = subscription.ok();
    let mut windows = commandcode_quota_windows(&credits);
    windows.extend(
        subscription
            .as_ref()
            .and_then(|s| commandcode_monthly_window(&credits, s)),
    );
    let plan = subscription.as_ref().and_then(|s| {
        s.pointer("/data/planId")
            .and_then(|v| v.as_str())
            .map(commandcode_plan_label)
    });
    Ok((windows, plan))
}

async fn fetch_agy_limits(
    binary: &str,
) -> Result<(Vec<AgentQuotaWindowDto>, Option<String>), String> {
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
    let data: Value =
        serde_json::from_str(&raw).map_err(|_| "Invalid agy usage JSON".to_string())?;
    if data.get("status").and_then(|v| v.as_str()) != Some("SUCCESS") {
        return Err("agy usage did not succeed".to_string());
    }

    let groups = data
        .pointer("/command/data/groups")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "Missing groups in agy usage output".to_string())?;

    let mut windows = Vec::new();
    for group in groups {
        let group_name = group
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("Models");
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

    // Fetch Claude, Codex, Antigravity, and Command Code quotas concurrently
    let has_claude = agents_cfg.iter().any(|a| a.id == "claude" && a.available);
    let has_codex = agents_cfg.iter().any(|a| a.id == "codex" && a.available);
    let agy_cfg = agents_cfg.iter().find(|a| a.id == "agy" && a.available);
    let agy_bin = agy_cfg.map(|a| a.binary.clone());
    let has_commandcode = agents_cfg
        .iter()
        .any(|a| a.id == "commandcode" && a.available);

    let (claude_res, codex_res, agy_res, commandcode_res) = tokio::join!(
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
        },
        async {
            if has_commandcode {
                Some(fetch_commandcode_limits().await)
            } else {
                None
            }
        }
    );

    type QuotaResult = Result<(Vec<AgentQuotaWindowDto>, Option<String>), String>;
    let mut quota_map: HashMap<&str, QuotaResult> = HashMap::new();
    if let Some(res) = claude_res {
        quota_map.insert("claude", res);
    }
    if let Some(res) = codex_res {
        quota_map.insert("codex", res);
    }
    if let Some(res) = agy_res {
        quota_map.insert("agy", res);
    }
    if let Some(res) = commandcode_res {
        quota_map.insert("commandcode", res);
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
    use super::{
        aggregate_engineer_usage_with_pricing, collect_commandcode_models,
        commandcode_monthly_window, commandcode_plan_label, commandcode_quota_windows,
        estimate_cost_usd, format_curl_header_config, SessionUsageInput, UsageCounts,
    };
    use engineer_core::sessions::{SessionMode, SessionRecord, SessionStatus};
    use serde_json::json;
    use std::collections::HashMap;
    use tempfile::TempDir;

    fn commandcode_catalog() -> HashMap<String, serde_json::Value> {
        let mut models = HashMap::new();
        collect_commandcode_models(
            &json!({
                "body": {
                    "data": [
                        {
                            "id": "meta/muse-ember",
                            "aliases": ["muse-ember"],
                            "pricing": {
                                "inputCost": 0.1,
                                "outputCost": 0.5,
                                "cacheReadCost": 0.004
                            }
                        },
                        {
                            "id": "tiered-model",
                            "pricing": {
                                "inputCost": 10.0,
                                "outputCost": 50.0,
                                "cacheReadCost": 1.0,
                                "contextTiers": [
                                    { "maxContext": 1000, "rates": { "inputCost": 1.0, "outputCost": 2.0 } },
                                    { "rates": { "inputCost": 2.0, "outputCost": 4.0 } }
                                ]
                            }
                        }
                    ]
                }
            }),
            &mut models,
        );
        models
    }

    #[test]
    fn a_damaged_usage_file_is_not_replaced_by_the_latest_turn() {
        use super::{record_session_usage, StoredSessionUsage};

        let tmp = tempfile::TempDir::new().unwrap();
        std::fs::create_dir_all(tmp.path().join("sessions")).unwrap();
        let path = tmp.path().join("sessions").join("sess-001.usage.json");
        let turn = || StoredSessionUsage {
            input_tokens: 10,
            ..Default::default()
        };
        record_session_usage(tmp.path(), "sess-001", turn());
        record_session_usage(tmp.path(), "sess-001", turn());
        let saved = std::fs::read_to_string(&path).unwrap();
        let total: StoredSessionUsage = serde_json::from_str(&saved).unwrap();
        assert_eq!(total.input_tokens, 20);

        let damaged = &saved[..saved.len() / 2];
        std::fs::write(&path, damaged).unwrap();
        record_session_usage(tmp.path(), "sess-001", turn());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), damaged);

        std::fs::write(&path, "").unwrap();
        record_session_usage(tmp.path(), "sess-001", turn());
        let saved = std::fs::read_to_string(&path).unwrap();
        let total: StoredSessionUsage = serde_json::from_str(&saved).unwrap();
        assert_eq!(
            total.input_tokens, 10,
            "an empty file holds no total to protect"
        );
    }

    #[test]
    fn estimate_cost_uses_commandcode_catalog_pricing() {
        let catalog = commandcode_catalog();
        let million = UsageCounts {
            input: 1_000_000,
            output: 1_000_000,
            cache_read: 0,
            cache_write: 0,
            reasoning: 0,
        };
        let cost = estimate_cost_usd("commandcode", Some("meta/muse-ember"), million, &catalog);
        assert!((cost - 0.6).abs() < 1e-9);

        let alias_cost = estimate_cost_usd("commandcode", Some("muse-ember"), million, &catalog);
        assert!((alias_cost - 0.6).abs() < 1e-9);

        let small = estimate_cost_usd(
            "commandcode",
            Some("tiered-model"),
            UsageCounts {
                input: 500,
                output: 100,
                cache_read: 0,
                cache_write: 0,
                reasoning: 0,
            },
            &catalog,
        );
        assert!((small - 0.0007).abs() < 1e-9);
        let large = estimate_cost_usd(
            "commandcode",
            Some("tiered-model"),
            UsageCounts {
                input: 5000,
                output: 100,
                cache_read: 0,
                cache_write: 0,
                reasoning: 0,
            },
            &catalog,
        );
        assert!((large - 0.0104).abs() < 1e-9);
    }

    #[test]
    fn aggregate_estimates_commandcode_sessions_with_session_model() {
        let tmp = TempDir::new().unwrap();
        let sessions = tmp.path().join("sessions");
        std::fs::create_dir_all(&sessions).unwrap();
        let chat = [
            json!({
                "id": "u1",
                "role": "user",
                "blocks": [{ "type": "text", "text": "a".repeat(4000) }],
                "created_at": "21:00:00"
            }),
            json!({
                "id": "a1",
                "role": "assistant",
                "blocks": [{ "type": "text", "text": "b".repeat(4000) }],
                "created_at": "21:00:01"
            }),
        ]
        .iter()
        .map(|value| value.to_string())
        .collect::<Vec<_>>()
        .join("\n");
        std::fs::write(sessions.join("sess-001.chat.jsonl"), chat).unwrap();

        let record = SessionRecord {
            id: "sess-001".to_string(),
            stage: None,
            ticket: None,
            runner: "commandcode".to_string(),
            created_at: "2026-12-15 21:00:00".to_string(),
            status: SessionStatus::Closed,
            log_file: "sess-001.chat.jsonl".to_string(),
            mode: SessionMode::Chat,
            title: None,
            title_source: None,
            agent_session_id: None,
            purpose: None,
            model: Some("meta/muse-ember".to_string()),
            thinking_level: None,
            approval_level: None,
            archived: false,
            empty: false,
        };
        let inputs = [SessionUsageInput {
            workspace: "ws",
            work_item_id: "",
            work_item_title: "Workspace chat",
            item_dir: tmp.path(),
            record: &record,
        }];
        let summary = aggregate_engineer_usage_with_pricing(&inputs, &commandcode_catalog());
        assert_eq!(summary.totals.total_tokens, 2000);
        assert!(summary.totals.has_estimated_sessions);
        assert!((summary.totals.estimated_cost_usd - 0.0006).abs() < 1e-9);
        assert_eq!(
            summary.by_runner[0].cost_usd,
            summary.totals.estimated_cost_usd
        );
        assert_eq!(
            summary.top_sessions[0].model.as_deref(),
            Some("meta/muse-ember")
        );
    }

    #[test]
    fn session_and_dashboard_share_legacy_codex_totals() {
        let dir = tempfile::tempdir().unwrap();
        let record = engineer_core::sessions::create_session_with_mode(
            dir.path(),
            None,
            None,
            "codex",
            super::SessionMode::Chat,
        )
        .unwrap();
        let path = dir
            .path()
            .join("sessions")
            .join(format!("{}.usage.json", record.id));
        std::fs::write(
            path,
            r#"{"input_tokens":1000,"output_tokens":200,"cache_read_tokens":800,"reasoning_tokens":150}"#,
        )
        .unwrap();

        let details = super::session_usage(dir.path(), &record);
        assert_eq!(details.total_tokens, 1200);
        assert_eq!(details.usage.input_tokens, 200);
        assert_eq!(details.usage.output_tokens, 50);
        assert!(details.usage.model.is_none());
        assert!(details.is_estimated);
        assert!(!details.tokens_are_estimated);

        let dashboard = super::aggregate_engineer_usage(&[super::SessionUsageInput {
            workspace: "workspace",
            work_item_id: "item",
            work_item_title: "Item",
            item_dir: dir.path(),
            record: &record,
        }]);
        assert_eq!(dashboard.totals.total_tokens, details.total_tokens);
        assert_eq!(dashboard.totals.estimated_cost_usd, details.usage.cost_usd);
    }

    #[test]
    fn commandcode_windows_map_spend_caps_to_percentages() {
        let credits = json!({
            "credits": { "monthlyCredits": 0.77 },
            "windowLimits": {
                "limited": true,
                "fiveHour": { "used": 0.75, "cap": 3, "exceeded": false, "resetAt": 1797231658620_i64 },
                "weekly": { "used": 7.0, "cap": 6, "exceeded": true, "resetAt": 1797328850874_i64 }
            }
        });
        let w = commandcode_quota_windows(&credits);
        assert_eq!(w.len(), 2);
        assert_eq!(w[0].label, "Session (5h)");
        assert!((w[0].used_percent - 25.0).abs() < 1e-9);
        assert!((w[0].remaining_percent - 75.0).abs() < 1e-9);
        assert!(w[0].resets_at.as_deref().unwrap().starts_with("2026-"));
        // Overspend clamps to 100% used.
        assert_eq!(w[1].used_percent, 100.0);
        assert_eq!(w[1].remaining_percent, 0.0);
    }

    #[test]
    fn commandcode_windows_skip_missing_or_zero_cap() {
        assert!(commandcode_quota_windows(&json!({ "credits": {} })).is_empty());
        let zero = json!({ "windowLimits": { "fiveHour": { "used": 1.0, "cap": 0 } } });
        assert!(commandcode_quota_windows(&zero).is_empty());
    }

    #[test]
    fn commandcode_monthly_window_uses_plan_allowance() {
        let credits = json!({ "credits": { "monthlyCredits": 2.5 } });
        let sub = json!({ "data": { "status": "active", "planId": "individual-go-v1", "currentPeriodEnd": "2027-01-01T00:00:00Z" } });
        let w = commandcode_monthly_window(&credits, &sub).unwrap();
        assert_eq!(w.label, "Monthly");
        assert!((w.used_percent - 75.0).abs() < 1e-9);
        assert!((w.remaining_percent - 25.0).abs() < 1e-9);
        assert_eq!(w.resets_at.as_deref(), Some("2027-01-01T00:00:00Z"));

        // pro-v1 has a larger allowance than pro.
        let v1 = json!({ "data": { "status": "active", "planId": "individual-pro-v1" } });
        let big = json!({ "credits": { "monthlyCredits": 40.0 } });
        assert!((commandcode_monthly_window(&big, &v1).unwrap().used_percent - 50.0).abs() < 1e-9);

        // A remainder above the allowance never yields negative usage.
        let over = json!({ "credits": { "monthlyCredits": 12.0 } });
        assert_eq!(
            commandcode_monthly_window(&over, &sub)
                .unwrap()
                .used_percent,
            0.0
        );
    }

    #[test]
    fn commandcode_monthly_window_requires_active_known_plan() {
        let credits = json!({ "credits": { "monthlyCredits": 2.5 } });
        let canceled = json!({ "data": { "status": "canceled", "planId": "individual-go-v1" } });
        let unknown = json!({ "data": { "status": "active", "planId": "mystery" } });
        assert!(commandcode_monthly_window(&credits, &canceled).is_none());
        assert!(commandcode_monthly_window(&credits, &unknown).is_none());
        assert!(commandcode_monthly_window(&credits, &json!({})).is_none());
    }

    #[test]
    fn commandcode_plan_label_maps_known_ids() {
        assert_eq!(commandcode_plan_label("individual-go-v1"), "Go");
        assert_eq!(commandcode_plan_label("individual-pro-v1"), "Pro");
        assert_eq!(commandcode_plan_label("individual_pro"), "Pro");
        assert_eq!(commandcode_plan_label("teams-pro-annual"), "Teams Pro");
        assert_eq!(commandcode_plan_label("mystery-plan"), "mystery-plan");
    }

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
