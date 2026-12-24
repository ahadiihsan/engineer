//! Dead ends that `run_always_has_a_next_action` found, each as the shortest story that led there.

mod common;

use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use common::*;
use engineer_icm::engine::{next_actions, start_run, CompleteNodeInput, NextActionKind};
use engineer_icm::model::{
    CancelReason, JoinPolicy, NodeExecStatus, NodeKind, ResolvedInput, RunExecutionState,
    RunStatus, WorkflowDef, WorkflowRun,
};
use engineer_icm::{has_errors, validate_workflow};
use serde_json::{json, Value};

fn now() -> DateTime<Utc> {
    "2026-12-25T12:00:00Z".parse().expect("valid timestamp")
}

fn any(cancel_remaining: bool) -> NodeKind {
    NodeKind::Join {
        policy: JoinPolicy::Any { cancel_remaining },
    }
}

/// Builds a workflow from its routers and its ways, written as `"from > to"` or, for a way that
/// needs a certain outcome, `"from > to if yes"`. Every node that is not named as a router is a task, apart from `start` and the ends.
fn workflow(routers: &[(&str, NodeKind)], ways: &[&str]) -> WorkflowDef {
    let mut ids: Vec<&str> = Vec::new();
    let mut edges: Vec<Value> = Vec::new();
    for way in ways {
        let (way, outcome) = match way.split_once(" if ") {
            Some((way, outcome)) => (way, Some(outcome)),
            None => (*way, None),
        };
        let (from, to) = way.split_once(" > ").expect("from > to");
        for id in [from, to] {
            if !ids.contains(&id) {
                ids.push(id);
            }
        }
        let condition = outcome.map(
            |value| json!({ "type": "compare", "field": "result.outcome", "op": "eq", "value": value }),
        );
        edges.push(json!({
            "id": format!("{from}-{to}"), "from": from, "to": to, "condition": condition,
        }));
    }
    let nodes: Vec<Value> = ids
        .iter()
        .map(|id| {
            let router = routers.iter().find(|(name, _)| name == id);
            let kind = match router {
                Some((_, kind)) => kind.clone(),
                None if *id == "start" => NodeKind::Start,
                None if id.starts_with("end") => NodeKind::End,
                None => NodeKind::Task,
            };
            let participant = match kind {
                NodeKind::Task => json!({ "kind": "agent", "runner": "claude" }),
                _ => json!({ "kind": "system" }),
            };
            json!({
                "id": id, "name": id, "kind": kind, "requires_repo": false,
                "participant": participant,
                "governance": { "allow_unlisted_ancestor_revision": true },
            })
        })
        .collect();
    let wf: WorkflowDef =
        serde_json::from_value(json!({ "id": "w", "name": "w", "nodes": nodes, "edges": edges }))
            .expect("valid workflow");
    let issues = validate_workflow(&wf, |_| true);
    assert!(!has_errors(&issues), "{issues:?}");
    wf
}

struct Story {
    wf: WorkflowDef,
    run: WorkflowRun,
}

impl Story {
    fn of(wf: WorkflowDef) -> Self {
        let run = start_run(
            "r1".into(),
            &work_item("feature"),
            &wf,
            BTreeMap::new(),
            now(),
        )
        .expect("start run");
        Self { wf, run }
    }

    fn attempt(&self, id: &str) -> u32 {
        self.run.latest_execution(id).expect("known node").attempt
    }

    fn status(&self, id: &str) -> NodeExecStatus {
        self.run.latest_execution(id).expect("known node").status
    }

    fn start(&mut self, id: &str) {
        let attempt = self.attempt(id);
        start_node(&mut self.run, &self.wf, id, attempt, &[], now()).expect("start");
    }

    fn work(&mut self, id: &str) {
        self.start(id);
        self.complete(id, "").expect("complete");
    }

    fn complete(&mut self, id: &str, outcome: &str) -> engineer_icm::Result<Vec<String>> {
        let attempt = self.attempt(id);
        complete_node(
            &mut self.run,
            &self.wf,
            &work_item("feature"),
            &[],
            id,
            attempt,
            CompleteNodeInput {
                outcome: outcome.into(),
                ..CompleteNodeInput::default()
            },
            &BTreeMap::new(),
            now(),
        )
    }

    fn fail(&mut self, id: &str) -> engineer_icm::Result<()> {
        let attempt = self.attempt(id);
        fail_node(&mut self.run, &self.wf, id, attempt, "died".into(), now())
    }

    fn cancel(&mut self, id: &str) -> engineer_icm::Result<()> {
        let attempt = self.attempt(id);
        cancel_node(&mut self.run, &self.wf, id, attempt, now())
    }

    fn retry(&mut self, id: &str) -> engineer_icm::Result<u32> {
        let attempt = self.attempt(id);
        retry_node(&mut self.run, &self.wf, id, attempt, now())
    }

    fn reopen(&mut self, id: &str) -> engineer_icm::Result<u32> {
        let attempt = self.attempt(id);
        reopen_node(&mut self.run, &self.wf, id, attempt, now())
    }
}

#[test]
fn a_cancelled_step_can_be_tried_again() {
    let mut story = Story::of(workflow(&[], &["start > a", "a > end"]));
    story.start("a");
    story.cancel("a").expect("cancel");
    assert_eq!(story.run.status, RunStatus::Cancelled);
    assert_eq!(
        next_actions(&story.run, &story.wf)[0].kind,
        NextActionKind::Retry
    );

    story.retry("a").expect("retry");
    story.work("a");
    assert_eq!(story.run.status, RunStatus::Completed);
}

#[test]
fn only_a_step_somebody_can_work_on_can_fail_or_be_cancelled() {
    let mut story = Story::of(workflow(&[], &["start > a", "a > b", "b > end"]));
    let before = story.run.clone();
    for id in ["start", "b", "end"] {
        assert!(story.fail(id).is_err(), "{id} failed");
        assert!(story.cancel(id).is_err(), "{id} was cancelled");
    }
    assert_eq!(story.run, before);
}

#[test]
fn nobody_is_asked_to_work_on_a_router() {
    let wf = workflow(
        &[
            ("split", NodeKind::Split),
            (
                "join",
                NodeKind::Join {
                    policy: JoinPolicy::AllActivated,
                },
            ),
        ],
        &[
            "start > split",
            "split > a",
            "split > b",
            "a > join",
            "b > join",
            "join > c",
            "c > end",
        ],
    );
    let mut story = Story::of(wf);
    assert!(story.reopen("split").is_err());

    story.start("a");
    story.fail("a").expect("fail");
    story.work("b");
    assert_eq!(story.status("join"), NodeExecStatus::Failed);
    let refusal = story.retry("join").unwrap_err().to_string();
    assert!(refusal.contains("the step before it"), "{refusal}");
    let retries: Vec<String> = next_actions(&story.run, &story.wf)
        .into_iter()
        .map(|action| action.target)
        .collect();
    assert_eq!(retries, ["a"]);

    story.retry("a").expect("retry");
    story.work("a");
    for target in ["split", "join"] {
        let sent_back = request_revision(
            &mut story.run,
            &story.wf,
            &mut [],
            &RunExecutionState::default(),
            "c",
            1,
            target,
            "again".into(),
            "alice".into(),
            now(),
        );
        assert!(sent_back.is_err(), "sent back to {target}");
    }
}

#[test]
fn reopening_a_step_brings_back_what_a_join_had_cancelled_after_it() {
    let wf = workflow(
        &[("join", any(true))],
        &[
            "start > a",
            "start > other",
            "a > b",
            "b > join",
            "other > join",
            "join > c",
            "c > end",
        ],
    );
    let mut story = Story::of(wf);
    story.work("a");
    story.work("other");
    assert_eq!(
        story.run.latest_execution("b").unwrap().cancel_reason,
        Some(CancelReason::JoinSatisfied)
    );

    story.reopen("a").expect("reopen");
    story.work("a");
    story.work("b");
    story.work("c");
    assert_eq!(story.run.status, RunStatus::Completed);
}

#[test]
fn the_branch_that_lost_against_a_step_comes_back_when_that_step_fails() {
    let wf = workflow(
        &[("join", any(true))],
        &[
            "start > a",
            "start > b",
            "a > join",
            "b > join",
            "join > c",
            "c > end",
        ],
    );
    let mut story = Story::of(wf);
    story.start("b");
    story.work("a");
    assert_eq!(story.status("b"), NodeExecStatus::Cancelled);

    story.reopen("a").expect("reopen");
    assert_eq!(story.status("b"), NodeExecStatus::Cancelled);
    story.start("a");
    story.fail("a").expect("fail");
    assert_eq!(story.status("b"), NodeExecStatus::Ready);
    story.work("b");
    story.work("c");
    assert_eq!(story.run.status, RunStatus::Completed);
}

#[test]
fn a_join_that_comes_back_notices_what_ended_while_it_was_cancelled() {
    let wf = workflow(
        &[
            (
                "inner",
                NodeKind::Join {
                    policy: JoinPolicy::AllActivated,
                },
            ),
            ("outer", any(true)),
        ],
        &[
            "start > a",
            "start > b",
            "start > c",
            "a > inner",
            "a > end1",
            "b > inner",
            "b > end2",
            "inner > outer",
            "c > outer",
            "outer > d",
            "d > end3",
        ],
    );
    let mut story = Story::of(wf);
    story.work("c");
    assert_eq!(story.status("inner"), NodeExecStatus::Cancelled);
    story.work("a");
    story.work("b");

    story.reopen("c").expect("reopen");
    story.start("c");
    story.fail("c").expect("fail");
    assert_eq!(story.status("inner"), NodeExecStatus::Completed);
    story.work("d");
    assert_eq!(story.run.status, RunStatus::Completed);
}

#[test]
fn a_reopened_step_that_fails_leaves_the_way_to_the_branch_that_succeeded() {
    let wf = workflow(
        &[("join", any(false))],
        &[
            "start > a",
            "start > b",
            "a > join",
            "b > join",
            "join > c",
            "c > end",
        ],
    );
    let mut story = Story::of(wf);
    story.work("a");
    story.work("b");
    story.reopen("a").expect("reopen");
    assert_eq!(story.status("c"), NodeExecStatus::Pending);

    story.start("a");
    story.fail("a").expect("fail");
    assert_eq!(story.status("c"), NodeExecStatus::Ready);
    story.work("c");
    assert_eq!(story.run.status, RunStatus::Completed);
}

#[test]
fn a_step_cancelled_by_somebody_waits_again_when_the_step_before_it_is_reopened() {
    let mut story = Story::of(workflow(&[], &["start > a", "a > b", "b > end"]));
    story.work("a");
    story.cancel("b").expect("cancel");
    story.reopen("a").expect("reopen");
    assert_eq!(story.status("b"), NodeExecStatus::Pending);
    story.work("a");
    story.work("b");
    assert_eq!(story.run.status, RunStatus::Completed);
}

#[test]
fn an_answer_is_refused_when_it_leaves_a_failed_join_without_enough_branches() {
    let two = NodeKind::Join {
        policy: JoinPolicy::Quorum {
            count: 2,
            cancel_remaining: false,
        },
    };
    let wf = workflow(
        &[("join", two)],
        &[
            "start > a",
            "start > b",
            "b > c if yes",
            "b > d if yes",
            "a > join",
            "c > join",
            "d > join",
            "join > end",
        ],
    );
    let mut story = Story::of(wf);
    story.start("a");
    story.fail("a").expect("fail");
    story.start("b");
    let refusal = story.complete("b", "no").unwrap_err().to_string();
    assert!(refusal.contains("'c', 'd'"), "{refusal}");

    story.complete("b", "yes").expect("yes leaves a way");
    story.work("c");
    story.work("d");
    assert_eq!(story.run.status, RunStatus::Completed);
}

#[test]
fn retrying_one_step_does_not_reopen_a_join_that_another_step_failed() {
    let all = NodeKind::Join {
        policy: JoinPolicy::AllActivated,
    };
    let wf = workflow(
        &[("first", any(false)), ("strict", all), ("last", any(false))],
        &[
            "start > a",
            "start > b",
            "a > first",
            "a > end1",
            "b > first",
            "first > c",
            "c > strict",
            "b > strict",
            "strict > last",
            "b > last",
            "last > end2",
        ],
    );
    let mut story = Story::of(wf);
    story.work("b");
    for id in ["c", "a"] {
        story.start(id);
        story.fail(id).expect("fail");
    }
    story.retry("a").expect("retry");
    assert_eq!(story.status("strict"), NodeExecStatus::Failed);
    story.work("a");
    assert_eq!(story.run.status, RunStatus::Completed);
}

/// `a` and `b` race for a join, and `c` after it may send the run back to `a`.
fn race(cancel_remaining: bool) -> Story {
    Story::of(workflow(
        &[("join", any(cancel_remaining))],
        &[
            "start > a",
            "start > b",
            "a > join",
            "b > join",
            "join > c",
            "c > end",
        ],
    ))
}

impl Story {
    fn send_back(&mut self, from: &str, to: &str) {
        let attempt = self.attempt(from);
        request_revision(
            &mut self.run,
            &self.wf,
            &mut [],
            &RunExecutionState::default(),
            from,
            attempt,
            to,
            "again".into(),
            "alice".into(),
            now(),
        )
        .expect("send back");
    }
}

#[test]
fn a_step_that_was_sent_back_has_to_be_done_again() {
    let mut story = race(true);
    story.work("a");
    story.start("c");
    story.send_back("c", "a");
    assert_eq!(story.status("a"), NodeExecStatus::Ready);
    assert_eq!(story.status("b"), NodeExecStatus::Cancelled);

    story.work("a");
    story.work("c");
    assert_eq!(story.run.status, RunStatus::Completed);
}

#[test]
fn the_other_branch_takes_over_when_the_step_that_was_sent_back_fails() {
    for cancel_remaining in [true, false] {
        let mut story = race(cancel_remaining);
        story.work("a");
        if !cancel_remaining {
            story.work("b");
        }
        story.start("c");
        story.send_back("c", "a");
        story.start("a");
        story.fail("a").expect("fail");
        if cancel_remaining {
            story.work("b");
        }
        story.work("c");
        assert_eq!(story.run.status, RunStatus::Completed);
    }
}

#[test]
fn an_answer_that_no_way_on_accepts_can_be_changed() {
    let mut story = Story::of(workflow(
        &[("choice", NodeKind::Decision)],
        &["start > a", "a > choice", "choice > b if yes", "b > end"],
    ));
    story.start("a");
    story.complete("a", "no").expect("complete");
    assert_eq!(story.status("choice"), NodeExecStatus::Failed);
    assert_eq!(story.run.status, RunStatus::Failed);

    story.reopen("a").expect("reopen");
    story.start("a");
    story.complete("a", "yes").expect("complete");
    story.work("b");
    assert_eq!(story.run.status, RunStatus::Completed);
}

#[test]
fn an_answer_can_still_be_changed_after_it_failed_a_join_as_well() {
    let all = NodeKind::Join {
        policy: JoinPolicy::AllActivated,
    };
    let mut story = Story::of(workflow(
        &[("choice", NodeKind::Decision), ("join", all)],
        &[
            "start > a",
            "start > b",
            "a > choice",
            "choice > join if yes",
            "b > join",
            "join > end",
        ],
    ));
    story.start("a");
    story.complete("a", "no").expect("complete");
    story.work("b");
    assert_eq!(story.run.status, RunStatus::Failed);

    story.reopen("a").expect("reopen");
    story.start("a");
    story.complete("a", "yes").expect("complete");
    assert_eq!(story.run.status, RunStatus::Completed);
}

#[test]
fn trying_a_sent_back_step_again_does_not_let_the_run_go_on_without_it() {
    for cancel_remaining in [true, false] {
        let mut story = race(cancel_remaining);
        story.work("b");
        if !cancel_remaining {
            story.work("a");
        }
        story.start("c");
        story.send_back("c", "a");
        let missing: ResolvedInput = serde_json::from_value(json!({
            "node_id": "start", "path": "brief.md", "required": true, "status": "missing_required",
        }))
        .expect("valid input");
        let attempt = story.attempt("a");
        assert!(start_node(&mut story.run, &story.wf, "a", attempt, &[missing], now()).is_err());
        assert_eq!(story.status("a"), NodeExecStatus::Blocked);
        story.retry("a").expect("retry");
        assert_eq!(story.status("a"), NodeExecStatus::Ready);
        assert_ne!(story.status("c"), NodeExecStatus::Ready);
        let again = story.run.latest_execution("a").expect("a");
        assert_eq!(again.revision_reason.as_deref(), Some("again"));
        story.work("a");
        story.work("c");
        assert_eq!(story.run.status, RunStatus::Completed);
    }
}

#[test]
fn a_branch_that_finishes_meanwhile_does_not_replace_a_step_that_is_redone() {
    let sent_back: fn(&mut Story) = |story| {
        story.start("c");
        story.send_back("c", "a");
    };
    let reopened: fn(&mut Story) = |story| {
        story.reopen("a").expect("reopen");
    };
    for redo in [sent_back, reopened] {
        let mut story = race(false);
        story.start("b");
        story.work("a");
        redo(&mut story);
        story.complete("b", "").expect("complete");
        assert_ne!(story.status("c"), NodeExecStatus::Ready);
        story.work("a");
        story.work("c");
        assert_eq!(story.run.status, RunStatus::Completed);
    }
}

#[test]
fn a_step_that_is_out_of_play_does_not_keep_the_run_open() {
    let all = NodeKind::Join {
        policy: JoinPolicy::AllActivated,
    };
    let mut story = Story::of(workflow(
        &[("both", all), ("first", any(true))],
        &[
            "start > a",
            "start > b",
            "a > both",
            "b > both",
            "both > c",
            "a > first",
            "c > first",
            "first > d",
            "d > end",
        ],
    ));
    story.work("a");
    story.start("d");
    story.send_back("d", "a");
    story.work("a");
    story.work("d");
    assert_eq!(story.run.status, RunStatus::Completed);
}

#[test]
fn a_join_waits_for_an_earlier_join_whose_branch_comes_back() {
    let two = NodeKind::Join {
        policy: JoinPolicy::Quorum {
            count: 2,
            cancel_remaining: false,
        },
    };
    let mut story = Story::of(workflow(
        &[("first", any(true)), ("two", two)],
        &[
            "start > a",
            "start > b",
            "a > first if no",
            "b > first",
            "a > two if no",
            "start > two",
            "first > two",
            "a > c",
            "c > end1",
            "two > d",
            "d > end2",
        ],
    ));
    story.start("a");
    story.complete("a", "no").expect("complete");
    assert_eq!(story.status("b"), NodeExecStatus::Cancelled);
    story.start("d");
    story.send_back("d", "a");
    story.start("a");
    story.complete("a", "yes").expect("complete");
    assert_eq!(story.status("two"), NodeExecStatus::Pending);
    for id in ["b", "c", "d"] {
        story.work(id);
    }
    assert_eq!(story.run.status, RunStatus::Completed);
}

#[test]
fn what_follows_from_a_redone_step_is_done_again_as_well() {
    let mut story = Story::of(workflow(
        &[("join", any(true))],
        &[
            "start > a",
            "start > other",
            "a > b",
            "b > join",
            "other > join",
            "join > c",
            "c > end",
        ],
    ));
    story.work("a");
    story.work("other");
    story.start("c");
    story.send_back("c", "a");
    story.work("a");
    assert_eq!(story.status("b"), NodeExecStatus::Ready);
    assert_ne!(story.status("c"), NodeExecStatus::Ready);
    story.work("b");
    story.work("c");
    assert_eq!(story.run.status, RunStatus::Completed);
}

#[test]
fn branches_that_were_all_sent_back_still_race() {
    let mut story = Story::of(workflow(
        &[("join", any(true))],
        &[
            "start > s",
            "s > a",
            "s > b",
            "a > join",
            "b > join",
            "join > c",
            "c > end",
        ],
    ));
    for id in ["s", "a"] {
        story.work(id);
    }
    story.start("c");
    story.send_back("c", "s");
    story.work("s");
    story.work("b");
    assert_eq!(story.status("a"), NodeExecStatus::Cancelled);
    story.work("c");
    assert_eq!(story.run.status, RunStatus::Completed);
}

#[test]
fn a_step_that_was_sent_back_counts_even_if_the_way_to_it_was_not_taken() {
    let two = NodeKind::Join {
        policy: JoinPolicy::Quorum {
            count: 2,
            cancel_remaining: false,
        },
    };
    let mut story = Story::of(workflow(
        &[("two", two)],
        &[
            "start > a",
            "start > other",
            "a > between if yes",
            "between > b",
            "b > two",
            "other > two",
            "two > end",
        ],
    ));
    story.work("other");
    story.start("a");
    story.send_back("two", "b");
    story.start("b");
    story.fail("b").expect("fail");
    story.complete("a", "no").expect("complete");
    assert_eq!(story.status("between"), NodeExecStatus::Skipped);
    story.retry("b").expect("retry");
    story.work("b");
    assert_eq!(story.run.status, RunStatus::Completed);
}

#[test]
fn a_redo_that_is_finished_does_not_hold_back_a_join() {
    let mut story = Story::of(workflow(
        &[("join", any(true))],
        &[
            "start > a",
            "start > other",
            "a > b",
            "b > join",
            "other > join",
            "join > c",
            "c > end",
        ],
    ));
    story.work("a");
    story.reopen("a").expect("reopen");
    story.work("a");
    story.work("other");
    assert_eq!(story.status("b"), NodeExecStatus::Cancelled);
    assert_eq!(story.status("c"), NodeExecStatus::Ready);
}

#[test]
fn trying_a_later_step_again_does_not_count_as_a_redo() {
    let mut story = Story::of(workflow(
        &[("join", any(true))],
        &[
            "start > a",
            "start > other",
            "a > b",
            "b > join",
            "other > join",
            "join > c",
            "c > end",
        ],
    ));
    story.work("a");
    story.reopen("a").expect("reopen");
    story.work("a");
    story.start("b");
    story.fail("b").expect("fail");
    story.retry("b").expect("retry");
    story.work("other");
    assert_eq!(story.status("c"), NodeExecStatus::Ready);
}

#[test]
fn a_join_waits_for_a_sent_back_step_that_had_never_ended() {
    let mut story = race(false);
    story.start("a");
    story.work("b");
    story.start("c");
    story.send_back("c", "a");
    let attempt = story.attempt("a");
    let missing: ResolvedInput = serde_json::from_value(json!({
        "node_id": "start", "path": "brief.md", "required": true, "status": "missing_required",
    }))
    .expect("valid input");
    assert!(start_node(&mut story.run, &story.wf, "a", attempt, &[missing], now()).is_err());
    story.retry("a").expect("retry");
    assert_ne!(story.status("c"), NodeExecStatus::Ready);
    story.work("a");
    story.work("c");
    assert_eq!(story.run.status, RunStatus::Completed);
}

#[test]
fn a_third_branch_does_not_replace_what_follows_from_a_redone_step() {
    let mut story = Story::of(workflow(
        &[("join", any(false))],
        &[
            "start > a",
            "start > third",
            "a > b",
            "b > join",
            "third > join",
            "join > c",
            "c > end",
        ],
    ));
    story.start("third");
    story.work("a");
    story.work("b");
    story.start("c");
    story.send_back("c", "a");
    story.work("a");
    story.complete("third", "").expect("complete");
    assert_eq!(story.status("b"), NodeExecStatus::Ready);
    assert_ne!(story.status("c"), NodeExecStatus::Ready);
    story.work("b");
    story.work("c");
    assert_eq!(story.run.status, RunStatus::Completed);
}

#[test]
fn a_step_that_was_only_started_before_the_redo_does_not_hold_back_a_join() {
    let mut story = Story::of(workflow(
        &[("join", any(false))],
        &[
            "start > a",
            "start > third",
            "a > b",
            "b > join",
            "third > join",
            "join > c",
            "c > end",
        ],
    ));
    story.start("third");
    story.work("a");
    story.start("b");
    story.send_back("b", "a");
    story.work("a");
    story.complete("third", "").expect("complete");
    assert_eq!(story.status("c"), NodeExecStatus::Ready);
}
