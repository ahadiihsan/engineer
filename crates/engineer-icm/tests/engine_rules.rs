//! What the engine promises, one rule at a time.

mod common;

use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use common::*;
use engineer_icm::engine::{compute_candidate_digest, start_run, CompleteNodeInput, Waiver};
use engineer_icm::model::*;
use engineer_icm::{IcmError, Result};
use serde_json::json;

fn ts(s: &str) -> DateTime<Utc> {
    s.parse().expect("valid timestamp")
}

fn t0() -> DateTime<Utc> {
    ts("2026-12-19T12:00:00Z")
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
            severity: ManagedTaskSeverity::Minor,
            order: None,
            auto_work: true,
            agent_config: ManagedTaskAgentConfig::default(),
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
    let wi = work_item("feature");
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
        request_human_input(&mut run, &wf, "a", 2, t0()),
        Err(IcmError::StaleAttempt {
            expected: 2,
            current: 1,
            ..
        })
    ));
    assert!(matches!(
        submit_human_input(&mut run, &wf, "a", 2, t0()),
        Err(IcmError::StaleAttempt {
            expected: 2,
            current: 1,
            ..
        })
    ));
    assert!(matches!(
        update_internal_task(
            &mut run,
            &wf,
            "a",
            2,
            "t1",
            InternalTaskStatus::Done,
            Waiver::default(),
            t0()
        ),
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
        decide_node(
            &mut run,
            &wf,
            &wi,
            &[],
            &BTreeMap::new(),
            "a",
            2,
            &digests,
            approval_record(2, "sha256:x", ApprovalDecision::Approved),
            t0()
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
    let wi = work_item("feature");
    let mut consumer = node("consumer", NodeKind::Task);
    consumer.inputs = vec![
        ArtifactRef {
            node_id: "start".into(),
            path: "branch.md".into(),
            required: true,
            require_approved: false,
            allow_if_branch_not_taken: true,
            allow_rejected_evidence: false,
        },
        ArtifactRef {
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
    let wi = work_item("feature");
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

    request_human_input(&mut run, &wf, "collab", 1, t0()).unwrap();
    assert_eq!(
        run.latest_execution("collab").unwrap().status,
        NodeExecStatus::WaitingHuman
    );
    assert_eq!(run.status, RunStatus::WaitingHuman);

    submit_human_input(&mut run, &wf, "collab", 1, t0()).unwrap();
    assert_eq!(
        run.latest_execution("collab").unwrap().status,
        NodeExecStatus::Running
    );
    // A remark while the step is being worked on changes nothing.
    submit_human_input(&mut run, &wf, "collab", 1, t0()).unwrap();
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
    let wi = work_item("feature");
    let mut draft = node("draft", NodeKind::Task);
    draft.governance.approval_required = true;
    draft.outputs.push(ArtifactContract {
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
    let err = decide_node(
        &mut run,
        &wf,
        &wi,
        &[],
        &BTreeMap::new(),
        "draft",
        1,
        &tampered,
        approval_record(1, &stored_digest, ApprovalDecision::Approved),
        t0(),
    )
    .unwrap_err();
    assert!(matches!(err, IcmError::ContractViolation(_)));

    // Valid approval preserves outcome & data intact and completes the run.
    decide_node(
        &mut run,
        &wf,
        &wi,
        &[],
        &BTreeMap::new(),
        "draft",
        1,
        &digests,
        approval_record(1, &stored_digest, ApprovalDecision::Approved),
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
    let wi = work_item("feature");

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
    decide_node(
        &mut run_a,
        &wf_a,
        &wi,
        &[],
        &BTreeMap::new(),
        "gate",
        1,
        &BTreeMap::new(),
        approval_record(1, &dig, ApprovalDecision::Rejected),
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
    decide_node(
        &mut run_b,
        &wf_b,
        &wi,
        &[],
        &BTreeMap::new(),
        "gate",
        1,
        &BTreeMap::new(),
        approval_record(1, &dig_b, ApprovalDecision::Rejected),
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
    let wi = work_item("feature");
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
        &wf,
        "work",
        1,
        "check",
        InternalTaskStatus::Skipped,
        Waiver::default(),
        t0(),
    )
    .unwrap();
    update_internal_task(
        &mut run,
        &wf,
        "work",
        1,
        "lint",
        InternalTaskStatus::Done,
        Waiver::default(),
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

    // Done on check, Skipped on waivable lint WITHOUT waiver_reason/waived_by fails.
    update_internal_task(
        &mut run,
        &wf,
        "work",
        1,
        "check",
        InternalTaskStatus::Done,
        Waiver::default(),
        t0(),
    )
    .unwrap();
    update_internal_task(
        &mut run,
        &wf,
        "work",
        1,
        "lint",
        InternalTaskStatus::Skipped,
        Waiver::default(),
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
        decide_node(
            &mut run,
            &wf,
            &wi,
            &[],
            &BTreeMap::new(),
            "work",
            1,
            &BTreeMap::new(),
            approval_record(1, &dig, ApprovalDecision::Approved),
            t0()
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
    decide_node(
        &mut run,
        &wf,
        &wi,
        &[],
        &BTreeMap::new(),
        "work",
        1,
        &BTreeMap::new(),
        approval_record(1, &dig, ApprovalDecision::Approved),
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
    let wi = work_item("feature");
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

    let be_done = make_managed_task(
        "T-be-1",
        "plan",
        1,
        1,
        None,
        Some("backend"),
        ManagedTaskStatus::Done,
    );
    // A task that names the step counts too, even without the group of that step.
    let named_open = make_managed_task(
        "T-be-named",
        "plan",
        1,
        1,
        Some("be"),
        None,
        ManagedTaskStatus::Open,
    );
    let refused = complete_node(
        &mut run,
        &wf,
        &wi,
        &[be_done.clone(), named_open],
        "be",
        1,
        CompleteNodeInput::default(),
        &BTreeMap::new(),
        t0(),
    );
    assert!(refused.unwrap_err().to_string().contains("T-be-named"));

    // Adding a Done task in "backend" satisfies AllDone even with fe_open and be_cancelled present.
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
    let wi = work_item("chore");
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
    let wi_other = work_item("spike");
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
    let run_fail = start_run("r3".into(), &wi_other, &wf_no_def, BTreeMap::new(), t0()).unwrap();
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
    let wi = work_item("feature");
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

    // The join went on without A, so its failure does not hold the run back.
    assert_eq!(run.status, RunStatus::Completed);

    // Somebody may still retry it.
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
    let wi = work_item("feature");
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
    let wi = work_item("feature");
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
    let wi = work_item("feature");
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
    let wi = work_item("fast");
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
    // With no other End that run could never finish, so it does not start.
    let refusal = start_run("r3".into(), &wi, &wf_all_skip, BTreeMap::new(), t0())
        .unwrap_err()
        .to_string();
    assert!(refusal.contains("'a', 'b'"), "{refusal}");

    let mut wf_other_end = wf_all_skip;
    wf_other_end.nodes.push(node("end2", NodeKind::End));
    wf_other_end.edges.push(fwd("e6", "split", "end2"));
    let run3 = start_run("r3".into(), &wi, &wf_other_end, BTreeMap::new(), t0()).unwrap();
    for id in ["join", "end"] {
        assert_eq!(
            run3.latest_execution(id).unwrap().status,
            NodeExecStatus::Skipped
        );
    }
    assert_eq!(run3.status, RunStatus::Completed);
}

// -------------------------------------------------------------------------
// 14. Rewind (request_revision), reconciliation (origin OR executor), and
//     fresh downstream attempt reactivation (F-05, 3.2)
// -------------------------------------------------------------------------
#[test]
fn request_revision_supersedes_descendants_reconciles_origin_and_executor_and_reactivates() {
    let wi = work_item("feature");
    // start -> split -> spec -> design -> build -> join -> end
    //                 \-> parallel ----------------^
    let mut wf = workflow(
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

    let build = wf.nodes.iter_mut().find(|n| n.id == "build").unwrap();
    build.profile = ExecutionProfile::Execution;
    build.task_policy.managed_tasks = Some(ManagedTaskPolicy {
        task_group: Some("backend".into()),
        generates_tasks: false,
        executes_tasks: true,
        min_tasks_required: 0,
        max_parallel_tasks: 1,
        completion_rule: ManagedTaskCompletionRule::ExplicitComplete,
    });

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
        // Belongs to "build" through its group, although no agent worked on it yet.
        make_managed_task(
            "T-group",
            "parallel",
            1,
            1,
            None,
            Some("backend"),
            ManagedTaskStatus::Open,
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

    // Tasks affected via origin or owner marked ReconciliationRequired; unaffected untouched.
    assert_eq!(
        tasks[0].meta.status,
        ManagedTaskStatus::ReconciliationRequired
    );
    assert_eq!(
        tasks[1].meta.status,
        ManagedTaskStatus::ReconciliationRequired
    );
    assert_eq!(tasks[2].meta.status, ManagedTaskStatus::Done);
    assert_eq!(
        tasks[3].meta.status,
        ManagedTaskStatus::ReconciliationRequired
    );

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

    resolve_reconciliation(&mut run, &wf, &rec_id, "alice", "Kept commit".into(), t0()).unwrap();
    assert_eq!(run.status, RunStatus::Completed);
}

// -------------------------------------------------------------------------
// 15. Historical replaced failure does not block completion; UserCancelled does
// -------------------------------------------------------------------------
#[test]
fn terminal_status_ignores_historical_failures_and_blocks_on_user_cancelled() {
    let wi = work_item("feature");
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

    // Neither the cancelled first attempt of B nor the failed one of A blocks completion.
    let b2 = retry_node(&mut run, &wf, "b", 1, t0()).unwrap();
    start_node(&mut run, &wf, "b", b2, &[], t0()).unwrap();
    complete_node(
        &mut run,
        &wf,
        &wi,
        &[],
        "b",
        b2,
        CompleteNodeInput::default(),
        &BTreeMap::new(),
        t0(),
    )
    .unwrap();
    assert_eq!(run.status, RunStatus::Completed);
}

// -------------------------------------------------------------------------
// 16. Unlisted ancestor revision requires allow_unlisted_ancestor_revision
// -------------------------------------------------------------------------
#[test]
fn revision_authorization_checks_edge_or_governance_flag() {
    let wi = work_item("feature");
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
    let wi = work_item("feature");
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
    let unauth_err = decide_node(
        &mut run,
        &wf,
        &wi,
        &[],
        &BTreeMap::new(),
        "review",
        1,
        &BTreeMap::new(),
        approval_record(
            1,
            &empty_digest,
            ApprovalDecision::RevisionRequested {
                target_node_id: "start".into(),
                reason: "nope".into(),
            },
        ),
        t0(),
    )
    .unwrap_err();
    assert!(matches!(unauth_err, IcmError::InvalidTransition(_)));
    assert_eq!(run.epoch, 1);
    assert!(run.latest_execution("review").unwrap().approvals.is_empty());

    // Authorized RevisionRequested bumps epoch, supersedes review/end, and readies spec attempt 2.
    let ready = decide_node(
        &mut run,
        &wf,
        &wi,
        &[],
        &BTreeMap::new(),
        "review",
        1,
        &BTreeMap::new(),
        approval_record(
            1,
            &empty_digest,
            ApprovalDecision::RevisionRequested {
                target_node_id: "spec".into(),
                reason: "Clarify acceptance criteria".into(),
            },
        ),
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
    let wi = work_item("feature");
    let mut draft = node("draft", NodeKind::Task);
    draft.outputs.push(ArtifactContract {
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
    empty.insert("spec.md".into(), engineer_icm::context::sha256_digest(b""));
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
    let wi = work_item("feature");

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
    decide_node(
        &mut run_q,
        &wf_quorum,
        &wi,
        &[],
        &BTreeMap::new(),
        "gate",
        1,
        &BTreeMap::new(),
        approval_record(1, &dig, ApprovalDecision::Rejected),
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
    let wi = work_item("feature");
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
    let wi = work_item("feature");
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
    decide_node(
        &mut run,
        &wf,
        &wi,
        &[],
        &BTreeMap::new(),
        "gate",
        1,
        &BTreeMap::new(),
        approval_record(1, &dig, ApprovalDecision::Rejected),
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
    let wi = work_item("feature");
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
            trunks,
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
    let wi = work_item("feature");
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
            trunks,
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
        output: None,
        checked_at: t0(),
    });
    complete(&mut run, &trunks).unwrap();
    assert_eq!(run.status, RunStatus::Completed);
}

#[test]
fn approving_checks_trunk_integration_like_completing_does() {
    let wi = work_item("feature");
    let wf = delivery_workflow(true);
    let mut run = start_run("r1".into(), &wi, &wf, BTreeMap::new(), t0()).unwrap();
    start_node(&mut run, &wf, "delivery", 1, &[], t0()).unwrap();
    let mut trunks = unintegrated_trunk();
    complete_node_with_trunks(
        &mut run,
        &wf,
        &wi,
        &[],
        &trunks,
        "delivery",
        1,
        CompleteNodeInput::default(),
        &BTreeMap::new(),
        t0(),
    )
    .unwrap();
    let digest = compute_candidate_digest("", &BTreeMap::new(), &BTreeMap::new());

    let approve = |run: &mut WorkflowRun, trunks: &BTreeMap<String, TrunkState>| {
        decide_node(
            run,
            &wf,
            &wi,
            &[],
            trunks,
            "delivery",
            1,
            &BTreeMap::new(),
            approval_record(1, &digest, ApprovalDecision::Approved),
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
    let wi = work_item("feature");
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
            &trunks,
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
    let wi = work_item("feature");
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
    let wi = work_item("feature");
    let mut draft = node("draft", NodeKind::Task);
    draft.governance.approval_required = true;
    draft.outputs = vec![ArtifactContract {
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
    let wi = work_item("feature");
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
    let wi = work_item("feature");
    let record = approval_record(1, digest, decision);
    decide_node(
        run,
        wf,
        &wi,
        &[],
        &BTreeMap::new(),
        "draft",
        1,
        digests,
        record,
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
    let wi = work_item("feature");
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
