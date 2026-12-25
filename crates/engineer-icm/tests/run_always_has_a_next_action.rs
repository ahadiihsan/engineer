//! No run may get stuck. Random workflows are played with random commands; whatever happened, an
//! unfinished run must offer something to do, and doing it must still be able to finish the run.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::ops::Range;

use chrono::{DateTime, Utc};
use engineer_icm::engine::{
    apply, compute_candidate_digest, next_actions, start_run, CompleteNodeInput, NextAction,
    NextActionKind, NodeAction, RunCommand, RunFacts,
};
use engineer_icm::model::{
    ApprovalDecision, ApprovalRecord, AuthorityEnforcement, ConditionExpr, ConditionOp, EdgeDef,
    EdgeKind, IcmWorkItem, JoinPolicy, NodeDef, NodeExecStatus, NodeKind, RunExecutionState,
    RunStatus, WorkflowDef, WorkflowRun,
};
use engineer_icm::{has_errors, validate_workflow};
use serde_json::json;

/// Enough for every build. Ask for a longer hunt with `ICM_RANDOM_RUNS=first..last`.
///
/// A few workflows in a million contradict themselves, such as a quorum that needs the same
/// approval to be given and refused. Read the workflow in the report before blaming the engine.
const EVERYDAY_SEEDS: Range<u64> = 1..4_000;
const WALK_LENGTH: usize = 40;
const MAX_STEPS_TO_FINISH: usize = 120;
const TRIES_FROM_START: u64 = 30;
const TRIES_AFTER_WALK: u64 = 100;

/// Small, seeded and repeatable, so a failure can be replayed from its seed.
struct Dice(u64);

impl Dice {
    fn new(seed: u64) -> Self {
        Self(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1)
    }

    fn below(&mut self, bound: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 16) as usize % bound
    }

    fn one_in(&mut self, n: usize) -> bool {
        self.below(n) == 0
    }

    fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
        &items[self.below(items.len())]
    }
}

fn seeds() -> Range<u64> {
    let Ok(asked) = std::env::var("ICM_RANDOM_RUNS") else {
        return EVERYDAY_SEEDS;
    };
    let (first, last) = asked.split_once("..").expect("first..last");
    first.parse().expect("a number")..last.parse().expect("a number")
}

fn now() -> DateTime<Utc> {
    "2026-12-25T12:00:00Z".parse().expect("valid timestamp")
}

fn work_item() -> IcmWorkItem {
    IcmWorkItem {
        id: "WI-1".into(),
        title: "Random work".into(),
        objective: String::new(),
        work_type: "feature".into(),
        tags: Vec::new(),
        metadata: BTreeMap::new(),
        active_run_id: None,
        created_at: now(),
        updated_at: now(),
    }
}

// ---------------------------------------------------------------------------------------------
// Random workflows
// ---------------------------------------------------------------------------------------------

fn node(id: &str, kind: NodeKind) -> NodeDef {
    let participant = match kind {
        NodeKind::Task => json!({ "kind": "agent", "runner": "claude" }),
        NodeKind::Approval => json!({ "kind": "human" }),
        _ => json!({ "kind": "system" }),
    };
    serde_json::from_value(json!({
        "id": id,
        "name": id,
        "kind": kind,
        "requires_repo": false,
        "participant": participant,
    }))
    .expect("valid node")
}

fn edge(from: &str, to: &str, kind: EdgeKind) -> EdgeDef {
    let mark = if kind == EdgeKind::Forward {
        "to"
    } else {
        "back"
    };
    EdgeDef {
        id: format!("{from}-{mark}-{to}"),
        from: from.into(),
        to: to.into(),
        kind,
        label: None,
        priority: 0,
        is_default: false,
        condition: None,
    }
}

fn field_is(field: &str, value: &str) -> Option<ConditionExpr> {
    Some(ConditionExpr::Compare {
        field: field.into(),
        op: ConditionOp::Eq,
        value: Some(json!(value)),
    })
}

fn random_kind(dice: &mut Dice, possible_parents: usize) -> NodeKind {
    match dice.below(10) {
        0..=3 => NodeKind::Task,
        4 => NodeKind::Approval,
        5 => NodeKind::Split,
        6 => NodeKind::Decision,
        _ if possible_parents < 2 => NodeKind::Split,
        7 => NodeKind::Join {
            policy: JoinPolicy::AllActivated,
        },
        8 => NodeKind::Join {
            policy: JoinPolicy::Any {
                cancel_remaining: dice.one_in(2),
            },
        },
        _ => NodeKind::Join {
            policy: JoinPolicy::Quorum {
                count: 2,
                cancel_remaining: dice.one_in(2),
            },
        },
    }
}

fn random_workflow(dice: &mut Dice, size: usize) -> WorkflowDef {
    let mut nodes = vec![node("start", NodeKind::Start)];
    let mut edges: Vec<EdgeDef> = Vec::new();
    for i in 0..size {
        let kind = random_kind(dice, nodes.len());
        let id = format!("n{i}");
        let wanted = match kind {
            NodeKind::Join { .. } => 2 + dice.below(2),
            _ => 1,
        };
        let mut parents: Vec<String> = Vec::new();
        while parents.len() < wanted.min(nodes.len()) {
            let parent = dice.pick(&nodes).id.clone();
            if !parents.contains(&parent) {
                parents.push(parent);
            }
        }
        edges.extend(parents.iter().map(|p| edge(p, &id, EdgeKind::Forward)));
        let mut new = node(&id, kind);
        new.governance.approval_required = new.kind == NodeKind::Task && dice.one_in(4);
        new.governance.allow_unlisted_ancestor_revision = dice.one_in(2);
        nodes.push(new);
    }
    close_open_branches(dice, &mut nodes, &mut edges);
    let wf = WorkflowDef {
        id: "random".into(),
        name: "Random".into(),
        ..serde_json::from_value(json!({ "id": "x", "name": "x" })).expect("empty workflow")
    };
    let wf = WorkflowDef { nodes, edges, ..wf };
    let conditioned = wf
        .edges
        .iter()
        .map(|e| conditioned_edge(dice, &wf, e))
        .collect();
    WorkflowDef {
        edges: conditioned,
        ..wf
    }
}

/// Gives every branch an End, except that a task may now and then simply stop.
fn close_open_branches(dice: &mut Dice, nodes: &mut Vec<NodeDef>, edges: &mut Vec<EdgeDef>) {
    let open: Vec<String> = nodes
        .iter()
        .filter(|n| !edges.iter().any(|e| e.from == n.id))
        .map(|n| n.id.clone())
        .collect();
    for (i, id) in open.iter().enumerate() {
        let may_stop = i > 0 && id.starts_with('n') && dice.one_in(4);
        let is_task = nodes
            .iter()
            .any(|n| n.id == *id && n.kind == NodeKind::Task);
        if may_stop && is_task {
            continue;
        }
        let end = format!("end{i}");
        edges.push(edge(id, &end, EdgeKind::Forward));
        nodes.push(node(&end, NodeKind::End));
    }
}

fn conditioned_edge(dice: &mut Dice, wf: &WorkflowDef, plain: &EdgeDef) -> EdgeDef {
    let kind = wf.node(&plain.from).map(|n| n.kind.clone());
    let siblings: Vec<&EdgeDef> = wf.outgoing_forward_edges(&plain.from);
    let position = siblings.iter().position(|e| e.id == plain.id).unwrap_or(0);
    // A router passes the outcome on, so "only on no" followed by "then only on yes" would be a
    // way that nobody can take.
    let leads_to_router = wf
        .node(&plain.to)
        .is_some_and(|n| matches!(n.kind, NodeKind::Split | NodeKind::Decision));
    let condition = match kind {
        Some(NodeKind::Decision) if position + 1 == siblings.len() => {
            return EdgeDef {
                is_default: true,
                ..plain.clone()
            }
        }
        Some(NodeKind::Decision) => field_is("result.outcome", "yes"),
        Some(NodeKind::Task) if !leads_to_router && dice.one_in(3) => {
            field_is("result.outcome", dice.pick(&["yes", "no"]))
        }
        Some(NodeKind::Approval) if !leads_to_router && dice.one_in(3) => {
            field_is("governance.decision", dice.pick(&["approved", "rejected"]))
        }
        _ => None,
    };
    EdgeDef {
        condition,
        ..plain.clone()
    }
}

// ---------------------------------------------------------------------------------------------
// Playing a run
// ---------------------------------------------------------------------------------------------

struct Game<'a> {
    wf: &'a WorkflowDef,
    work_item: IcmWorkItem,
    execution: RunExecutionState,
}

impl Game<'_> {
    fn play(&self, run: &WorkflowRun, command: RunCommand) -> Option<WorkflowRun> {
        let facts = RunFacts {
            workflow: self.wf,
            work_item: &self.work_item,
            tasks: &[],
            execution: &self.execution,
        };
        let applied = apply(run, &facts, command, now()).ok()?;
        Some(applied.run)
    }

    /// Does what the action asks for, with a random answer where there is a choice.
    fn answer(&self, dice: &mut Dice, run: &WorkflowRun, action: &NextAction) -> RunCommand {
        let on_node = |node_action| RunCommand::node(&action.target, action.attempt, node_action);
        match action.kind {
            NextActionKind::Start => on_node(NodeAction::Start { inputs: Vec::new() }),
            NextActionKind::Finish => on_node(NodeAction::Complete {
                submission: CompleteNodeInput {
                    outcome: (*dice.pick(&["yes", "no"])).to_owned(),
                    ..CompleteNodeInput::default()
                },
                artifact_digests: BTreeMap::new(),
            }),
            NextActionKind::Answer => on_node(NodeAction::SubmitHumanInput),
            NextActionKind::Decide => {
                let decision = if dice.one_in(3) {
                    ApprovalDecision::Rejected
                } else {
                    ApprovalDecision::Approved
                };
                on_node(decide(run, &action.target, action.attempt, decision))
            }
            NextActionKind::Retry => on_node(NodeAction::Retry),
            NextActionKind::ResolveReconciliation => RunCommand::ResolveReconciliation {
                item_id: action.target.clone(),
                actor_id: "alice".into(),
                note: "done".into(),
            },
        }
    }

    /// Anything somebody might try on a node, whether or not it is offered.
    fn meddle(&self, dice: &mut Dice, run: &WorkflowRun) -> RunCommand {
        let node_id = &dice.pick(&self.wf.nodes).id;
        let attempt = run.latest_execution(node_id).map_or(1, |e| e.attempt);
        let target_node_id = dice.pick(&self.wf.nodes).id.clone();
        let action = match dice.below(7) {
            0 | 1 => NodeAction::Fail {
                reason: "the agent died".into(),
            },
            2 => NodeAction::Cancel,
            3 => NodeAction::Reopen,
            4 => NodeAction::RequestHumanInput,
            5 => decide(
                run,
                node_id,
                attempt,
                ApprovalDecision::RevisionRequested {
                    target_node_id,
                    reason: "again".into(),
                },
            ),
            _ => NodeAction::Revise {
                target_node_id,
                reason: "again".into(),
                actor_id: "alice".into(),
            },
        };
        RunCommand::node(node_id, attempt, action)
    }

    /// Plays only what the run offers until it completes. Reopening an earlier step is a way out
    /// too, when an earlier answer made the rest impossible.
    fn finish(&self, dice: &mut Dice, run: &WorkflowRun) -> bool {
        let mut run = run.clone();
        for _ in 0..MAX_STEPS_TO_FINISH {
            if run.status == RunStatus::Completed {
                return true;
            }
            let command = if dice.one_in(12) {
                let node_id = &dice.pick(&self.wf.nodes).id;
                let attempt = run.latest_execution(node_id).map_or(1, |e| e.attempt);
                RunCommand::node(node_id, attempt, NodeAction::Reopen)
            } else {
                let actions = next_actions(&run, self.wf);
                if actions.is_empty() {
                    return false;
                }
                let action = dice.pick(&actions).clone();
                self.answer(dice, &run, &action)
            };
            run = self.play(&run, command).unwrap_or(run);
        }
        false
    }

    fn can_finish(&self, run: &WorkflowRun, tries: u64) -> bool {
        (1..=tries).any(|seed| self.finish(&mut Dice::new(seed), run))
    }
}

fn decide(
    run: &WorkflowRun,
    node_id: &str,
    attempt: u32,
    decision: ApprovalDecision,
) -> NodeAction {
    let candidate_digest = run
        .latest_execution(node_id)
        .and_then(|e| e.result.as_ref())
        .map_or_else(
            || compute_candidate_digest("", &BTreeMap::new(), &BTreeMap::new()),
            |result| result.candidate_digest.clone(),
        );
    NodeAction::Decide {
        record: ApprovalRecord {
            attempt,
            candidate_digest,
            authority_enforcement: AuthorityEnforcement::AdvisoryLocal,
            actor_id: "alice".into(),
            actor_role: String::new(),
            decision,
            comment: String::new(),
            decided_at: now(),
        },
        artifact_digests: BTreeMap::new(),
    }
}

// ---------------------------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------------------------

fn describe(wf: &WorkflowDef, run: &WorkflowRun, played: &[String]) -> String {
    let mut out = String::from("workflow:\n");
    for e in &wf.edges {
        let from = wf.node(&e.from).map(|n| n.kind.clone());
        let to = wf.node(&e.to).map(|n| n.kind.clone());
        let when = match &e.condition {
            Some(ConditionExpr::Compare { value: Some(v), .. }) => format!(" when {v}"),
            _ if e.is_default => " by default".to_owned(),
            _ => String::new(),
        };
        let _ = writeln!(out, "  {} {from:?} -> {} {to:?}{when}", e.from, e.to);
    }
    let _ = writeln!(out, "played:\n  {}", played.join("\n  "));
    let _ = writeln!(out, "run is {:?}:", run.status);
    for n in &wf.nodes {
        if let Some(e) = run.latest_execution(&n.id) {
            let _ = writeln!(
                out,
                "  {} attempt {}: {:?} {:?} {}",
                n.id,
                e.attempt,
                e.status,
                e.cancel_reason,
                e.blocked_reason.as_deref().unwrap_or("")
            );
        }
    }
    out
}

fn summary(command: &RunCommand) -> String {
    match command {
        RunCommand::Node {
            node_id, action, ..
        } => match action {
            NodeAction::Complete { submission, .. } => {
                format!("{node_id}: complete '{}'", submission.outcome)
            }
            NodeAction::Decide { record, .. } => format!("{node_id}: {:?}", record.decision),
            NodeAction::Start { .. } => format!("{node_id}: start"),
            other => format!("{node_id}: {other:?}"),
        },
        RunCommand::ResolveReconciliation { item_id, .. } => format!("resolve {item_id}"),
        RunCommand::DecideTask {
            task_id, decision, ..
        } => format!("{task_id}: {decision:?}"),
        RunCommand::AskAboutCancelled { task_id } => format!("{task_id}: cancelled"),
    }
}

// ---------------------------------------------------------------------------------------------
// The property
// ---------------------------------------------------------------------------------------------

#[test]
fn whatever_happens_to_a_run_it_can_still_be_finished() {
    let seeds = seeds();
    let mut played_workflows = 0;
    for seed in seeds.clone() {
        let mut dice = Dice::new(seed);
        let size = 2 + (seed % 9) as usize;
        let wf = random_workflow(&mut dice, size);
        if has_errors(&validate_workflow(&wf, |_| true)) {
            continue;
        }
        let game = Game {
            wf: &wf,
            work_item: work_item(),
            execution: RunExecutionState::default(),
        };
        let Ok(mut run) = start_run("r1".into(), &game.work_item, &wf, BTreeMap::new(), now())
        else {
            continue;
        };
        // A workflow nobody can finish, such as a quorum over exclusive branches, proves nothing.
        if !game.can_finish(&run, TRIES_FROM_START) {
            continue;
        }
        played_workflows += 1;
        let mut played: Vec<String> = Vec::new();
        for _ in 0..WALK_LENGTH {
            let actions = next_actions(&run, &wf);
            assert!(
                actions.is_empty() == (run.status == RunStatus::Completed),
                "seed {seed}: nothing to do, or something left to do on a completed run\n{}",
                describe(&wf, &run, &played)
            );
            let command = if actions.is_empty() || dice.one_in(3) {
                game.meddle(&mut dice, &run)
            } else {
                let action = dice.pick(&actions).clone();
                game.answer(&mut dice, &run, &action)
            };
            let label = summary(&command);
            if let Some(next) = game.play(&run, command) {
                run = next;
                played.push(label);
            }
        }
        assert!(
            game.can_finish(&run, TRIES_AFTER_WALK),
            "seed {seed}: this run can no longer be finished\n{}",
            describe(&wf, &run, &played)
        );
    }
    assert!(
        played_workflows > (seeds.end - seeds.start) / 3,
        "only {played_workflows} workflows were playable"
    );
}

#[test]
fn only_a_completed_run_offers_nothing() {
    let wf = WorkflowDef {
        nodes: vec![
            node("start", NodeKind::Start),
            node("a", NodeKind::Task),
            node("end", NodeKind::End),
        ],
        edges: vec![
            edge("start", "a", EdgeKind::Forward),
            edge("a", "end", EdgeKind::Forward),
        ],
        ..serde_json::from_value(json!({ "id": "w", "name": "w" })).expect("empty workflow")
    };
    let game = Game {
        wf: &wf,
        work_item: work_item(),
        execution: RunExecutionState::default(),
    };
    let run = start_run("r1".into(), &game.work_item, &wf, BTreeMap::new(), now()).expect("start");
    let mut dice = Dice::new(1);
    let mut kinds = Vec::new();
    let mut current = run;
    while let Some(action) = next_actions(&current, &wf).first().cloned() {
        kinds.push(action.kind);
        let command = game.answer(&mut dice, &current, &action);
        current = game.play(&current, command).expect("offered, so accepted");
    }
    assert_eq!(kinds, [NextActionKind::Start, NextActionKind::Finish]);
    assert_eq!(current.status, RunStatus::Completed);
    assert_eq!(
        current.latest_execution("end").map(|e| e.status),
        Some(NodeExecStatus::Completed)
    );
}
