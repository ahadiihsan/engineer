//! Attempt/epoch-aware pure graph runtime state machine for ICM workflows.
//!
//! Enforces Rev 3 §5.2 invariants:
//! - Every mutating node operation checks `expected_attempt` and returns
//!   [`IcmError::StaleAttempt`] on mismatch.
//! - `start_node` validates `resolved_inputs` before transitioning to `Running`
//!   (or `AwaitingApproval` for `Approval` nodes), marking the node `Blocked`
//!   with structured diagnostics on any unsatisfied input.
//! - Candidate digests bind `(outcome, data, sorted artifact_digests)` with
//!   SHA-256; `approve_node` verifies the digest against both the stored
//!   candidate and recomputed current artifacts, re-validates outputs/tasks,
//!   and never mutates `NodeResult.outcome` or `NodeResult.data`.
//! - Required internal tasks must be `Done` (or `Skipped` only when
//!   `allow_waiver == true` with both `waiver_reason` and `waived_by` set).
//! - Managed task checks are node-scoped (`origin_node_id`/`origin_attempt`/
//!   `retained_in_epoch` for `min_tasks_required`; `task_group` or
//!   `executor_node_id` for `AllDone`).
//! - Join evaluation uses a 4-state incoming-branch classifier
//!   (`Succeeded | FailedOrCancelled | NotSelected | StillPossible`), re-evaluates
//!   downstream joins immediately on failure/cancellation, and cancels only
//!   exclusive ancestors of uncompleted sibling branches on `cancel_remaining`.
//! - `request_revision` increments `run.epoch`, supersedes the target and its
//!   forward descendants (preserving unaffected branches), marks affected
//!   managed tasks (via origin OR executor) `ReconciliationRequired`, records
//!   merged trunk commits in `run.reconciliation_items`, and allocates fresh
//!   downstream attempts on reactivation.
//! - `recompute_run_status` evaluates strictly over each node's latest
//!   execution so historical replaced failures never block completion.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use chrono::{DateTime, Utc};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::engine::evaluator::{evaluate_condition, EvalContext};
use crate::error::{IcmError, Result};
use crate::model::{
    ApprovalDecision, ApprovalRecord, CancelReason, ConditionExpr, EdgeDef, EdgeKind, EdgeState,
    GovernanceState, IcmWorkItem, InputResolutionStatus, InternalTask, InternalTaskStatus,
    JoinPolicy, ManagedTask, ManagedTaskCompletionRule, ManagedTaskStatus, NodeDef, NodeExecStatus,
    NodeExecution, NodeKind, NodeResult, PinnedPolicyRef, ReconciliationItem, ResolvedInput,
    RevisionRecord, RunExecutionState, RunStatus, TrunkState, WorkflowDef, WorkflowRun,
};
use crate::validate::{forward_ancestors, forward_descendants};

/// SHA-256 hex digest of an empty byte slice (0 bytes).
const EMPTY_SHA256_HEX: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

/// Payload supplied when submitting a candidate result to [`complete_node`].
#[derive(Debug, Clone, Default)]
pub struct CompleteNodeInput {
    pub outcome: String,
    pub data: BTreeMap<String, Value>,
    pub actor_id: Option<String>,
    pub actor_role: Option<String>,
    pub summary: String,
}

/// Computes a deterministic SHA-256 `candidate_digest` (`"sha256:<hex>"`) over
/// `(outcome, data, sorted artifact_digests)`.
pub fn compute_candidate_digest(
    outcome: &str,
    data: &BTreeMap<String, Value>,
    artifact_digests: &BTreeMap<String, String>,
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"icm-candidate-v1\0");

    update_str(&mut hasher, outcome);

    hasher.update((data.len() as u64).to_be_bytes());
    for (k, v) in data {
        update_str(&mut hasher, k);
        update_json_value(&mut hasher, v);
    }

    // BTreeMap guarantees sorted key order.
    hasher.update((artifact_digests.len() as u64).to_be_bytes());
    for (path, digest) in artifact_digests {
        update_str(&mut hasher, path);
        update_str(&mut hasher, digest);
    }

    let hash = hasher.finalize();
    let mut hex = String::with_capacity(7 + hash.len() * 2);
    hex.push_str("sha256:");
    for byte in hash {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

fn update_str(hasher: &mut Sha256, s: &str) {
    hasher.update((s.len() as u64).to_be_bytes());
    hasher.update(s.as_bytes());
}

fn update_json_value(hasher: &mut Sha256, value: &Value) {
    match value {
        Value::Null => hasher.update([0u8]),
        Value::Bool(b) => hasher.update([1u8, u8::from(*b)]),
        Value::Number(n) => {
            hasher.update([2u8]);
            update_str(hasher, &n.to_string());
        }
        Value::String(s) => {
            hasher.update([3u8]);
            update_str(hasher, s);
        }
        Value::Array(items) => {
            hasher.update([4u8]);
            hasher.update((items.len() as u64).to_be_bytes());
            for item in items {
                update_json_value(hasher, item);
            }
        }
        Value::Object(map) => {
            hasher.update([5u8]);
            // Sort keys explicitly so digest stays deterministic even if preserve_order is ever enabled.
            let mut entries: Vec<(&String, &Value)> = map.iter().collect();
            entries.sort_by_key(|(a, _)| *a);
            hasher.update((entries.len() as u64).to_be_bytes());
            for (k, v) in entries {
                update_str(hasher, k);
                update_json_value(hasher, v);
            }
        }
    }
}

/// Initializes a new [`WorkflowRun`] at `epoch = 1`, completes the unique
/// `Start` node, and propagates forward activation to initial nodes.
pub fn start_run(
    run_id: String,
    work_item: &IcmWorkItem,
    wf: &WorkflowDef,
    pinned_policies: BTreeMap<String, PinnedPolicyRef>,
    now: DateTime<Utc>,
) -> Result<WorkflowRun> {
    let start_nodes: Vec<&NodeDef> = wf
        .nodes
        .iter()
        .filter(|n| matches!(n.kind, NodeKind::Start))
        .collect();
    let start_node = match start_nodes.as_slice() {
        [only] => *only,
        [] => {
            return Err(IcmError::ValidationFailed(
                "workflow has no Start node".to_owned(),
            ));
        }
        _ => {
            return Err(IcmError::ValidationFailed(format!(
                "workflow has {} Start nodes; expected 1",
                start_nodes.len()
            )));
        }
    };

    let executions: Vec<NodeExecution> = wf
        .nodes
        .iter()
        .map(|node| make_execution(node, 1, 1, NodeExecStatus::Pending, None))
        .collect();

    let mut edge_states = BTreeMap::new();
    for edge in &wf.edges {
        if edge.kind == EdgeKind::Forward {
            edge_states.insert(edge.id.clone(), EdgeState::Pending);
        }
    }

    let mut run = WorkflowRun {
        id: run_id,
        work_item_id: work_item.id.clone(),
        workflow_id: wf.id.clone(),
        workflow_scope: wf.scope,
        workflow_version: wf.version,
        epoch: 1,
        status: RunStatus::Active,
        pinned_policies,
        executions,
        edge_states,
        revisions: Vec::new(),
        reconciliation_items: Vec::new(),
        created_at: now,
        updated_at: now,
    };

    if let Some(exec) = run.latest_execution_mut(&start_node.id) {
        exec.status = NodeExecStatus::Completed;
        exec.started_at = Some(now);
        exec.completed_at = Some(now);
    }

    let no_artifacts = |_: &str| false;
    propagate_from(
        &mut run,
        wf,
        work_item,
        &[],
        None,
        &start_node.id,
        None,
        GovernanceState::NotRequired,
        &no_artifacts,
        now,
    );
    run.updated_at = now;
    recompute_run_status(&mut run, wf);
    Ok(run)
}

/// Validates all input contracts for `node_id` and transitions it from
/// `Ready | Blocked` to `Running` (or `AwaitingApproval` for `Approval` nodes).
///
/// Any `MissingRequired | ExcludedByPolicy | Superseded | Unapproved | RejectedProducer`
/// input (or `ProducerNotActivated` when required and `!allow_if_branch_not_taken`)
/// transitions the node to `Blocked`, records `blocked_reason`, updates `run.updated_at`,
/// and returns [`IcmError::InputBlocked`].
pub fn start_node(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    node_id: &str,
    expected_attempt: u32,
    resolved_inputs: &[ResolvedInput],
    now: DateTime<Utc>,
) -> Result<()> {
    let node = find_node(wf, node_id)?;
    let idx = check_expected_attempt(run, node_id, expected_attempt)?;
    let current_status = execution_at(run, idx)?.status;

    if !matches!(
        current_status,
        NodeExecStatus::Ready | NodeExecStatus::Blocked
    ) {
        return Err(IcmError::InvalidTransition(format!(
            "cannot start node '{node_id}' from status {current_status:?}"
        )));
    }

    let mut blocking_reasons = Vec::new();
    for ri in resolved_inputs {
        let allow_not_taken = node
            .inputs
            .iter()
            .find(|r| r.node_id == ri.node_id && r.path == ri.path)
            .is_some_and(|r| r.allow_if_branch_not_taken);

        let is_blocking = match ri.status {
            InputResolutionStatus::Resolved | InputResolutionStatus::MissingOptional => false,
            InputResolutionStatus::ProducerNotActivated => ri.required && !allow_not_taken,
            InputResolutionStatus::MissingRequired
            | InputResolutionStatus::ExcludedByPolicy
            | InputResolutionStatus::Superseded
            | InputResolutionStatus::Unapproved
            | InputResolutionStatus::RejectedProducer => true,
        };

        if is_blocking {
            let detail = ri
                .message
                .as_deref()
                .map(|m| format!(": {m}"))
                .unwrap_or_default();
            blocking_reasons.push(format!(
                "{}/{} ({:?}){detail}",
                ri.node_id, ri.path, ri.status
            ));
        }
    }

    // Fail closed if any declared required input was omitted from resolved_inputs.
    for req in &node.inputs {
        if !req.required {
            continue;
        }
        let provided = resolved_inputs
            .iter()
            .any(|ri| ri.node_id == req.node_id && ri.path == req.path);
        if !provided {
            blocking_reasons.push(format!(
                "{}/{} (MissingRequired): omitted from resolved_inputs",
                req.node_id, req.path
            ));
        }
    }

    if !blocking_reasons.is_empty() {
        let reason = format!(
            "input contract(s) unsatisfied: {}",
            blocking_reasons.join("; ")
        );
        let exec = execution_at_mut(run, idx)?;
        exec.status = NodeExecStatus::Blocked;
        exec.blocked_reason = Some(reason.clone());
        run.updated_at = now;
        recompute_run_status(run, wf);
        return Err(IcmError::InputBlocked(reason));
    }

    let exec = execution_at_mut(run, idx)?;
    exec.blocked_reason = None;
    exec.started_at = Some(now);
    if matches!(node.kind, NodeKind::Approval) {
        exec.status = NodeExecStatus::AwaitingApproval;
        exec.governance_state = GovernanceState::Pending;
    } else {
        exec.status = NodeExecStatus::Running;
    }
    run.updated_at = now;
    recompute_run_status(run, wf);
    Ok(())
}

/// Transitions a `Running` node attempt to `WaitingHuman` for `HumanAgent` collaboration.
pub fn request_human_input(
    run: &mut WorkflowRun,
    node_id: &str,
    expected_attempt: u32,
    now: DateTime<Utc>,
) -> Result<()> {
    let idx = check_expected_attempt(run, node_id, expected_attempt)?;
    let status = execution_at(run, idx)?.status;
    if status != NodeExecStatus::Running {
        return Err(IcmError::InvalidTransition(format!(
            "cannot request human input for node '{node_id}' from status {status:?}"
        )));
    }
    let exec = execution_at_mut(run, idx)?;
    exec.status = NodeExecStatus::WaitingHuman;
    run.updated_at = now;
    run.status = RunStatus::WaitingHuman;
    Ok(())
}

/// Transitions a `WaitingHuman` node attempt back to `Running`.
pub fn submit_human_input(
    run: &mut WorkflowRun,
    node_id: &str,
    expected_attempt: u32,
    now: DateTime<Utc>,
) -> Result<()> {
    let idx = check_expected_attempt(run, node_id, expected_attempt)?;
    let status = execution_at(run, idx)?.status;
    if status != NodeExecStatus::WaitingHuman {
        return Err(IcmError::InvalidTransition(format!(
            "cannot submit human input for node '{node_id}' from status {status:?}"
        )));
    }
    let exec = execution_at_mut(run, idx)?;
    exec.status = NodeExecStatus::Running;
    run.updated_at = now;
    if run.status == RunStatus::WaitingHuman
        && !any_latest_in_human_wait(run)
        && !run.reconciliation_items.iter().any(|r| !r.resolved)
    {
        run.status = RunStatus::Active;
    }
    Ok(())
}

/// Updates the status of a node-scoped internal task on `expected_attempt`.
pub fn update_internal_task(
    run: &mut WorkflowRun,
    node_id: &str,
    expected_attempt: u32,
    task_id: &str,
    status: InternalTaskStatus,
    now: DateTime<Utc>,
) -> Result<()> {
    let idx = check_expected_attempt(run, node_id, expected_attempt)?;
    let exec_status = execution_at(run, idx)?.status;
    if exec_status.is_terminal() {
        return Err(IcmError::InvalidTransition(format!(
            "cannot update internal task '{task_id}' on terminal node '{node_id}' ({exec_status:?})"
        )));
    }
    let exec = execution_at_mut(run, idx)?;
    let task = exec
        .internal_tasks
        .iter_mut()
        .find(|t| t.id == task_id)
        .ok_or_else(|| {
            IcmError::NotFound(format!(
                "internal task '{task_id}' not found on node '{node_id}'"
            ))
        })?;
    task.status = status;
    if status != InternalTaskStatus::Skipped {
        task.waiver_reason = None;
        task.waived_by = None;
    }
    task.updated_at = Some(now);
    run.updated_at = now;
    Ok(())
}

/// Validates outputs, required internal tasks, and node-scoped managed tasks,
/// computes the deterministic `candidate_digest`, and either enters
/// `AwaitingApproval` (when `governance.approval_required`) or completes the
/// node and propagates forward edges. A node that already awaits approval can be
/// submitted again once its artifacts, outcome or data changed.
///
/// Fails without changing `run` when finishing would leave it with no next step.
///
/// Returns the IDs of newly `Ready` downstream nodes.
#[allow(clippy::too_many_arguments)]
pub fn complete_node(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    work_item: &IcmWorkItem,
    tasks: &[ManagedTask],
    node_id: &str,
    expected_attempt: u32,
    input: CompleteNodeInput,
    artifact_digests: &BTreeMap<String, String>,
    now: DateTime<Utc>,
) -> Result<Vec<String>> {
    complete_node_with_trunks(
        run,
        wf,
        work_item,
        tasks,
        None,
        node_id,
        expected_attempt,
        input,
        artifact_digests,
        now,
    )
}

/// Variant of [`complete_node`] that also supplies live per-repository trunk
/// states so outgoing `trunks.all_integrated` conditions evaluate accurately.
#[allow(clippy::too_many_arguments)]
pub fn complete_node_with_trunks(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    work_item: &IcmWorkItem,
    tasks: &[ManagedTask],
    trunks: Option<&BTreeMap<String, TrunkState>>,
    node_id: &str,
    expected_attempt: u32,
    input: CompleteNodeInput,
    artifact_digests: &BTreeMap<String, String>,
    now: DateTime<Utc>,
) -> Result<Vec<String>> {
    let node = find_node(wf, node_id)?;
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

    validate_outputs_and_tasks(run, node, exec, tasks, artifact_digests)?;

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
        recompute_run_status(run, wf);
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
    finish_node(
        run,
        wf,
        work_item,
        tasks,
        trunks,
        idx,
        finished,
        &artifact_exists,
        now,
    )
}

/// Marks `finished` as completed, activates what follows it, and commits the
/// result to `run` only when the run still has a way forward.
#[allow(clippy::too_many_arguments)]
fn finish_node(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    work_item: &IcmWorkItem,
    tasks: &[ManagedTask],
    trunks: Option<&BTreeMap<String, TrunkState>>,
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
        wf,
        work_item,
        tasks,
        trunks,
        &node_id,
        result,
        governance_state,
        artifact_exists,
        now,
    );
    next.updated_at = now;
    recompute_run_status(&mut next, wf);
    ensure_way_forward(&next, wf, &node_id, trunks)?;

    *run = next;
    Ok(newly_ready)
}

/// Refuses a transition that leaves an unfinished run with nothing to work on,
/// which happens when no condition on the way out of `node_id` is met.
fn ensure_way_forward(
    run: &WorkflowRun,
    wf: &WorkflowDef,
    node_id: &str,
    trunks: Option<&BTreeMap<String, TrunkState>>,
) -> Result<()> {
    let is_open = |status: NodeExecStatus| {
        matches!(
            status,
            NodeExecStatus::Ready
                | NodeExecStatus::Blocked
                | NodeExecStatus::Running
                | NodeExecStatus::WaitingHuman
                | NodeExecStatus::AwaitingApproval
        )
    };
    let has_open_step = wf.nodes.iter().any(|node| {
        run.latest_execution(&node.id)
            .is_some_and(|exec| is_open(exec.status))
    });
    if run.status != RunStatus::Active || has_open_step {
        return Ok(());
    }

    let edges = wf.outgoing_forward_edges(node_id);
    let unmet: Vec<String> = edges
        .iter()
        .map(|edge| match edge.label.as_deref() {
            Some(label) if !label.trim().is_empty() => format!("'{}' ({label})", edge.to),
            _ => format!("'{}'", edge.to),
        })
        .collect();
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
            let repos: Vec<&str> = trunks
                .into_iter()
                .flat_map(BTreeMap::values)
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

/// Records a governance decision bound to `(expected_attempt, expected_candidate_digest)`.
///
/// Every decision must name the submission it is about. Approving also requires
/// the artifacts to be exactly the submitted ones and re-validates outputs,
/// internal tasks and managed tasks like [`complete_node`]. Rejecting or sending
/// back never does, so a submission whose documents changed can still be turned
/// down. `NodeResult.outcome` and `NodeResult.data` are never mutated.
///
/// Note: when `record.decision` is `RevisionRequested`, this function updates
/// the graph state inside `run` (epoch bump, superseding, edge reset, new
/// target attempt); callers that also hold mutable `ManagedTask`s and
/// `RunExecutionState` should invoke [`request_revision`] directly or reconcile
/// tasks/trunks afterward.
#[allow(clippy::too_many_arguments)]
pub fn approve_node(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    work_item: &IcmWorkItem,
    tasks: &[ManagedTask],
    node_id: &str,
    expected_attempt: u32,
    expected_candidate_digest: &str,
    current_artifact_digests: &BTreeMap<String, String>,
    record: ApprovalRecord,
    artifact_exists: &dyn Fn(&str) -> bool,
    now: DateTime<Utc>,
) -> Result<Vec<String>> {
    approve_node_with_trunks(
        run,
        wf,
        work_item,
        tasks,
        None,
        node_id,
        expected_attempt,
        expected_candidate_digest,
        current_artifact_digests,
        record,
        artifact_exists,
        now,
    )
}

/// Variant of [`approve_node`] that also supplies live per-repository trunk
/// states so outgoing `trunks.all_integrated` conditions evaluate accurately.
#[allow(clippy::too_many_arguments)]
pub fn approve_node_with_trunks(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    work_item: &IcmWorkItem,
    tasks: &[ManagedTask],
    trunks: Option<&BTreeMap<String, TrunkState>>,
    node_id: &str,
    expected_attempt: u32,
    expected_candidate_digest: &str,
    current_artifact_digests: &BTreeMap<String, String>,
    record: ApprovalRecord,
    artifact_exists: &dyn Fn(&str) -> bool,
    now: DateTime<Utc>,
) -> Result<Vec<String>> {
    let node = find_node(wf, node_id)?;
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
    if record.candidate_digest != expected_candidate_digest {
        return Err(IcmError::ContractViolation(format!(
            "approval record candidate_digest '{}' does not match expected '{expected_candidate_digest}'",
            record.candidate_digest
        )));
    }

    if let Some(submitted) = &exec.result {
        if submitted.candidate_digest != expected_candidate_digest {
            return Err(IcmError::ContractViolation(format!(
                "stored candidate_digest '{}' does not match expected '{expected_candidate_digest}'",
                submitted.candidate_digest
            )));
        }
    }

    match &record.decision {
        decision @ (ApprovalDecision::Approved | ApprovalDecision::Rejected) => {
            let governance_state = if matches!(decision, ApprovalDecision::Approved) {
                ensure_submission_unchanged(
                    exec,
                    expected_candidate_digest,
                    current_artifact_digests,
                )?;
                validate_outputs_and_tasks(run, node, exec, tasks, current_artifact_digests)?;
                GovernanceState::Approved
            } else {
                GovernanceState::Rejected
            };
            let mut finished = exec.clone();
            finished.approvals.push(record);
            finished.governance_state = governance_state;
            finish_node(
                run,
                wf,
                work_item,
                tasks,
                trunks,
                idx,
                finished,
                artifact_exists,
                now,
            )
        }
        ApprovalDecision::RevisionRequested {
            target_node_id,
            reason,
        } => {
            let target_id = target_node_id.clone();
            let rev_reason = reason.clone();
            let actor_id = record.actor_id.clone();
            validate_revision_authorized(wf, node, node_id, &target_id)?;

            let exec = execution_at_mut(run, idx)?;
            exec.approvals.push(record);
            exec.governance_state = GovernanceState::RevisionRequested;

            let _new_attempt = apply_revision_graph(
                run,
                wf,
                node_id,
                expected_attempt,
                &target_id,
                rev_reason,
                actor_id,
                now,
            )?;
            run.updated_at = now;
            recompute_run_status(run, wf);
            Ok(vec![target_id])
        }
    }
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

/// Retries a `Failed` or `Blocked` node in the **same `epoch`** by appending
/// a fresh `Ready` attempt (`prev + 1`) without superseding downstream nodes.
/// Downstream joins that failed because of this node wait for it again.
pub fn retry_node(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    node_id: &str,
    expected_attempt: u32,
    now: DateTime<Utc>,
) -> Result<u32> {
    let node = find_node(wf, node_id)?;
    let idx = check_expected_attempt(run, node_id, expected_attempt)?;
    let status = execution_at(run, idx)?.status;
    if !matches!(status, NodeExecStatus::Failed | NodeExecStatus::Blocked) {
        return Err(IcmError::InvalidTransition(format!(
            "cannot retry node '{node_id}' from status {status:?}; only Failed or Blocked allowed"
        )));
    }

    let new_attempt = expected_attempt + 1;
    let exec = make_execution(node, new_attempt, run.epoch, NodeExecStatus::Ready, None);
    run.executions.push(exec);
    reopen_failed_downstream_joins(run, wf, node_id);
    run.updated_at = now;
    recompute_run_status(run, wf);
    Ok(new_attempt)
}

fn reopen_failed_downstream_joins(run: &mut WorkflowRun, wf: &WorkflowDef, node_id: &str) {
    for id in forward_descendants(wf, node_id) {
        if !wf
            .node(&id)
            .is_some_and(|node| matches!(node.kind, NodeKind::Join { .. }))
        {
            continue;
        }
        let Some(join) = run.latest_execution_mut(&id) else {
            continue;
        };
        if join.status == NodeExecStatus::Failed {
            join.status = NodeExecStatus::Pending;
            join.blocked_reason = None;
            join.completed_at = None;
        }
    }
}

/// Reopens a `Completed` node in the **same `epoch`** when no downstream work
/// (`Task`, `Approval`, or `End`) has started or completed yet. Marks the
/// previous completed attempt as `Superseded` (preserving its artifacts for
/// audit history), reverts unstarted downstream nodes and intermediate
/// completed structural routers (`Decision`/`Split`/`Join`) back to `Pending`,
/// and appends a fresh `Ready` attempt (`expected_attempt + 1`).
pub fn reopen_completed_node(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    node_id: &str,
    expected_attempt: u32,
    now: DateTime<Utc>,
) -> Result<u32> {
    let node = find_node(wf, node_id)?;
    if matches!(node.kind, NodeKind::Start | NodeKind::End) {
        return Err(IcmError::InvalidTransition(format!(
            "cannot reopen structural node '{node_id}'"
        )));
    }
    let idx = check_expected_attempt(run, node_id, expected_attempt)?;
    let status = execution_at(run, idx)?.status;
    if status != NodeExecStatus::Completed {
        return Err(IcmError::InvalidTransition(format!(
            "cannot reopen node '{node_id}' from status {status:?}; only Completed allowed"
        )));
    }

    let descendants = forward_descendants(wf, node_id);
    for desc_id in &descendants {
        let Some(latest) = run.latest_execution(desc_id) else {
            continue;
        };
        let is_router = wf.node(desc_id).is_some_and(|n| {
            matches!(
                n.kind,
                NodeKind::Decision | NodeKind::Split | NodeKind::Join { .. }
            )
        });
        let blocks = match latest.status {
            NodeExecStatus::Completed => !is_router,
            NodeExecStatus::Running
            | NodeExecStatus::WaitingHuman
            | NodeExecStatus::AwaitingApproval
            | NodeExecStatus::Failed
            | NodeExecStatus::Blocked => true,
            _ => false,
        };
        if blocks {
            return Err(IcmError::InvalidTransition(format!(
                "cannot reopen '{node_id}' because downstream node '{desc_id}' is already {:?}; ask the active stage to propose a rewind",
                latest.status
            )));
        }
    }

    let prev = execution_at_mut(run, idx)?;
    prev.status = NodeExecStatus::Superseded;
    prev.cancel_reason = Some(CancelReason::Superseded);

    for edge in &wf.edges {
        if edge.kind == EdgeKind::Forward
            && (edge.from == node_id || descendants.contains(&edge.from))
        {
            run.edge_states.insert(edge.id.clone(), EdgeState::Pending);
        }
    }
    for desc_id in &descendants {
        if let Some(latest) = run.latest_execution_mut(desc_id) {
            if matches!(
                latest.status,
                NodeExecStatus::Ready | NodeExecStatus::Skipped | NodeExecStatus::Completed
            ) {
                latest.status = NodeExecStatus::Pending;
                latest.blocked_reason = None;
                latest.completed_at = None;
            }
        }
    }

    let new_attempt = expected_attempt + 1;
    run.executions.push(make_execution(
        node,
        new_attempt,
        run.epoch,
        NodeExecStatus::Ready,
        None,
    ));
    run.updated_at = now;
    recompute_run_status(run, wf);
    Ok(new_attempt)
}

/// Fails a non-terminal node attempt and immediately re-evaluates downstream joins.
pub fn fail_node(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    node_id: &str,
    expected_attempt: u32,
    reason: String,
    now: DateTime<Utc>,
) -> Result<()> {
    let _ = find_node(wf, node_id)?;
    let idx = check_expected_attempt(run, node_id, expected_attempt)?;
    let status = execution_at(run, idx)?.status;
    if status.is_terminal() {
        return Err(IcmError::InvalidTransition(format!(
            "cannot fail terminal node '{node_id}' ({status:?})"
        )));
    }

    let exec = execution_at_mut(run, idx)?;
    exec.status = NodeExecStatus::Failed;
    exec.blocked_reason = Some(reason);
    exec.completed_at = Some(now);

    reevaluate_downstream_joins_after_failure(run, wf, node_id, now);
    run.updated_at = now;
    recompute_run_status(run, wf);
    Ok(())
}

/// Cancels a non-terminal node attempt with [`CancelReason::UserCancelled`]
/// and immediately re-evaluates downstream joins.
pub fn cancel_node(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    node_id: &str,
    expected_attempt: u32,
    now: DateTime<Utc>,
) -> Result<()> {
    let _ = find_node(wf, node_id)?;
    let idx = check_expected_attempt(run, node_id, expected_attempt)?;
    let status = execution_at(run, idx)?.status;
    if status.is_terminal() {
        return Err(IcmError::InvalidTransition(format!(
            "cannot cancel terminal node '{node_id}' ({status:?})"
        )));
    }

    let exec = execution_at_mut(run, idx)?;
    exec.status = NodeExecStatus::Cancelled;
    exec.cancel_reason = Some(CancelReason::UserCancelled);
    exec.completed_at = Some(now);

    reevaluate_downstream_joins_after_failure(run, wf, node_id, now);
    run.updated_at = now;
    recompute_run_status(run, wf);
    Ok(())
}

/// Rewinds execution to an authorized ancestor `target_node_id`, incrementing
/// `run.epoch`, superseding `target_node_id` and its forward descendants
/// (preserving unaffected ancestors and independent parallel branches), marking
/// managed tasks affected via **either origin OR executor** as
/// [`ManagedTaskStatus::ReconciliationRequired`], and recording already-merged
/// trunk commits in `run.reconciliation_items`.
#[allow(clippy::too_many_arguments)]
pub fn request_revision(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    tasks: &mut [ManagedTask],
    exec_state: &RunExecutionState,
    from_node_id: &str,
    expected_attempt: u32,
    target_node_id: &str,
    reason: String,
    actor_id: String,
    now: DateTime<Utc>,
) -> Result<u32> {
    let from_node = find_node(wf, from_node_id)?;
    let _ = check_expected_attempt(run, from_node_id, expected_attempt)?;
    validate_revision_authorized(wf, from_node, from_node_id, target_node_id)?;

    let mut affected = forward_descendants(wf, target_node_id);
    affected.insert(target_node_id.to_owned());

    let new_epoch = run.epoch + 1;

    // Identify and mark affected managed tasks (origin OR executor OR exec_state record).
    let mut known_task_ids = BTreeSet::new();
    let mut affected_task_ids = BTreeSet::new();
    for task in tasks.iter_mut() {
        known_task_ids.insert(task.meta.id.clone());
        let origin_affected = affected.contains(&task.meta.origin_node_id);
        let executor_affected = task
            .meta
            .executor_node_id
            .as_deref()
            .is_some_and(|e| affected.contains(e));
        let exec_record_affected = exec_state
            .tasks
            .get(&task.meta.id)
            .and_then(|rec| rec.executor_node_id.as_deref())
            .is_some_and(|e| affected.contains(e));

        if origin_affected || executor_affected || exec_record_affected {
            affected_task_ids.insert(task.meta.id.clone());
            if task.meta.status != ManagedTaskStatus::Cancelled {
                task.meta.status = ManagedTaskStatus::ReconciliationRequired;
                task.meta.retained_in_epoch = None;
                task.meta.updated_at = now;
            }
        }
    }

    // Record merged trunk commits belonging to affected (or untracked) tasks.
    for (repo, trunk) in &exec_state.trunks {
        for merged_task_id in &trunk.merged_tasks {
            let is_affected_or_unknown = affected_task_ids.contains(merged_task_id)
                || !known_task_ids.contains(merged_task_id);
            if is_affected_or_unknown {
                run.reconciliation_items.push(ReconciliationItem {
                    id: format!("reconcile-e{new_epoch}-{repo}-{merged_task_id}"),
                    epoch: new_epoch,
                    kind: "merged_commit".to_owned(),
                    description: format!(
                        "Task '{merged_task_id}' was already merged into trunk '{}' (repo '{repo}') before revision to '{target_node_id}'",
                        trunk.trunk_branch
                    ),
                    resolved: false,
                    resolution_note: None,
                    resolved_by: None,
                });
            }
        }
    }

    let new_attempt = apply_revision_graph(
        run,
        wf,
        from_node_id,
        expected_attempt,
        target_node_id,
        reason,
        actor_id,
        now,
    )?;
    run.updated_at = now;
    recompute_run_status(run, wf);
    Ok(new_attempt)
}

/// Marks a post-rewind [`ReconciliationItem`] as resolved with actor provenance.
pub fn resolve_reconciliation(
    run: &mut WorkflowRun,
    item_id: &str,
    actor_id: &str,
    note: String,
    now: DateTime<Utc>,
) -> Result<()> {
    let item = run
        .reconciliation_items
        .iter_mut()
        .find(|i| i.id == item_id)
        .ok_or_else(|| IcmError::NotFound(format!("reconciliation item '{item_id}' not found")))?;
    if item.resolved {
        return Err(IcmError::InvalidTransition(format!(
            "reconciliation item '{item_id}' is already resolved"
        )));
    }
    item.resolved = true;
    item.resolution_note = Some(note);
    item.resolved_by = Some(actor_id.to_owned());
    run.updated_at = now;
    Ok(())
}

/// Recomputes [`WorkflowRun::status`] strictly over each node's latest execution.
///
/// `RunStatus::Completed` is reached **only** when:
/// - at least one `End` node's latest execution is `Completed`,
/// - zero nodes have a blocking latest execution (`Ready | Blocked | Running |
///   WaitingHuman | AwaitingApproval | Failed | Superseded`, reachable `Pending`,
///   or `Cancelled { reason: UserCancelled }`), and
/// - zero `reconciliation_items` are unresolved.
///
/// Historical replaced `Failed` / `Superseded` / `Cancelled` attempts never block completion.
pub fn recompute_run_status(run: &mut WorkflowRun, wf: &WorkflowDef) {
    let mut end_completed = false;
    let mut waiting_human = false;
    let mut has_failed = false;
    let mut has_in_flight = false;
    let mut has_blocking = false;
    let mut has_user_cancelled = false;

    let reachable_pending = compute_reachable_pending(run, wf);

    for node in &wf.nodes {
        let Some(latest) = run.latest_execution(&node.id) else {
            has_blocking = true;
            continue;
        };

        if matches!(node.kind, NodeKind::End) && latest.status == NodeExecStatus::Completed {
            end_completed = true;
        }

        match latest.status {
            NodeExecStatus::WaitingHuman | NodeExecStatus::AwaitingApproval => {
                waiting_human = true;
                has_in_flight = true;
                has_blocking = true;
            }
            NodeExecStatus::Ready | NodeExecStatus::Blocked | NodeExecStatus::Running => {
                has_in_flight = true;
                has_blocking = true;
            }
            NodeExecStatus::Failed => {
                has_failed = true;
                has_blocking = true;
            }
            NodeExecStatus::Superseded => {
                has_blocking = true;
            }
            NodeExecStatus::Pending => {
                if reachable_pending.contains(&node.id) {
                    has_blocking = true;
                }
            }
            NodeExecStatus::Cancelled => {
                if matches!(
                    latest.cancel_reason,
                    Some(CancelReason::UserCancelled) | None
                ) {
                    has_user_cancelled = true;
                    has_blocking = true;
                }
            }
            NodeExecStatus::Completed | NodeExecStatus::Skipped => {}
        }
    }

    let has_unresolved_reconciliation = run.reconciliation_items.iter().any(|r| !r.resolved);

    run.status = if end_completed && !has_blocking && !has_unresolved_reconciliation {
        RunStatus::Completed
    } else if waiting_human || (end_completed && has_unresolved_reconciliation && !has_failed) {
        RunStatus::WaitingHuman
    } else if has_failed && !has_in_flight {
        RunStatus::Failed
    } else if has_user_cancelled && !has_in_flight && !end_completed && !has_failed {
        RunStatus::Cancelled
    } else {
        RunStatus::Active
    };
}

// ============================================================================
// Internal helpers
// ============================================================================

fn find_node<'a>(wf: &'a WorkflowDef, node_id: &str) -> Result<&'a NodeDef> {
    wf.node(node_id).ok_or_else(|| {
        IcmError::NotFound(format!(
            "node '{node_id}' not found in workflow '{}'",
            wf.id
        ))
    })
}

fn check_expected_attempt(
    run: &WorkflowRun,
    node_id: &str,
    expected_attempt: u32,
) -> Result<usize> {
    let (idx, current) = run
        .executions
        .iter()
        .enumerate()
        .filter(|(_, e)| e.node_id == node_id)
        .max_by_key(|(_, e)| e.attempt)
        .map(|(i, e)| (i, e.attempt))
        .ok_or_else(|| IcmError::NotFound(format!("execution not found for node '{node_id}'")))?;
    if current != expected_attempt {
        return Err(IcmError::StaleAttempt {
            node_id: node_id.to_owned(),
            expected: expected_attempt,
            current,
        });
    }
    Ok(idx)
}

fn execution_at(run: &WorkflowRun, idx: usize) -> Result<&NodeExecution> {
    run.executions
        .get(idx)
        .ok_or_else(|| IcmError::NotFound("node execution index out of bounds".to_owned()))
}

fn execution_at_mut(run: &mut WorkflowRun, idx: usize) -> Result<&mut NodeExecution> {
    run.executions
        .get_mut(idx)
        .ok_or_else(|| IcmError::NotFound("node execution index out of bounds".to_owned()))
}

fn make_execution(
    node: &NodeDef,
    attempt: u32,
    epoch: u32,
    status: NodeExecStatus,
    revision_reason: Option<String>,
) -> NodeExecution {
    let internal_tasks: Vec<InternalTask> = node
        .task_policy
        .internal_tasks
        .iter()
        .map(|tpl| InternalTask {
            id: tpl.id.clone(),
            title: tpl.title.clone(),
            required: tpl.required,
            allow_waiver: tpl.allow_waiver,
            status: InternalTaskStatus::Pending,
            waiver_reason: None,
            waived_by: None,
            updated_at: None,
        })
        .collect();

    NodeExecution {
        node_id: node.id.clone(),
        attempt,
        epoch,
        status,
        cancel_reason: None,
        blocked_reason: None,
        governance_state: GovernanceState::NotRequired,
        internal_tasks,
        result: None,
        approvals: Vec::new(),
        revision_reason,
        started_at: None,
        completed_at: None,
    }
}

fn any_latest_in_human_wait(run: &WorkflowRun) -> bool {
    let node_ids: BTreeSet<&str> = run.executions.iter().map(|e| e.node_id.as_str()).collect();
    node_ids.into_iter().any(|nid| {
        run.latest_execution(nid).is_some_and(|e| {
            matches!(
                e.status,
                NodeExecStatus::WaitingHuman | NodeExecStatus::AwaitingApproval
            )
        })
    })
}

fn is_empty_digest(digest: &str) -> bool {
    let stripped = digest.strip_prefix("sha256:").unwrap_or(digest);
    stripped.is_empty() || stripped.eq_ignore_ascii_case(EMPTY_SHA256_HEX)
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

fn validate_revision_authorized(
    wf: &WorkflowDef,
    from_node: &NodeDef,
    from_node_id: &str,
    target_node_id: &str,
) -> Result<()> {
    let _ = find_node(wf, target_node_id)?;
    if from_node_id == target_node_id {
        return Err(IcmError::InvalidTransition(format!(
            "cannot revise node '{from_node_id}' to itself; use retry_node instead"
        )));
    }

    let declared_edge = wf
        .edges
        .iter()
        .any(|e| e.kind == EdgeKind::Revision && e.from == from_node_id && e.to == target_node_id);
    if declared_edge {
        return Ok(());
    }

    if from_node.governance.allow_unlisted_ancestor_revision
        && forward_ancestors(wf, from_node_id).contains(target_node_id)
    {
        return Ok(());
    }

    Err(IcmError::InvalidTransition(format!(
        "revision from '{from_node_id}' to '{target_node_id}' is not authorized"
    )))
}

#[allow(clippy::too_many_arguments)]
fn apply_revision_graph(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    from_node_id: &str,
    from_attempt: u32,
    target_node_id: &str,
    reason: String,
    actor_id: String,
    now: DateTime<Utc>,
) -> Result<u32> {
    let target_node = find_node(wf, target_node_id)?;
    let mut affected = forward_descendants(wf, target_node_id);
    affected.insert(target_node_id.to_owned());

    run.epoch += 1;
    let new_epoch = run.epoch;

    // Supersede only each affected node's latest execution so older historical
    // attempts (e.g. an earlier Failed attempt) remain immutable for audit history.
    for node_id in &affected {
        if let Some(latest) = run.latest_execution_mut(node_id) {
            if latest.status != NodeExecStatus::Superseded {
                latest.status = NodeExecStatus::Superseded;
                latest.cancel_reason = Some(CancelReason::Superseded);
            }
        }
    }

    // Reset forward edges originating from affected nodes to Pending.
    for edge in &wf.edges {
        if edge.kind == EdgeKind::Forward && affected.contains(&edge.from) {
            run.edge_states.insert(edge.id.clone(), EdgeState::Pending);
        }
    }

    let prev_attempt = run
        .latest_execution(target_node_id)
        .map_or(0, |e| e.attempt);
    let new_attempt = prev_attempt + 1;
    run.executions.push(make_execution(
        target_node,
        new_attempt,
        new_epoch,
        NodeExecStatus::Ready,
        Some(reason.clone()),
    ));
    run.revisions.push(RevisionRecord {
        epoch: new_epoch,
        from_node_id: from_node_id.to_owned(),
        from_attempt,
        target_node_id: target_node_id.to_owned(),
        new_attempt,
        reason,
        actor_id,
        requested_at: now,
    });

    Ok(new_attempt)
}

fn collect_completed_artifacts(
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

fn expr_references_governance_decision(expr: &ConditionExpr) -> bool {
    match expr {
        ConditionExpr::Always | ConditionExpr::ArtifactExists { .. } => false,
        ConditionExpr::Compare { field, .. } => field == "governance.decision",
        ConditionExpr::All { conditions } | ConditionExpr::Any { conditions } => {
            conditions.iter().any(expr_references_governance_decision)
        }
        ConditionExpr::Not { condition } => expr_references_governance_decision(condition),
    }
}

fn edge_matches(edge: &EdgeDef, ctx: &EvalContext<'_>) -> bool {
    match &edge.condition {
        None => true,
        Some(expr) => evaluate_condition(expr, ctx),
    }
}

fn edge_matches_rejection(edge: &EdgeDef, ctx: &EvalContext<'_>) -> bool {
    if edge.is_default {
        return false;
    }
    let Some(expr) = &edge.condition else {
        return false;
    };
    if !expr_references_governance_decision(expr) || !evaluate_condition(expr, ctx) {
        return false;
    }
    // Verify the condition is genuinely gated on rejection and would not also
    // match under Approved or Pending (prevents compound Any bypasses).
    let approved_ctx = EvalContext {
        work_item: ctx.work_item,
        result: ctx.result,
        governance_state: GovernanceState::Approved,
        tasks: ctx.tasks,
        trunks: ctx.trunks,
        artifact_exists: ctx.artifact_exists,
    };
    let pending_ctx = EvalContext {
        work_item: ctx.work_item,
        result: ctx.result,
        governance_state: GovernanceState::Pending,
        tasks: ctx.tasks,
        trunks: ctx.trunks,
        artifact_exists: ctx.artifact_exists,
    };
    !evaluate_condition(expr, &approved_ctx) && !evaluate_condition(expr, &pending_ctx)
}

struct PropItem {
    node_id: String,
    result: Option<NodeResult>,
    governance_state: GovernanceState,
}

/// Ensures `node_id` has a non-superseded execution in the current epoch,
/// allocating `attempt = prev + 1` if its latest execution is `Superseded`.
/// Returns the index of the latest execution.
fn ensure_current_epoch_execution(
    run: &mut WorkflowRun,
    node: &NodeDef,
    initial_status: NodeExecStatus,
) -> Option<usize> {
    let latest_info = run
        .executions
        .iter()
        .enumerate()
        .filter(|(_, e)| e.node_id == node.id)
        .max_by_key(|(_, e)| e.attempt)
        .map(|(i, e)| (i, e.attempt, e.status));

    match latest_info {
        Some((_, prev_attempt, NodeExecStatus::Superseded)) => {
            let new_exec = make_execution(node, prev_attempt + 1, run.epoch, initial_status, None);
            let idx = run.executions.len();
            run.executions.push(new_exec);
            Some(idx)
        }
        Some((idx, _, _)) => Some(idx),
        None => {
            let new_exec = make_execution(node, 1, run.epoch, initial_status, None);
            let idx = run.executions.len();
            run.executions.push(new_exec);
            Some(idx)
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn propagate_from(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    work_item: &IcmWorkItem,
    tasks: &[ManagedTask],
    trunks: Option<&BTreeMap<String, TrunkState>>,
    start_node_id: &str,
    start_result: Option<NodeResult>,
    start_governance: GovernanceState,
    artifact_exists: &dyn Fn(&str) -> bool,
    now: DateTime<Utc>,
) -> Vec<String> {
    let mut newly_ready = Vec::new();
    let mut queue = VecDeque::new();
    queue.push_back(PropItem {
        node_id: start_node_id.to_owned(),
        result: start_result,
        governance_state: start_governance,
    });

    while let Some(item) = queue.pop_front() {
        let Some(node) = wf.node(&item.node_id) else {
            continue;
        };
        let outgoing = wf.outgoing_forward_edges(&item.node_id);
        if outgoing.is_empty() {
            continue;
        }

        let eval_ctx = EvalContext {
            work_item,
            result: item.result.as_ref(),
            governance_state: item.governance_state,
            tasks,
            trunks,
            artifact_exists,
        };

        let (activated, not_taken) = match node.kind {
            NodeKind::Decision => {
                // Non-default edges evaluated first in priority ASC, id ASC order.
                let mut chosen: Option<&str> = None;
                for edge in &outgoing {
                    if !edge.is_default && edge_matches(edge, &eval_ctx) {
                        chosen = Some(edge.id.as_str());
                        break;
                    }
                }
                if chosen.is_none() {
                    chosen = outgoing
                        .iter()
                        .find(|e| e.is_default)
                        .map(|e| e.id.as_str());
                }

                match chosen {
                    Some(chosen_id) => {
                        let mut act = Vec::new();
                        let mut nt = Vec::new();
                        for &edge in &outgoing {
                            if edge.id == chosen_id {
                                act.push(edge);
                            } else {
                                nt.push(edge);
                            }
                        }
                        (act, nt)
                    }
                    None => {
                        // Fail the Decision node with explicit diagnostic.
                        // Leave outgoing edges Pending (not NotTaken) so downstream joins
                        // classify this path as FailedOrCancelled rather than NotSelected.
                        if let Some(exec) = run.latest_execution_mut(&item.node_id) {
                            exec.status = NodeExecStatus::Failed;
                            exec.blocked_reason = Some(format!(
                                "NO_MATCHING_OUTGOING_EDGE: Decision node '{}' matched 0 outgoing edges and has no default fallback",
                                item.node_id
                            ));
                            exec.completed_at = Some(now);
                        }
                        reevaluate_downstream_joins_after_failure(run, wf, &item.node_id, now);
                        continue;
                    }
                }
            }
            _ if item.governance_state == GovernanceState::Rejected => {
                let mut act = Vec::new();
                let mut nt = Vec::new();
                for &edge in &outgoing {
                    if edge_matches_rejection(edge, &eval_ctx) {
                        act.push(edge);
                    } else {
                        nt.push(edge);
                    }
                }
                if act.is_empty() {
                    // No edge matches governance.decision == "rejected": fail node (keeping governance_state = Rejected).
                    // Leave outgoing edges Pending (not NotTaken) so downstream joins
                    // classify this path as FailedOrCancelled rather than NotSelected.
                    if let Some(exec) = run.latest_execution_mut(&item.node_id) {
                        exec.status = NodeExecStatus::Failed;
                        exec.blocked_reason = Some(format!(
                            "No outgoing edge matches governance.decision == \"rejected\" on node '{}'",
                            item.node_id
                        ));
                    }
                    reevaluate_downstream_joins_after_failure(run, wf, &item.node_id, now);
                    continue;
                }
                (act, nt)
            }
            NodeKind::Start | NodeKind::Split => {
                let mut act = Vec::new();
                let mut nt = Vec::new();
                for &edge in &outgoing {
                    if edge_matches(edge, &eval_ctx) {
                        act.push(edge);
                    } else {
                        nt.push(edge);
                    }
                }
                (act, nt)
            }
            _ => {
                // Task / Approval (Approved) / Join
                let has_conditional_or_default = outgoing
                    .iter()
                    .any(|e| e.is_default || e.condition.is_some());
                if !has_conditional_or_default {
                    (outgoing.clone(), Vec::new())
                } else {
                    let mut act = Vec::new();
                    let mut nt = Vec::new();
                    for &edge in &outgoing {
                        if !edge.is_default && edge_matches(edge, &eval_ctx) {
                            act.push(edge);
                        } else if !edge.is_default {
                            nt.push(edge);
                        }
                    }
                    if act.is_empty() {
                        for &edge in &outgoing {
                            if edge.is_default {
                                act.push(edge);
                            }
                        }
                    } else {
                        for &edge in &outgoing {
                            if edge.is_default {
                                nt.push(edge);
                            }
                        }
                    }
                    (act, nt)
                }
            }
        };

        for edge in not_taken {
            run.edge_states.insert(edge.id.clone(), EdgeState::NotTaken);
            handle_not_taken_target(run, wf, &edge.to, &mut queue, now);
        }

        for edge in activated {
            run.edge_states
                .insert(edge.id.clone(), EdgeState::Activated);
            handle_activated_target(
                run,
                wf,
                &edge.to,
                item.result.clone(),
                item.governance_state,
                &mut queue,
                &mut newly_ready,
                now,
            );
        }
    }

    newly_ready
}

#[allow(clippy::too_many_arguments)]
fn handle_activated_target(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    target_id: &str,
    upstream_result: Option<NodeResult>,
    upstream_governance: GovernanceState,
    queue: &mut VecDeque<PropItem>,
    newly_ready: &mut Vec<String>,
    now: DateTime<Utc>,
) {
    let Some(target) = wf.node(target_id) else {
        return;
    };

    match &target.kind {
        NodeKind::Join { policy } => {
            let policy = policy.clone();
            let Some(idx) = ensure_current_epoch_execution(run, target, NodeExecStatus::Pending)
            else {
                return;
            };
            evaluate_join(run, wf, target_id, idx, &policy, queue, now);
        }
        NodeKind::Split | NodeKind::Decision => {
            let Some(idx) = ensure_current_epoch_execution(run, target, NodeExecStatus::Pending)
            else {
                return;
            };
            let should_run = run
                .executions
                .get(idx)
                .is_some_and(|e| e.status == NodeExecStatus::Pending);
            if should_run {
                if let Some(exec) = run.executions.get_mut(idx) {
                    exec.status = NodeExecStatus::Completed;
                    exec.started_at = Some(now);
                    exec.completed_at = Some(now);
                }
                queue.push_back(PropItem {
                    node_id: target_id.to_owned(),
                    result: upstream_result,
                    governance_state: upstream_governance,
                });
            }
        }
        NodeKind::End => {
            let Some(idx) = ensure_current_epoch_execution(run, target, NodeExecStatus::Pending)
            else {
                return;
            };
            if let Some(exec) = run.executions.get_mut(idx) {
                if exec.status == NodeExecStatus::Pending {
                    exec.status = NodeExecStatus::Completed;
                    exec.started_at = Some(now);
                    exec.completed_at = Some(now);
                }
            }
        }
        NodeKind::Task | NodeKind::Approval | NodeKind::Start => {
            let Some(idx) = ensure_current_epoch_execution(run, target, NodeExecStatus::Ready)
            else {
                return;
            };
            if let Some(exec) = run.executions.get_mut(idx) {
                if exec.status == NodeExecStatus::Pending {
                    exec.status = NodeExecStatus::Ready;
                }
                if exec.status == NodeExecStatus::Ready
                    && !newly_ready.iter().any(|id| id == target_id)
                {
                    newly_ready.push(target_id.to_owned());
                }
            }
        }
    }
}

fn handle_not_taken_target(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    target_id: &str,
    queue: &mut VecDeque<PropItem>,
    now: DateTime<Utc>,
) {
    let Some(target) = wf.node(target_id) else {
        return;
    };

    if let NodeKind::Join { policy } = &target.kind {
        let policy = policy.clone();
        let Some(idx) = ensure_current_epoch_execution(run, target, NodeExecStatus::Pending) else {
            return;
        };
        evaluate_join(run, wf, target_id, idx, &policy, queue, now);
        return;
    }

    // For non-Join nodes, skip if all incoming forward edges are NotTaken.
    let incoming = wf.incoming_forward_edges(target_id);
    let all_not_taken = !incoming.is_empty()
        && incoming
            .iter()
            .all(|e| run.edge_states.get(&e.id).copied() == Some(EdgeState::NotTaken));
    if !all_not_taken {
        return;
    }

    let Some(idx) = ensure_current_epoch_execution(run, target, NodeExecStatus::Skipped) else {
        return;
    };
    let should_skip = run
        .executions
        .get(idx)
        .is_some_and(|e| matches!(e.status, NodeExecStatus::Pending | NodeExecStatus::Ready));
    if should_skip {
        if let Some(exec) = run.executions.get_mut(idx) {
            exec.status = NodeExecStatus::Skipped;
            exec.completed_at = Some(now);
        }
        skip_outgoing_edges(run, wf, target_id, queue, now);
    } else if run
        .executions
        .get(idx)
        .is_some_and(|e| e.status == NodeExecStatus::Skipped)
    {
        skip_outgoing_edges(run, wf, target_id, queue, now);
    }
}

fn skip_outgoing_edges(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    node_id: &str,
    queue: &mut VecDeque<PropItem>,
    now: DateTime<Utc>,
) {
    let outgoing = wf.outgoing_forward_edges(node_id);
    for edge in outgoing {
        if run.edge_states.get(&edge.id).copied() != Some(EdgeState::NotTaken) {
            run.edge_states.insert(edge.id.clone(), EdgeState::NotTaken);
            handle_not_taken_target(run, wf, &edge.to, queue, now);
        }
    }
}

// ============================================================================
// 4-state Join classifier & safe sibling cancellation
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BranchState {
    Succeeded,
    FailedOrCancelled,
    NotSelected,
    StillPossible,
}

fn classify_incoming_branch(run: &WorkflowRun, wf: &WorkflowDef, edge: &EdgeDef) -> BranchState {
    let edge_state = run
        .edge_states
        .get(&edge.id)
        .copied()
        .unwrap_or(EdgeState::Pending);

    match edge_state {
        EdgeState::NotTaken => BranchState::NotSelected,
        EdgeState::Activated => match run.latest_execution(&edge.from) {
            Some(exec) => match exec.status {
                NodeExecStatus::Completed => {
                    if exec.governance_state == GovernanceState::Rejected {
                        let explicit_reject_edge = edge
                            .condition
                            .as_ref()
                            .is_some_and(expr_references_governance_decision);
                        if explicit_reject_edge {
                            BranchState::Succeeded
                        } else {
                            BranchState::FailedOrCancelled
                        }
                    } else {
                        BranchState::Succeeded
                    }
                }
                NodeExecStatus::Failed | NodeExecStatus::Cancelled => {
                    BranchState::FailedOrCancelled
                }
                NodeExecStatus::Skipped => BranchState::NotSelected,
                NodeExecStatus::Superseded
                | NodeExecStatus::Pending
                | NodeExecStatus::Ready
                | NodeExecStatus::Blocked
                | NodeExecStatus::Running
                | NodeExecStatus::WaitingHuman
                | NodeExecStatus::AwaitingApproval => BranchState::StillPossible,
            },
            None => BranchState::StillPossible,
        },
        EdgeState::Pending => match run.latest_execution(&edge.from).map(|e| e.status) {
            Some(NodeExecStatus::Skipped) => BranchState::NotSelected,
            Some(NodeExecStatus::Failed | NodeExecStatus::Cancelled) => {
                BranchState::FailedOrCancelled
            }
            _ => {
                if has_viable_path_from_start(run, wf, &edge.from, false) {
                    BranchState::StillPossible
                } else if has_viable_path_from_start(run, wf, &edge.from, true) {
                    BranchState::FailedOrCancelled
                } else {
                    BranchState::NotSelected
                }
            }
        },
    }
}

/// Returns `true` if there exists a forward path from any `Start` node to
/// `target` avoiding `NotTaken` edges and `Skipped` nodes. When
/// `ignore_failures` is `false`, `Failed | Cancelled` nodes also block the path.
fn has_viable_path_from_start(
    run: &WorkflowRun,
    wf: &WorkflowDef,
    target: &str,
    ignore_failures: bool,
) -> bool {
    let node_blocked = |nid: &str| match run.latest_execution(nid).map(|e| e.status) {
        Some(NodeExecStatus::Skipped) => true,
        Some(NodeExecStatus::Failed | NodeExecStatus::Cancelled) => !ignore_failures,
        _ => false,
    };

    if node_blocked(target) {
        return false;
    }

    let mut visited = BTreeSet::new();
    let mut queue = VecDeque::new();
    for node in &wf.nodes {
        if matches!(node.kind, NodeKind::Start) && !node_blocked(&node.id) {
            if node.id == target {
                return true;
            }
            if visited.insert(node.id.as_str()) {
                queue.push_back(node.id.as_str());
            }
        }
    }

    while let Some(cur) = queue.pop_front() {
        for edge in wf.outgoing_forward_edges(cur) {
            if run.edge_states.get(&edge.id).copied() == Some(EdgeState::NotTaken) {
                continue;
            }
            if node_blocked(&edge.to) {
                continue;
            }
            if edge.to == target {
                return true;
            }
            if visited.insert(edge.to.as_str()) {
                queue.push_back(edge.to.as_str());
            }
        }
    }

    false
}

fn evaluate_join(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    join_id: &str,
    join_idx: usize,
    policy: &JoinPolicy,
    queue: &mut VecDeque<PropItem>,
    now: DateTime<Utc>,
) {
    let current_status = run.executions.get(join_idx).map(|e| e.status);
    if !matches!(
        current_status,
        Some(NodeExecStatus::Pending | NodeExecStatus::Ready)
    ) {
        return;
    }

    let incoming = wf.incoming_forward_edges(join_id);
    let mut succeeded = 0usize;
    let mut failed_or_cancelled = 0usize;
    let mut still_possible = 0usize;
    let mut uncompleted_sources = Vec::new();

    for edge in &incoming {
        match classify_incoming_branch(run, wf, edge) {
            BranchState::Succeeded => succeeded += 1,
            BranchState::FailedOrCancelled => failed_or_cancelled += 1,
            BranchState::NotSelected => {}
            BranchState::StillPossible => {
                still_possible += 1;
                uncompleted_sources.push(edge.from.clone());
            }
        }
    }

    enum JoinDecision {
        Wait,
        Fire { cancel_remaining: bool },
        Fail(String),
        Skip,
    }

    let decision = match *policy {
        JoinPolicy::AllActivated => {
            if still_possible > 0 {
                JoinDecision::Wait
            } else if failed_or_cancelled > 0 {
                JoinDecision::Fail(format!(
                    "AllActivated join '{join_id}' failed: {failed_or_cancelled} incoming branch(es) failed or cancelled"
                ))
            } else if succeeded == 0 {
                JoinDecision::Skip
            } else {
                JoinDecision::Fire {
                    cancel_remaining: false,
                }
            }
        }
        JoinPolicy::Any { cancel_remaining } => {
            if succeeded >= 1 {
                JoinDecision::Fire { cancel_remaining }
            } else if still_possible > 0 {
                JoinDecision::Wait
            } else if failed_or_cancelled > 0 {
                JoinDecision::Fail(format!(
                    "Any join '{join_id}' failed: 0 succeeded and {failed_or_cancelled} failed or cancelled"
                ))
            } else {
                JoinDecision::Skip
            }
        }
        JoinPolicy::Quorum {
            count,
            cancel_remaining,
        } => {
            if succeeded >= count {
                JoinDecision::Fire { cancel_remaining }
            } else if succeeded + still_possible >= count {
                JoinDecision::Wait
            } else if succeeded + still_possible + failed_or_cancelled >= count {
                JoinDecision::Fail(format!(
                    "Quorum({count}) join '{join_id}' cannot be satisfied: {succeeded} succeeded, {still_possible} still possible, {failed_or_cancelled} failed or cancelled"
                ))
            } else {
                JoinDecision::Skip
            }
        }
    };

    match decision {
        JoinDecision::Wait => {}
        JoinDecision::Fire { cancel_remaining } => {
            if cancel_remaining {
                cancel_exclusive_siblings(run, wf, join_id, &uncompleted_sources, now);
            }
            if let Some(exec) = run.executions.get_mut(join_idx) {
                exec.status = NodeExecStatus::Completed;
                exec.started_at = Some(now);
                exec.completed_at = Some(now);
            }
            queue.push_back(PropItem {
                node_id: join_id.to_owned(),
                result: None,
                governance_state: GovernanceState::NotRequired,
            });
        }
        JoinDecision::Fail(reason) => {
            if let Some(exec) = run.executions.get_mut(join_idx) {
                exec.status = NodeExecStatus::Failed;
                exec.blocked_reason = Some(reason);
                exec.completed_at = Some(now);
            }
            reevaluate_downstream_joins_after_failure(run, wf, join_id, now);
        }
        JoinDecision::Skip => {
            if let Some(exec) = run.executions.get_mut(join_idx) {
                exec.status = NodeExecStatus::Skipped;
                exec.completed_at = Some(now);
            }
            skip_outgoing_edges(run, wf, join_id, queue, now);
        }
    }
}

/// Cancels ONLY exclusive ancestors of `uncompleted_sources` that do not still
/// feed any other active non-sibling path, stamping [`CancelReason::JoinSatisfied`].
fn cancel_exclusive_siblings(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    join_id: &str,
    uncompleted_sources: &[String],
    now: DateTime<Utc>,
) {
    let mut candidates = BTreeSet::new();
    for src in uncompleted_sources {
        candidates.insert(src.clone());
        for anc in forward_ancestors(wf, src) {
            candidates.insert(anc);
        }
    }
    candidates.remove(join_id);
    for desc in forward_descendants(wf, join_id) {
        candidates.remove(&desc);
    }

    // Co-reachability fixed point: a non-terminal candidate is cancelable iff
    // every non-NotTaken outgoing edge leads to join_id, a Skipped node, or
    // another cancelable node.
    let mut cancelable = BTreeSet::new();
    loop {
        let mut added = false;
        for cand in &candidates {
            if cancelable.contains(cand) {
                continue;
            }
            let Some(latest) = run.latest_execution(cand) else {
                continue;
            };
            if latest.status.is_terminal() {
                continue;
            }
            let outgoing = wf.outgoing_forward_edges(cand);
            if outgoing.is_empty() {
                continue;
            }
            let all_exclusive = outgoing.iter().all(|e| {
                if run.edge_states.get(&e.id).copied() == Some(EdgeState::NotTaken) {
                    return true;
                }
                if e.to == join_id || cancelable.contains(&e.to) {
                    return true;
                }
                run.latest_execution(&e.to)
                    .is_some_and(|ex| ex.status == NodeExecStatus::Skipped)
            });
            if all_exclusive && cancelable.insert(cand.clone()) {
                added = true;
            }
        }
        if !added {
            break;
        }
    }

    for node_id in cancelable {
        if let Some(exec) = run.latest_execution_mut(&node_id) {
            exec.status = NodeExecStatus::Cancelled;
            exec.cancel_reason = Some(CancelReason::JoinSatisfied);
            exec.completed_at = Some(now);
        }
    }
}

/// Immediately re-evaluates all downstream `Join` nodes after `failed_node_id`
/// transitions to `Failed` or `Cancelled`.
fn reevaluate_downstream_joins_after_failure(
    run: &mut WorkflowRun,
    wf: &WorkflowDef,
    failed_node_id: &str,
    now: DateTime<Utc>,
) {
    let descendants = forward_descendants(wf, failed_node_id);
    let mut join_ids = VecDeque::new();
    for node in &wf.nodes {
        if descendants.contains(&node.id) && matches!(node.kind, NodeKind::Join { .. }) {
            join_ids.push_back(node.id.clone());
        }
    }

    let mut queue = VecDeque::new();
    while let Some(join_id) = join_ids.pop_front() {
        let Some(node) = wf.node(&join_id) else {
            continue;
        };
        let NodeKind::Join { policy } = &node.kind else {
            continue;
        };
        let policy = policy.clone();
        let Some(idx) = run
            .executions
            .iter()
            .enumerate()
            .filter(|(_, e)| e.node_id == join_id)
            .max_by_key(|(_, e)| e.attempt)
            .map(|(i, _)| i)
        else {
            continue;
        };
        evaluate_join(run, wf, &join_id, idx, &policy, &mut queue, now);
    }
}

fn compute_reachable_pending(run: &WorkflowRun, wf: &WorkflowDef) -> BTreeSet<String> {
    let mut visited = BTreeSet::new();
    let mut queue = VecDeque::new();

    for node in &wf.nodes {
        if let Some(latest) = run.latest_execution(&node.id) {
            if matches!(
                latest.status,
                NodeExecStatus::Completed
                    | NodeExecStatus::Ready
                    | NodeExecStatus::Blocked
                    | NodeExecStatus::Running
                    | NodeExecStatus::WaitingHuman
                    | NodeExecStatus::AwaitingApproval
                    | NodeExecStatus::Superseded
            ) && visited.insert(node.id.clone())
            {
                queue.push_back(node.id.clone());
            }
        }
    }

    let mut reachable_pending = BTreeSet::new();
    while let Some(cur) = queue.pop_front() {
        for edge in wf.outgoing_forward_edges(&cur) {
            if run.edge_states.get(&edge.id).copied() == Some(EdgeState::NotTaken) {
                continue;
            }
            if let Some(latest) = run.latest_execution(&edge.to) {
                match latest.status {
                    NodeExecStatus::Pending => {
                        reachable_pending.insert(edge.to.clone());
                        if visited.insert(edge.to.clone()) {
                            queue.push_back(edge.to.clone());
                        }
                    }
                    NodeExecStatus::Failed
                    | NodeExecStatus::Cancelled
                    | NodeExecStatus::Skipped => {}
                    _ => {
                        if visited.insert(edge.to.clone()) {
                            queue.push_back(edge.to.clone());
                        }
                    }
                }
            }
        }
    }

    reachable_pending
}

// ============================================================================
// Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{
        AuthorityEnforcement, ConditionOp, ExecutionProfile, GovernanceSpec, InternalTaskTemplate,
        ManagedTaskMeta, ManagedTaskPolicy, ManagedTaskPriority, NodeContextSpec, ParticipantSpec,
        PolicyScope, TaskExecRecord, TaskExecStatus, TaskPolicy,
    };
    use crate::model::{TrunkVerification, VerificationOutcome};
    use serde_json::json;

    fn ts(s: &str) -> DateTime<Utc> {
        s.parse().expect("valid timestamp")
    }

    fn t0() -> DateTime<Utc> {
        ts("2026-12-19T12:00:00Z")
    }

    fn sample_work_item(work_type: &str) -> IcmWorkItem {
        IcmWorkItem {
            id: "WI-1".into(),
            title: "Test Work Item".into(),
            objective: "Verify runtime invariants".into(),
            work_type: work_type.into(),
            tags: vec![],
            metadata: BTreeMap::new(),
            active_run_id: Some("run-1".into()),
            created_at: t0(),
            updated_at: t0(),
        }
    }

    fn node(id: &str, kind: NodeKind) -> NodeDef {
        let participant = match kind {
            NodeKind::Approval => ParticipantSpec::Human {
                role: Some("reviewer".into()),
            },
            NodeKind::Task => ParticipantSpec::Agent {
                runner: "claude".into(),
                model: None,
                thinking_level: None,
            },
            _ => ParticipantSpec::System,
        };
        NodeDef {
            id: id.into(),
            name: id.into(),
            description: String::new(),
            instructions: String::new(),
            instruction_constraints: Vec::new(),
            kind,
            context: NodeContextSpec::default(),
            participant,
            profile: ExecutionProfile::Cognitive,
            requires_repo: false,
            targets: Vec::new(),
            automation: None,
            task_policy: TaskPolicy::default(),
            inputs: Vec::new(),
            outputs: Vec::new(),
            governance: GovernanceSpec::default(),
            board_group: None,
            assignee: None,
            position_x: 0.0,
            position_y: 0.0,
        }
    }

    fn fwd(id: &str, from: &str, to: &str) -> EdgeDef {
        EdgeDef {
            id: id.into(),
            from: from.into(),
            to: to.into(),
            kind: EdgeKind::Forward,
            label: None,
            priority: 0,
            is_default: false,
            condition: None,
        }
    }

    fn rev(id: &str, from: &str, to: &str) -> EdgeDef {
        EdgeDef {
            id: id.into(),
            from: from.into(),
            to: to.into(),
            kind: EdgeKind::Revision,
            label: None,
            priority: 0,
            is_default: false,
            condition: None,
        }
    }

    fn workflow(nodes: Vec<NodeDef>, edges: Vec<EdgeDef>) -> WorkflowDef {
        WorkflowDef {
            id: "wf-test".into(),
            scope: PolicyScope::Workspace,
            name: "Test Workflow".into(),
            description: String::new(),
            version: 1,
            nodes,
            edges,
            updated_at: Some(t0()),
        }
    }

    fn make_managed_task(
        id: &str,
        origin_node_id: &str,
        origin_attempt: u32,
        origin_epoch: u32,
        executor_node_id: Option<&str>,
        task_group: Option<&str>,
        status: ManagedTaskStatus,
    ) -> ManagedTask {
        ManagedTask {
            meta: ManagedTaskMeta {
                id: id.into(),
                title: id.into(),
                status,
                priority: ManagedTaskPriority::Medium,
                severity: crate::model::ManagedTaskSeverity::Minor,
                order: None,
                auto_work: true,
                agent_config: crate::model::ManagedTaskAgentConfig::default(),
                origin_node_id: origin_node_id.into(),
                origin_attempt,
                origin_epoch,
                executor_node_id: executor_node_id.map(str::to_owned),
                task_group: task_group.map(str::to_owned),
                target_repo: Some("api".into()),
                target_paths: vec!["src/lib.rs".into()],
                depends_on: vec![],
                retained_in_epoch: None,
                scope_exceptions: vec![],
                created_at: t0(),
                updated_at: t0(),
            },
            body: String::new(),
        }
    }

    fn resolved_input(
        node_id: &str,
        path: &str,
        required: bool,
        status: InputResolutionStatus,
    ) -> ResolvedInput {
        ResolvedInput {
            node_id: node_id.into(),
            path: path.into(),
            required,
            status,
            producer_attempt: None,
            producer_epoch: None,
            resolved_path: None,
            sha256: None,
            message: None,
        }
    }

    fn approval_record(
        attempt: u32,
        candidate_digest: &str,
        decision: ApprovalDecision,
    ) -> ApprovalRecord {
        ApprovalRecord {
            attempt,
            candidate_digest: candidate_digest.to_owned(),
            authority_enforcement: AuthorityEnforcement::AdvisoryLocal,
            actor_id: "alice".into(),
            actor_role: "reviewer".into(),
            decision,
            comment: String::new(),
            decided_at: t0(),
        }
    }

    // -------------------------------------------------------------------------
    // 1. Stale attempt guard across all mutating functions (N-01)
    // -------------------------------------------------------------------------
    #[test]
    fn stale_attempt_rejected_across_mutating_functions() {
        let wi = sample_work_item("feature");
        let wf = workflow(
            vec![
                node("start", NodeKind::Start),
                node("a", NodeKind::Task),
                node("end", NodeKind::End),
            ],
            vec![fwd("e1", "start", "a"), fwd("e2", "a", "end")],
        );
        let mut run = start_run("r1".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
        let digests = BTreeMap::new();
        let mut tasks = Vec::new();
        let exec_state = RunExecutionState::default();

        assert!(matches!(
            start_node(&mut run, &wf, "a", 99, &[], t0()),
            Err(IcmError::StaleAttempt {
                expected: 99,
                current: 1,
                ..
            })
        ));
        assert!(matches!(
            request_human_input(&mut run, "a", 2, t0()),
            Err(IcmError::StaleAttempt {
                expected: 2,
                current: 1,
                ..
            })
        ));
        assert!(matches!(
            submit_human_input(&mut run, "a", 2, t0()),
            Err(IcmError::StaleAttempt {
                expected: 2,
                current: 1,
                ..
            })
        ));
        assert!(matches!(
            update_internal_task(&mut run, "a", 2, "t1", InternalTaskStatus::Done, t0()),
            Err(IcmError::StaleAttempt {
                expected: 2,
                current: 1,
                ..
            })
        ));
        assert!(matches!(
            complete_node(
                &mut run,
                &wf,
                &wi,
                &[],
                "a",
                2,
                CompleteNodeInput::default(),
                &digests,
                t0(),
            ),
            Err(IcmError::StaleAttempt {
                expected: 2,
                current: 1,
                ..
            })
        ));
        assert!(matches!(
            approve_node(
                &mut run,
                &wf,
                &wi,
                &[],
                "a",
                2,
                "sha256:x",
                &digests,
                approval_record(2, "sha256:x", ApprovalDecision::Approved),
                &|_| false,
                t0(),
            ),
            Err(IcmError::StaleAttempt {
                expected: 2,
                current: 1,
                ..
            })
        ));
        assert!(matches!(
            retry_node(&mut run, &wf, "a", 2, t0()),
            Err(IcmError::StaleAttempt {
                expected: 2,
                current: 1,
                ..
            })
        ));
        assert!(matches!(
            fail_node(&mut run, &wf, "a", 2, "boom".into(), t0()),
            Err(IcmError::StaleAttempt {
                expected: 2,
                current: 1,
                ..
            })
        ));
        assert!(matches!(
            cancel_node(&mut run, &wf, "a", 2, t0()),
            Err(IcmError::StaleAttempt {
                expected: 2,
                current: 1,
                ..
            })
        ));
        assert!(matches!(
            request_revision(
                &mut run,
                &wf,
                &mut tasks,
                &exec_state,
                "a",
                2,
                "start",
                "fix".into(),
                "alice".into(),
                t0(),
            ),
            Err(IcmError::StaleAttempt {
                expected: 2,
                current: 1,
                ..
            })
        ));
    }

    // -------------------------------------------------------------------------
    // 2. Input contract validation at start_node (F-03)
    // -------------------------------------------------------------------------
    #[test]
    fn start_node_blocks_on_unsatisfied_inputs_and_allows_optional_or_not_taken() {
        let wi = sample_work_item("feature");
        let mut consumer = node("consumer", NodeKind::Task);
        consumer.inputs = vec![
            crate::model::ArtifactRef {
                node_id: "start".into(),
                path: "branch.md".into(),
                required: true,
                require_approved: false,
                allow_if_branch_not_taken: true,
                allow_rejected_evidence: false,
            },
            crate::model::ArtifactRef {
                node_id: "start".into(),
                path: "strict.md".into(),
                required: true,
                require_approved: false,
                allow_if_branch_not_taken: false,
                allow_rejected_evidence: false,
            },
        ];
        let wf = workflow(
            vec![
                node("start", NodeKind::Start),
                consumer,
                node("end", NodeKind::End),
            ],
            vec![fwd("e1", "start", "consumer"), fwd("e2", "consumer", "end")],
        );

        let blocking_statuses = [
            InputResolutionStatus::MissingRequired,
            InputResolutionStatus::ExcludedByPolicy,
            InputResolutionStatus::Superseded,
            InputResolutionStatus::Unapproved,
            InputResolutionStatus::RejectedProducer,
            InputResolutionStatus::ProducerNotActivated,
        ];

        for status in blocking_statuses {
            let mut run = start_run("r1".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
            let later = ts("2026-12-19T12:05:00Z");
            let err = start_node(
                &mut run,
                &wf,
                "consumer",
                1,
                &[resolved_input("start", "strict.md", true, status)],
                later,
            )
            .unwrap_err();
            assert!(matches!(err, IcmError::InputBlocked(_)));
            let exec = run.latest_execution("consumer").unwrap();
            assert_eq!(exec.status, NodeExecStatus::Blocked);
            assert!(exec.blocked_reason.is_some());
            assert_eq!(run.updated_at, later);
        }

        // Omitting declared required input `strict.md` must fail closed (InputBlocked).
        let mut run_omitted = start_run("r_omit".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
        let omit_err = start_node(
            &mut run_omitted,
            &wf,
            "consumer",
            1,
            &[resolved_input(
                "start",
                "branch.md",
                true,
                InputResolutionStatus::ProducerNotActivated,
            )],
            t0(),
        )
        .unwrap_err();
        assert!(matches!(omit_err, IcmError::InputBlocked(_)));
        let omit_exec = run_omitted.latest_execution("consumer").unwrap();
        assert_eq!(omit_exec.status, NodeExecStatus::Blocked);
        assert!(omit_exec
            .blocked_reason
            .as_deref()
            .is_some_and(|r| r.contains("strict.md") && r.contains("MissingRequired")));

        // Allowed: Resolved (including strict.md) + MissingOptional + ProducerNotActivated when allow_if_branch_not_taken=true
        let mut run = start_run("r2".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
        start_node(
            &mut run,
            &wf,
            "consumer",
            1,
            &[
                resolved_input("start", "strict.md", true, InputResolutionStatus::Resolved),
                resolved_input(
                    "start",
                    "opt.md",
                    false,
                    InputResolutionStatus::MissingOptional,
                ),
                resolved_input(
                    "start",
                    "branch.md",
                    true,
                    InputResolutionStatus::ProducerNotActivated,
                ),
            ],
            t0(),
        )
        .unwrap();
        assert_eq!(
            run.latest_execution("consumer").unwrap().status,
            NodeExecStatus::Running
        );
    }

    // -------------------------------------------------------------------------
    // 3. HumanAgent WaitingHuman <-> Running cycle
    // -------------------------------------------------------------------------
    #[test]
    fn human_input_request_and_submit_round_trip() {
        let wi = sample_work_item("feature");
        let wf = workflow(
            vec![
                node("start", NodeKind::Start),
                node("collab", NodeKind::Task),
                node("end", NodeKind::End),
            ],
            vec![fwd("e1", "start", "collab"), fwd("e2", "collab", "end")],
        );
        let mut run = start_run("r1".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
        start_node(&mut run, &wf, "collab", 1, &[], t0()).unwrap();

        request_human_input(&mut run, "collab", 1, t0()).unwrap();
        assert_eq!(
            run.latest_execution("collab").unwrap().status,
            NodeExecStatus::WaitingHuman
        );
        assert_eq!(run.status, RunStatus::WaitingHuman);

        submit_human_input(&mut run, "collab", 1, t0()).unwrap();
        assert_eq!(
            run.latest_execution("collab").unwrap().status,
            NodeExecStatus::Running
        );
        assert_eq!(run.status, RunStatus::Active);
    }

    // -------------------------------------------------------------------------
    // 4. Candidate digest determinism, tampering rejection, governance independence (F-04)
    // -------------------------------------------------------------------------
    #[test]
    fn approve_node_verifies_digest_and_preserves_result_outcome_and_data() {
        let wi = sample_work_item("feature");
        let mut draft = node("draft", NodeKind::Task);
        draft.governance.approval_required = true;
        draft.outputs.push(crate::model::ArtifactContract {
            path: "spec.md".into(),
            required: true,
            non_empty: true,
            description: String::new(),
        });

        let wf = workflow(
            vec![
                node("start", NodeKind::Start),
                draft,
                node("end", NodeKind::End),
            ],
            vec![fwd("e1", "start", "draft"), fwd("e2", "draft", "end")],
        );
        let mut run = start_run("r1".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
        start_node(&mut run, &wf, "draft", 1, &[], t0()).unwrap();

        let mut digests = BTreeMap::new();
        digests.insert("spec.md".into(), "sha256:1111".into());
        let mut data = BTreeMap::new();
        data.insert("confidence".into(), json!(0.92));

        let ready = complete_node(
            &mut run,
            &wf,
            &wi,
            &[],
            "draft",
            1,
            CompleteNodeInput {
                outcome: "proposed".into(),
                data: data.clone(),
                actor_id: Some("agent".into()),
                actor_role: None,
                summary: "Ready for review".into(),
            },
            &digests,
            t0(),
        )
        .unwrap();
        assert!(ready.is_empty());
        assert_eq!(
            run.latest_execution("draft").unwrap().status,
            NodeExecStatus::AwaitingApproval
        );
        assert_eq!(run.status, RunStatus::WaitingHuman);

        let stored_digest = run
            .latest_execution("draft")
            .unwrap()
            .result
            .as_ref()
            .unwrap()
            .candidate_digest
            .clone();

        // Tampered artifact digest must be rejected.
        let mut tampered = BTreeMap::new();
        tampered.insert("spec.md".into(), "sha256:9999".into());
        let err = approve_node(
            &mut run,
            &wf,
            &wi,
            &[],
            "draft",
            1,
            &stored_digest,
            &tampered,
            approval_record(1, &stored_digest, ApprovalDecision::Approved),
            &|_| true,
            t0(),
        )
        .unwrap_err();
        assert!(matches!(err, IcmError::ContractViolation(_)));

        // Valid approval preserves outcome & data intact and completes the run.
        approve_node(
            &mut run,
            &wf,
            &wi,
            &[],
            "draft",
            1,
            &stored_digest,
            &digests,
            approval_record(1, &stored_digest, ApprovalDecision::Approved),
            &|k| k == "draft/spec.md",
            t0(),
        )
        .unwrap();
        let exec = run.latest_execution("draft").unwrap();
        assert_eq!(exec.status, NodeExecStatus::Completed);
        assert_eq!(exec.governance_state, GovernanceState::Approved);
        assert_eq!(exec.result.as_ref().unwrap().outcome, "proposed");
        assert_eq!(exec.result.as_ref().unwrap().data, data);
        assert_eq!(run.status, RunStatus::Completed);
    }

    // -------------------------------------------------------------------------
    // 5. Rejected approval routing & missing rejection edge fallback (F-04)
    // -------------------------------------------------------------------------
    #[test]
    fn rejected_approval_routes_via_governance_decision_or_fails_without_edge() {
        let wi = sample_work_item("feature");

        // Case A: explicit governance.decision == "rejected" edge
        let mut gate_a = node("gate", NodeKind::Task);
        gate_a.governance.approval_required = true;
        let mut e_ok = fwd("e_ok", "gate", "end_ok");
        e_ok.condition = Some(ConditionExpr::Compare {
            field: "governance.decision".into(),
            op: ConditionOp::Eq,
            value: Some(json!("approved")),
        });
        let mut e_rej = fwd("e_rej", "gate", "end_rej");
        e_rej.condition = Some(ConditionExpr::Compare {
            field: "governance.decision".into(),
            op: ConditionOp::Eq,
            value: Some(json!("rejected")),
        });
        let wf_a = workflow(
            vec![
                node("start", NodeKind::Start),
                gate_a,
                node("end_ok", NodeKind::End),
                node("end_rej", NodeKind::End),
            ],
            vec![fwd("e0", "start", "gate"), e_ok, e_rej],
        );
        let mut run_a = start_run("r1".into(), &wi, &wf_a, BTreeMap::new(), t0()).unwrap();
        start_node(&mut run_a, &wf_a, "gate", 1, &[], t0()).unwrap();
        complete_node(
            &mut run_a,
            &wf_a,
            &wi,
            &[],
            "gate",
            1,
            CompleteNodeInput {
                outcome: "drafted".into(),
                ..Default::default()
            },
            &BTreeMap::new(),
            t0(),
        )
        .unwrap();
        let dig = run_a
            .latest_execution("gate")
            .unwrap()
            .result
            .as_ref()
            .unwrap()
            .candidate_digest
            .clone();
        approve_node(
            &mut run_a,
            &wf_a,
            &wi,
            &[],
            "gate",
            1,
            &dig,
            &BTreeMap::new(),
            approval_record(1, &dig, ApprovalDecision::Rejected),
            &|_| false,
            t0(),
        )
        .unwrap();
        assert_eq!(
            run_a.latest_execution("gate").unwrap().governance_state,
            GovernanceState::Rejected
        );
        assert_eq!(
            run_a.latest_execution("gate").unwrap().status,
            NodeExecStatus::Completed
        );
        assert_eq!(
            run_a
                .latest_execution("gate")
                .unwrap()
                .result
                .as_ref()
                .unwrap()
                .outcome,
            "drafted"
        );
        assert_eq!(
            run_a.latest_execution("end_rej").unwrap().status,
            NodeExecStatus::Completed
        );
        assert_eq!(
            run_a.latest_execution("end_ok").unwrap().status,
            NodeExecStatus::Skipped
        );
        assert_eq!(run_a.status, RunStatus::Completed);

        // Case B: only unconditional outgoing edge -> rejection fails the node
        let mut gate_b = node("gate", NodeKind::Task);
        gate_b.governance.approval_required = true;
        let wf_b = workflow(
            vec![
                node("start", NodeKind::Start),
                gate_b,
                node("end", NodeKind::End),
            ],
            vec![fwd("e0", "start", "gate"), fwd("e1", "gate", "end")],
        );
        let mut run_b = start_run("r2".into(), &wi, &wf_b, BTreeMap::new(), t0()).unwrap();
        start_node(&mut run_b, &wf_b, "gate", 1, &[], t0()).unwrap();
        complete_node(
            &mut run_b,
            &wf_b,
            &wi,
            &[],
            "gate",
            1,
            CompleteNodeInput {
                outcome: "drafted".into(),
                ..Default::default()
            },
            &BTreeMap::new(),
            t0(),
        )
        .unwrap();
        let dig_b = run_b
            .latest_execution("gate")
            .unwrap()
            .result
            .as_ref()
            .unwrap()
            .candidate_digest
            .clone();
        approve_node(
            &mut run_b,
            &wf_b,
            &wi,
            &[],
            "gate",
            1,
            &dig_b,
            &BTreeMap::new(),
            approval_record(1, &dig_b, ApprovalDecision::Rejected),
            &|_| false,
            t0(),
        )
        .unwrap();
        assert_eq!(
            run_b.latest_execution("gate").unwrap().status,
            NodeExecStatus::Failed
        );
        assert_eq!(
            run_b.latest_execution("gate").unwrap().governance_state,
            GovernanceState::Rejected
        );
        assert_eq!(run_b.status, RunStatus::Failed);
    }

    // -------------------------------------------------------------------------
    // 6. Required internal tasks & waiver enforcement in complete & approve (F-07)
    // -------------------------------------------------------------------------
    #[test]
    fn required_internal_tasks_block_skip_without_full_waiver_in_complete_and_approve() {
        let wi = sample_work_item("feature");
        let mut work = node("work", NodeKind::Task);
        work.governance.approval_required = true;
        work.task_policy.internal_tasks = vec![
            InternalTaskTemplate {
                id: "check".into(),
                title: "Run checks".into(),
                required: true,
                allow_waiver: false,
            },
            InternalTaskTemplate {
                id: "lint".into(),
                title: "Run lint".into(),
                required: true,
                allow_waiver: true,
            },
        ];
        let wf = workflow(
            vec![
                node("start", NodeKind::Start),
                work,
                node("end", NodeKind::End),
            ],
            vec![fwd("e0", "start", "work"), fwd("e1", "work", "end")],
        );
        let mut run = start_run("r1".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
        start_node(&mut run, &wf, "work", 1, &[], t0()).unwrap();

        // Skipping non-waivable required task fails complete_node.
        update_internal_task(
            &mut run,
            "work",
            1,
            "check",
            InternalTaskStatus::Skipped,
            t0(),
        )
        .unwrap();
        update_internal_task(&mut run, "work", 1, "lint", InternalTaskStatus::Done, t0()).unwrap();
        assert!(matches!(
            complete_node(
                &mut run,
                &wf,
                &wi,
                &[],
                "work",
                1,
                CompleteNodeInput::default(),
                &BTreeMap::new(),
                t0(),
            ),
            Err(IcmError::ContractViolation(_))
        ));

        // Done on check, Skipped on waivable lint WITHOUT waiver_reason/waived_by fails.
        update_internal_task(&mut run, "work", 1, "check", InternalTaskStatus::Done, t0()).unwrap();
        update_internal_task(
            &mut run,
            "work",
            1,
            "lint",
            InternalTaskStatus::Skipped,
            t0(),
        )
        .unwrap();
        assert!(matches!(
            complete_node(
                &mut run,
                &wf,
                &wi,
                &[],
                "work",
                1,
                CompleteNodeInput::default(),
                &BTreeMap::new(),
                t0(),
            ),
            Err(IcmError::ContractViolation(_))
        ));

        // Populate waiver_reason & waived_by -> complete_node succeeds.
        if let Some(lint) = run
            .latest_execution_mut("work")
            .unwrap()
            .internal_tasks
            .iter_mut()
            .find(|t| t.id == "lint")
        {
            lint.waiver_reason = Some("No linter for doc change".into());
            lint.waived_by = Some("alice".into());
        }
        complete_node(
            &mut run,
            &wf,
            &wi,
            &[],
            "work",
            1,
            CompleteNodeInput::default(),
            &BTreeMap::new(),
            t0(),
        )
        .unwrap();

        // Removing waiver before approve_node must fail identically!
        if let Some(lint) = run
            .latest_execution_mut("work")
            .unwrap()
            .internal_tasks
            .iter_mut()
            .find(|t| t.id == "lint")
        {
            lint.waiver_reason = None;
        }
        let dig = run
            .latest_execution("work")
            .unwrap()
            .result
            .as_ref()
            .unwrap()
            .candidate_digest
            .clone();
        assert!(matches!(
            approve_node(
                &mut run,
                &wf,
                &wi,
                &[],
                "work",
                1,
                &dig,
                &BTreeMap::new(),
                approval_record(1, &dig, ApprovalDecision::Approved),
                &|_| false,
                t0(),
            ),
            Err(IcmError::ContractViolation(_))
        ));

        // Restore waiver -> approve_node succeeds.
        if let Some(lint) = run
            .latest_execution_mut("work")
            .unwrap()
            .internal_tasks
            .iter_mut()
            .find(|t| t.id == "lint")
        {
            lint.waiver_reason = Some("Approved waiver".into());
        }
        approve_node(
            &mut run,
            &wf,
            &wi,
            &[],
            "work",
            1,
            &dig,
            &BTreeMap::new(),
            approval_record(1, &dig, ApprovalDecision::Approved),
            &|_| false,
            t0(),
        )
        .unwrap();
        assert_eq!(run.status, RunStatus::Completed);
    }

    // -------------------------------------------------------------------------
    // 7. Node-scoped managed tasks: min_tasks_required & AllDone { allow_zero_done }
    // -------------------------------------------------------------------------
    #[test]
    fn managed_task_min_count_and_all_done_scoping() {
        let wi = sample_work_item("feature");
        let mut plan = node("plan", NodeKind::Task);
        plan.task_policy.managed_tasks = Some(ManagedTaskPolicy {
            task_group: None,
            generates_tasks: true,
            executes_tasks: false,
            min_tasks_required: 1,
            max_parallel_tasks: 1,
            completion_rule: ManagedTaskCompletionRule::ExplicitComplete,
        });
        let mut be = node("be", NodeKind::Task);
        be.task_policy.managed_tasks = Some(ManagedTaskPolicy {
            task_group: Some("backend".into()),
            generates_tasks: false,
            executes_tasks: true,
            min_tasks_required: 0,
            max_parallel_tasks: 2,
            completion_rule: ManagedTaskCompletionRule::AllDone {
                allow_zero_done: false,
            },
        });
        let wf = workflow(
            vec![
                node("start", NodeKind::Start),
                plan,
                be,
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e0", "start", "plan"),
                fwd("e1", "plan", "be"),
                fwd("e2", "be", "end"),
            ],
        );
        let mut run = start_run("r1".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
        start_node(&mut run, &wf, "plan", 1, &[], t0()).unwrap();

        // Task from different attempt/epoch does NOT count toward min_tasks_required.
        let stale_origin_task = make_managed_task(
            "T-old",
            "plan",
            99,
            1,
            None,
            Some("backend"),
            ManagedTaskStatus::Open,
        );
        assert!(matches!(
            complete_node(
                &mut run,
                &wf,
                &wi,
                &[stale_origin_task],
                "plan",
                1,
                CompleteNodeInput::default(),
                &BTreeMap::new(),
                t0(),
            ),
            Err(IcmError::ContractViolation(_))
        ));

        // Retained in current epoch DOES count.
        let mut retained = make_managed_task(
            "T-ret",
            "plan",
            99,
            1,
            None,
            Some("backend"),
            ManagedTaskStatus::Done,
        );
        retained.meta.retained_in_epoch = Some(1);
        complete_node(
            &mut run,
            &wf,
            &wi,
            &[retained],
            "plan",
            1,
            CompleteNodeInput::default(),
            &BTreeMap::new(),
            t0(),
        )
        .unwrap();

        // Now test AllDone on backend node:
        start_node(&mut run, &wf, "be", 1, &[], t0()).unwrap();
        // Open task in unrelated group "frontend" must NOT block "backend".
        let fe_open = make_managed_task(
            "T-fe",
            "plan",
            1,
            1,
            None,
            Some("frontend"),
            ManagedTaskStatus::Open,
        );
        // Only Cancelled task in "backend" fails allow_zero_done = false.
        let be_cancelled = make_managed_task(
            "T-be-c",
            "plan",
            1,
            1,
            None,
            Some("backend"),
            ManagedTaskStatus::Cancelled,
        );
        assert!(matches!(
            complete_node(
                &mut run,
                &wf,
                &wi,
                &[fe_open.clone(), be_cancelled.clone()],
                "be",
                1,
                CompleteNodeInput::default(),
                &BTreeMap::new(),
                t0(),
            ),
            Err(IcmError::ContractViolation(_))
        ));

        // Adding a Done task in "backend" satisfies AllDone even with fe_open and be_cancelled present.
        let be_done = make_managed_task(
            "T-be-1",
            "plan",
            1,
            1,
            None,
            Some("backend"),
            ManagedTaskStatus::Done,
        );
        complete_node(
            &mut run,
            &wf,
            &wi,
            &[fe_open, be_cancelled, be_done],
            "be",
            1,
            CompleteNodeInput::default(),
            &BTreeMap::new(),
            t0(),
        )
        .unwrap();
        assert_eq!(run.status, RunStatus::Completed);
    }

    // -------------------------------------------------------------------------
    // 8. Decision priority ASC, id ASC, default fallback, and 0-match failure (F-06)
    // -------------------------------------------------------------------------
    #[test]
    fn decision_priority_default_and_no_match_failure() {
        let wi = sample_work_item("chore");
        let mut e_high_b = fwd("e_b", "dec", "b");
        e_high_b.priority = 1;
        e_high_b.condition = Some(ConditionExpr::Compare {
            field: "work_item.work_type".into(),
            op: ConditionOp::Eq,
            value: Some(json!("chore")),
        });
        let mut e_high_a = fwd("e_a", "dec", "a");
        e_high_a.priority = 1;
        e_high_a.condition = Some(ConditionExpr::Compare {
            field: "work_item.work_type".into(),
            op: ConditionOp::Eq,
            value: Some(json!("chore")),
        });
        let mut e_def = fwd("e_def", "dec", "def");
        e_def.priority = 0;
        e_def.is_default = true;

        let wf = workflow(
            vec![
                node("start", NodeKind::Start),
                node("dec", NodeKind::Decision),
                node("a", NodeKind::Task),
                node("b", NodeKind::Task),
                node("def", NodeKind::Task),
                node("end_a", NodeKind::End),
                node("end_b", NodeKind::End),
                node("end_def", NodeKind::End),
            ],
            vec![
                fwd("e0", "start", "dec"),
                e_high_b,
                e_high_a,
                e_def,
                fwd("ea", "a", "end_a"),
                fwd("eb", "b", "end_b"),
                fwd("ed", "def", "end_def"),
            ],
        );

        // Priority tie broken by id ASC -> e_a wins over e_b and e_def (even though e_def has priority 0!).
        let run = start_run("r1".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
        assert_eq!(
            run.latest_execution("a").unwrap().status,
            NodeExecStatus::Ready
        );
        assert_eq!(
            run.latest_execution("b").unwrap().status,
            NodeExecStatus::Skipped
        );
        assert_eq!(
            run.latest_execution("def").unwrap().status,
            NodeExecStatus::Skipped
        );

        // No non-default match -> default fires.
        let wi_other = sample_work_item("spike");
        let run_def = start_run("r2".into(), &wi_other, &wf, BTreeMap::new(), t0()).unwrap();
        assert_eq!(
            run_def.latest_execution("def").unwrap().status,
            NodeExecStatus::Ready
        );
        assert_eq!(
            run_def.latest_execution("a").unwrap().status,
            NodeExecStatus::Skipped
        );

        // No match and no default -> Decision fails with NO_MATCHING_OUTGOING_EDGE.
        let mut e_only = fwd("e_only", "dec", "a");
        e_only.condition = Some(ConditionExpr::Compare {
            field: "work_item.work_type".into(),
            op: ConditionOp::Eq,
            value: Some(json!("bug")),
        });
        let wf_no_def = workflow(
            vec![
                node("start", NodeKind::Start),
                node("dec", NodeKind::Decision),
                node("a", NodeKind::Task),
                node("end", NodeKind::End),
            ],
            vec![fwd("e0", "start", "dec"), e_only, fwd("ea", "a", "end")],
        );
        let run_fail =
            start_run("r3".into(), &wi_other, &wf_no_def, BTreeMap::new(), t0()).unwrap();
        let dec = run_fail.latest_execution("dec").unwrap();
        assert_eq!(dec.status, NodeExecStatus::Failed);
        assert!(dec
            .blocked_reason
            .as_deref()
            .is_some_and(|r| r.contains("NO_MATCHING_OUTGOING_EDGE")));
        assert_eq!(run_fail.status, RunStatus::Failed);
    }

    // -------------------------------------------------------------------------
    // 9. Any join waits when Branch A fails while Branch B is still Running (F-06, 3.1)
    // -------------------------------------------------------------------------
    #[test]
    fn any_join_waits_when_one_branch_fails_and_fires_when_other_succeeds() {
        let wi = sample_work_item("feature");
        let wf = workflow(
            vec![
                node("start", NodeKind::Start),
                node("split", NodeKind::Split),
                node("a", NodeKind::Task),
                node("b", NodeKind::Task),
                node(
                    "join",
                    NodeKind::Join {
                        policy: JoinPolicy::Any {
                            cancel_remaining: false,
                        },
                    },
                ),
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e0", "start", "split"),
                fwd("e1", "split", "a"),
                fwd("e2", "split", "b"),
                fwd("e3", "a", "join"),
                fwd("e4", "b", "join"),
                fwd("e5", "join", "end"),
            ],
        );
        let mut run = start_run("r1".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
        start_node(&mut run, &wf, "a", 1, &[], t0()).unwrap();
        start_node(&mut run, &wf, "b", 1, &[], t0()).unwrap();

        fail_node(&mut run, &wf, "a", 1, "branch a crashed".into(), t0()).unwrap();
        assert_eq!(
            run.latest_execution("join").unwrap().status,
            NodeExecStatus::Pending
        );
        assert_eq!(run.status, RunStatus::Active);

        complete_node(
            &mut run,
            &wf,
            &wi,
            &[],
            "b",
            1,
            CompleteNodeInput::default(),
            &BTreeMap::new(),
            t0(),
        )
        .unwrap();
        assert_eq!(
            run.latest_execution("join").unwrap().status,
            NodeExecStatus::Completed
        );
        assert_eq!(
            run.latest_execution("end").unwrap().status,
            NodeExecStatus::Completed
        );

        // Retrying branch A and completing it removes the last blocking Failed latest node -> run Completed.
        let new_a = retry_node(&mut run, &wf, "a", 1, t0()).unwrap();
        assert_eq!(new_a, 2);
        start_node(&mut run, &wf, "a", new_a, &[], t0()).unwrap();
        complete_node(
            &mut run,
            &wf,
            &wi,
            &[],
            "a",
            new_a,
            CompleteNodeInput::default(),
            &BTreeMap::new(),
            t0(),
        )
        .unwrap();
        assert_eq!(run.status, RunStatus::Completed);
    }

    // -------------------------------------------------------------------------
    // 10. Any join fails ONLY when Succeeded == 0 && StillPossible == 0
    // -------------------------------------------------------------------------
    #[test]
    fn any_join_fails_only_when_all_branches_dead() {
        let wi = sample_work_item("feature");
        let wf = workflow(
            vec![
                node("start", NodeKind::Start),
                node("split", NodeKind::Split),
                node("a", NodeKind::Task),
                node("b", NodeKind::Task),
                node(
                    "join",
                    NodeKind::Join {
                        policy: JoinPolicy::Any {
                            cancel_remaining: false,
                        },
                    },
                ),
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e0", "start", "split"),
                fwd("e1", "split", "a"),
                fwd("e2", "split", "b"),
                fwd("e3", "a", "join"),
                fwd("e4", "b", "join"),
                fwd("e5", "join", "end"),
            ],
        );
        let mut run = start_run("r1".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
        start_node(&mut run, &wf, "a", 1, &[], t0()).unwrap();
        start_node(&mut run, &wf, "b", 1, &[], t0()).unwrap();

        fail_node(&mut run, &wf, "a", 1, "a failed".into(), t0()).unwrap();
        assert_eq!(
            run.latest_execution("join").unwrap().status,
            NodeExecStatus::Pending
        );

        cancel_node(&mut run, &wf, "b", 1, t0()).unwrap();
        assert_eq!(
            run.latest_execution("join").unwrap().status,
            NodeExecStatus::Failed
        );
        assert_eq!(run.status, RunStatus::Failed);
    }

    // -------------------------------------------------------------------------
    // 11. Quorum join accounts for StillPossible & fails when Succeeded + StillPossible < count
    // -------------------------------------------------------------------------
    #[test]
    fn quorum_join_tracks_still_possible_and_cancels_remaining() {
        let wi = sample_work_item("feature");
        let wf = workflow(
            vec![
                node("start", NodeKind::Start),
                node("split", NodeKind::Split),
                node("a", NodeKind::Task),
                node("b", NodeKind::Task),
                node("c", NodeKind::Task),
                node(
                    "join",
                    NodeKind::Join {
                        policy: JoinPolicy::Quorum {
                            count: 2,
                            cancel_remaining: true,
                        },
                    },
                ),
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e0", "start", "split"),
                fwd("e1", "split", "a"),
                fwd("e2", "split", "b"),
                fwd("e3", "split", "c"),
                fwd("e4", "a", "join"),
                fwd("e5", "b", "join"),
                fwd("e6", "c", "join"),
                fwd("e7", "join", "end"),
            ],
        );

        // Success path: A and B complete -> Quorum(2) fires, C cancelled with JoinSatisfied -> Completed!
        let mut run = start_run("r1".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
        start_node(&mut run, &wf, "a", 1, &[], t0()).unwrap();
        start_node(&mut run, &wf, "b", 1, &[], t0()).unwrap();
        start_node(&mut run, &wf, "c", 1, &[], t0()).unwrap();

        complete_node(
            &mut run,
            &wf,
            &wi,
            &[],
            "a",
            1,
            CompleteNodeInput::default(),
            &BTreeMap::new(),
            t0(),
        )
        .unwrap();
        assert_eq!(
            run.latest_execution("join").unwrap().status,
            NodeExecStatus::Pending
        );

        complete_node(
            &mut run,
            &wf,
            &wi,
            &[],
            "b",
            1,
            CompleteNodeInput::default(),
            &BTreeMap::new(),
            t0(),
        )
        .unwrap();
        assert_eq!(
            run.latest_execution("join").unwrap().status,
            NodeExecStatus::Completed
        );
        let c_exec = run.latest_execution("c").unwrap();
        assert_eq!(c_exec.status, NodeExecStatus::Cancelled);
        assert_eq!(c_exec.cancel_reason, Some(CancelReason::JoinSatisfied));
        assert_eq!(run.status, RunStatus::Completed);

        // Failure path: A fails (still 2 possible) -> wait; B fails (only 1 possible < 2) -> fail immediately!
        let mut run2 = start_run("r2".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
        start_node(&mut run2, &wf, "a", 1, &[], t0()).unwrap();
        start_node(&mut run2, &wf, "b", 1, &[], t0()).unwrap();
        start_node(&mut run2, &wf, "c", 1, &[], t0()).unwrap();

        fail_node(&mut run2, &wf, "a", 1, "err".into(), t0()).unwrap();
        assert_eq!(
            run2.latest_execution("join").unwrap().status,
            NodeExecStatus::Pending
        );

        fail_node(&mut run2, &wf, "b", 1, "err".into(), t0()).unwrap();
        assert_eq!(
            run2.latest_execution("join").unwrap().status,
            NodeExecStatus::Failed
        );
    }

    // -------------------------------------------------------------------------
    // 12. cancel_remaining preserves shared ancestors feeding other active paths
    // -------------------------------------------------------------------------
    #[test]
    fn join_cancel_remaining_preserves_shared_active_dependency() {
        let wi = sample_work_item("feature");
        // Split -> A -> Join(Any, cancel_remaining=true) -> End1
        // Split -> B1 -> B2 -> Join
        //            \-> Side -> End2
        // When A completes while B1, B2, Side are still non-terminal:
        // B2 is cancelled (JoinSatisfied), B1 and Side are PRESERVED!
        let wf = workflow(
            vec![
                node("start", NodeKind::Start),
                node("split", NodeKind::Split),
                node("a", NodeKind::Task),
                node("b1", NodeKind::Task),
                node("b2", NodeKind::Task),
                node("side", NodeKind::Task),
                node(
                    "join",
                    NodeKind::Join {
                        policy: JoinPolicy::Any {
                            cancel_remaining: true,
                        },
                    },
                ),
                node("end1", NodeKind::End),
                node("end2", NodeKind::End),
            ],
            vec![
                fwd("e0", "start", "split"),
                fwd("e1", "split", "a"),
                fwd("e2", "split", "b1"),
                fwd("e3", "a", "join"),
                fwd("e4", "b1", "b2"),
                fwd("e5", "b2", "join"),
                fwd("e6", "b1", "side"),
                fwd("e7", "join", "end1"),
                fwd("e8", "side", "end2"),
            ],
        );
        let mut run = start_run("r1".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
        start_node(&mut run, &wf, "a", 1, &[], t0()).unwrap();
        start_node(&mut run, &wf, "b1", 1, &[], t0()).unwrap();

        complete_node(
            &mut run,
            &wf,
            &wi,
            &[],
            "a",
            1,
            CompleteNodeInput::default(),
            &BTreeMap::new(),
            t0(),
        )
        .unwrap();

        assert_eq!(
            run.latest_execution("join").unwrap().status,
            NodeExecStatus::Completed
        );
        assert_eq!(
            run.latest_execution("b2").unwrap().status,
            NodeExecStatus::Cancelled
        );
        assert_eq!(
            run.latest_execution("b2").unwrap().cancel_reason,
            Some(CancelReason::JoinSatisfied)
        );
        // Shared ancestor b1 and its side branch MUST be preserved!
        assert_eq!(
            run.latest_execution("b1").unwrap().status,
            NodeExecStatus::Running
        );
        assert_eq!(
            run.latest_execution("side").unwrap().status,
            NodeExecStatus::Pending
        );
        assert_eq!(run.status, RunStatus::Active);
    }

    // -------------------------------------------------------------------------
    // 13. AllActivated resolves NotSelected and Failed branches without deadlock
    // -------------------------------------------------------------------------
    #[test]
    fn all_activated_handles_not_selected_and_failed_branches() {
        let wi = sample_work_item("fast");
        let mut e_fast = fwd("e_fast", "dec", "a");
        e_fast.condition = Some(ConditionExpr::Compare {
            field: "work_item.work_type".into(),
            op: ConditionOp::Eq,
            value: Some(json!("fast")),
        });
        let mut e_slow = fwd("e_slow", "dec", "b");
        e_slow.condition = Some(ConditionExpr::Compare {
            field: "work_item.work_type".into(),
            op: ConditionOp::Eq,
            value: Some(json!("slow")),
        });

        let wf = workflow(
            vec![
                node("start", NodeKind::Start),
                node("dec", NodeKind::Decision),
                node("a", NodeKind::Task),
                node("b", NodeKind::Task),
                node(
                    "join",
                    NodeKind::Join {
                        policy: JoinPolicy::AllActivated,
                    },
                ),
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e0", "start", "dec"),
                e_fast,
                e_slow,
                fwd("e3", "a", "join"),
                fwd("e4", "b", "join"),
                fwd("e5", "join", "end"),
            ],
        );

        // One activated (A), one NotSelected (B) -> completes once A finishes.
        let mut run = start_run("r1".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
        assert_eq!(
            run.latest_execution("b").unwrap().status,
            NodeExecStatus::Skipped
        );
        start_node(&mut run, &wf, "a", 1, &[], t0()).unwrap();
        complete_node(
            &mut run,
            &wf,
            &wi,
            &[],
            "a",
            1,
            CompleteNodeInput::default(),
            &BTreeMap::new(),
            t0(),
        )
        .unwrap();
        assert_eq!(
            run.latest_execution("join").unwrap().status,
            NodeExecStatus::Completed
        );
        assert_eq!(run.status, RunStatus::Completed);

        // If A fails, AllActivated immediately transitions to Failed.
        let mut run2 = start_run("r2".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
        start_node(&mut run2, &wf, "a", 1, &[], t0()).unwrap();
        fail_node(&mut run2, &wf, "a", 1, "boom".into(), t0()).unwrap();
        assert_eq!(
            run2.latest_execution("join").unwrap().status,
            NodeExecStatus::Failed
        );
        assert_eq!(run2.status, RunStatus::Failed);

        // If both branches are NotSelected -> AllActivated skips cleanly!
        let mut ea = fwd("ea", "split", "a");
        ea.condition = Some(ConditionExpr::Compare {
            field: "work_item.work_type".into(),
            op: ConditionOp::Eq,
            value: Some(json!("never1")),
        });
        let mut eb = fwd("eb", "split", "b");
        eb.condition = Some(ConditionExpr::Compare {
            field: "work_item.work_type".into(),
            op: ConditionOp::Eq,
            value: Some(json!("never2")),
        });
        let wf_all_skip = workflow(
            vec![
                node("start", NodeKind::Start),
                node("split", NodeKind::Split),
                node("a", NodeKind::Task),
                node("b", NodeKind::Task),
                node(
                    "join",
                    NodeKind::Join {
                        policy: JoinPolicy::AllActivated,
                    },
                ),
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e0", "start", "split"),
                ea,
                eb,
                fwd("e3", "a", "join"),
                fwd("e4", "b", "join"),
                fwd("e5", "join", "end"),
            ],
        );
        let run3 = start_run("r3".into(), &wi, &wf_all_skip, BTreeMap::new(), t0()).unwrap();
        assert_eq!(
            run3.latest_execution("join").unwrap().status,
            NodeExecStatus::Skipped
        );
        assert_eq!(
            run3.latest_execution("end").unwrap().status,
            NodeExecStatus::Skipped
        );
    }

    // -------------------------------------------------------------------------
    // 14. Rewind (request_revision), reconciliation (origin OR executor), and
    //     fresh downstream attempt reactivation (F-05, 3.2)
    // -------------------------------------------------------------------------
    #[test]
    fn request_revision_supersedes_descendants_reconciles_origin_and_executor_and_reactivates() {
        let wi = sample_work_item("feature");
        // start -> split -> spec -> design -> build -> join -> end
        //                 \-> parallel ----------------^
        let wf = workflow(
            vec![
                node("start", NodeKind::Start),
                node("split", NodeKind::Split),
                node("spec", NodeKind::Task),
                node("design", NodeKind::Task),
                node("build", NodeKind::Task),
                node("parallel", NodeKind::Task),
                node(
                    "join",
                    NodeKind::Join {
                        policy: JoinPolicy::AllActivated,
                    },
                ),
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e0", "start", "split"),
                fwd("e1", "split", "spec"),
                fwd("e2", "spec", "design"),
                fwd("e3", "design", "build"),
                fwd("e4", "build", "join"),
                fwd("e5", "split", "parallel"),
                fwd("e6", "parallel", "join"),
                fwd("e7", "join", "end"),
                rev("rev_design_spec", "design", "spec"),
            ],
        );

        let mut run = start_run("r1".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
        start_node(&mut run, &wf, "spec", 1, &[], t0()).unwrap();
        complete_node(
            &mut run,
            &wf,
            &wi,
            &[],
            "spec",
            1,
            CompleteNodeInput::default(),
            &BTreeMap::new(),
            t0(),
        )
        .unwrap();
        start_node(&mut run, &wf, "parallel", 1, &[], t0()).unwrap();
        complete_node(
            &mut run,
            &wf,
            &wi,
            &[],
            "parallel",
            1,
            CompleteNodeInput::default(),
            &BTreeMap::new(),
            t0(),
        )
        .unwrap();
        start_node(&mut run, &wf, "design", 1, &[], t0()).unwrap();

        let mut tasks = vec![
            // Affected via origin_node_id
            make_managed_task(
                "T-origin",
                "design",
                1,
                1,
                Some("parallel"),
                None,
                ManagedTaskStatus::Done,
            ),
            // Affected via executor_node_id
            make_managed_task(
                "T-exec",
                "split",
                1,
                1,
                Some("build"),
                None,
                ManagedTaskStatus::InProgress,
            ),
            // Unaffected parallel branch task
            make_managed_task(
                "T-par",
                "parallel",
                1,
                1,
                Some("parallel"),
                None,
                ManagedTaskStatus::Done,
            ),
        ];
        let mut trunks = BTreeMap::new();
        trunks.insert(
            "api".into(),
            TrunkState {
                repo: "api".into(),
                base_branch: "main".into(),
                trunk_branch: "icm/trunk/r1".into(),
                merged_tasks: vec!["T-origin".into(), "T-par".into()],
                integrated: false,
                handoff_pr_url: None,
                verification: None,
            },
        );
        let mut exec_tasks = BTreeMap::new();
        exec_tasks.insert(
            "T-exec".into(),
            TaskExecRecord {
                task_id: "T-exec".into(),
                status: TaskExecStatus::Running,
                task_exec_attempt: 1,
                executor_attempt: 1,
                executor_node_id: Some("build".into()),
                repo: Some("api".into()),
                branch: None,
                worktree_path: None,
                dirty_worktree: false,
                existing_commits: vec![],
                scope_violations: vec![],
                diff_stats: None,
                last_error: None,
                updated_at: Some(t0()),
            },
        );
        let exec_state = RunExecutionState {
            active: true,
            trunks,
            tasks: exec_tasks,
        };

        let new_spec_attempt = request_revision(
            &mut run,
            &wf,
            &mut tasks,
            &exec_state,
            "design",
            1,
            "spec",
            "Missing edge case".into(),
            "alice".into(),
            t0(),
        )
        .unwrap();
        assert_eq!(run.epoch, 2);
        assert_eq!(new_spec_attempt, 2);
        assert_eq!(run.latest_execution("spec").unwrap().attempt, 2);
        assert_eq!(
            run.latest_execution("spec").unwrap().status,
            NodeExecStatus::Ready
        );
        assert_eq!(run.latest_execution("spec").unwrap().epoch, 2);

        // Descendants superseded; unaffected ancestor/parallel preserved!
        assert_eq!(
            run.latest_execution("design").unwrap().status,
            NodeExecStatus::Superseded
        );
        assert_eq!(
            run.latest_execution("build").unwrap().status,
            NodeExecStatus::Superseded
        );
        assert_eq!(
            run.latest_execution("join").unwrap().status,
            NodeExecStatus::Superseded
        );
        assert_eq!(
            run.latest_execution("end").unwrap().status,
            NodeExecStatus::Superseded
        );
        assert_eq!(
            run.latest_execution("split").unwrap().status,
            NodeExecStatus::Completed
        );
        assert_eq!(
            run.latest_execution("parallel").unwrap().status,
            NodeExecStatus::Completed
        );

        // Tasks affected via origin OR executor marked ReconciliationRequired; unaffected untouched.
        assert_eq!(
            tasks[0].meta.status,
            ManagedTaskStatus::ReconciliationRequired
        );
        assert_eq!(
            tasks[1].meta.status,
            ManagedTaskStatus::ReconciliationRequired
        );
        assert_eq!(tasks[2].meta.status, ManagedTaskStatus::Done);

        // Merged commit on affected task recorded in reconciliation_items (not unaffected T-par).
        assert_eq!(run.reconciliation_items.len(), 1);
        assert!(run.reconciliation_items[0].description.contains("T-origin"));
        let rec_id = run.reconciliation_items[0].id.clone();

        // Completing spec attempt 2 allocates fresh attempt 2 on design!
        start_node(&mut run, &wf, "spec", 2, &[], t0()).unwrap();
        complete_node(
            &mut run,
            &wf,
            &wi,
            &[],
            "spec",
            2,
            CompleteNodeInput::default(),
            &BTreeMap::new(),
            t0(),
        )
        .unwrap();
        assert_eq!(run.latest_execution("design").unwrap().attempt, 2);
        assert_eq!(run.latest_execution("design").unwrap().epoch, 2);
        assert_eq!(
            run.latest_execution("design").unwrap().status,
            NodeExecStatus::Ready
        );

        // Advance design -> build -> join -> end with fresh attempts in epoch 2.
        start_node(&mut run, &wf, "design", 2, &[], t0()).unwrap();
        complete_node(
            &mut run,
            &wf,
            &wi,
            &[],
            "design",
            2,
            CompleteNodeInput::default(),
            &BTreeMap::new(),
            t0(),
        )
        .unwrap();
        assert_eq!(run.latest_execution("build").unwrap().attempt, 2);
        start_node(&mut run, &wf, "build", 2, &[], t0()).unwrap();
        complete_node(
            &mut run,
            &wf,
            &wi,
            &[],
            "build",
            2,
            CompleteNodeInput::default(),
            &BTreeMap::new(),
            t0(),
        )
        .unwrap();
        assert_eq!(run.latest_execution("join").unwrap().attempt, 2);
        assert_eq!(
            run.latest_execution("join").unwrap().status,
            NodeExecStatus::Completed
        );
        assert_eq!(run.latest_execution("end").unwrap().attempt, 2);
        assert_eq!(
            run.latest_execution("end").unwrap().status,
            NodeExecStatus::Completed
        );

        // Unresolved reconciliation item blocks RunStatus::Completed!
        assert_ne!(run.status, RunStatus::Completed);

        resolve_reconciliation(&mut run, &rec_id, "alice", "Kept commit".into(), t0()).unwrap();
        recompute_run_status(&mut run, &wf);
        assert_eq!(run.status, RunStatus::Completed);
    }

    // -------------------------------------------------------------------------
    // 15. Historical replaced failure does not block completion; UserCancelled does
    // -------------------------------------------------------------------------
    #[test]
    fn terminal_status_ignores_historical_failures_and_blocks_on_user_cancelled() {
        let wi = sample_work_item("feature");
        let wf = workflow(
            vec![
                node("start", NodeKind::Start),
                node("split", NodeKind::Split),
                node("a", NodeKind::Task),
                node("b", NodeKind::Task),
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e0", "start", "split"),
                fwd("e1", "split", "a"),
                fwd("e2", "split", "b"),
                fwd("e3", "a", "end"),
            ],
        );
        let mut run = start_run("r1".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();

        // Fail A, retry A, complete A; cancel B with UserCancelled.
        start_node(&mut run, &wf, "a", 1, &[], t0()).unwrap();
        fail_node(&mut run, &wf, "a", 1, "transient".into(), t0()).unwrap();
        let a2 = retry_node(&mut run, &wf, "a", 1, t0()).unwrap();
        assert_eq!(a2, 2);
        start_node(&mut run, &wf, "a", a2, &[], t0()).unwrap();
        complete_node(
            &mut run,
            &wf,
            &wi,
            &[],
            "a",
            a2,
            CompleteNodeInput::default(),
            &BTreeMap::new(),
            t0(),
        )
        .unwrap();

        // B is still Ready -> blocks completion.
        assert_ne!(run.status, RunStatus::Completed);

        // UserCancelled on B still blocks completion.
        cancel_node(&mut run, &wf, "b", 1, t0()).unwrap();
        assert_eq!(
            run.latest_execution("b").unwrap().cancel_reason,
            Some(CancelReason::UserCancelled)
        );
        assert_ne!(run.status, RunStatus::Completed);

        // ExplicitWaiver does NOT block completion; historical failure on A attempt 1 does NOT block completion.
        if let Some(b_exec) = run.latest_execution_mut("b") {
            b_exec.cancel_reason = Some(CancelReason::ExplicitWaiver);
        }
        recompute_run_status(&mut run, &wf);
        assert_eq!(run.status, RunStatus::Completed);
    }

    // -------------------------------------------------------------------------
    // 16. Unlisted ancestor revision requires allow_unlisted_ancestor_revision
    // -------------------------------------------------------------------------
    #[test]
    fn revision_authorization_checks_edge_or_governance_flag() {
        let wi = sample_work_item("feature");
        let mut c = node("c", NodeKind::Task);
        let wf = workflow(
            vec![
                node("start", NodeKind::Start),
                node("a", NodeKind::Task),
                node("b", NodeKind::Task),
                c.clone(),
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e0", "start", "a"),
                fwd("e1", "a", "b"),
                fwd("e2", "b", "c"),
                fwd("e3", "c", "end"),
            ],
        );
        let mut run = start_run("r1".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
        let mut tasks = Vec::new();
        let exec_state = RunExecutionState::default();

        assert!(matches!(
            request_revision(
                &mut run,
                &wf,
                &mut tasks,
                &exec_state,
                "c",
                1,
                "a",
                "rewind".into(),
                "alice".into(),
                t0(),
            ),
            Err(IcmError::InvalidTransition(_))
        ));

        c.governance.allow_unlisted_ancestor_revision = true;
        let wf_allowed = workflow(
            vec![
                node("start", NodeKind::Start),
                node("a", NodeKind::Task),
                node("b", NodeKind::Task),
                c,
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e0", "start", "a"),
                fwd("e1", "a", "b"),
                fwd("e2", "b", "c"),
                fwd("e3", "c", "end"),
            ],
        );
        let new_attempt = request_revision(
            &mut run,
            &wf_allowed,
            &mut tasks,
            &exec_state,
            "c",
            1,
            "a",
            "allowed rewind".into(),
            "alice".into(),
            t0(),
        )
        .unwrap();
        assert_eq!(new_attempt, 2);
        assert_eq!(run.epoch, 2);
    }

    // -------------------------------------------------------------------------
    // 17. candidate_digest is deterministic and sensitive to outcome, data, artifacts
    // -------------------------------------------------------------------------
    #[test]
    fn candidate_digest_is_deterministic_and_sensitive() {
        let mut data1 = BTreeMap::new();
        data1.insert("k".into(), json!({"b": 2, "a": 1}));
        let mut data2 = BTreeMap::new();
        data2.insert("k".into(), json!({"a": 1, "b": 2}));
        let mut art1 = BTreeMap::new();
        art1.insert("b.md".into(), "sha256:bbb".into());
        art1.insert("a.md".into(), "sha256:aaa".into());
        let mut art2 = BTreeMap::new();
        art2.insert("a.md".into(), "sha256:aaa".into());
        art2.insert("b.md".into(), "sha256:bbb".into());

        let d1 = compute_candidate_digest("ok", &data1, &art1);
        let d2 = compute_candidate_digest("ok", &data2, &art2);
        assert_eq!(d1, d2);
        assert!(d1.starts_with("sha256:"));

        let d_outcome = compute_candidate_digest("fail", &data1, &art1);
        assert_ne!(d1, d_outcome);

        let mut data3 = data1.clone();
        data3.insert("extra".into(), json!(true));
        assert_ne!(d1, compute_candidate_digest("ok", &data3, &art1));

        let mut art3 = art1.clone();
        art3.insert("a.md".into(), "sha256:ccc".into());
        assert_ne!(d1, compute_candidate_digest("ok", &data1, &art3));
    }

    // -------------------------------------------------------------------------
    // 18. Dedicated Approval node start & RevisionRequested via approve_node
    // -------------------------------------------------------------------------
    #[test]
    fn approval_node_enters_awaiting_approval_and_handles_revision_requested() {
        let wi = sample_work_item("feature");
        let wf = workflow(
            vec![
                node("start", NodeKind::Start),
                node("spec", NodeKind::Task),
                node("review", NodeKind::Approval),
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e0", "start", "spec"),
                fwd("e1", "spec", "review"),
                fwd("e2", "review", "end"),
                rev("rev_review_spec", "review", "spec"),
            ],
        );
        let mut run = start_run("r1".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
        start_node(&mut run, &wf, "spec", 1, &[], t0()).unwrap();
        complete_node(
            &mut run,
            &wf,
            &wi,
            &[],
            "spec",
            1,
            CompleteNodeInput::default(),
            &BTreeMap::new(),
            t0(),
        )
        .unwrap();

        // Dedicated Approval node enters AwaitingApproval directly at start_node.
        start_node(&mut run, &wf, "review", 1, &[], t0()).unwrap();
        assert_eq!(
            run.latest_execution("review").unwrap().status,
            NodeExecStatus::AwaitingApproval
        );
        assert_eq!(
            run.latest_execution("review").unwrap().governance_state,
            GovernanceState::Pending
        );
        assert_eq!(run.status, RunStatus::WaitingHuman);

        let empty_digest = compute_candidate_digest("", &BTreeMap::new(), &BTreeMap::new());

        // Unauthorized RevisionRequested leaves run untouched.
        let unauth_err = approve_node(
            &mut run,
            &wf,
            &wi,
            &[],
            "review",
            1,
            &empty_digest,
            &BTreeMap::new(),
            approval_record(
                1,
                &empty_digest,
                ApprovalDecision::RevisionRequested {
                    target_node_id: "start".into(),
                    reason: "nope".into(),
                },
            ),
            &|_| false,
            t0(),
        )
        .unwrap_err();
        assert!(matches!(unauth_err, IcmError::InvalidTransition(_)));
        assert_eq!(run.epoch, 1);
        assert!(run.latest_execution("review").unwrap().approvals.is_empty());

        // Authorized RevisionRequested bumps epoch, supersedes review/end, and readies spec attempt 2.
        let ready = approve_node(
            &mut run,
            &wf,
            &wi,
            &[],
            "review",
            1,
            &empty_digest,
            &BTreeMap::new(),
            approval_record(
                1,
                &empty_digest,
                ApprovalDecision::RevisionRequested {
                    target_node_id: "spec".into(),
                    reason: "Clarify acceptance criteria".into(),
                },
            ),
            &|_| false,
            t0(),
        )
        .unwrap();
        assert_eq!(ready, vec!["spec"]);
        assert_eq!(run.epoch, 2);
        assert_eq!(run.latest_execution("spec").unwrap().attempt, 2);
        assert_eq!(
            run.latest_execution("spec").unwrap().status,
            NodeExecStatus::Ready
        );
        let old_review = run.latest_execution("review").unwrap();
        assert_eq!(old_review.status, NodeExecStatus::Superseded);
        assert_eq!(
            old_review.governance_state,
            GovernanceState::RevisionRequested
        );
        assert_eq!(old_review.approvals.len(), 1);
    }

    // -------------------------------------------------------------------------
    // 19. Required output rejects missing and empty SHA-256 artifacts
    // -------------------------------------------------------------------------
    #[test]
    fn required_output_rejects_missing_and_empty_digest() {
        let wi = sample_work_item("feature");
        let mut draft = node("draft", NodeKind::Task);
        draft.outputs.push(crate::model::ArtifactContract {
            path: "spec.md".into(),
            required: true,
            non_empty: true,
            description: String::new(),
        });
        let wf = workflow(
            vec![
                node("start", NodeKind::Start),
                draft,
                node("end", NodeKind::End),
            ],
            vec![fwd("e0", "start", "draft"), fwd("e1", "draft", "end")],
        );
        let mut run = start_run("r1".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
        start_node(&mut run, &wf, "draft", 1, &[], t0()).unwrap();

        assert!(matches!(
            complete_node(
                &mut run,
                &wf,
                &wi,
                &[],
                "draft",
                1,
                CompleteNodeInput::default(),
                &BTreeMap::new(),
                t0(),
            ),
            Err(IcmError::ContractViolation(_))
        ));

        let mut empty = BTreeMap::new();
        empty.insert("spec.md".into(), format!("sha256:{EMPTY_SHA256_HEX}"));
        assert!(matches!(
            complete_node(
                &mut run,
                &wf,
                &wi,
                &[],
                "draft",
                1,
                CompleteNodeInput::default(),
                &empty,
                t0(),
            ),
            Err(IcmError::ContractViolation(_))
        ));

        let mut ok = BTreeMap::new();
        ok.insert("spec.md".into(), "sha256:deadbeef".into());
        complete_node(
            &mut run,
            &wf,
            &wi,
            &[],
            "draft",
            1,
            CompleteNodeInput::default(),
            &ok,
            t0(),
        )
        .unwrap();
        assert_eq!(run.status, RunStatus::Completed);
    }

    // -------------------------------------------------------------------------
    // 20. Failed Decision & unhandled Rejected fail downstream joins (not Skip)
    // -------------------------------------------------------------------------
    #[test]
    fn failed_decision_and_unhandled_rejection_fail_downstream_joins() {
        let wi = sample_work_item("feature");

        // AllActivated / Any / Quorum with a Decision that matches 0 edges on branch A.
        let mut never_match = fwd("e_dec_a", "dec", "a_after");
        never_match.condition = Some(ConditionExpr::Compare {
            field: "work_item.work_type".into(),
            op: ConditionOp::Eq,
            value: Some(json!("nonexistent")),
        });
        let wf_all = workflow(
            vec![
                node("start", NodeKind::Start),
                node("split", NodeKind::Split),
                node("dec", NodeKind::Decision),
                node("a_after", NodeKind::Task),
                node("b", NodeKind::Task),
                node(
                    "join",
                    NodeKind::Join {
                        policy: JoinPolicy::AllActivated,
                    },
                ),
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e0", "start", "split"),
                fwd("e1", "split", "dec"),
                never_match.clone(),
                fwd("e_a_j", "a_after", "join"),
                fwd("e2", "split", "b"),
                fwd("e_b_j", "b", "join"),
                fwd("e_j_end", "join", "end"),
            ],
        );
        let mut run_all = start_run("r_all".into(), &wi, &wf_all, BTreeMap::new(), t0()).unwrap();
        assert_eq!(
            run_all.latest_execution("dec").unwrap().status,
            NodeExecStatus::Failed
        );
        assert_eq!(
            run_all.edge_states.get("e_dec_a").copied(),
            Some(EdgeState::Pending)
        );
        start_node(&mut run_all, &wf_all, "b", 1, &[], t0()).unwrap();
        complete_node(
            &mut run_all,
            &wf_all,
            &wi,
            &[],
            "b",
            1,
            CompleteNodeInput::default(),
            &BTreeMap::new(),
            t0(),
        )
        .unwrap();
        assert_eq!(
            run_all.latest_execution("join").unwrap().status,
            NodeExecStatus::Failed
        );
        assert_eq!(run_all.status, RunStatus::Failed);

        // Any join where branch A is a failed Decision and branch B is cancelled -> Failed (not Skipped).
        let wf_any = workflow(
            vec![
                node("start", NodeKind::Start),
                node("split", NodeKind::Split),
                node("dec", NodeKind::Decision),
                node("a_after", NodeKind::Task),
                node("b", NodeKind::Task),
                node(
                    "join",
                    NodeKind::Join {
                        policy: JoinPolicy::Any {
                            cancel_remaining: false,
                        },
                    },
                ),
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e0", "start", "split"),
                fwd("e1", "split", "dec"),
                never_match.clone(),
                fwd("e_a_j", "a_after", "join"),
                fwd("e2", "split", "b"),
                fwd("e_b_j", "b", "join"),
                fwd("e_j_end", "join", "end"),
            ],
        );
        let mut run_any = start_run("r_any".into(), &wi, &wf_any, BTreeMap::new(), t0()).unwrap();
        cancel_node(&mut run_any, &wf_any, "b", 1, t0()).unwrap();
        assert_eq!(
            run_any.latest_execution("join").unwrap().status,
            NodeExecStatus::Failed
        );

        // Quorum(2) where branch A fails due to unhandled Rejected approval -> Failed (not Skipped).
        let mut gate = node("gate", NodeKind::Task);
        gate.governance.approval_required = true;
        let wf_quorum = workflow(
            vec![
                node("start", NodeKind::Start),
                node("split", NodeKind::Split),
                gate,
                node("a_after", NodeKind::Task),
                node("b", NodeKind::Task),
                node(
                    "join",
                    NodeKind::Join {
                        policy: JoinPolicy::Quorum {
                            count: 2,
                            cancel_remaining: false,
                        },
                    },
                ),
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e0", "start", "split"),
                fwd("e1", "split", "gate"),
                fwd("e_g_a", "gate", "a_after"),
                fwd("e_a_j", "a_after", "join"),
                fwd("e2", "split", "b"),
                fwd("e_b_j", "b", "join"),
                fwd("e_j_end", "join", "end"),
            ],
        );
        let mut run_q = start_run("r_q".into(), &wi, &wf_quorum, BTreeMap::new(), t0()).unwrap();
        start_node(&mut run_q, &wf_quorum, "gate", 1, &[], t0()).unwrap();
        complete_node(
            &mut run_q,
            &wf_quorum,
            &wi,
            &[],
            "gate",
            1,
            CompleteNodeInput::default(),
            &BTreeMap::new(),
            t0(),
        )
        .unwrap();
        let dig = run_q
            .latest_execution("gate")
            .unwrap()
            .result
            .as_ref()
            .unwrap()
            .candidate_digest
            .clone();
        approve_node(
            &mut run_q,
            &wf_quorum,
            &wi,
            &[],
            "gate",
            1,
            &dig,
            &BTreeMap::new(),
            approval_record(1, &dig, ApprovalDecision::Rejected),
            &|_| false,
            t0(),
        )
        .unwrap();
        assert_eq!(
            run_q.edge_states.get("e_g_a").copied(),
            Some(EdgeState::Pending)
        );
        assert_eq!(
            run_q.latest_execution("join").unwrap().status,
            NodeExecStatus::Failed
        );
        // `b` is still Ready (in-flight) -> run stays Active until `b` finishes, then becomes Failed.
        assert_eq!(run_q.status, RunStatus::Active);
        start_node(&mut run_q, &wf_quorum, "b", 1, &[], t0()).unwrap();
        complete_node(
            &mut run_q,
            &wf_quorum,
            &wi,
            &[],
            "b",
            1,
            CompleteNodeInput::default(),
            &BTreeMap::new(),
            t0(),
        )
        .unwrap();
        assert_eq!(run_q.status, RunStatus::Failed);
    }

    // -------------------------------------------------------------------------
    // 21. Historical Failed attempt stays immutable when later attempt is superseded
    // -------------------------------------------------------------------------
    #[test]
    fn request_revision_supersedes_only_latest_attempt_preserving_historical_audit() {
        let wi = sample_work_item("feature");
        let wf = workflow(
            vec![
                node("start", NodeKind::Start),
                node("spec", NodeKind::Task),
                node("design", NodeKind::Task),
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e0", "start", "spec"),
                fwd("e1", "spec", "design"),
                fwd("e2", "design", "end"),
                rev("rev_ds", "design", "spec"),
            ],
        );
        let mut run = start_run("r1".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
        start_node(&mut run, &wf, "spec", 1, &[], t0()).unwrap();
        fail_node(&mut run, &wf, "spec", 1, "first failure".into(), t0()).unwrap();

        let spec2 = retry_node(&mut run, &wf, "spec", 1, t0()).unwrap();
        assert_eq!(spec2, 2);
        start_node(&mut run, &wf, "spec", spec2, &[], t0()).unwrap();
        complete_node(
            &mut run,
            &wf,
            &wi,
            &[],
            "spec",
            spec2,
            CompleteNodeInput::default(),
            &BTreeMap::new(),
            t0(),
        )
        .unwrap();

        start_node(&mut run, &wf, "design", 1, &[], t0()).unwrap();
        let mut tasks = Vec::new();
        let exec_state = RunExecutionState::default();
        let spec3 = request_revision(
            &mut run,
            &wf,
            &mut tasks,
            &exec_state,
            "design",
            1,
            "spec",
            "rework".into(),
            "alice".into(),
            t0(),
        )
        .unwrap();
        assert_eq!(spec3, 3);

        let spec_attempts: Vec<(u32, NodeExecStatus, Option<CancelReason>)> = run
            .executions
            .iter()
            .filter(|e| e.node_id == "spec")
            .map(|e| (e.attempt, e.status, e.cancel_reason))
            .collect();
        assert_eq!(
            spec_attempts,
            vec![
                (1, NodeExecStatus::Failed, None),
                (
                    2,
                    NodeExecStatus::Superseded,
                    Some(CancelReason::Superseded)
                ),
                (3, NodeExecStatus::Ready, None),
            ]
        );
    }

    // -------------------------------------------------------------------------
    // 22. Compound Any condition cannot bypass rejection routing
    // -------------------------------------------------------------------------
    #[test]
    fn compound_any_condition_does_not_fire_on_rejected_approval() {
        let wi = sample_work_item("feature");
        let mut gate = node("gate", NodeKind::Task);
        gate.governance.approval_required = true;
        let mut e_bypass = fwd("e_bypass", "gate", "end_ok");
        e_bypass.condition = Some(ConditionExpr::Any {
            conditions: vec![
                ConditionExpr::Compare {
                    field: "work_item.work_type".into(),
                    op: ConditionOp::Eq,
                    value: Some(json!("feature")),
                },
                ConditionExpr::Compare {
                    field: "governance.decision".into(),
                    op: ConditionOp::Eq,
                    value: Some(json!("approved")),
                },
            ],
        });
        let wf = workflow(
            vec![
                node("start", NodeKind::Start),
                gate,
                node("end_ok", NodeKind::End),
            ],
            vec![fwd("e0", "start", "gate"), e_bypass],
        );
        let mut run = start_run("r1".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
        start_node(&mut run, &wf, "gate", 1, &[], t0()).unwrap();
        complete_node(
            &mut run,
            &wf,
            &wi,
            &[],
            "gate",
            1,
            CompleteNodeInput::default(),
            &BTreeMap::new(),
            t0(),
        )
        .unwrap();
        let dig = run
            .latest_execution("gate")
            .unwrap()
            .result
            .as_ref()
            .unwrap()
            .candidate_digest
            .clone();
        approve_node(
            &mut run,
            &wf,
            &wi,
            &[],
            "gate",
            1,
            &dig,
            &BTreeMap::new(),
            approval_record(1, &dig, ApprovalDecision::Rejected),
            &|_| false,
            t0(),
        )
        .unwrap();

        assert_eq!(
            run.latest_execution("gate").unwrap().status,
            NodeExecStatus::Failed
        );
        assert_eq!(
            run.latest_execution("gate").unwrap().governance_state,
            GovernanceState::Rejected
        );
        assert_eq!(
            run.latest_execution("end_ok").unwrap().status,
            NodeExecStatus::Pending
        );
        assert_eq!(
            run.edge_states.get("e_bypass").copied(),
            Some(EdgeState::Pending)
        );
        assert_eq!(run.status, RunStatus::Failed);
    }

    // -------------------------------------------------------------------------
    // Runs must always have a way forward
    // -------------------------------------------------------------------------
    fn unintegrated_trunk() -> BTreeMap<String, TrunkState> {
        BTreeMap::from([(
            "app".to_owned(),
            TrunkState {
                repo: "app".into(),
                base_branch: "main".into(),
                trunk_branch: "icm/r1".into(),
                merged_tasks: vec!["t-1".into()],
                integrated: false,
                handoff_pr_url: None,
                verification: None,
            },
        )])
    }

    fn integrated_edge(id: &str, from: &str, to: &str) -> EdgeDef {
        EdgeDef {
            label: Some("integrated".into()),
            condition: Some(ConditionExpr::Compare {
                field: "trunks.all_integrated".into(),
                op: ConditionOp::Eq,
                value: Some(json!(true)),
            }),
            ..fwd(id, from, to)
        }
    }

    fn delivery_workflow(approval_required: bool) -> WorkflowDef {
        let mut delivery = node("delivery", NodeKind::Task);
        delivery.governance.approval_required = approval_required;
        workflow(
            vec![
                node("start", NodeKind::Start),
                delivery,
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e1", "start", "delivery"),
                integrated_edge("e2", "delivery", "end"),
            ],
        )
    }

    #[test]
    fn completing_a_step_that_would_strand_the_run_is_refused_until_it_can_continue() {
        let wi = sample_work_item("feature");
        let wf = delivery_workflow(false);
        let mut run = start_run("r1".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
        start_node(&mut run, &wf, "delivery", 1, &[], t0()).unwrap();
        let before = run.clone();
        let mut trunks = unintegrated_trunk();

        let complete = |run: &mut WorkflowRun, trunks: &BTreeMap<String, TrunkState>| {
            complete_node_with_trunks(
                run,
                &wf,
                &wi,
                &[],
                Some(trunks),
                "delivery",
                1,
                CompleteNodeInput::default(),
                &BTreeMap::new(),
                t0(),
            )
        };
        let err = complete(&mut run, &trunks).unwrap_err().to_string();
        assert!(err.contains("integrated") && err.contains("app"), "{err}");
        assert_eq!(run, before, "a refused completion must not change the run");

        trunks.get_mut("app").unwrap().integrated = true;
        complete(&mut run, &trunks).unwrap();
        assert_eq!(run.status, RunStatus::Completed);
    }

    #[test]
    fn a_step_that_needs_verified_work_says_so_and_nothing_else() {
        let wi = sample_work_item("feature");
        let mut wf = delivery_workflow(false);
        for edge in &mut wf.edges {
            if edge.from == "delivery" {
                edge.condition = Some(ConditionExpr::Compare {
                    field: "trunks.all_verified".into(),
                    op: ConditionOp::Eq,
                    value: Some(json!(true)),
                });
            }
        }
        let mut run = start_run("r1".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
        start_node(&mut run, &wf, "delivery", 1, &[], t0()).unwrap();
        let mut trunks = unintegrated_trunk();
        trunks.get_mut("app").unwrap().merged_tasks = vec!["t-1".into()];
        let complete = |run: &mut WorkflowRun, trunks: &BTreeMap<String, TrunkState>| {
            complete_node_with_trunks(
                run,
                &wf,
                &wi,
                &[],
                Some(trunks),
                "delivery",
                1,
                CompleteNodeInput::default(),
                &BTreeMap::new(),
                t0(),
            )
        };
        let refusal = complete(&mut run, &trunks).unwrap_err().to_string();
        assert!(refusal.contains("passing verification run by ecplane: app"));
        assert!(!refusal.contains("pull request"), "{refusal}");

        trunks.get_mut("app").unwrap().verification = Some(TrunkVerification {
            outcome: VerificationOutcome::Passed,
            commit: "abc".into(),
            command: None,
            exit_code: Some(0),
            checked_at: t0(),
        });
        complete(&mut run, &trunks).unwrap();
        assert_eq!(run.status, RunStatus::Completed);
    }

    #[test]
    fn approving_checks_trunk_integration_like_completing_does() {
        let wi = sample_work_item("feature");
        let wf = delivery_workflow(true);
        let mut run = start_run("r1".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
        start_node(&mut run, &wf, "delivery", 1, &[], t0()).unwrap();
        let mut trunks = unintegrated_trunk();
        complete_node_with_trunks(
            &mut run,
            &wf,
            &wi,
            &[],
            Some(&trunks),
            "delivery",
            1,
            CompleteNodeInput::default(),
            &BTreeMap::new(),
            t0(),
        )
        .unwrap();
        let digest = compute_candidate_digest("", &BTreeMap::new(), &BTreeMap::new());

        let approve = |run: &mut WorkflowRun, trunks: &BTreeMap<String, TrunkState>| {
            approve_node_with_trunks(
                run,
                &wf,
                &wi,
                &[],
                Some(trunks),
                "delivery",
                1,
                &digest,
                &BTreeMap::new(),
                approval_record(1, &digest, ApprovalDecision::Approved),
                &|_| true,
                t0(),
            )
        };
        assert!(approve(&mut run, &trunks).is_err());
        assert_eq!(
            run.latest_execution("delivery").unwrap().status,
            NodeExecStatus::AwaitingApproval
        );

        trunks.get_mut("app").unwrap().integrated = true;
        approve(&mut run, &trunks).unwrap();
        assert_eq!(run.status, RunStatus::Completed);
    }

    #[test]
    fn an_optional_branch_may_still_end_without_a_next_step() {
        let wi = sample_work_item("feature");
        let wf = workflow(
            vec![
                node("start", NodeKind::Start),
                node("split", NodeKind::Split),
                node("a", NodeKind::Task),
                node("b", NodeKind::Task),
                node("extra", NodeKind::Task),
                node(
                    "join",
                    NodeKind::Join {
                        policy: JoinPolicy::AllActivated,
                    },
                ),
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e0", "start", "split"),
                fwd("e1", "split", "a"),
                fwd("e2", "split", "b"),
                integrated_edge("e3", "a", "extra"),
                fwd("e4", "extra", "join"),
                fwd("e5", "b", "join"),
                fwd("e6", "join", "end"),
            ],
        );
        let mut run = start_run("r1".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
        let trunks = unintegrated_trunk();
        for id in ["a", "b"] {
            start_node(&mut run, &wf, id, 1, &[], t0()).unwrap();
            complete_node_with_trunks(
                &mut run,
                &wf,
                &wi,
                &[],
                Some(&trunks),
                id,
                1,
                CompleteNodeInput::default(),
                &BTreeMap::new(),
                t0(),
            )
            .unwrap();
        }
        assert_eq!(run.status, RunStatus::Completed);
    }

    #[test]
    fn a_step_that_only_asks_for_approval_cannot_be_completed() {
        let wi = sample_work_item("feature");
        for approval_required in [true, false] {
            let mut sign_off = node("sign_off", NodeKind::Approval);
            sign_off.governance.approval_required = approval_required;
            let wf = workflow(
                vec![
                    node("start", NodeKind::Start),
                    sign_off,
                    node("end", NodeKind::End),
                ],
                vec![fwd("e1", "start", "sign_off"), fwd("e2", "sign_off", "end")],
            );
            let mut run = start_run("r1".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
            start_node(&mut run, &wf, "sign_off", 1, &[], t0()).unwrap();
            let before = run.clone();
            let result = complete_node(
                &mut run,
                &wf,
                &wi,
                &[],
                "sign_off",
                1,
                CompleteNodeInput::default(),
                &BTreeMap::new(),
                t0(),
            );
            assert!(result.is_err());
            assert_eq!(run, before);
        }
    }

    fn submitted_draft() -> (WorkflowDef, WorkflowRun, BTreeMap<String, String>) {
        let wi = sample_work_item("feature");
        let mut draft = node("draft", NodeKind::Task);
        draft.governance.approval_required = true;
        draft.outputs = vec![crate::model::ArtifactContract {
            path: "spec.md".into(),
            required: true,
            non_empty: true,
            description: String::new(),
        }];
        let wf = workflow(
            vec![
                node("start", NodeKind::Start),
                draft,
                node("end", NodeKind::End),
            ],
            vec![fwd("e1", "start", "draft"), fwd("e2", "draft", "end")],
        );
        let mut run = start_run("r1".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
        start_node(&mut run, &wf, "draft", 1, &[], t0()).unwrap();
        let v1 = BTreeMap::from([("spec.md".to_owned(), "sha256:v1".to_owned())]);
        submit_draft(&mut run, &wf, &v1).unwrap();
        (wf, run, v1)
    }

    fn submit_draft(
        run: &mut WorkflowRun,
        wf: &WorkflowDef,
        digests: &BTreeMap<String, String>,
    ) -> Result<Vec<String>> {
        let wi = sample_work_item("feature");
        let input = CompleteNodeInput {
            outcome: "done".into(),
            ..CompleteNodeInput::default()
        };
        complete_node(run, wf, &wi, &[], "draft", 1, input, digests, t0())
    }

    fn decide_draft(
        run: &mut WorkflowRun,
        wf: &WorkflowDef,
        digest: &str,
        digests: &BTreeMap<String, String>,
        decision: ApprovalDecision,
    ) -> Result<Vec<String>> {
        let wi = sample_work_item("feature");
        let record = approval_record(1, digest, decision);
        approve_node(
            run,
            wf,
            &wi,
            &[],
            "draft",
            1,
            digest,
            digests,
            record,
            &|_| true,
            t0(),
        )
    }

    fn draft_digest(run: &WorkflowRun) -> String {
        let exec = run.latest_execution("draft").unwrap();
        exec.result.as_ref().unwrap().candidate_digest.clone()
    }

    #[test]
    fn a_document_changed_during_approval_can_be_submitted_again() {
        let (wf, mut run, v1) = submitted_draft();
        let first = draft_digest(&run);
        assert!(
            submit_draft(&mut run, &wf, &v1).is_err(),
            "an unchanged submission is already waiting"
        );

        let v2 = BTreeMap::from([("spec.md".to_owned(), "sha256:v2".to_owned())]);
        assert!(decide_draft(&mut run, &wf, &first, &v2, ApprovalDecision::Approved).is_err());
        submit_draft(&mut run, &wf, &v2).unwrap();
        let second = draft_digest(&run);
        assert_ne!(first, second);
        assert!(
            decide_draft(&mut run, &wf, &first, &v2, ApprovalDecision::Approved).is_err(),
            "the earlier version can no longer be approved"
        );
        decide_draft(&mut run, &wf, &second, &v2, ApprovalDecision::Approved).unwrap();
        assert_eq!(run.status, RunStatus::Completed);
    }

    #[test]
    fn a_submission_can_be_rejected_after_its_document_changed_or_disappeared() {
        let changed = BTreeMap::from([("spec.md".to_owned(), "sha256:v2".to_owned())]);
        for digests in [changed, BTreeMap::new()] {
            let (wf, mut run, _) = submitted_draft();
            let digest = draft_digest(&run);
            decide_draft(&mut run, &wf, &digest, &digests, ApprovalDecision::Rejected).unwrap();
            assert_eq!(run.status, RunStatus::Failed);
            assert_eq!(retry_node(&mut run, &wf, "draft", 1, t0()).unwrap(), 2);
            assert_eq!(run.status, RunStatus::Active);
        }
    }

    #[test]
    fn retrying_a_failed_branch_reopens_the_joins_it_had_failed() {
        let wi = sample_work_item("feature");
        let all = || NodeKind::Join {
            policy: JoinPolicy::AllActivated,
        };
        let wf = workflow(
            vec![
                node("start", NodeKind::Start),
                node("split", NodeKind::Split),
                node("a", NodeKind::Task),
                node("b", NodeKind::Task),
                node("inner", all()),
                node("outer", all()),
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e0", "start", "split"),
                fwd("e1", "split", "a"),
                fwd("e2", "split", "b"),
                fwd("e3", "a", "inner"),
                fwd("e4", "b", "inner"),
                fwd("e5", "inner", "outer"),
                fwd("e6", "outer", "end"),
            ],
        );
        let mut run = start_run("r1".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
        let finish = |run: &mut WorkflowRun, id: &str, attempt: u32| {
            start_node(run, &wf, id, attempt, &[], t0()).unwrap();
            complete_node(
                run,
                &wf,
                &wi,
                &[],
                id,
                attempt,
                CompleteNodeInput::default(),
                &BTreeMap::new(),
                t0(),
            )
            .unwrap();
        };
        finish(&mut run, "b", 1);
        start_node(&mut run, &wf, "a", 1, &[], t0()).unwrap();
        fail_node(&mut run, &wf, "a", 1, "boom".into(), t0()).unwrap();
        assert_eq!(
            run.latest_execution("inner").unwrap().status,
            NodeExecStatus::Failed
        );

        retry_node(&mut run, &wf, "a", 1, t0()).unwrap();
        assert_eq!(run.status, RunStatus::Active);
        finish(&mut run, "a", 2);
        assert_eq!(run.status, RunStatus::Completed);
    }
}
