//! `builtin_parity` starter template reconstructing verified 8-stage Engineer
//! workflow semantics using generic ICM contracts, explicit `Join` nodes, and
//! delivery integration evidence.

use serde_json::json;

use crate::model::{
    ArtifactContract, ArtifactRef, ConditionExpr, ConditionOp, ContextPolicyDef, ExecutionProfile,
    GovernanceSpec, JoinPolicy, ManagedTaskCompletionRule, ManagedTaskPolicy, NodeContextSpec,
    NodeDef, NodeKind, ParticipantSpec, PolicyScope, TargetAccessMode, TargetAccessRule,
    TaskPolicy, WorkflowDef,
};
use crate::templates::{
    cmp_expr, conditional_edge, default_edge, forward_edge, policy_ref, revision_edge,
    structural_node, WorkflowTemplateBundle,
};

/// Returns the `builtin_parity` starter template bundle with its 3 reusable
/// context policies (`icm-intake-context`, `icm-architecture-readonly`,
/// `icm-dev-scoped`) and full 8-stage workflow (`triage` -> `delivery`).
pub fn builtin_parity_template() -> WorkflowTemplateBundle {
    let policies = vec![
        ContextPolicyDef {
            id: "icm-intake-context".to_owned(),
            scope: PolicyScope::Global,
            name: "ICM Intake Context".to_owned(),
            description: "Minimal intake and problem-framing context without repository write access.".to_owned(),
            version: 0,
            mount: Vec::new(),
            reference: Vec::new(),
            exclude: Vec::new(),
            hard_exclude: vec!["**/.env".to_owned(), "**/.git/**".to_owned()],
            targets: Vec::new(),
            instruction_constraints: vec![
                "Frame the objective and scope clearly before proposing implementation details."
                    .to_owned(),
            ],
            updated_at: None,
        },
        ContextPolicyDef {
            id: "icm-architecture-readonly".to_owned(),
            scope: PolicyScope::Global,
            name: "ICM Architecture (Read-Only)".to_owned(),
            description: "Read-only repository access for specification, design, ticket planning, verification, and delivery review.".to_owned(),
            version: 0,
            mount: Vec::new(),
            reference: Vec::new(),
            exclude: Vec::new(),
            hard_exclude: vec!["**/.env".to_owned(), "**/.git/**".to_owned()],
            targets: vec![TargetAccessRule {
                repo: "*".to_owned(),
                mode: TargetAccessMode::ReadOnly,
                allowed_paths: Vec::new(),
                excluded_paths: Vec::new(),
            }],
            instruction_constraints: vec![
                "Do not modify repository source files during cognitive or verification stages."
                    .to_owned(),
            ],
            updated_at: None,
        },
        ContextPolicyDef {
            id: "icm-dev-scoped".to_owned(),
            scope: PolicyScope::Global,
            name: "ICM Dev Scoped".to_owned(),
            description: "Scoped read-write repository access for Execution-profile development nodes.".to_owned(),
            version: 0,
            mount: Vec::new(),
            reference: Vec::new(),
            exclude: Vec::new(),
            hard_exclude: vec!["**/.env".to_owned(), "**/.git/**".to_owned()],
            targets: vec![TargetAccessRule {
                repo: "*".to_owned(),
                mode: TargetAccessMode::ReadWrite,
                allowed_paths: Vec::new(),
                excluded_paths: Vec::new(),
            }],
            instruction_constraints: vec![
                "Restrict edits strictly to the active managed task target_paths.".to_owned(),
            ],
            updated_at: None,
        },
    ];

    let nodes = vec![
        structural_node("start", "Start", NodeKind::Start, 0.0, 200.0),
        structural_node("intake_route", "Intake Route", NodeKind::Decision, 180.0, 200.0),
        NodeDef {
            id: "triage".to_owned(),
            name: "Triage".to_owned(),
            description: "Assess incoming issues, produce brief.md, and proceed directly to Spec or bypass upstream planning stages.".to_owned(),
            instructions: "Evaluate the issue and write brief.md (hypothesis, scope, success criteria) plus optional evidence notes. Emit outcome 'bypass' to jump ahead when fast-tracking, or 'plan' to proceed directly to Spec.".to_owned(),
            instruction_constraints: Vec::new(),
            kind: NodeKind::Task,
            context: NodeContextSpec {
                policy_refs: vec![policy_ref("icm-intake-context")],
                ..NodeContextSpec::default()
            },
            participant: ParticipantSpec::HumanAgent {
                runner: "claude".to_owned(),
                model: None,
                thinking_level: None,
                human_role: Some("tech_lead".to_owned()),
            },
            profile: ExecutionProfile::Cognitive,
            requires_repo: false,
            targets: Vec::new(),
            automation: None,
            task_policy: TaskPolicy::default(),
            inputs: Vec::new(),
            outputs: vec![
                ArtifactContract {
                    path: "brief.md".to_owned(),
                    required: false,
                    non_empty: true,
                    description: "Problem brief (hypothesis, scope, and success criteria) consumed directly by Spec on the plan path.".to_owned(),
                },
                ArtifactContract {
                    path: "triage.md".to_owned(),
                    required: false,
                    non_empty: true,
                    description: "Optional triage analysis and routing rationale.".to_owned(),
                },
            ],
            governance: GovernanceSpec::default(),
            board_group: Some("Intake".to_owned()),
            assignee: None,
            position_x: 360.0,
            position_y: 60.0,
        },
        structural_node("triage_route", "Triage Route", NodeKind::Decision, 540.0, 60.0),
        NodeDef {
            id: "brief".to_owned(),
            name: "Brief".to_owned(),
            description: "Define the problem statement, goals, non-goals, and success criteria.".to_owned(),
            instructions: "Produce brief.md documenting why this work matters, scope boundaries, and user impact.".to_owned(),
            instruction_constraints: Vec::new(),
            kind: NodeKind::Task,
            context: NodeContextSpec {
                policy_refs: vec![policy_ref("icm-intake-context")],
                ..NodeContextSpec::default()
            },
            participant: ParticipantSpec::HumanAgent {
                runner: "claude".to_owned(),
                model: None,
                thinking_level: None,
                human_role: Some("pm".to_owned()),
            },
            profile: ExecutionProfile::Cognitive,
            requires_repo: false,
            targets: Vec::new(),
            automation: None,
            task_policy: TaskPolicy::default(),
            inputs: Vec::new(),
            outputs: vec![ArtifactContract {
                path: "brief.md".to_owned(),
                required: true,
                non_empty: true,
                description: "Approved problem brief and scope boundaries.".to_owned(),
            }],
            governance: GovernanceSpec {
                approval_required: true,
                approver_roles: vec!["pm".to_owned(), "tech_lead".to_owned()],
                allow_unlisted_ancestor_revision: false,
            },
            board_group: Some("Planning".to_owned()),
            assignee: None,
            position_x: 720.0,
            position_y: 200.0,
        },
        structural_node(
            "spec_join",
            "Spec Entry Join",
            NodeKind::Join {
                policy: JoinPolicy::AllActivated,
            },
            900.0,
            200.0,
        ),
        NodeDef {
            id: "spec".to_owned(),
            name: "Spec".to_owned(),
            description: "Write the functional specification grounded in the brief from Brief or Triage.".to_owned(),
            instructions: "Produce spec.md detailing requirements, edge cases, and acceptance criteria.".to_owned(),
            instruction_constraints: Vec::new(),
            kind: NodeKind::Task,
            context: NodeContextSpec {
                policy_refs: vec![policy_ref("icm-architecture-readonly")],
                ..NodeContextSpec::default()
            },
            participant: ParticipantSpec::Agent {
                runner: "claude".to_owned(),
                model: None,
                thinking_level: None,
            },
            profile: ExecutionProfile::Cognitive,
            requires_repo: false,
            targets: Vec::new(),
            automation: None,
            task_policy: TaskPolicy::default(),
            inputs: vec![
                ArtifactRef {
                    node_id: "brief".to_owned(),
                    path: "brief.md".to_owned(),
                    required: true,
                    require_approved: true,
                    allow_if_branch_not_taken: true,
                    allow_rejected_evidence: false,
                },
                ArtifactRef {
                    node_id: "triage".to_owned(),
                    path: "brief.md".to_owned(),
                    required: true,
                    require_approved: false,
                    allow_if_branch_not_taken: true,
                    allow_rejected_evidence: false,
                },
            ],
            outputs: vec![ArtifactContract {
                path: "spec.md".to_owned(),
                required: true,
                non_empty: true,
                description: "Functional specification and acceptance criteria.".to_owned(),
            }],
            governance: GovernanceSpec {
                approval_required: true,
                approver_roles: vec!["tech_lead".to_owned()],
                allow_unlisted_ancestor_revision: false,
            },
            board_group: Some("Planning".to_owned()),
            assignee: None,
            position_x: 1080.0,
            position_y: 200.0,
        },
        NodeDef {
            id: "design".to_owned(),
            name: "Design".to_owned(),
            description: "Author the technical design grounded in the approved specification.".to_owned(),
            instructions: "Produce design.md describing architecture, interfaces, persistence, and risks.".to_owned(),
            instruction_constraints: Vec::new(),
            kind: NodeKind::Task,
            context: NodeContextSpec {
                policy_refs: vec![policy_ref("icm-architecture-readonly")],
                ..NodeContextSpec::default()
            },
            participant: ParticipantSpec::Agent {
                runner: "claude".to_owned(),
                model: None,
                thinking_level: None,
            },
            profile: ExecutionProfile::Cognitive,
            requires_repo: false,
            targets: Vec::new(),
            automation: None,
            task_policy: TaskPolicy::default(),
            inputs: vec![ArtifactRef {
                node_id: "spec".to_owned(),
                path: "spec.md".to_owned(),
                required: true,
                require_approved: true,
                allow_if_branch_not_taken: false,
                allow_rejected_evidence: false,
            }],
            outputs: vec![ArtifactContract {
                path: "design.md".to_owned(),
                required: true,
                non_empty: true,
                description: "Technical architecture and implementation design.".to_owned(),
            }],
            governance: GovernanceSpec {
                approval_required: true,
                approver_roles: vec!["tech_lead".to_owned()],
                allow_unlisted_ancestor_revision: false,
            },
            board_group: Some("Planning".to_owned()),
            assignee: None,
            position_x: 1260.0,
            position_y: 200.0,
        },
        structural_node(
            "tickets_join",
            "Tickets Entry Join",
            NodeKind::Join {
                policy: JoinPolicy::AllActivated,
            },
            1440.0,
            200.0,
        ),
        NodeDef {
            id: "tickets".to_owned(),
            name: "Tickets".to_owned(),
            description: "Break approved design (or bypassed issue) into at least one managed task.".to_owned(),
            instructions: "Create one or more scoped managed tasks targeting the 'dev' execution node via icm_create_managed_tasks. For every task, fill: explicit id (when wiring dependencies in the same batch), concise title, clear Markdown body with acceptance criteria, priority (critical/high/medium/low), severity (critical/major/minor/trivial), optional order (0, 1, 2... when sequence matters within the same priority/severity), auto_work (set false only if a human must trigger it manually), target_repo and narrow target_paths, and depends_on (task IDs that must be Done first — keep the graph acyclic). Leave agent_config omitted unless the task specifically requires a custom runner, model, or thinking level. You can refine unlocked (open/assigned) tasks via icm_update_managed_task before execution starts.".to_owned(),
            instruction_constraints: Vec::new(),
            kind: NodeKind::Task,
            context: NodeContextSpec {
                policy_refs: vec![policy_ref("icm-architecture-readonly")],
                ..NodeContextSpec::default()
            },
            participant: ParticipantSpec::Agent {
                runner: "claude".to_owned(),
                model: None,
                thinking_level: None,
            },
            profile: ExecutionProfile::Cognitive,
            requires_repo: false,
            targets: Vec::new(),
            automation: None,
            task_policy: TaskPolicy {
                internal_tasks: Vec::new(),
                managed_tasks: Some(ManagedTaskPolicy {
                    task_group: None,
                    generates_tasks: true,
                    executes_tasks: false,
                    min_tasks_required: 1,
                    max_parallel_tasks: 1,
                    completion_rule: ManagedTaskCompletionRule::ExplicitComplete,
                }),
            },
            inputs: vec![ArtifactRef {
                node_id: "design".to_owned(),
                path: "design.md".to_owned(),
                required: true,
                require_approved: true,
                allow_if_branch_not_taken: true,
                allow_rejected_evidence: false,
            }],
            outputs: Vec::new(),
            governance: GovernanceSpec::default(),
            board_group: Some("Execution".to_owned()),
            assignee: None,
            position_x: 1620.0,
            position_y: 200.0,
        },
        structural_node(
            "dev_join",
            "Dev Entry Join",
            NodeKind::Join {
                policy: JoinPolicy::AllActivated,
            },
            1800.0,
            200.0,
        ),
        NodeDef {
            id: "dev".to_owned(),
            name: "Development".to_owned(),
            description: "Execute all managed tasks inside scoped worktrees until every task is Done.".to_owned(),
            instructions: "Implement and merge all assigned managed tasks into the run trunk within authorized target paths.".to_owned(),
            instruction_constraints: Vec::new(),
            kind: NodeKind::Task,
            context: NodeContextSpec {
                policy_refs: vec![policy_ref("icm-dev-scoped")],
                ..NodeContextSpec::default()
            },
            participant: ParticipantSpec::Agent {
                runner: "claude".to_owned(),
                model: None,
                thinking_level: None,
            },
            profile: ExecutionProfile::Execution,
            requires_repo: true,
            targets: Vec::new(),
            automation: None,
            task_policy: TaskPolicy {
                internal_tasks: Vec::new(),
                managed_tasks: Some(ManagedTaskPolicy {
                    task_group: None,
                    generates_tasks: false,
                    executes_tasks: true,
                    min_tasks_required: 0,
                    max_parallel_tasks: 1,
                    completion_rule: ManagedTaskCompletionRule::AllDone {
                        allow_zero_done: false,
                    },
                }),
            },
            inputs: Vec::new(),
            outputs: Vec::new(),
            governance: GovernanceSpec::default(),
            board_group: Some("Execution".to_owned()),
            assignee: None,
            position_x: 1980.0,
            position_y: 200.0,
        },
        NodeDef {
            id: "verification".to_owned(),
            name: "Verification".to_owned(),
            description: "Verify the work item trunk branch against tests, acceptance criteria, and regressions before delivery.".to_owned(),
            instructions: "Inspect the run trunk diff against the base branch, run verification checks on the work item trunk via `icm_run_verification`, and write verification-report.md summarizing evidence and findings. ecplane records each result itself, and delivery only starts once every repository with merged work has passed; if a check fails, request a revision.".to_owned(),
            instruction_constraints: Vec::new(),
            kind: NodeKind::Task,
            context: NodeContextSpec {
                policy_refs: vec![policy_ref("icm-architecture-readonly")],
                ..NodeContextSpec::default()
            },
            participant: ParticipantSpec::Agent {
                runner: "claude".to_owned(),
                model: None,
                thinking_level: None,
            },
            profile: ExecutionProfile::Cognitive,
            requires_repo: false,
            targets: Vec::new(),
            automation: None,
            task_policy: TaskPolicy::default(),
            inputs: Vec::new(),
            outputs: vec![ArtifactContract {
                path: "verification-report.md".to_owned(),
                required: true,
                non_empty: true,
                description: "Verification results and acceptance evidence.".to_owned(),
            }],
            governance: GovernanceSpec::default(),
            board_group: Some("Verification".to_owned()),
            assignee: None,
            position_x: 2160.0,
            position_y: 200.0,
        },
        NodeDef {
            id: "delivery".to_owned(),
            name: "Delivery".to_owned(),
            description: "Finalize delivery with delivery-record.md and verified trunk integration evidence.".to_owned(),
            instructions: "Confirm all trunks are integrated (or exported to PR) and write delivery-record.md.".to_owned(),
            instruction_constraints: Vec::new(),
            kind: NodeKind::Task,
            context: NodeContextSpec {
                policy_refs: vec![policy_ref("icm-architecture-readonly")],
                ..NodeContextSpec::default()
            },
            participant: ParticipantSpec::HumanAgent {
                runner: "claude".to_owned(),
                model: None,
                thinking_level: None,
                human_role: Some("tech_lead".to_owned()),
            },
            profile: ExecutionProfile::Cognitive,
            requires_repo: false,
            targets: Vec::new(),
            automation: None,
            task_policy: TaskPolicy::default(),
            inputs: vec![ArtifactRef {
                node_id: "verification".to_owned(),
                path: "verification-report.md".to_owned(),
                required: true,
                require_approved: false,
                allow_if_branch_not_taken: false,
                allow_rejected_evidence: false,
            }],
            outputs: vec![ArtifactContract {
                path: "delivery-record.md".to_owned(),
                required: true,
                non_empty: true,
                description: "Final delivery summary and trunk integration / PR handoff record.".to_owned(),
            }],
            governance: GovernanceSpec::default(),
            board_group: Some("Delivery".to_owned()),
            assignee: None,
            position_x: 2340.0,
            position_y: 200.0,
        },
        structural_node("end", "End", NodeKind::End, 2520.0, 200.0),
    ];

    let edges = vec![
        forward_edge("e_start_intake", "start", "intake_route"),
        conditional_edge(
            "e_intake_issue",
            "intake_route",
            "triage",
            "issue",
            10,
            cmp_expr("work_item.work_type", ConditionOp::Eq, json!("issue")),
        ),
        default_edge("e_intake_default", "intake_route", "brief", "default", 100),
        forward_edge("e_triage_route", "triage", "triage_route"),
        conditional_edge(
            "e_triage_bypass_no_tasks",
            "triage_route",
            "tickets_join",
            "bypass (no tasks)",
            10,
            ConditionExpr::All {
                conditions: vec![
                    cmp_expr("result.outcome", ConditionOp::Eq, json!("bypass")),
                    cmp_expr("tasks.count", ConditionOp::Eq, json!(0)),
                ],
            },
        ),
        conditional_edge(
            "e_triage_bypass_with_tasks",
            "triage_route",
            "dev_join",
            "bypass (has tasks)",
            20,
            ConditionExpr::All {
                conditions: vec![
                    cmp_expr("result.outcome", ConditionOp::Eq, json!("bypass")),
                    cmp_expr("tasks.count", ConditionOp::Gt, json!(0)),
                ],
            },
        ),
        default_edge("e_triage_default", "triage_route", "spec_join", "plan", 100),
        forward_edge("e_brief_spec_join", "brief", "spec_join"),
        forward_edge("e_spec_join_spec", "spec_join", "spec"),
        forward_edge("e_spec_design", "spec", "design"),
        forward_edge("e_design_tickets_join", "design", "tickets_join"),
        forward_edge("e_tickets_join_tickets", "tickets_join", "tickets"),
        forward_edge("e_tickets_dev_join", "tickets", "dev_join"),
        forward_edge("e_dev_join_dev", "dev_join", "dev"),
        forward_edge("e_dev_verification", "dev", "verification"),
        conditional_edge(
            "e_verification_delivery",
            "verification",
            "delivery",
            "verified",
            0,
            cmp_expr("trunks.all_verified", ConditionOp::Eq, json!(true)),
        ),
        conditional_edge(
            "e_delivery_end",
            "delivery",
            "end",
            "integrated",
            0,
            ConditionExpr::All {
                conditions: vec![
                    ConditionExpr::ArtifactExists {
                        node_id: "delivery".to_owned(),
                        path: "delivery-record.md".to_owned(),
                    },
                    cmp_expr("trunks.all_integrated", ConditionOp::Eq, json!(true)),
                ],
            },
        ),
        revision_edge("rev_spec_brief", "spec", "brief", "revise brief"),
        revision_edge("rev_design_brief", "design", "brief", "revise brief"),
        revision_edge("rev_design_spec", "design", "spec", "revise spec"),
        revision_edge(
            "rev_verification_dev",
            "verification",
            "dev",
            "fix implementation",
        ),
    ];

    WorkflowTemplateBundle {
        policies,
        workflow: WorkflowDef {
            id: "builtin_parity".to_owned(),
            scope: PolicyScope::Global,
            name: "Built-in Parity".to_owned(),
            description: "8-stage Engineer workflow (triage -> delivery) expressed purely in generic ICM contracts with explicit joins and rewind reconciliation.".to_owned(),
            version: 0,
            nodes,
            edges,
            updated_at: None,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delivery_only_starts_from_a_verified_trunk() {
        let workflow = builtin_parity_template().workflow;
        let edge = workflow
            .edges
            .iter()
            .find(|edge| edge.from == "verification" && edge.to == "delivery")
            .expect("edge");
        assert_eq!(
            edge.condition,
            Some(cmp_expr(
                "trunks.all_verified",
                ConditionOp::Eq,
                json!(true)
            ))
        );
    }
}
