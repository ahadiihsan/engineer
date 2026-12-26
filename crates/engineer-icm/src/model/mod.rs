//! Pure ICM domain models (Rev 2/3 seven-contract node model, epoch/attempt runs,
//! independent governance, context policies, and managed/internal tasks).

pub mod actor;
pub mod condition;
pub mod node;
pub mod policy;
pub mod run;
pub mod task;
pub mod workflow;

pub use actor::{ActorDirectory, ActorProfile, AuthorityEnforcement, ParticipantSpec};
pub use condition::{ConditionExpr, ConditionOp};
pub use node::{
    ArtifactContract, ArtifactRef, AutomationCapability, ExecutionProfile, GovernanceSpec,
    InternalTaskTemplate, JoinPolicy, ManagedTaskCompletionRule, ManagedTaskPolicy,
    NodeContextSpec, NodeDef, NodeKind, TaskPolicy,
};
pub(crate) use policy::artifact_source;
pub use policy::{
    ContextPolicyDef, ContextSnapshot, ContextSource, DriftPolicy, EnforcementLevel,
    InputResolutionStatus, PolicyRef, PolicyScope, ResolvedFile, ResolvedInput, ResolvedTarget,
    ResourceResolutionMode, TargetAccessMode, TargetAccessRule,
};
pub use run::{
    ApprovalDecision, ApprovalRecord, CancelReason, EdgeState, GovernanceState, IcmWorkItem,
    NodeExecStatus, NodeExecution, NodeResult, ReconciliationItem, RevisionRecord, RunStatus,
    WorkflowRun, MCP_ACTOR_ID,
};
pub use task::{
    is_task_settings_locked, normalize_task_depends_on, unsatisfied_task_dependencies,
    validate_task_dependencies, InternalTask, InternalTaskStatus, ManagedTask,
    ManagedTaskAgentConfig, ManagedTaskAgentMode, ManagedTaskMeta, ManagedTaskPriority,
    ManagedTaskSeverity, ManagedTaskStatus, RunExecutionState, ScopeExceptionRecord, TaskDiffStats,
    TaskExecRecord, TaskExecStatus, TrunkState, TrunkVerification, VerificationOutcome,
};
pub use workflow::{EdgeDef, EdgeKind, PinnedPolicyRef, WorkflowDef};

pub(crate) fn default_true() -> bool {
    true
}

pub(crate) fn default_one() -> usize {
    1
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{DateTime, Utc};
    use std::collections::BTreeMap;

    fn ts(s: &str) -> DateTime<Utc> {
        s.parse().expect("valid RFC-3339 timestamp")
    }

    fn round_trip_yaml<T>(value: &T) -> T
    where
        T: serde::Serialize + serde::de::DeserializeOwned + PartialEq + std::fmt::Debug,
    {
        let yaml = serde_yaml::to_string(value).expect("serialize to YAML");
        let back: T = serde_yaml::from_str(&yaml).expect("deserialize from YAML");
        assert_eq!(&back, value);
        back
    }

    #[test]
    fn actor_directory_and_participants_round_trip() {
        let dir = ActorDirectory {
            enforcement: AuthorityEnforcement::AdvisoryLocal,
            actors: vec![ActorProfile {
                id: "alice".into(),
                name: "Alice".into(),
                roles: vec!["product_owner".into(), "reviewer".into()],
                description: "Workspace owner".into(),
            }],
        };
        round_trip_yaml(&dir);

        for participant in [
            ParticipantSpec::Human {
                role: Some("reviewer".into()),
            },
            ParticipantSpec::Agent {
                runner: "claude".into(),
                model: Some("sonnet".into()),
                thinking_level: Some("high".into()),
            },
            ParticipantSpec::HumanAgent {
                runner: "codex".into(),
                model: None,
                thinking_level: None,
                human_role: Some("tech_lead".into()),
            },
            ParticipantSpec::System,
        ] {
            let yaml = serde_yaml::to_string(&participant).expect("serialize participant");
            assert!(yaml.contains("kind:"));
            if matches!(participant, ParticipantSpec::Agent { .. }) {
                assert!(
                    !yaml.contains("fresh_session"),
                    "ParticipantSpec::Agent must not contain fresh_session"
                );
            }
            let back: ParticipantSpec = serde_yaml::from_str(&yaml).expect("deserialize");
            assert_eq!(back, participant);
        }
    }

    #[test]
    fn condition_expr_round_trip_all_variants() {
        let expr = ConditionExpr::All {
            conditions: vec![
                ConditionExpr::Always,
                ConditionExpr::Compare {
                    field: "governance.decision".into(),
                    op: ConditionOp::Eq,
                    value: Some(serde_json::json!("approved")),
                },
                ConditionExpr::ArtifactExists {
                    node_id: "spec".into(),
                    path: "spec.md".into(),
                },
                ConditionExpr::Any {
                    conditions: vec![
                        ConditionExpr::Compare {
                            field: "work_item.work_type".into(),
                            op: ConditionOp::In,
                            value: Some(serde_json::json!(["feature", "spike"])),
                        },
                        ConditionExpr::Not {
                            condition: Box::new(ConditionExpr::Compare {
                                field: "tasks.has_open".into(),
                                op: ConditionOp::Eq,
                                value: Some(serde_json::json!(true)),
                            }),
                        },
                    ],
                },
            ],
        };
        let yaml = serde_yaml::to_string(&expr).expect("serialize condition");
        assert!(yaml.contains("type: all"));
        assert!(yaml.contains("type: compare"));
        assert!(yaml.contains("type: artifact_exists"));
        let back: ConditionExpr = serde_yaml::from_str(&yaml).expect("deserialize condition");
        assert_eq!(back, expr);
    }

    #[test]
    fn context_policy_and_snapshot_round_trip() {
        let policy = ContextPolicyDef {
            id: "backend-core".into(),
            scope: PolicyScope::Workspace,
            name: "Backend Core".into(),
            description: "Shared backend rules".into(),
            version: 2,
            mount: vec![
                ContextSource::WorkItemFile {
                    path: "brief.md".into(),
                    resolution_mode: ResourceResolutionMode::CapturedCopy,
                },
                ContextSource::NodeArtifact {
                    node_id: "spec".into(),
                    path: "spec.md".into(),
                    resolution_mode: ResourceResolutionMode::LiveWithHashCheck,
                },
                ContextSource::InlineNote {
                    name: "reminder".into(),
                    content: "Keep scope narrow".into(),
                    resolution_mode: ResourceResolutionMode::CapturedCopy,
                },
            ],
            reference: vec![
                ContextSource::RepoFile {
                    repo: "api".into(),
                    path: "README.md".into(),
                    resolution_mode: ResourceResolutionMode::LiveWithHashCheck,
                },
                ContextSource::WorkspaceFile {
                    path: "docs/architecture.md".into(),
                    resolution_mode: ResourceResolutionMode::LiveWithHashCheck,
                },
            ],
            exclude: vec!["**/drafts/**".into()],
            hard_exclude: vec!["**/.env".into()],
            targets: vec![TargetAccessRule {
                repo: "api".into(),
                mode: TargetAccessMode::ReadWrite,
                allowed_paths: vec!["src/**".into()],
                excluded_paths: vec!["src/secrets/**".into()],
            }],
            instruction_constraints: vec!["No unrequested refactors".into()],
            updated_at: Some(ts("2026-12-19T00:00:00Z")),
        };
        round_trip_yaml(&policy);
        assert_eq!(
            policy.mount[0].resolution_mode(),
            ResourceResolutionMode::CapturedCopy
        );

        let snapshot = ContextSnapshot {
            node_id: "build".into(),
            attempt: 1,
            epoch: 1,
            fresh_session: true,
            session_isolation: EnforcementLevel::Enforced,
            drift_policy: DriftPolicy::BlockUntilRefreshed,
            artifact_write_enforcement: EnforcementLevel::Enforced,
            reference_allowlist_enforcement: EnforcementLevel::Enforced,
            fs_isolation_enforcement: EnforcementLevel::Advisory,
            policy_keys: vec!["workspace:backend-core@2".into()],
            mounted_files: vec![ResolvedFile {
                logical_source: "node:spec:spec.md".into(),
                resolved_path: "/tmp/spec.md".into(),
                resolution_mode: ResourceResolutionMode::LiveWithHashCheck,
                captured_path: None,
                sha256: "abc123".into(),
                size_bytes: 42,
                enforcement: EnforcementLevel::Enforced,
            }],
            reference_files: Vec::new(),
            excluded_paths: vec!["**/drafts/**".into()],
            hard_excluded_paths: vec!["**/.env".into()],
            targets: vec![ResolvedTarget {
                repo: "api".into(),
                mode: TargetAccessMode::ReadOnly,
                allowed_paths: vec!["src/**".into()],
                excluded_paths: vec![],
                clamped_by_profile: true,
                enforcement: EnforcementLevel::Advisory,
            }],
            instruction_constraints: vec!["No unrequested refactors".into()],
            inputs: vec![ResolvedInput {
                node_id: "spec".into(),
                path: "spec.md".into(),
                required: true,
                status: InputResolutionStatus::RejectedProducer,
                producer_attempt: Some(1),
                producer_epoch: Some(1),
                resolved_path: None,
                sha256: None,
                message: Some("Producer governance rejected".into()),
            }],
            resolved_at: ts("2026-12-19T00:00:00Z"),
        };
        round_trip_yaml(&snapshot);
    }

    #[test]
    fn workflow_node_and_helpers_round_trip() {
        let pinned = PinnedPolicyRef {
            scope: PolicyScope::Global,
            id: "base".into(),
            version: 3,
        };
        assert_eq!(pinned.key(), "global:base@3");

        let ws_pinned = PinnedPolicyRef {
            scope: PolicyScope::Workspace,
            id: "base".into(),
            version: 3,
        };
        assert_eq!(ws_pinned.key(), "workspace:base@3");
        assert_ne!(pinned.key(), ws_pinned.key());

        let node_ctx = NodeContextSpec::default();
        assert!(node_ctx.fresh_session);
        assert_eq!(node_ctx.drift_policy, DriftPolicy::WarnAndContinue);

        let wf = WorkflowDef {
            id: "sample".into(),
            scope: PolicyScope::Workspace,
            name: "Sample Workflow".into(),
            description: "Covers all node kinds and helpers".into(),
            version: 1,
            nodes: vec![
                NodeDef {
                    id: "start".into(),
                    name: "Start".into(),
                    description: String::new(),
                    instructions: String::new(),
                    instruction_constraints: vec![],
                    kind: NodeKind::Start,
                    context: NodeContextSpec::default(),
                    participant: ParticipantSpec::System,
                    profile: ExecutionProfile::Cognitive,
                    requires_repo: false,
                    targets: vec![],
                    automation: None,
                    task_policy: TaskPolicy::default(),
                    inputs: vec![],
                    outputs: vec![],
                    governance: GovernanceSpec::default(),
                    board_group: None,
                    assignee: None,
                    position_x: 0.0,
                    position_y: 0.0,
                },
                NodeDef {
                    id: "verify".into(),
                    name: "Verify".into(),
                    description: String::new(),
                    instructions: "Run verification".into(),
                    instruction_constraints: vec![],
                    kind: NodeKind::Task,
                    context: NodeContextSpec {
                        policy_refs: vec![PolicyRef {
                            scope: PolicyScope::Global,
                            id: "base".into(),
                            version: Some(3),
                        }],
                        mount: vec![],
                        reference: vec![],
                        exclude: vec![],
                        fresh_session: true,
                        drift_policy: DriftPolicy::WarnAndContinue,
                    },
                    participant: ParticipantSpec::Agent {
                        runner: "claude".into(),
                        model: None,
                        thinking_level: None,
                    },
                    profile: ExecutionProfile::Automation,
                    requires_repo: true,
                    targets: vec![TargetAccessRule {
                        repo: "api".into(),
                        mode: TargetAccessMode::ReadOnly,
                        allowed_paths: vec![],
                        excluded_paths: vec![],
                    }],
                    automation: Some(AutomationCapability::AllowedCommand {
                        command_id: "cargo_test".into(),
                        args: vec!["--workspace".into()],
                    }),
                    task_policy: TaskPolicy {
                        internal_tasks: vec![InternalTaskTemplate {
                            id: "check".into(),
                            title: "Check logs".into(),
                            required: true,
                            allow_waiver: false,
                        }],
                        managed_tasks: Some(ManagedTaskPolicy {
                            task_group: Some("backend".into()),
                            generates_tasks: false,
                            executes_tasks: true,
                            min_tasks_required: 1,
                            max_parallel_tasks: 2,
                            completion_rule: ManagedTaskCompletionRule::AllDone {
                                allow_zero_done: false,
                            },
                        }),
                    },
                    inputs: vec![ArtifactRef {
                        node_id: "start".into(),
                        path: "brief.md".into(),
                        required: true,
                        require_approved: true,
                        allow_if_branch_not_taken: false,
                        allow_rejected_evidence: false,
                    }],
                    outputs: vec![ArtifactContract {
                        path: "report.md".into(),
                        required: true,
                        non_empty: true,
                        description: "Verification report".into(),
                    }],
                    governance: GovernanceSpec {
                        approval_required: true,
                        approver_roles: vec!["tech_lead".into()],
                        allow_unlisted_ancestor_revision: false,
                    },
                    board_group: Some("Verification".into()),
                    assignee: Some("reviewer".into()),
                    position_x: 100.0,
                    position_y: 0.0,
                },
                NodeDef {
                    id: "join".into(),
                    name: "Join".into(),
                    description: String::new(),
                    instructions: String::new(),
                    instruction_constraints: vec![],
                    kind: NodeKind::Join {
                        policy: JoinPolicy::Quorum {
                            count: 2,
                            cancel_remaining: true,
                        },
                    },
                    context: NodeContextSpec::default(),
                    participant: ParticipantSpec::System,
                    profile: ExecutionProfile::Cognitive,
                    requires_repo: false,
                    targets: vec![],
                    automation: Some(AutomationCapability::VerifyTarget { repo: "api".into() }),
                    task_policy: TaskPolicy::default(),
                    inputs: vec![],
                    outputs: vec![],
                    governance: GovernanceSpec::default(),
                    board_group: None,
                    assignee: None,
                    position_x: 200.0,
                    position_y: 0.0,
                },
            ],
            edges: vec![
                EdgeDef {
                    id: "e_b".into(),
                    from: "start".into(),
                    to: "verify".into(),
                    kind: EdgeKind::Forward,
                    label: None,
                    priority: 10,
                    is_default: false,
                    condition: Some(ConditionExpr::Always),
                },
                EdgeDef {
                    id: "e_a2".into(),
                    from: "start".into(),
                    to: "join".into(),
                    kind: EdgeKind::Forward,
                    label: Some("fast".into()),
                    priority: 1,
                    is_default: false,
                    condition: None,
                },
                EdgeDef {
                    id: "e_a1".into(),
                    from: "start".into(),
                    to: "join".into(),
                    kind: EdgeKind::Forward,
                    label: None,
                    priority: 1,
                    is_default: true,
                    condition: None,
                },
                EdgeDef {
                    id: "rev_1".into(),
                    from: "verify".into(),
                    to: "start".into(),
                    kind: EdgeKind::Revision,
                    label: Some("rework".into()),
                    priority: 0,
                    is_default: false,
                    condition: None,
                },
            ],
            updated_at: Some(ts("2026-12-19T00:00:00Z")),
        };

        let yaml = serde_yaml::to_string(&wf).expect("serialize workflow");
        assert!(yaml.contains("type: join"));
        assert!(yaml.contains("mode: quorum"));
        assert!(yaml.contains("kind: allowed_command"));
        assert!(yaml.contains("kind: verify_target"));
        assert!(!yaml.contains("allow_write_in_cognitive"));
        let back: WorkflowDef = serde_yaml::from_str(&yaml).expect("deserialize workflow");
        assert_eq!(back, wf);

        assert_eq!(back.node("verify").map(|n| n.name.as_str()), Some("Verify"));
        assert!(back.node("missing").is_none());

        let outgoing: Vec<&str> = back
            .outgoing_forward_edges("start")
            .into_iter()
            .map(|e| e.id.as_str())
            .collect();
        assert_eq!(outgoing, vec!["e_a1", "e_a2", "e_b"]);

        let incoming: Vec<&str> = back
            .incoming_forward_edges("join")
            .into_iter()
            .map(|e| e.id.as_str())
            .collect();
        assert_eq!(incoming, vec!["e_a2", "e_a1"]);

        // Ensure NodeDef deserialized without fresh_session defaults to true.
        let minimal_node: NodeDef = serde_yaml::from_str("id: n1\nname: N1\nkind:\n  type: task\n")
            .expect("deserialize minimal node");
        assert!(minimal_node.context.fresh_session);
        assert!(minimal_node.requires_repo);
    }

    #[test]
    fn tasks_and_execution_state_round_trip() {
        assert!(ManagedTaskPriority::Critical.rank() < ManagedTaskPriority::High.rank());
        assert!(ManagedTaskPriority::High.rank() < ManagedTaskPriority::Medium.rank());
        assert!(ManagedTaskPriority::Medium.rank() < ManagedTaskPriority::Low.rank());
        assert!(ManagedTaskSeverity::Critical.rank() < ManagedTaskSeverity::Major.rank());
        assert!(ManagedTaskSeverity::Major.rank() < ManagedTaskSeverity::Minor.rank());
        assert!(ManagedTaskSeverity::Minor.rank() < ManagedTaskSeverity::Trivial.rank());

        let task = ManagedTask {
            meta: ManagedTaskMeta {
                id: "T-001".into(),
                title: "Implement endpoint".into(),
                status: ManagedTaskStatus::ReconciliationRequired,
                priority: ManagedTaskPriority::High,
                severity: ManagedTaskSeverity::Major,
                order: Some(1),
                auto_work: true,
                agent_config: ManagedTaskAgentConfig {
                    mode: ManagedTaskAgentMode::Custom,
                    agent: Some("claude".into()),
                    model: Some("claude-sonnet-4".into()),
                    thinking_level: Some("high".into()),
                },
                origin_node_id: "plan".into(),
                origin_attempt: 1,
                origin_epoch: 1,
                executor_node_id: Some("backend_dev".into()),
                task_group: Some("backend".into()),
                target_repo: Some("api".into()),
                target_paths: vec!["src/routes.rs".into()],
                depends_on: vec![],
                retained_in_epoch: Some(2),
                scope_exceptions: vec![ScopeExceptionRecord {
                    actor_id: "alice".into(),
                    actor_role: "tech_lead".into(),
                    reason: "Need shared DTO".into(),
                    added_paths: vec!["src/dto.rs".into()],
                    approved_at: ts("2026-12-19T01:00:00Z"),
                }],
                created_at: ts("2026-12-19T00:00:00Z"),
                updated_at: ts("2026-12-19T01:00:00Z"),
            },
            body: "Task details".into(),
        };
        round_trip_yaml(&task);

        let mut trunks = BTreeMap::new();
        trunks.insert(
            "api".into(),
            TrunkState {
                repo: "api".into(),
                base_branch: "main".into(),
                trunk_branch: "icm/trunk/run-1".into(),
                merged_tasks: vec!["T-001".into()],
                integrated: false,
                handoff_pr_url: Some("https://example.invalid/pr/42".into()),
                verification: None,
            },
        );
        let mut tasks = BTreeMap::new();
        tasks.insert(
            "T-001".into(),
            TaskExecRecord {
                task_id: "T-001".into(),
                status: TaskExecStatus::Interrupted,
                task_exec_attempt: 2,
                executor_attempt: 1,
                executor_node_id: Some("backend_dev".into()),
                repo: Some("api".into()),
                branch: Some("icm/task/T-001".into()),
                worktree_path: Some("/tmp/wt".into()),
                dirty_worktree: true,
                existing_commits: vec!["deadbeef".into()],
                scope_violations: vec!["README.md".into()],
                diff_stats: Some(TaskDiffStats {
                    files_changed: 2,
                    additions: 14,
                    deletions: 3,
                }),
                last_error: Some("server restarted".into()),
                updated_at: Some(ts("2026-12-19T02:00:00Z")),
            },
        );
        let exec_state = RunExecutionState {
            active: true,
            trunks,
            tasks,
        };
        round_trip_yaml(&exec_state);
    }

    #[test]
    fn work_item_run_and_helpers_round_trip() {
        let mut metadata = BTreeMap::new();
        metadata.insert("priority".into(), serde_json::json!("p1"));
        let item = IcmWorkItem {
            id: "WI-001".into(),
            title: "Custom workflow".into(),
            objective: "Ship it".into(),
            work_type: "feature".into(),
            tags: vec!["icm".into()],
            metadata,
            active_run_id: Some("run-1".into()),
            created_at: ts("2026-12-19T00:00:00Z"),
            updated_at: ts("2026-12-19T00:00:00Z"),
        };
        round_trip_yaml(&item);

        assert!(NodeExecStatus::Completed.is_terminal());
        assert!(NodeExecStatus::Failed.is_terminal());
        assert!(NodeExecStatus::Skipped.is_terminal());
        assert!(NodeExecStatus::Superseded.is_terminal());
        assert!(NodeExecStatus::Cancelled.is_terminal());
        assert!(!NodeExecStatus::Pending.is_terminal());
        assert!(!NodeExecStatus::Ready.is_terminal());
        assert!(!NodeExecStatus::Blocked.is_terminal());
        assert!(!NodeExecStatus::Running.is_terminal());
        assert!(!NodeExecStatus::WaitingHuman.is_terminal());
        assert!(!NodeExecStatus::AwaitingApproval.is_terminal());

        let pinned = PinnedPolicyRef {
            scope: PolicyScope::Workspace,
            id: "backend".into(),
            version: 1,
        };
        let mut pinned_policies = BTreeMap::new();
        pinned_policies.insert(pinned.key(), pinned);

        let mut edge_states = BTreeMap::new();
        edge_states.insert("e1".into(), EdgeState::Activated);

        let mut data = BTreeMap::new();
        data.insert("score".into(), serde_json::json!(99));
        let mut artifact_digests = BTreeMap::new();
        artifact_digests.insert("spec.md".into(), "sha256:abc".into());

        let mut run = WorkflowRun {
            id: "run-1".into(),
            work_item_id: "WI-001".into(),
            workflow_id: "sample".into(),
            workflow_scope: PolicyScope::Workspace,
            workflow_version: 1,
            epoch: 2,
            status: RunStatus::WaitingHuman,
            pinned_policies,
            executions: vec![
                NodeExecution {
                    node_id: "spec".into(),
                    attempt: 1,
                    epoch: 1,
                    status: NodeExecStatus::Superseded,
                    cancel_reason: Some(CancelReason::Superseded),
                    blocked_reason: None,
                    governance_state: GovernanceState::RevisionRequested,
                    internal_tasks: vec![],
                    result: None,
                    approvals: vec![ApprovalRecord {
                        attempt: 1,
                        candidate_digest: "dig-1".into(),
                        authority_enforcement: AuthorityEnforcement::AdvisoryLocal,
                        actor_id: "alice".into(),
                        actor_role: "reviewer".into(),
                        decision: ApprovalDecision::RevisionRequested {
                            target_node_id: "brief".into(),
                            reason: "Clarify scope".into(),
                        },
                        comment: "Please tighten".into(),
                        decided_at: ts("2026-12-19T01:00:00Z"),
                    }],
                    revision_reason: None,
                    started_at: Some(ts("2026-12-19T00:00:00Z")),
                    completed_at: Some(ts("2026-12-19T01:00:00Z")),
                },
                NodeExecution {
                    node_id: "spec".into(),
                    attempt: 2,
                    epoch: 2,
                    status: NodeExecStatus::AwaitingApproval,
                    cancel_reason: None,
                    blocked_reason: None,
                    governance_state: GovernanceState::Pending,
                    internal_tasks: vec![InternalTask {
                        id: "it-1".into(),
                        title: "Verify links".into(),
                        required: true,
                        allow_waiver: true,
                        status: InternalTaskStatus::Skipped,
                        waiver_reason: Some("Offline".into()),
                        waived_by: Some("alice".into()),
                        updated_at: Some(ts("2026-12-19T02:00:00Z")),
                    }],
                    result: Some(NodeResult {
                        outcome: "ready".into(),
                        data,
                        artifact_digests,
                        candidate_digest: "dig-2".into(),
                        actor_id: Some("agent".into()),
                        actor_role: None,
                        summary: "Draft ready".into(),
                        completed_at: ts("2026-12-19T02:00:00Z"),
                    }),
                    approvals: vec![ApprovalRecord {
                        attempt: 2,
                        candidate_digest: "dig-2".into(),
                        authority_enforcement: AuthorityEnforcement::AdvisoryLocal,
                        actor_id: "bob".into(),
                        actor_role: "approver".into(),
                        decision: ApprovalDecision::Approved,
                        comment: "LGTM".into(),
                        decided_at: ts("2026-12-19T02:05:00Z"),
                    }],
                    revision_reason: Some("Clarify scope".into()),
                    started_at: Some(ts("2026-12-19T01:30:00Z")),
                    completed_at: None,
                },
            ],
            edge_states,
            revisions: vec![RevisionRecord {
                epoch: 2,
                from_node_id: "spec".into(),
                from_attempt: 1,
                target_node_id: "brief".into(),
                new_attempt: 2,
                reason: "Clarify scope".into(),
                actor_id: "alice".into(),
                requested_at: ts("2026-12-19T01:00:00Z"),
            }],
            reconciliation_items: vec![ReconciliationItem {
                id: "rec-1".into(),
                epoch: 2,
                kind: "merged_commit".into(),
                task_id: Some("T-001".into()),
                repo: Some("app".into()),
                description: "Commit deadbeef merged prior to rewind".into(),
                resolved: false,
                resolution_note: None,
                resolved_by: None,
            }],
            created_at: ts("2026-12-19T00:00:00Z"),
            updated_at: ts("2026-12-19T02:05:00Z"),
        };

        let yaml = serde_yaml::to_string(&run).expect("serialize run");
        assert!(yaml.contains("decision: revision_requested"));
        assert!(yaml.contains("decision: approved"));
        assert!(yaml.contains("authority_enforcement: advisory_local"));
        let back: WorkflowRun = serde_yaml::from_str(&yaml).expect("deserialize run");
        assert_eq!(back, run);

        assert_eq!(run.latest_execution("spec").map(|e| e.attempt), Some(2));
        assert!(run.latest_execution("unknown").is_none());
        if let Some(exec) = run.latest_execution_mut("spec") {
            exec.governance_state = GovernanceState::Approved;
        }
        assert_eq!(
            run.latest_execution("spec").map(|e| e.governance_state),
            Some(GovernanceState::Approved)
        );
    }

    #[test]
    fn managed_task_legacy_defaults_and_agent_config_normalization() {
        let legacy_yaml = r#"
id: T-LEGACY
title: Legacy task
origin_node_id: tickets
origin_attempt: 1
origin_epoch: 1
created_at: 2026-12-19T00:00:00Z
updated_at: 2026-12-19T00:00:00Z
"#;
        let meta: ManagedTaskMeta =
            serde_yaml::from_str(legacy_yaml).expect("deserialize legacy meta");
        assert_eq!(meta.priority, ManagedTaskPriority::Medium);
        assert_eq!(meta.severity, ManagedTaskSeverity::Minor);
        assert_eq!(meta.order, None);
        assert!(meta.auto_work);
        assert_eq!(meta.agent_config.mode, ManagedTaskAgentMode::Default);

        // Default mode clears stray overrides.
        let cleared = ManagedTaskAgentConfig {
            mode: ManagedTaskAgentMode::Default,
            agent: Some("claude".into()),
            model: Some("sonnet".into()),
            thinking_level: Some("high".into()),
        }
        .normalized()
        .expect("default normalized");
        assert!(cleared.agent.is_none());
        assert!(cleared.model.is_none());
        assert!(cleared.thinking_level.is_none());

        // Custom mode requires an agent runner and trims values.
        assert!(ManagedTaskAgentConfig {
            mode: ManagedTaskAgentMode::Custom,
            agent: Some("   ".into()),
            model: None,
            thinking_level: None,
        }
        .normalized()
        .is_err());

        let custom = ManagedTaskAgentConfig {
            mode: ManagedTaskAgentMode::Custom,
            agent: Some(" codex ".into()),
            model: Some(" ".into()),
            thinking_level: Some(" high ".into()),
        }
        .normalized()
        .expect("custom normalized");
        assert_eq!(custom.agent.as_deref(), Some("codex"));
        assert!(custom.model.is_none());
        assert_eq!(custom.thinking_level.as_deref(), Some("high"));
    }

    #[test]
    fn managed_task_dependency_validation_and_settings_lock() {
        let mk = |id: &str, status: ManagedTaskStatus, deps: Vec<&str>| ManagedTask {
            meta: ManagedTaskMeta {
                id: id.into(),
                title: id.into(),
                status,
                priority: ManagedTaskPriority::Medium,
                severity: ManagedTaskSeverity::Minor,
                order: None,
                auto_work: true,
                agent_config: ManagedTaskAgentConfig::default(),
                origin_node_id: "tickets".into(),
                origin_attempt: 1,
                origin_epoch: 1,
                executor_node_id: Some("dev".into()),
                task_group: None,
                target_repo: None,
                target_paths: vec![],
                depends_on: deps.into_iter().map(str::to_owned).collect(),
                retained_in_epoch: None,
                scope_exceptions: vec![],
                created_at: ts("2026-12-19T00:00:00Z"),
                updated_at: ts("2026-12-19T00:00:00Z"),
            },
            body: String::new(),
        };

        // Valid DAG.
        let dag = vec![
            mk("a", ManagedTaskStatus::Done, vec![]),
            mk("b", ManagedTaskStatus::Open, vec!["a"]),
            mk("c", ManagedTaskStatus::Open, vec!["a", "b"]),
        ];
        assert!(validate_task_dependencies(&dag).is_ok());
        assert!(unsatisfied_task_dependencies(&dag[1], &dag).is_empty());
        assert_eq!(unsatisfied_task_dependencies(&dag[2], &dag), vec!["b"]);

        // Self-dependency, unknown dependency, and 3-node cycle.
        assert!(
            validate_task_dependencies(&[mk("a", ManagedTaskStatus::Open, vec!["a"])]).is_err()
        );
        assert!(
            validate_task_dependencies(&[mk("a", ManagedTaskStatus::Open, vec!["nope"])]).is_err()
        );
        let cycle = vec![
            mk("a", ManagedTaskStatus::Open, vec!["c"]),
            mk("b", ManagedTaskStatus::Open, vec!["a"]),
            mk("c", ManagedTaskStatus::Open, vec!["b"]),
        ];
        let err = validate_task_dependencies(&cycle).expect_err("must detect cycle");
        assert!(err.contains("circular"), "unexpected error: {err}");

        // Lock rules.
        let open = mk("o", ManagedTaskStatus::Open, vec![]);
        assert!(!is_task_settings_locked(&open, None));
        let running_rec = TaskExecRecord {
            task_id: "o".into(),
            status: TaskExecStatus::Running,
            task_exec_attempt: 1,
            executor_attempt: 1,
            executor_node_id: Some("dev".into()),
            repo: None,
            branch: None,
            worktree_path: None,
            dirty_worktree: false,
            existing_commits: vec![],
            scope_violations: vec![],
            diff_stats: None,
            last_error: None,
            updated_at: None,
        };
        assert!(is_task_settings_locked(&open, Some(&running_rec)));
        let in_progress = mk("p", ManagedTaskStatus::InProgress, vec![]);
        assert!(is_task_settings_locked(&in_progress, None));
        assert!(is_task_settings_locked(&in_progress, Some(&running_rec)));
        for status in [TaskExecStatus::Failed, TaskExecStatus::Interrupted] {
            let stopped = TaskExecRecord {
                status,
                ..running_rec.clone()
            };
            assert!(!is_task_settings_locked(&in_progress, Some(&stopped)));
        }
        assert!(is_task_settings_locked(
            &mk("d", ManagedTaskStatus::Done, vec![]),
            None
        ));
    }
}
