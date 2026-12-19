//! Built-in starter workflow templates and reusable context policies.

pub mod builtin_parity;
pub mod fullstack_parallel;
pub mod product_prd;

pub use builtin_parity::builtin_parity_template;
pub use fullstack_parallel::fullstack_parallel_template;
pub use product_prd::product_prd_template;

use crate::model::{
    ConditionExpr, ConditionOp, ContextPolicyDef, EdgeDef, EdgeKind, ExecutionProfile,
    GovernanceSpec, NodeContextSpec, NodeDef, NodeKind, ParticipantSpec, PolicyRef, PolicyScope,
    TaskPolicy, WorkflowDef,
};
use serde_json::Value;

/// Complete starter workflow bundle containing its reusable context policies
/// and the workflow definition that references them.
#[derive(Debug, Clone, PartialEq)]
pub struct WorkflowTemplateBundle {
    pub policies: Vec<ContextPolicyDef>,
    pub workflow: WorkflowDef,
}

const TEMPLATE_IDS: &[&str] = &["builtin_parity", "product_prd", "fullstack_parallel"];

/// Lists the IDs of all built-in starter workflow templates.
pub fn list_template_ids() -> &'static [&'static str] {
    TEMPLATE_IDS
}

/// Returns a built-in starter workflow template bundle by ID, if it exists.
pub fn get_template(id: &str) -> Option<WorkflowTemplateBundle> {
    match id {
        "builtin_parity" => Some(builtin_parity_template()),
        "product_prd" => Some(product_prd_template()),
        "fullstack_parallel" => Some(fullstack_parallel_template()),
        _ => None,
    }
}

pub(crate) fn policy_ref(id: &str) -> PolicyRef {
    PolicyRef {
        scope: PolicyScope::Global,
        id: id.to_owned(),
        version: None,
    }
}

pub(crate) fn structural_node(id: &str, name: &str, kind: NodeKind, x: f64, y: f64) -> NodeDef {
    NodeDef {
        id: id.to_owned(),
        name: name.to_owned(),
        description: String::new(),
        instructions: String::new(),
        instruction_constraints: Vec::new(),
        kind,
        context: NodeContextSpec::default(),
        participant: ParticipantSpec::System,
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
        position_x: x,
        position_y: y,
    }
}

pub(crate) fn forward_edge(id: &str, from: &str, to: &str) -> EdgeDef {
    EdgeDef {
        id: id.to_owned(),
        from: from.to_owned(),
        to: to.to_owned(),
        kind: EdgeKind::Forward,
        label: None,
        priority: 0,
        is_default: false,
        condition: None,
    }
}

pub(crate) fn conditional_edge(
    id: &str,
    from: &str,
    to: &str,
    label: &str,
    priority: i32,
    condition: ConditionExpr,
) -> EdgeDef {
    EdgeDef {
        id: id.to_owned(),
        from: from.to_owned(),
        to: to.to_owned(),
        kind: EdgeKind::Forward,
        label: Some(label.to_owned()),
        priority,
        is_default: false,
        condition: Some(condition),
    }
}

pub(crate) fn default_edge(
    id: &str,
    from: &str,
    to: &str,
    label: &str,
    priority: i32,
) -> EdgeDef {
    EdgeDef {
        id: id.to_owned(),
        from: from.to_owned(),
        to: to.to_owned(),
        kind: EdgeKind::Forward,
        label: Some(label.to_owned()),
        priority,
        is_default: true,
        condition: None,
    }
}

pub(crate) fn revision_edge(id: &str, from: &str, to: &str, label: &str) -> EdgeDef {
    EdgeDef {
        id: id.to_owned(),
        from: from.to_owned(),
        to: to.to_owned(),
        kind: EdgeKind::Revision,
        label: Some(label.to_owned()),
        priority: 0,
        is_default: false,
        condition: None,
    }
}

pub(crate) fn cmp_expr(field: &str, op: ConditionOp, value: Value) -> ConditionExpr {
    ConditionExpr::Compare {
        field: field.to_owned(),
        op,
        value: Some(value),
    }
}
