//! `fullstack_parallel` starter template demonstrating generic parallel
//! execution nodes with disjoint `task_group`s and read-only QA approval.

use crate::model::{
    ArtifactContract, ArtifactRef, ContextPolicyDef, ExecutionProfile, GovernanceSpec, JoinPolicy,
    ManagedTaskCompletionRule, ManagedTaskPolicy, NodeContextSpec, NodeDef, NodeKind,
    ParticipantSpec, PolicyScope, TargetAccessMode, TargetAccessRule, TaskPolicy, WorkflowDef,
};
use crate::templates::{
    forward_edge, policy_ref, revision_edge, structural_node, WorkflowTemplateBundle,
};

/// Returns the `fullstack_parallel` starter template bundle with disjoint
/// backend (`crates/`) and frontend (`web/`) policies and QA approval.
pub fn fullstack_parallel_template() -> WorkflowTemplateBundle {
    let policies = vec![
        ContextPolicyDef {
            id: "icm-backend-scoped".to_owned(),
            scope: PolicyScope::Global,
            name: "ICM Backend Scoped".to_owned(),
            description: "Read-write repository scope limited to Rust crates under crates/.".to_owned(),
            version: 0,
            mount: Vec::new(),
            reference: Vec::new(),
            exclude: Vec::new(),
            hard_exclude: vec!["**/.env".to_owned(), "**/.git/**".to_owned()],
            targets: vec![TargetAccessRule {
                repo: "*".to_owned(),
                mode: TargetAccessMode::ReadWrite,
                allowed_paths: vec!["crates/".to_owned()],
                excluded_paths: Vec::new(),
            }],
            instruction_constraints: vec![
                "Only modify backend files under crates/.".to_owned(),
            ],
            updated_at: None,
        },
        ContextPolicyDef {
            id: "icm-frontend-scoped".to_owned(),
            scope: PolicyScope::Global,
            name: "ICM Frontend Scoped".to_owned(),
            description: "Read-write repository scope limited to web assets under web/.".to_owned(),
            version: 0,
            mount: Vec::new(),
            reference: Vec::new(),
            exclude: Vec::new(),
            hard_exclude: vec!["**/.env".to_owned(), "**/.git/**".to_owned()],
            targets: vec![TargetAccessRule {
                repo: "*".to_owned(),
                mode: TargetAccessMode::ReadWrite,
                allowed_paths: vec!["web/".to_owned()],
                excluded_paths: Vec::new(),
            }],
            instruction_constraints: vec![
                "Only modify frontend files under web/.".to_owned(),
            ],
            updated_at: None,
        },
        ContextPolicyDef {
            id: "icm-qa-readonly".to_owned(),
            scope: PolicyScope::Global,
            name: "ICM QA (Read-Only)".to_owned(),
            description: "Read-only repository scope for planning and QA verification.".to_owned(),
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
                "Verify end-to-end behavior without editing source files.".to_owned(),
            ],
            updated_at: None,
        },
    ];

    let nodes = vec![
        structural_node("start", "Start", NodeKind::Start, 0.0, 200.0),
        NodeDef {
            id: "planning".to_owned(),
            name: "Planning".to_owned(),
            description: "Split work into disjoint backend and frontend managed tasks.".to_owned(),
            instructions: "Write plan.md and create at least 2 managed tasks via icm_create_managed_tasks partitioned into 'backend' and 'frontend' task_groups. For every task, fill: explicit id (when wiring dependencies in the same batch), concise title, clear Markdown body with acceptance criteria, priority (critical/high/medium/low), severity (critical/major/minor/trivial), optional order (lower runs first within the same priority/severity), auto_work (set false only for manual-only tasks), target_repo and narrow disjoint target_paths, and depends_on (acyclic task IDs). Leave agent_config omitted unless a custom runner, model, or thinking level is needed. You can refine unlocked (open/assigned) tasks via icm_update_managed_task before execution starts.".to_owned(),
            instruction_constraints: Vec::new(),
            kind: NodeKind::Task,
            context: NodeContextSpec {
                policy_refs: vec![policy_ref("icm-qa-readonly")],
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
                    min_tasks_required: 2,
                    max_parallel_tasks: 1,
                    completion_rule: ManagedTaskCompletionRule::ExplicitComplete,
                }),
            },
            inputs: Vec::new(),
            outputs: vec![ArtifactContract {
                path: "plan.md".to_owned(),
                required: true,
                non_empty: true,
                description: "Fullstack execution plan and API contract summary.".to_owned(),
            }],
            governance: GovernanceSpec::default(),
            board_group: Some("Planning".to_owned()),
            assignee: None,
            position_x: 180.0,
            position_y: 200.0,
        },
        structural_node("exec_split", "Execution Split", NodeKind::Split, 360.0, 200.0),
        NodeDef {
            id: "backend_dev".to_owned(),
            name: "Backend Dev".to_owned(),
            description: "Execute managed tasks in the 'backend' task_group under crates/.".to_owned(),
            instructions: "Implement and merge all 'backend' managed tasks within crates/.".to_owned(),
            instruction_constraints: Vec::new(),
            kind: NodeKind::Task,
            context: NodeContextSpec {
                policy_refs: vec![policy_ref("icm-backend-scoped")],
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
                    task_group: Some("backend".to_owned()),
                    generates_tasks: false,
                    executes_tasks: true,
                    min_tasks_required: 0,
                    max_parallel_tasks: 2,
                    completion_rule: ManagedTaskCompletionRule::AllDone {
                        allow_zero_done: false,
                    },
                }),
            },
            inputs: vec![ArtifactRef {
                node_id: "planning".to_owned(),
                path: "plan.md".to_owned(),
                required: true,
                require_approved: false,
                allow_if_branch_not_taken: false,
                allow_rejected_evidence: false,
            }],
            outputs: Vec::new(),
            governance: GovernanceSpec::default(),
            board_group: Some("Execution".to_owned()),
            assignee: None,
            position_x: 540.0,
            position_y: 80.0,
        },
        NodeDef {
            id: "frontend_dev".to_owned(),
            name: "Frontend Dev".to_owned(),
            description: "Execute managed tasks in the 'frontend' task_group under web/.".to_owned(),
            instructions: "Implement and merge all 'frontend' managed tasks within web/.".to_owned(),
            instruction_constraints: Vec::new(),
            kind: NodeKind::Task,
            context: NodeContextSpec {
                policy_refs: vec![policy_ref("icm-frontend-scoped")],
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
                    task_group: Some("frontend".to_owned()),
                    generates_tasks: false,
                    executes_tasks: true,
                    min_tasks_required: 0,
                    max_parallel_tasks: 2,
                    completion_rule: ManagedTaskCompletionRule::AllDone {
                        allow_zero_done: false,
                    },
                }),
            },
            inputs: vec![ArtifactRef {
                node_id: "planning".to_owned(),
                path: "plan.md".to_owned(),
                required: true,
                require_approved: false,
                allow_if_branch_not_taken: false,
                allow_rejected_evidence: false,
            }],
            outputs: Vec::new(),
            governance: GovernanceSpec::default(),
            board_group: Some("Execution".to_owned()),
            assignee: None,
            position_x: 540.0,
            position_y: 320.0,
        },
        structural_node(
            "exec_join",
            "Execution Join",
            NodeKind::Join {
                policy: JoinPolicy::AllActivated,
            },
            720.0,
            200.0,
        ),
        NodeDef {
            id: "qa_review".to_owned(),
            name: "QA Review".to_owned(),
            description: "Collaborative QA verification requiring human approval bound to qa/report.md.".to_owned(),
            instructions: "Verify backend and frontend integration, write qa/report.md, and submit for QA approval.".to_owned(),
            instruction_constraints: Vec::new(),
            kind: NodeKind::Task,
            context: NodeContextSpec {
                policy_refs: vec![policy_ref("icm-qa-readonly")],
                ..NodeContextSpec::default()
            },
            participant: ParticipantSpec::HumanAgent {
                runner: "claude".to_owned(),
                model: None,
                thinking_level: None,
                human_role: Some("qa_lead".to_owned()),
            },
            profile: ExecutionProfile::Cognitive,
            requires_repo: false,
            targets: Vec::new(),
            automation: None,
            task_policy: TaskPolicy::default(),
            inputs: Vec::new(),
            outputs: vec![ArtifactContract {
                path: "qa/report.md".to_owned(),
                required: true,
                non_empty: true,
                description: "End-to-end QA report and sign-off evidence.".to_owned(),
            }],
            governance: GovernanceSpec {
                approval_required: true,
                approver_roles: vec!["qa_lead".to_owned(), "tech_lead".to_owned()],
                allow_unlisted_ancestor_revision: true,
            },
            board_group: Some("QA & Sign-off".to_owned()),
            assignee: None,
            position_x: 900.0,
            position_y: 200.0,
        },
        structural_node("end", "End", NodeKind::End, 1080.0, 200.0),
    ];

    let edges = vec![
        forward_edge("e_start_planning", "start", "planning"),
        forward_edge("e_planning_split", "planning", "exec_split"),
        forward_edge("e_split_backend", "exec_split", "backend_dev"),
        forward_edge("e_split_frontend", "exec_split", "frontend_dev"),
        forward_edge("e_backend_join", "backend_dev", "exec_join"),
        forward_edge("e_frontend_join", "frontend_dev", "exec_join"),
        forward_edge("e_join_qa", "exec_join", "qa_review"),
        forward_edge("e_qa_end", "qa_review", "end"),
        revision_edge("rev_qa_planning", "qa_review", "planning", "replan"),
    ];

    WorkflowTemplateBundle {
        policies,
        workflow: WorkflowDef {
            id: "fullstack_parallel".to_owned(),
            scope: PolicyScope::Global,
            name: "Fullstack Parallel".to_owned(),
            description: "Mixed backend/frontend/QA workflow with disjoint task_groups executed in parallel and approval-gated QA review.".to_owned(),
            version: 0,
            nodes,
            edges,
            updated_at: None,
        },
    }
}
