//! `product_prd` starter template for pure non-coding product workflows:
//! zero repositories, zero worktrees, zero managed coding tasks, parallel UX
//! and engineering feasibility reviews, explicit join, and final approval.

use crate::model::{
    ArtifactContract, ArtifactRef, ContextPolicyDef, ExecutionProfile, GovernanceSpec, JoinPolicy,
    NodeContextSpec, NodeDef, NodeKind, ParticipantSpec, PolicyScope, TaskPolicy, WorkflowDef,
};
use crate::templates::{
    forward_edge, policy_ref, revision_edge, structural_node, WorkflowTemplateBundle,
};

/// Returns the non-coding `product_prd` starter template bundle with its
/// zero-repo `icm-product-context` policy and parallel review workflow.
pub fn product_prd_template() -> WorkflowTemplateBundle {
    let policies = vec![ContextPolicyDef {
        id: "icm-product-context".to_owned(),
        scope: PolicyScope::Global,
        name: "ICM Product Context".to_owned(),
        description: "Non-coding product discovery and PRD policy with zero repository targets."
            .to_owned(),
        version: 0,
        mount: Vec::new(),
        reference: Vec::new(),
        exclude: Vec::new(),
        hard_exclude: vec!["**/.env".to_owned(), "**/.git/**".to_owned()],
        targets: Vec::new(),
        instruction_constraints: vec![
            "Focus on user outcomes, feasibility trade-offs, and measurable success metrics."
                .to_owned(),
        ],
        updated_at: None,
    }];

    let nodes = vec![
        structural_node("start", "Start", NodeKind::Start, 0.0, 200.0),
        NodeDef {
            id: "discovery".to_owned(),
            name: "Discovery".to_owned(),
            description: "Human-led customer and stakeholder discovery notes.".to_owned(),
            instructions: "Capture user pain points, evidence, and constraints in product/discovery-notes.md.".to_owned(),
            instruction_constraints: Vec::new(),
            kind: NodeKind::Task,
            context: NodeContextSpec {
                policy_refs: vec![policy_ref("icm-product-context")],
                ..NodeContextSpec::default()
            },
            participant: ParticipantSpec::Human {
                role: Some("pm".to_owned()),
            },
            profile: ExecutionProfile::Cognitive,
            requires_repo: false,
            targets: Vec::new(),
            automation: None,
            task_policy: TaskPolicy::default(),
            inputs: Vec::new(),
            outputs: vec![ArtifactContract {
                path: "product/discovery-notes.md".to_owned(),
                required: true,
                non_empty: true,
                description: "Customer research and problem discovery notes.".to_owned(),
            }],
            governance: GovernanceSpec::default(),
            board_group: Some("Discovery".to_owned()),
            assignee: None,
            position_x: 180.0,
            position_y: 200.0,
        },
        NodeDef {
            id: "prd_draft".to_owned(),
            name: "PRD Draft".to_owned(),
            description: "Agent-authored Product Requirements Document grounded in discovery notes.".to_owned(),
            instructions: "Synthesize discovery notes into a structured PRD at product/prd.md.".to_owned(),
            instruction_constraints: Vec::new(),
            kind: NodeKind::Task,
            context: NodeContextSpec {
                policy_refs: vec![policy_ref("icm-product-context")],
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
                node_id: "discovery".to_owned(),
                path: "product/discovery-notes.md".to_owned(),
                required: true,
                require_approved: false,
                allow_if_branch_not_taken: false,
                allow_rejected_evidence: false,
            }],
            outputs: vec![ArtifactContract {
                path: "product/prd.md".to_owned(),
                required: true,
                non_empty: true,
                description: "Draft Product Requirements Document.".to_owned(),
            }],
            governance: GovernanceSpec::default(),
            board_group: Some("Drafting".to_owned()),
            assignee: None,
            position_x: 360.0,
            position_y: 200.0,
        },
        structural_node("review_split", "Parallel Review Split", NodeKind::Split, 540.0, 200.0),
        NodeDef {
            id: "ux_review".to_owned(),
            name: "UX Review".to_owned(),
            description: "Human UX review of flows, usability, and edge states.".to_owned(),
            instructions: "Review product/prd.md and document UX feedback in product/ux-review.md.".to_owned(),
            instruction_constraints: Vec::new(),
            kind: NodeKind::Task,
            context: NodeContextSpec {
                policy_refs: vec![policy_ref("icm-product-context")],
                ..NodeContextSpec::default()
            },
            participant: ParticipantSpec::Human {
                role: Some("ux".to_owned()),
            },
            profile: ExecutionProfile::Cognitive,
            requires_repo: false,
            targets: Vec::new(),
            automation: None,
            task_policy: TaskPolicy::default(),
            inputs: vec![ArtifactRef {
                node_id: "prd_draft".to_owned(),
                path: "product/prd.md".to_owned(),
                required: true,
                require_approved: false,
                allow_if_branch_not_taken: false,
                allow_rejected_evidence: false,
            }],
            outputs: vec![ArtifactContract {
                path: "product/ux-review.md".to_owned(),
                required: true,
                non_empty: true,
                description: "UX review findings and flow recommendations.".to_owned(),
            }],
            governance: GovernanceSpec::default(),
            board_group: Some("Review".to_owned()),
            assignee: None,
            position_x: 720.0,
            position_y: 80.0,
        },
        NodeDef {
            id: "eng_feasibility".to_owned(),
            name: "Engineering Feasibility".to_owned(),
            description: "Collaborative human-agent engineering feasibility and risk assessment.".to_owned(),
            instructions: "Assess technical feasibility, request human input on open trade-offs (saved to decisions.md), and write product/feasibility.md.".to_owned(),
            instruction_constraints: Vec::new(),
            kind: NodeKind::Task,
            context: NodeContextSpec {
                policy_refs: vec![policy_ref("icm-product-context")],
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
                node_id: "prd_draft".to_owned(),
                path: "product/prd.md".to_owned(),
                required: true,
                require_approved: false,
                allow_if_branch_not_taken: false,
                allow_rejected_evidence: false,
            }],
            outputs: vec![ArtifactContract {
                path: "product/feasibility.md".to_owned(),
                required: true,
                non_empty: true,
                description: "Engineering feasibility assessment and constraints.".to_owned(),
            }],
            governance: GovernanceSpec::default(),
            board_group: Some("Review".to_owned()),
            assignee: None,
            position_x: 720.0,
            position_y: 320.0,
        },
        structural_node(
            "review_join",
            "Review Join",
            NodeKind::Join {
                policy: JoinPolicy::AllActivated,
            },
            900.0,
            200.0,
        ),
        NodeDef {
            id: "final_approval".to_owned(),
            name: "Final PRD Approval".to_owned(),
            description: "Final sign-off by product and engineering leadership.".to_owned(),
            instructions: "Review the PRD alongside UX and engineering feasibility feedback and approve or request revision.".to_owned(),
            instruction_constraints: Vec::new(),
            kind: NodeKind::Approval,
            context: NodeContextSpec {
                policy_refs: vec![policy_ref("icm-product-context")],
                ..NodeContextSpec::default()
            },
            participant: ParticipantSpec::Human {
                role: Some("pm".to_owned()),
            },
            profile: ExecutionProfile::Cognitive,
            requires_repo: false,
            targets: Vec::new(),
            automation: None,
            task_policy: TaskPolicy::default(),
            inputs: vec![
                ArtifactRef {
                    node_id: "prd_draft".to_owned(),
                    path: "product/prd.md".to_owned(),
                    required: true,
                    require_approved: false,
                    allow_if_branch_not_taken: false,
                    allow_rejected_evidence: false,
                },
                ArtifactRef {
                    node_id: "ux_review".to_owned(),
                    path: "product/ux-review.md".to_owned(),
                    required: true,
                    require_approved: false,
                    allow_if_branch_not_taken: false,
                    allow_rejected_evidence: false,
                },
                ArtifactRef {
                    node_id: "eng_feasibility".to_owned(),
                    path: "product/feasibility.md".to_owned(),
                    required: true,
                    require_approved: false,
                    allow_if_branch_not_taken: false,
                    allow_rejected_evidence: false,
                },
            ],
            outputs: Vec::new(),
            governance: GovernanceSpec {
                approval_required: true,
                approver_roles: vec!["pm".to_owned(), "tech_lead".to_owned()],
                allow_unlisted_ancestor_revision: true,
            },
            board_group: Some("Approval".to_owned()),
            assignee: None,
            position_x: 1080.0,
            position_y: 200.0,
        },
        structural_node("end", "End", NodeKind::End, 1260.0, 200.0),
    ];

    let edges = vec![
        forward_edge("e_start_discovery", "start", "discovery"),
        forward_edge("e_discovery_prd", "discovery", "prd_draft"),
        forward_edge("e_prd_split", "prd_draft", "review_split"),
        forward_edge("e_split_ux", "review_split", "ux_review"),
        forward_edge("e_split_eng", "review_split", "eng_feasibility"),
        forward_edge("e_ux_join", "ux_review", "review_join"),
        forward_edge("e_eng_join", "eng_feasibility", "review_join"),
        forward_edge("e_join_approval", "review_join", "final_approval"),
        forward_edge("e_approval_end", "final_approval", "end"),
        revision_edge(
            "rev_approval_prd",
            "final_approval",
            "prd_draft",
            "revise PRD",
        ),
    ];

    WorkflowTemplateBundle {
        policies,
        workflow: WorkflowDef {
            id: "product_prd".to_owned(),
            scope: PolicyScope::Global,
            name: "Product PRD".to_owned(),
            description: "Non-coding product workflow with human discovery, agent PRD draft, parallel UX/engineering reviews, and final approval.".to_owned(),
            version: 0,
            nodes,
            edges,
            updated_at: None,
        },
    }
}
