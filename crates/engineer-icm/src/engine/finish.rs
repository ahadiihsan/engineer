//! Submitting a step and deciding on the submission.

use std::collections::{BTreeMap, BTreeSet};

use chrono::{DateTime, Utc};
use serde_json::Value;

use crate::engine::attempt::{check_expected_attempt, execution_at, execution_at_mut, find_node};
use crate::engine::command::RunFacts;
use crate::engine::digest::{compute_candidate_digest, is_empty_digest};
use crate::engine::propagate::propagate_from;
use crate::engine::status::recompute_run_status;
use crate::error::{IcmError, Result};
use crate::model::{
    ApprovalDecision, ApprovalRecord, EdgeDef, EdgeState, GovernanceState, InternalTaskStatus,
    ManagedTask, ManagedTaskCompletionRule, ManagedTaskStatus, NodeDef, NodeExecStatus,
    NodeExecution, NodeKind, NodeResult, RunStatus, TrunkState, WorkflowDef, WorkflowRun,
};

/// Payload supplied when submitting a candidate result to [`complete_node`].
#[derive(Debug, Clone, Default, PartialEq)]
pub struct CompleteNodeInput {
    pub outcome: String,
    pub data: BTreeMap<String, Value>,
    pub actor_id: Option<String>,
    pub actor_role: Option<String>,
    pub summary: String,
}

/// Validates outputs, required internal tasks, and node-scoped managed tasks,
/// computes the deterministic `candidate_digest`, and either enters
/// `AwaitingApproval` (when `governance.approval_required`) or completes the
/// node and propagates forward edges. A node that already awaits approval can be
/// submitted again once its artifacts, outcome or data changed.
///
/// Fails without changing `run` when finishing would leave it with no way to an End.
///
/// Returns the IDs of newly `Ready` downstream nodes.
pub(super) fn complete_node(
    run: &mut WorkflowRun,
    facts: &RunFacts<'_>,
    node_id: &str,
    expected_attempt: u32,
    input: CompleteNodeInput,
    artifact_digests: &BTreeMap<String, String>,
    now: DateTime<Utc>,
) -> Result<Vec<String>> {
    let node = find_node(facts.workflow, node_id)?;
    let idx = check_expected_attempt(run, node_id, expected_attempt)?;
    let exec = execution_at(run, idx)?;
    // Without a result nothing was submitted: the node only asks for an approval.
    let is_resubmission = exec.status == NodeExecStatus::AwaitingApproval && exec.result.is_some();
    if exec.status != NodeExecStatus::Running && !is_resubmission {
        return Err(IcmError::InvalidTransition(format!(
            "cannot complete node '{node_id}' from status {:?}",
            exec.status
        )));
    }

    validate_outputs_and_tasks(run, node, exec, facts.tasks, artifact_digests)?;

    let candidate_digest = compute_candidate_digest(&input.outcome, &input.data, artifact_digests);
    if is_resubmission
        && exec
            .result
            .as_ref()
            .is_some_and(|submitted| submitted.candidate_digest == candidate_digest)
    {
        return Err(IcmError::InvalidTransition(format!(
            "node '{node_id}' is already submitted and waiting for approval"
        )));
    }
    let result = NodeResult {
        outcome: input.outcome,
        data: input.data,
        artifact_digests: artifact_digests.clone(),
        candidate_digest,
        actor_id: input.actor_id,
        actor_role: input.actor_role,
        summary: input.summary,
        completed_at: now,
    };

    if node.governance.approval_required {
        let exec = execution_at_mut(run, idx)?;
        exec.status = NodeExecStatus::AwaitingApproval;
        exec.governance_state = GovernanceState::Pending;
        exec.result = Some(result);
        run.updated_at = now;
        recompute_run_status(run, facts.workflow);
        return Ok(Vec::new());
    }

    // Build an artifact-existence snapshot before mutating downstream state.
    let known_artifacts = collect_completed_artifacts(run, Some((node_id, artifact_digests)));
    let artifact_exists = |key: &str| known_artifacts.contains(key);

    let finished = NodeExecution {
        governance_state: GovernanceState::NotRequired,
        result: Some(result),
        ..execution_at(run, idx)?.clone()
    };
    finish_node(run, facts, idx, finished, &artifact_exists, now)
}

/// Marks `finished` as completed, activates what follows it, and commits the
/// result to `run` only when the run still has a way forward.
fn finish_node(
    run: &mut WorkflowRun,
    facts: &RunFacts<'_>,
    idx: usize,
    finished: NodeExecution,
    artifact_exists: &dyn Fn(&str) -> bool,
    now: DateTime<Utc>,
) -> Result<Vec<String>> {
    let node_id = finished.node_id.clone();
    let result = finished.result.clone();
    let governance_state = finished.governance_state;

    let mut next = run.clone();
    *execution_at_mut(&mut next, idx)? = NodeExecution {
        status: NodeExecStatus::Completed,
        completed_at: Some(now),
        ..finished
    };
    let newly_ready = propagate_from(
        &mut next,
        facts,
        &node_id,
        result,
        governance_state,
        artifact_exists,
        now,
    );
    next.updated_at = now;
    recompute_run_status(&mut next, facts.workflow);
    ensure_way_forward(Some(run), &next, facts, &node_id)?;
    if governance_state != GovernanceState::Rejected {
        ensure_decisions_fit(run, &next, facts.workflow, &node_id)?;
    }

    *run = next;
    Ok(newly_ready)
}

/// Refuses a transition that fails the run because a decision after it has no way on that fits.
/// Whoever finishes the step can still change the outcome; nobody can work on the decision.
fn ensure_decisions_fit(
    before: &WorkflowRun,
    run: &WorkflowRun,
    wf: &WorkflowDef,
    node_id: &str,
) -> Result<()> {
    let has_failed = |run: &WorkflowRun, id: &str| {
        run.latest_execution(id)
            .is_some_and(|exec| exec.status == NodeExecStatus::Failed)
    };
    let unfit = wf.nodes.iter().find(|node| {
        matches!(node.kind, NodeKind::Decision)
            && has_failed(run, &node.id)
            && !has_failed(before, &node.id)
    });
    let Some(decision) = unfit.filter(|_| run.status == RunStatus::Failed) else {
        return Ok(());
    };
    let ways: Vec<String> = wf
        .outgoing_forward_edges(&decision.id)
        .into_iter()
        .map(describe_way)
        .collect();
    Err(IcmError::ContractViolation(format!(
        "'{node_id}' cannot be finished like this: decision '{}' has no way on that fits. It leads to {}",
        decision.id,
        ways.join(", ")
    )))
}

fn describe_way(edge: &EdgeDef) -> String {
    match edge.label.as_deref() {
        Some(label) if !label.trim().is_empty() => format!("'{}' ({label})", edge.to),
        _ => format!("'{}'", edge.to),
    }
}

/// Refuses a transition after which no End can be reached any more, and names the conditions that
/// closed the way.
pub(super) fn ensure_way_forward(
    before: Option<&WorkflowRun>,
    run: &WorkflowRun,
    facts: &RunFacts<'_>,
    node_id: &str,
) -> Result<()> {
    let wf = facts.workflow;
    let can_still_end = wf.nodes.iter().any(|node| {
        matches!(node.kind, NodeKind::End)
            && run
                .latest_execution(&node.id)
                .is_some_and(|exec| exec.status != NodeExecStatus::Skipped)
    });
    if can_still_end {
        return Ok(());
    }

    let edges: Vec<&EdgeDef> = wf
        .edges
        .iter()
        .filter(|edge| {
            let is_unmet = |run: &WorkflowRun| {
                run.edge_states.get(&edge.id) == Some(&EdgeState::NotTaken)
                    && run
                        .latest_execution(&edge.from)
                        .is_some_and(|exec| exec.status == NodeExecStatus::Completed)
            };
            is_unmet(run) && !before.is_some_and(is_unmet)
        })
        .collect();
    let unmet: Vec<String> = edges.iter().copied().map(describe_way).collect();
    type TrunkRequirement = (&'static str, fn(&TrunkState) -> bool, &'static str);
    let requirements: [TrunkRequirement; 2] = [
        (
            "trunks.all_integrated",
            TrunkState::is_delivered,
            "still to be integrated or handed off as a pull request",
        ),
        (
            "trunks.all_verified",
            TrunkState::is_verified,
            "still without a passing verification run by ecplane",
        ),
    ];
    let hint: String = requirements
        .into_iter()
        .filter(|(field, ..)| {
            edges
                .iter()
                .any(|edge| edge.condition.as_ref().is_some_and(|c| c.reads(field)))
        })
        .filter_map(|(_, is_met, text)| {
            let repos: Vec<&str> = facts
                .execution
                .trunks
                .values()
                .filter(|trunk| !is_met(trunk))
                .map(|trunk| trunk.repo.as_str())
                .collect();
            (!repos.is_empty()).then(|| format!("; {text}: {}", repos.join(", ")))
        })
        .collect();
    Err(IcmError::ContractViolation(format!(
        "cannot finish '{node_id}' yet: the conditions for its next step are not met, so the run would stop here. Next: {}{hint}",
        unmet.join(", ")
    )))
}

/// Approves or rejects the submission that `record` names.
///
/// Approving also requires the artifacts to be exactly the submitted ones and re-validates
/// outputs, internal tasks and managed tasks like [`complete_node`]. Rejecting never does, so a
/// submission whose documents changed can still be turned down. `NodeResult.outcome` and
/// `NodeResult.data` are never mutated. Sending back is [`record_sent_back`].
pub(super) fn decide_node(
    run: &mut WorkflowRun,
    facts: &RunFacts<'_>,
    node_id: &str,
    expected_attempt: u32,
    record: ApprovalRecord,
    artifact_digests: &BTreeMap<String, String>,
    now: DateTime<Utc>,
) -> Result<Vec<String>> {
    let node = find_node(facts.workflow, node_id)?;
    let idx = check_decision(run, node_id, expected_attempt, &record)?;
    let exec = execution_at(run, idx)?;
    let governance_state = match &record.decision {
        ApprovalDecision::Approved => {
            ensure_submission_unchanged(exec, &record.candidate_digest, artifact_digests)?;
            validate_outputs_and_tasks(run, node, exec, facts.tasks, artifact_digests)?;
            GovernanceState::Approved
        }
        ApprovalDecision::Rejected => GovernanceState::Rejected,
        ApprovalDecision::RevisionRequested { .. } => {
            return Err(IcmError::InvalidTransition(format!(
                "sending back '{node_id}' is a revision, not an approval or a rejection"
            )));
        }
    };
    let mut finished = exec.clone();
    finished.approvals.push(record);
    finished.governance_state = governance_state;
    let known_artifacts = collect_completed_artifacts(run, Some((node_id, artifact_digests)));
    finish_node(
        run,
        facts,
        idx,
        finished,
        &|key: &str| known_artifacts.contains(key),
        now,
    )
}

/// Checks that `record` decides on the current submission of a node that waits for a decision,
/// and returns the index of its execution.
fn check_decision(
    run: &WorkflowRun,
    node_id: &str,
    expected_attempt: u32,
    record: &ApprovalRecord,
) -> Result<usize> {
    let idx = check_expected_attempt(run, node_id, expected_attempt)?;
    let exec = execution_at(run, idx)?;
    if exec.status != NodeExecStatus::AwaitingApproval {
        return Err(IcmError::InvalidTransition(format!(
            "cannot approve node '{node_id}' from status {:?}",
            exec.status
        )));
    }
    if record.attempt != expected_attempt {
        return Err(IcmError::StaleAttempt {
            node_id: node_id.to_owned(),
            expected: expected_attempt,
            current: record.attempt,
        });
    }
    match &exec.result {
        Some(submitted) if submitted.candidate_digest != record.candidate_digest => {
            Err(IcmError::ContractViolation(format!(
                "stored candidate_digest '{}' does not match expected '{}'",
                submitted.candidate_digest, record.candidate_digest
            )))
        }
        _ => Ok(idx),
    }
}

/// Notes on the submission that it was sent back. The rewind itself is [`request_revision`].
pub(super) fn record_sent_back(
    run: &mut WorkflowRun,
    node_id: &str,
    expected_attempt: u32,
    record: ApprovalRecord,
) -> Result<()> {
    let idx = check_decision(run, node_id, expected_attempt, &record)?;
    let exec = execution_at_mut(run, idx)?;
    exec.approvals.push(record);
    exec.governance_state = GovernanceState::RevisionRequested;
    Ok(())
}

/// Checks that the artifacts on disk are still the ones that were submitted.
fn ensure_submission_unchanged(
    exec: &NodeExecution,
    expected_candidate_digest: &str,
    current_artifact_digests: &BTreeMap<String, String>,
) -> Result<()> {
    let recomputed = match &exec.result {
        Some(submitted) => compute_candidate_digest(
            &submitted.outcome,
            &submitted.data,
            current_artifact_digests,
        ),
        None => compute_candidate_digest("", &BTreeMap::new(), current_artifact_digests),
    };
    if recomputed == expected_candidate_digest {
        return Ok(());
    }
    Err(IcmError::ContractViolation(format!(
        "candidate digest mismatch: node '{}' changed after it was submitted; submit it again before approving",
        exec.node_id
    )))
}

fn validate_outputs_and_tasks(
    run: &WorkflowRun,
    node: &NodeDef,
    exec: &NodeExecution,
    tasks: &[ManagedTask],
    artifact_digests: &BTreeMap<String, String>,
) -> Result<()> {
    // 1. Required output contracts.
    for contract in &node.outputs {
        if !contract.required {
            continue;
        }
        match artifact_digests.get(&contract.path) {
            None => {
                return Err(IcmError::ContractViolation(format!(
                    "node '{}' missing required output artifact '{}'",
                    node.id, contract.path
                )));
            }
            Some(digest) if contract.non_empty && is_empty_digest(digest) => {
                return Err(IcmError::ContractViolation(format!(
                    "node '{}' required output artifact '{}' must be non-empty",
                    node.id, contract.path
                )));
            }
            Some(_) => {}
        }
    }

    // 2. Required internal tasks.
    for task in &exec.internal_tasks {
        if !task.required {
            continue;
        }
        match task.status {
            InternalTaskStatus::Done => {}
            InternalTaskStatus::Skipped => {
                let has_reason = task
                    .waiver_reason
                    .as_deref()
                    .is_some_and(|s| !s.trim().is_empty());
                let has_waived_by = task
                    .waived_by
                    .as_deref()
                    .is_some_and(|s| !s.trim().is_empty());
                if !task.allow_waiver || !has_reason || !has_waived_by {
                    return Err(IcmError::ContractViolation(format!(
                        "node '{}' required internal task '{}' cannot be skipped without allow_waiver=true, waiver_reason, and waived_by",
                        node.id, task.id
                    )));
                }
            }
            InternalTaskStatus::Pending | InternalTaskStatus::InProgress => {
                return Err(IcmError::ContractViolation(format!(
                    "node '{}' required internal task '{}' is {:?}; must be Done",
                    node.id, task.id, task.status
                )));
            }
        }
    }

    // 3. Node-scoped managed task policies.
    if let Some(policy) = &node.task_policy.managed_tasks {
        if policy.min_tasks_required > 0 {
            let valid_origin_count = tasks
                .iter()
                .filter(|t| {
                    t.meta.origin_node_id == node.id
                        && (t.meta.origin_attempt == exec.attempt
                            || t.meta.retained_in_epoch == Some(run.epoch))
                })
                .count();
            if valid_origin_count < policy.min_tasks_required {
                return Err(IcmError::ContractViolation(format!(
                    "node '{}' requires at least {} managed task(s) for attempt {}/epoch {}, found {}",
                    node.id, policy.min_tasks_required, exec.attempt, run.epoch, valid_origin_count
                )));
            }
        }

        if let ManagedTaskCompletionRule::AllDone { allow_zero_done } = policy.completion_rule {
            let mut done_count = 0usize;
            for task in tasks {
                let in_scope = match &policy.task_group {
                    Some(group) => task.meta.task_group.as_deref() == Some(group.as_str()),
                    None => task.meta.executor_node_id.as_deref() == Some(node.id.as_str()),
                };
                if !in_scope || task.meta.status == ManagedTaskStatus::Cancelled {
                    continue;
                }
                if task.meta.status != ManagedTaskStatus::Done {
                    return Err(IcmError::ContractViolation(format!(
                        "node '{}' managed task '{}' is {:?}; AllDone requires all non-cancelled tasks Done",
                        node.id, task.meta.id, task.meta.status
                    )));
                }
                done_count += 1;
            }
            if !allow_zero_done && done_count == 0 {
                return Err(IcmError::ContractViolation(format!(
                    "node '{}' AllDone requires at least 1 Done managed task (allow_zero_done=false)",
                    node.id
                )));
            }
        }
    }

    Ok(())
}

pub(super) fn collect_completed_artifacts(
    run: &WorkflowRun,
    current_override: Option<(&str, &BTreeMap<String, String>)>,
) -> BTreeSet<String> {
    let mut set = BTreeSet::new();
    let node_ids: BTreeSet<&str> = run.executions.iter().map(|e| e.node_id.as_str()).collect();
    for nid in node_ids {
        if let Some(latest) = run.latest_execution(nid) {
            if latest.status == NodeExecStatus::Completed
                && latest.governance_state != GovernanceState::Rejected
            {
                if let Some(ref res) = latest.result {
                    for path in res.artifact_digests.keys() {
                        set.insert(format!("{nid}/{path}"));
                    }
                }
            }
        }
    }
    if let Some((cur_node, digests)) = current_override {
        for path in digests.keys() {
            set.insert(format!("{cur_node}/{path}"));
        }
    }
    set
}
