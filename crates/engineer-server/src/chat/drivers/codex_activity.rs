//! Codex notifications are scoped to a single parent turn. Child threads
//! report through collaboration items, never through the parent's text stream.
use crate::chat::{
    activity::{bounded, Activity, ActivityKind as Kind, ActivityRow},
    ChatEmitter,
};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};

fn field<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap_or_default()
}

#[derive(Default)]
pub(super) struct TurnActivities {
    scope: String,
    entries: BTreeMap<String, Activity>,
    dirty: HashSet<String>,
    pub completed: HashSet<String>,
    pub started: HashSet<String>,
    pub text: BTreeMap<String, String>,
    question_echoes: HashSet<String>,
}

impl TurnActivities {
    // Async questions are assistant messages, not server requests. Respond
    // through a subsequent user message, never an approval RPC.
    pub fn questions(
        &mut self,
        item: &Value,
        text: &str,
    ) -> Option<Vec<crate::chat::ChatQuestion>> {
        if item["delivery"] != "async" {
            return None;
        }
        let questions: Vec<_> = item["questions"]
            .as_array()?
            .iter()
            .map(|q| {
                let title = q["title"].as_str()?.trim();
                if title.is_empty() {
                    return None;
                }
                let mut options = Vec::new();
                for opt in q["options"].as_array().into_iter().flatten() {
                    let label = opt.as_str()?.trim().to_owned();
                    if !label.is_empty() && !options.contains(&label) {
                        options.push(label);
                    }
                }
                Some(crate::chat::ChatQuestion {
                    title: title.to_owned(),
                    options,
                })
            })
            .collect::<Option<_>>()?;
        if questions.is_empty() {
            return None;
        }
        self.question_echoes.insert(text.trim().to_owned());
        self.question_echoes
            .extend(questions.iter().map(|q| q.title.clone()));
        Some(questions)
    }

    // Hold only a possible repeat of an async question. Release the whole
    // prefix immediately if a streamed answer turns out to be distinct.
    pub fn text_delta(&mut self, id: &str, delta: &str) -> String {
        let text = self.text.entry(id.into()).or_default();
        let possible = |s: &str| {
            self.question_echoes
                .iter()
                .any(|q| q.starts_with(s.trim_start()) || q == s.trim())
        };
        let held = possible(text);
        text.push_str(delta);
        if possible(text) {
            String::new()
        } else if held {
            text.clone()
        } else {
            delta.into()
        }
    }

    pub fn is_question_echo(&self, text: &str) -> bool {
        self.question_echoes.contains(text.trim())
    }

    pub fn start(&mut self, thread: &str, turn: &str) {
        *self = Self {
            scope: format!("{thread}:{turn}"),
            ..Default::default()
        };
        self.put("turn", Activity::new(Kind::Turn, "Turn", "running", ""));
    }

    pub fn call_id(&self, id: &str) -> String {
        format!("{}:{id}", self.scope)
    }

    fn put(&mut self, key: &str, value: Activity) {
        self.entries.insert(key.into(), value);
        self.dirty.insert(key.into());
    }

    pub fn has_pending(&self) -> bool {
        !self.dirty.is_empty()
    }

    pub async fn flush(&mut self, emitter: &ChatEmitter, finish: bool) {
        for (key, a) in &mut self.entries {
            if !finish && !self.dirty.contains(key) {
                continue;
            }
            if finish && a.kind == Kind::Progress {
                continue;
            }
            let first = a.revision == 0;
            a.revision += 1;
            emitter
                .activity(
                    &format!("{}:{key}", self.scope),
                    a.clone(),
                    (first || finish) && a.kind != Kind::Progress,
                )
                .await;
        }
        self.dirty.clear();
    }

    pub async fn finish(&mut self, emitter: &ChatEmitter, status: &str, error: &str) {
        // A cancelled command may never receive item/completed. End its
        // spinner and keep partial output in the same result row.
        for id in self
            .started
            .difference(&self.completed)
            .cloned()
            .collect::<Vec<_>>()
        {
            let detail = self.take_output(&id);
            emitter
                .push_tool_result(
                    self.call_id(&id),
                    "tool".into(),
                    format!("{detail}\nTurn {status} without a final tool result."),
                    true,
                    vec![],
                )
                .await;
        }
        let prior = self
            .entries
            .get("turn")
            .filter(|a| a.status == "failed")
            .map(|a| a.detail.clone())
            .unwrap_or_default();
        self.put(
            "turn",
            Activity::new(
                Kind::Turn,
                "Turn",
                status,
                if status == "failed" && error.is_empty() {
                    &prior
                } else {
                    error
                },
            ),
        );
        for a in self.entries.values_mut() {
            if a.kind == Kind::Agents {
                for r in &mut a.rows {
                    if matches!(r.status.as_str(), "pendingInit" | "running" | "inProgress") {
                        r.status = "last seen running".into();
                    }
                }
            }
            if matches!(a.status.as_str(), "running" | "inProgress" | "recovering") {
                a.status = "unconfirmed".into();
            }
        }
        self.flush(emitter, true).await;
    }

    fn progress(&mut self, id: &str, delta: &str, replace: bool) {
        let key = format!("progress:{id}");
        let mut a = Activity::new(Kind::Progress, &self.call_id(id), "running", delta);
        if !replace {
            if let Some(old) = self.entries.get(&key) {
                a.detail = bounded(&format!("{}{delta}", old.detail));
            }
        }
        self.put(&key, a);
    }

    pub fn take_output(&mut self, id: &str) -> String {
        self.entries
            .remove(&format!("progress:{id}"))
            .map(|a| a.detail)
            .unwrap_or_default()
    }

    fn agents(&mut self, item: &Value, p: &Value) {
        let mut a = self
            .entries
            .remove("agents")
            .unwrap_or_else(|| Activity::new(Kind::Agents, "Agents", "", ""));
        let lifecycle = item["type"] == "subAgentActivity";
        let mut ids = Vec::<&str>::new();
        if lifecycle {
            ids.push(field(item, "agentThreadId"));
        } else {
            if let Some(list) = item["receiverThreadIds"].as_array() {
                ids.extend(list.iter().filter_map(Value::as_str));
            }
            if let Some(states) = item["agentsStates"].as_object() {
                ids.extend(states.keys().map(String::as_str));
            }
        }
        let attempt = format!("attempt:{}", field(item, "id"));
        if ids.is_empty() && (item["tool"] == "spawnAgent" || item["status"] == "failed") {
            ids.push(&attempt);
        } else {
            a.rows.retain(|r| r.id != attempt);
        }
        for id in ids.into_iter().filter(|id| !id.is_empty()) {
            let pos = a.rows.iter().position(|r| r.id == id).unwrap_or_else(|| {
                let title = if id == attempt {
                    field(item, "tool").to_owned()
                } else {
                    format!(
                        "Agent {}",
                        a.rows
                            .iter()
                            .filter(|r| !r.id.starts_with("attempt:"))
                            .count()
                            + 1
                    )
                };
                a.rows.push(ActivityRow {
                    id: id.into(),
                    title,
                    status: "pendingInit".into(),
                    ..Default::default()
                });
                a.rows.len() - 1
            });
            let r = &mut a.rows[pos];
            let state = &item["agentsStates"][id];
            let status = if lifecycle {
                if let Some(path) = item["agentPath"].as_str() {
                    r.title = path.into();
                }
                match field(item, "kind") {
                    "started" => "running",
                    "interacted" => "",
                    s => s,
                }
            } else if id == attempt {
                match field(item, "status") {
                    "completed" => "unconfirmed",
                    s => s,
                }
            } else {
                field(state, "status")
            };
            let start = p["startedAtMs"].as_i64().or(item["startedAtMs"].as_i64());
            r.started_at = r.started_at.or(start);
            if !status.is_empty()
                && !(matches!(r.status.as_str(), "errored" | "interrupted")
                    && status == "completed")
            {
                r.status = status.into();
                if matches!(
                    status,
                    "completed" | "failed" | "errored" | "interrupted" | "shutdown" | "notFound"
                ) {
                    r.completed_at = p["completedAtMs"]
                        .as_i64()
                        .or(item["completedAtMs"].as_i64())
                        .or(r.completed_at);
                }
            }
            if item["tool"] == "spawnAgent" && r.detail.is_empty() {
                r.detail = bounded(field(item, "prompt"));
            }
            if let Some(msg) = state["message"].as_str().filter(|s| !s.is_empty()) {
                if !r.detail.ends_with(msg) {
                    r.detail = bounded(&format!("{}\n{}", r.detail, msg));
                }
            }
        }
        if !a.rows.is_empty() {
            self.put("agents", a);
        }
    }

    pub fn observe(&mut self, m: &str, p: &Value) {
        let item = &p["item"];
        let id = field(p, "itemId");
        let delta = field(p, "delta");
        if !id.is_empty() && self.completed.contains(id) {
            return;
        }
        match m {
            "thread/status/changed" => {
                let s = &p["status"];
                let flags = s["activeFlags"].as_array();
                let has = |v: &str| flags.is_some_and(|f| f.iter().any(|x| x == v));
                let status = match field(s, "type") {
                    "active" if has("waitingOnApproval") => "waiting for approval",
                    "active" if has("waitingOnUserInput") => "waiting for input",
                    "active" => "running",
                    "systemError" => "system error",
                    _ => return,
                };
                if !self
                    .entries
                    .get("turn")
                    .is_some_and(|a| a.status == "failed")
                {
                    self.put("turn", Activity::new(Kind::Turn, "Turn", status, ""));
                }
            }
            "error" => self.put(
                "turn",
                Activity::new(
                    Kind::Turn,
                    "Turn",
                    if p["willRetry"] == true {
                        "retrying"
                    } else {
                        "failed"
                    },
                    field(&p["error"], "message"),
                ),
            ),
            "warning" | "guardianWarning" | "configWarning" => {
                let msg = p["message"].as_str().unwrap_or_else(|| field(p, "summary"));
                if !msg.is_empty()
                    && !self
                        .entries
                        .values()
                        .any(|a| a.kind == Kind::Notice && a.detail == msg)
                {
                    self.put(
                        &format!("warning:{}", self.entries.len()),
                        Activity::new(Kind::Notice, "Warning", "warning", msg),
                    );
                }
            }
            "model/rerouted" => self.put(
                "model",
                Activity::new(
                    Kind::Notice,
                    &format!(
                        "Model changed from {} to {}",
                        field(p, "fromModel"),
                        field(p, "toModel")
                    ),
                    "",
                    field(p, "reason"),
                ),
            ),
            "modelProvider/authRecoveryStarted" | "modelProvider/authRecoveryCompleted" => self
                .put(
                    "auth",
                    Activity::new(
                        Kind::Notice,
                        "Authentication",
                        if m.ends_with("Started") {
                            "recovering"
                        } else {
                            "finished"
                        },
                        field(p, "message"),
                    ),
                ),
            "autoApprovalReview/strictReviewRequired" => self.put(
                "strict",
                Activity::new(Kind::Review, "Strict review required", "", ""),
            ),
            "item/autoApprovalReview/started" | "item/autoApprovalReview/completed" => self.put(
                &format!("review:{}", field(p, "reviewId")),
                Activity::new(
                    Kind::Review,
                    "Approval review",
                    field(&p["review"], "status"),
                    field(&p["review"], "rationale"),
                ),
            ),
            "turn/plan/updated" => {
                let mut a = Activity::new(Kind::Plan, "Plan", "", field(p, "explanation"));
                for (i, step) in p["plan"].as_array().into_iter().flatten().enumerate() {
                    a.rows.push(ActivityRow {
                        id: i.to_string(),
                        title: field(step, "step").into(),
                        status: field(step, "status").into(),
                        ..Default::default()
                    });
                }
                self.put("plan", a);
            }
            "item/plan/delta" => {
                let key = format!("plan:{id}");
                let mut a = self
                    .entries
                    .remove(&key)
                    .unwrap_or_else(|| Activity::new(Kind::Plan, "Proposed plan", "", ""));
                a.detail = bounded(&format!("{}{delta}", a.detail));
                self.put(&key, a);
            }
            "turn/diff/updated" => self.put(
                "diff",
                Activity::new(Kind::Diff, "Turn patch", "", field(p, "diff")),
            ),
            "item/commandExecution/outputDelta" | "item/fileChange/outputDelta" => {
                self.progress(id, delta, false)
            }
            "item/mcpToolCall/progress" => self.progress(id, field(p, "message"), true),
            "item/commandExecution/terminalInteraction" => {
                self.progress(id, "\nTerminal interaction\n", false)
            }
            "item/fileChange/patchUpdated" => self.progress(id, &patch(p), true),
            "item/started" | "item/completed" => match field(item, "type") {
                "subAgentActivity" | "collabAgentToolCall" => self.agents(item, p),
                "plan" if m == "item/completed" => self.put(
                    &format!("plan:{}", field(item, "id")),
                    Activity::new(Kind::Plan, "Proposed plan", "", field(item, "text")),
                ),
                _ => {}
            },
            _ => {}
        }
    }
}

pub(super) fn patch(item: &Value) -> String {
    item["changes"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|c| format!("{}\n{}", field(c, "path"), field(c, "diff")))
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn async_questions_hold_only_exact_echoes_and_reset_on_new_turn() {
        let mut turn = TurnActivities::default();
        let item = json!({"delivery":"async","questions":[{"title":"Framework?","options":["React","Vue","Svelte"]},{"title":"Why?","options":null}]});
        let questions = turn.questions(&item, "Framework?\nWhy?").unwrap();
        assert_eq!(questions[0].options.len(), 3);
        assert!(questions[1].options.is_empty());
        assert_eq!(turn.text_delta("a", "Frame"), "");
        assert_eq!(turn.text_delta("a", "work?"), "");
        assert!(turn.is_question_echo("Framework?"));
        assert_eq!(turn.text_delta("a", " More"), "Framework? More");
        assert_eq!(turn.text_delta("a", " text"), " text");
        assert!(turn
            .questions(&json!({"delivery":"async","questions":[{}]}), "")
            .is_none());
        turn.start("parent", "next");
        assert_eq!(turn.text_delta("b", "Framework?"), "Framework?");
    }

    #[test]
    fn interleaved_children_and_failed_attempt() {
        let mut state = TurnActivities::default();
        for id in ["one", "two"] {
            state.observe("item/started",&json!({"item":{"type":"collabAgentToolCall","tool":"spawnAgent","id":id,"status":"inProgress"}}));
            state.observe("item/completed",&json!({"item":{"type":"collabAgentToolCall","tool":"spawnAgent","id":id,"status":"completed","receiverThreadIds":[id],"agentsStates":{(id):{"status":"running"}}}}));
        }
        for id in ["two", "one", "two"] {
            state.observe("item/completed",&json!({"item":{"type":"subAgentActivity","agentThreadId":id,"agentPath":format!("/{id}"),"kind":"completed"}}));
        }
        state.observe("item/completed",&json!({"item":{"type":"collabAgentToolCall","id":"bad","tool":"spawnAgent","status":"failed","receiverThreadIds":[]}}));
        let rows = &state.entries["agents"].rows;
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].title, "/one");
        assert_eq!(rows.iter().filter(|r| r.status == "completed").count(), 2);
        assert_eq!(rows[2].status, "failed");
    }

    #[test]
    fn streams_are_bounded_and_snapshots_replace() {
        let mut state = TurnActivities::default();
        for step in ["first", "second"] {
            state.observe(
                "turn/plan/updated",
                &json!({"plan":[{"step":step,"status":"pending"}]}),
            );
            state.observe("turn/diff/updated", &json!({"diff":step}));
            state.observe("item/plan/delta", &json!({"itemId":"p","delta":step}));
        }
        assert_eq!(state.entries["plan"].rows.len(), 1);
        assert_eq!(state.entries["plan"].rows[0].title, "second");
        assert_eq!(state.entries["diff"].detail, "second");
        assert_eq!(state.entries["plan:p"].detail, "firstsecond");
        state.observe(
            "item/commandExecution/outputDelta",
            &json!({"itemId":"x","delta":"界".repeat(40000)}),
        );
        state.observe(
            "item/commandExecution/terminalInteraction",
            &json!({"itemId":"x","stdin":"secret"}),
        );
        let text = state.take_output("x");
        assert!(text.len() < 33000 && text.contains("omitted") && !text.contains("secret"));
        assert_eq!(state.take_output("x"), "");
    }

    #[test]
    fn pending_and_retry_states_are_distinct() {
        let mut state = TurnActivities::default();
        state.observe(
            "thread/status/changed",
            &json!({"status":{"type":"active","activeFlags":["waitingOnApproval"]}}),
        );
        assert_eq!(state.entries["turn"].status, "waiting for approval");
        state.observe(
            "error",
            &json!({"error":{"message":"temporary"},"willRetry":true}),
        );
        assert_eq!(state.entries["turn"].status, "retrying");
        state.observe(
            "error",
            &json!({"error":{"message":"failed"},"willRetry":false}),
        );
        assert_eq!(state.entries["turn"].status, "failed");
    }
}
