//! Static runnable-definition validator for [`WorkflowDef`].
//!
//! Enforces the 12 structural, topological, policy, input-contract, and
//! participant rules from §5.1 of the ICM workflow design before a workflow
//! version can be published or executed.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use serde::{Deserialize, Serialize};

use crate::model::{
    ConditionExpr, ContextPolicyDef, EdgeDef, EdgeKind, ExecutionProfile, JoinPolicy, NodeDef,
    NodeKind, ParticipantSpec, PolicyRef, WorkflowDef,
};
use crate::paths::validate_slug;

/// Severity level for a [`ValidationIssue`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IssueSeverity {
    Error,
    Warning,
}

/// Structured diagnostic emitted by [`validate_workflow`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ValidationIssue {
    pub severity: IssueSeverity,
    pub code: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edge_id: Option<String>,
    pub message: String,
}

impl ValidationIssue {
    fn error(
        code: impl Into<String>,
        node_id: Option<String>,
        edge_id: Option<String>,
        message: impl Into<String>,
    ) -> Self {
        Self {
            severity: IssueSeverity::Error,
            code: code.into(),
            node_id,
            edge_id,
            message: message.into(),
        }
    }

    fn warning(
        code: impl Into<String>,
        node_id: Option<String>,
        edge_id: Option<String>,
        message: impl Into<String>,
    ) -> Self {
        Self {
            severity: IssueSeverity::Warning,
            code: code.into(),
            node_id,
            edge_id,
            message: message.into(),
        }
    }
}

/// Returns `true` if any issue in `issues` has [`IssueSeverity::Error`].
pub fn has_errors(issues: &[ValidationIssue]) -> bool {
    issues.iter().any(|i| i.severity == IssueSeverity::Error)
}

/// Computes the strict forward ancestors of `node_id` over [`EdgeKind::Forward`] edges.
///
/// The returned set never includes `node_id` itself, even in the presence of a forward cycle.
/// Dangling edge endpoints are ignored.
pub fn forward_ancestors(wf: &WorkflowDef, node_id: &str) -> BTreeSet<String> {
    let valid_nodes: BTreeSet<&str> = wf.nodes.iter().map(|n| n.id.as_str()).collect();
    if !valid_nodes.contains(node_id) {
        return BTreeSet::new();
    }

    let mut reverse_adj: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for edge in &wf.edges {
        if edge.kind == EdgeKind::Forward
            && valid_nodes.contains(edge.from.as_str())
            && valid_nodes.contains(edge.to.as_str())
        {
            reverse_adj
                .entry(edge.to.as_str())
                .or_default()
                .push(edge.from.as_str());
        }
    }

    traverse_strict(node_id, &reverse_adj)
}

/// Computes the strict forward descendants of `node_id` over [`EdgeKind::Forward`] edges.
///
/// The returned set never includes `node_id` itself, even in the presence of a forward cycle.
/// Dangling edge endpoints are ignored.
pub fn forward_descendants(wf: &WorkflowDef, node_id: &str) -> BTreeSet<String> {
    let valid_nodes: BTreeSet<&str> = wf.nodes.iter().map(|n| n.id.as_str()).collect();
    if !valid_nodes.contains(node_id) {
        return BTreeSet::new();
    }

    let mut forward_adj: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for edge in &wf.edges {
        if edge.kind == EdgeKind::Forward
            && valid_nodes.contains(edge.from.as_str())
            && valid_nodes.contains(edge.to.as_str())
        {
            forward_adj
                .entry(edge.from.as_str())
                .or_default()
                .push(edge.to.as_str());
        }
    }

    traverse_strict(node_id, &forward_adj)
}

fn traverse_strict(start: &str, adj: &BTreeMap<&str, Vec<&str>>) -> BTreeSet<String> {
    let mut visited = BTreeSet::new();
    let mut queue = VecDeque::new();
    queue.push_back(start);

    while let Some(current) = queue.pop_front() {
        if let Some(neighbors) = adj.get(current) {
            for &next in neighbors {
                if next != start && visited.insert(next.to_string()) {
                    queue.push_back(next);
                }
            }
        }
    }

    visited
}

/// Validates a [`WorkflowDef`] against all 12 static runnable-definition rules,
/// resolving attached [`PolicyRef`] definitions to verify both existence (Rule 9)
/// and target access coverage for repository-requiring `Execution` nodes (Rule 10).
///
/// Publishing should be blocked whenever [`has_errors`] returns `true` for the
/// returned diagnostics.
pub fn validate_workflow_with_policies<F>(
    wf: &WorkflowDef,
    resolve_policy: F,
) -> Vec<ValidationIssue>
where
    F: Fn(&PolicyRef) -> Option<ContextPolicyDef>,
{
    validate_workflow_inner(
        wf,
        |pref| match resolve_policy(pref) {
            Some(policy) => (true, !policy.targets.is_empty()),
            None => (false, false),
        },
        false,
    )
}

/// Validates a [`WorkflowDef`] against all 12 static runnable-definition rules
/// using a policy-existence predicate.
///
/// Because only existence is known, Rule 10 (`EXECUTION_MISSING_TARGET_POLICY`)
/// triggers only when both `node.targets` and `node.context.policy_refs` are empty.
/// Prefer [`validate_workflow_with_policies`] when resolved policy definitions are available.
pub fn validate_workflow<F>(wf: &WorkflowDef, policy_exists: F) -> Vec<ValidationIssue>
where
    F: Fn(&PolicyRef) -> bool,
{
    validate_workflow_inner(wf, |pref| (policy_exists(pref), false), true)
}

fn validate_workflow_inner<F>(
    wf: &WorkflowDef,
    check_policy: F,
    assume_policy_refs_cover_targets: bool,
) -> Vec<ValidationIssue>
where
    F: Fn(&PolicyRef) -> (bool, bool),
{
    let mut issues = Vec::new();

    // -------------------------------------------------------------------------
    // Rule 1: IDs, duplicates, Start/End cardinality, and dangling edges
    // -------------------------------------------------------------------------
    if let Err(err) = validate_slug(&wf.id) {
        issues.push(ValidationIssue::error(
            "INVALID_ID",
            None,
            None,
            format!("invalid workflow id '{}': {err}", wf.id),
        ));
    }

    let mut node_map: BTreeMap<&str, &NodeDef> = BTreeMap::new();
    let mut seen_node_ids = BTreeSet::new();
    for node in &wf.nodes {
        if let Err(err) = validate_slug(&node.id) {
            issues.push(ValidationIssue::error(
                "INVALID_ID",
                Some(node.id.clone()),
                None,
                format!("invalid node id '{}': {err}", node.id),
            ));
        }
        if !seen_node_ids.insert(node.id.as_str()) {
            issues.push(ValidationIssue::error(
                "DUPLICATE_ID",
                Some(node.id.clone()),
                None,
                format!("duplicate node id '{}'", node.id),
            ));
        } else {
            node_map.insert(node.id.as_str(), node);
        }
    }

    let mut seen_edge_ids = BTreeSet::new();
    for edge in &wf.edges {
        if let Err(err) = validate_slug(&edge.id) {
            issues.push(ValidationIssue::error(
                "INVALID_ID",
                None,
                Some(edge.id.clone()),
                format!("invalid edge id '{}': {err}", edge.id),
            ));
        }
        if !seen_edge_ids.insert(edge.id.as_str()) {
            issues.push(ValidationIssue::error(
                "DUPLICATE_ID",
                None,
                Some(edge.id.clone()),
                format!("duplicate edge id '{}'", edge.id),
            ));
        }
    }

    let start_nodes: Vec<&str> = node_map
        .iter()
        .filter(|(_, n)| matches!(n.kind, NodeKind::Start))
        .map(|(&id, _)| id)
        .collect();
    let end_count = node_map
        .values()
        .filter(|n| matches!(n.kind, NodeKind::End))
        .count();

    if start_nodes.is_empty() {
        issues.push(ValidationIssue::error(
            "NO_START_NODE",
            None,
            None,
            "workflow must declare exactly one Start node",
        ));
    } else if start_nodes.len() > 1 {
        issues.push(ValidationIssue::error(
            "MULTIPLE_START_NODES",
            None,
            None,
            format!(
                "workflow declares {} Start nodes ({}); exactly one is allowed",
                start_nodes.len(),
                start_nodes.join(", ")
            ),
        ));
    }

    if end_count == 0 {
        issues.push(ValidationIssue::error(
            "NO_END_NODE",
            None,
            None,
            "workflow must declare at least one End node",
        ));
    }

    let mut valid_forward_edges: Vec<&EdgeDef> = Vec::new();
    let mut valid_revision_edges: Vec<&EdgeDef> = Vec::new();

    for edge in &wf.edges {
        let from_ok = node_map.contains_key(edge.from.as_str());
        let to_ok = node_map.contains_key(edge.to.as_str());

        if !from_ok {
            issues.push(ValidationIssue::error(
                "DANGLING_EDGE",
                Some(edge.from.clone()),
                Some(edge.id.clone()),
                format!(
                    "edge '{}' references missing source node '{}'",
                    edge.id, edge.from
                ),
            ));
        }
        if !to_ok {
            issues.push(ValidationIssue::error(
                "DANGLING_EDGE",
                Some(edge.to.clone()),
                Some(edge.id.clone()),
                format!(
                    "edge '{}' references missing target node '{}'",
                    edge.id, edge.to
                ),
            ));
        }

        if from_ok && to_ok {
            match edge.kind {
                EdgeKind::Forward => valid_forward_edges.push(edge),
                EdgeKind::Revision => valid_revision_edges.push(edge),
            }
        }
    }

    // Build forward adjacency and degree tables over unique valid nodes.
    let mut forward_adj: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    let mut reverse_adj: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    let mut in_degree: BTreeMap<&str, usize> = node_map.keys().map(|&id| (id, 0usize)).collect();
    let mut out_forward_by_node: BTreeMap<&str, Vec<&EdgeDef>> = BTreeMap::new();

    for edge in &wf.edges {
        if edge.kind == EdgeKind::Forward {
            out_forward_by_node
                .entry(edge.from.as_str())
                .or_default()
                .push(edge);
        }
    }

    for &edge in &valid_forward_edges {
        forward_adj
            .entry(edge.from.as_str())
            .or_default()
            .push(edge.to.as_str());
        reverse_adj
            .entry(edge.to.as_str())
            .or_default()
            .push(edge.from.as_str());
        if let Some(deg) = in_degree.get_mut(edge.to.as_str()) {
            *deg += 1;
        }
    }

    // -------------------------------------------------------------------------
    // Rule 2: FORWARD_CYCLE (Kahn's topological sort)
    // -------------------------------------------------------------------------
    let mut remaining_in = in_degree.clone();
    let mut queue: VecDeque<&str> = remaining_in
        .iter()
        .filter(|(_, &deg)| deg == 0)
        .map(|(&id, _)| id)
        .collect();
    let mut visited_count = 0usize;

    while let Some(current) = queue.pop_front() {
        visited_count += 1;
        if let Some(neighbors) = forward_adj.get(current) {
            for &next in neighbors {
                if let Some(deg) = remaining_in.get_mut(next) {
                    *deg = deg.saturating_sub(1);
                    if *deg == 0 {
                        queue.push_back(next);
                    }
                }
            }
        }
    }

    if visited_count < node_map.len() {
        for (&id, &deg) in &remaining_in {
            if deg > 0 {
                issues.push(ValidationIssue::error(
                    "FORWARD_CYCLE",
                    Some(id.to_string()),
                    None,
                    format!(
                        "node '{id}' cannot be topologically ordered due to a cycle in forward edges"
                    ),
                ));
            }
        }
    }

    // -------------------------------------------------------------------------
    // Rule 3: UNREACHABLE_NODE (only meaningful when at least one Start exists)
    // -------------------------------------------------------------------------
    if !start_nodes.is_empty() {
        let mut reachable: BTreeSet<&str> = BTreeSet::new();
        let mut bfs: VecDeque<&str> = VecDeque::new();
        for &s in &start_nodes {
            if reachable.insert(s) {
                bfs.push_back(s);
            }
        }
        while let Some(current) = bfs.pop_front() {
            if let Some(neighbors) = forward_adj.get(current) {
                for &next in neighbors {
                    if reachable.insert(next) {
                        bfs.push_back(next);
                    }
                }
            }
        }

        for &id in node_map.keys() {
            if !reachable.contains(id) {
                issues.push(ValidationIssue::error(
                    "UNREACHABLE_NODE",
                    Some(id.to_string()),
                    None,
                    format!("node '{id}' is not reachable from Start via forward edges"),
                ));
            }
        }
    }

    // Precompute unconditional reachability from Start for Rule 11 warnings.
    let unconditionally_reachable = compute_unconditionally_reachable(
        &start_nodes,
        &node_map,
        &valid_forward_edges,
        &out_forward_by_node,
    );

    // -------------------------------------------------------------------------
    // Rule 4: IMPLICIT_CONVERGENCE_NOT_ALLOWED
    // Rule 5: INVALID_JOIN
    // Rule 7: MULTIPLE_DEFAULT_EDGES
    // Rule 8: DECISION_NO_OUTGOING / DECISION_MISSING_FALLBACK
    // Rule 9: MISSING_POLICY
    // Rule 10: EXECUTION_MISSING_TARGET_POLICY
    // Rule 11: INVALID_INPUT_PRODUCER
    // Rule 12: INVALID_PARTICIPANT_FOR_KIND
    // -------------------------------------------------------------------------
    for (&id, &node) in &node_map {
        let incoming = in_degree.get(id).copied().unwrap_or(0);

        // Rule 4: non-Join nodes cannot have > 1 incoming forward edge.
        if !matches!(node.kind, NodeKind::Join { .. }) && incoming > 1 {
            issues.push(ValidationIssue::error(
                "IMPLICIT_CONVERGENCE_NOT_ALLOWED",
                Some(id.to_string()),
                None,
                format!(
                    "node '{id}' has {incoming} incoming forward edges; use an explicit Join node to converge branches"
                ),
            ));
        }

        // Rule 5: Join validation.
        if let NodeKind::Join { ref policy } = node.kind {
            if incoming < 2 {
                issues.push(ValidationIssue::error(
                    "INVALID_JOIN",
                    Some(id.to_string()),
                    None,
                    format!(
                        "Join node '{id}' has {incoming} incoming forward edge(s); at least 2 are required"
                    ),
                ));
            }
            if let JoinPolicy::Quorum { count, .. } = policy {
                if *count == 0 || (incoming >= 2 && *count > incoming) {
                    issues.push(ValidationIssue::error(
                        "INVALID_JOIN",
                        Some(id.to_string()),
                        None,
                        format!(
                            "Join node '{id}' has invalid quorum count {count} for {incoming} incoming forward edge(s)"
                        ),
                    ));
                }
            }
        }

        // Rules 7 & 8: Decision outgoing edges.
        if matches!(node.kind, NodeKind::Decision) {
            let outgoing = out_forward_by_node
                .get(id)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            if outgoing.is_empty() {
                issues.push(ValidationIssue::error(
                    "DECISION_NO_OUTGOING",
                    Some(id.to_string()),
                    None,
                    format!("Decision node '{id}' has no outgoing forward edges"),
                ));
            } else {
                let default_edges: Vec<&str> = outgoing
                    .iter()
                    .filter(|e| e.is_default)
                    .map(|e| e.id.as_str())
                    .collect();

                if default_edges.len() > 1 {
                    issues.push(ValidationIssue::error(
                        "MULTIPLE_DEFAULT_EDGES",
                        Some(id.to_string()),
                        None,
                        format!(
                            "Decision node '{id}' declares {} default outgoing edges ({}); at most one is allowed",
                            default_edges.len(),
                            default_edges.join(", ")
                        ),
                    ));
                }

                let conditional_count = outgoing.iter().filter(|e| is_conditional_edge(e)).count();
                let can_match_nothing =
                    conditional_count > 1 || conditional_count == outgoing.len();
                if default_edges.is_empty() && can_match_nothing {
                    issues.push(ValidationIssue::warning(
                        "DECISION_MISSING_FALLBACK",
                        Some(id.to_string()),
                        None,
                        format!(
                            "Decision node '{id}' has {conditional_count} conditional outgoing edge(s) and no is_default fallback edge"
                        ),
                    ));
                }
            }
        }

        // Rule 9: MISSING_POLICY.
        let mut resolved_policy_has_targets = false;
        for pref in &node.context.policy_refs {
            let (exists, has_targets) = check_policy(pref);
            if exists {
                if has_targets {
                    resolved_policy_has_targets = true;
                }
            } else {
                let version_label = match pref.version {
                    Some(v) => format!("@{v}"),
                    None => String::new(),
                };
                issues.push(ValidationIssue::error(
                    "MISSING_POLICY",
                    Some(id.to_string()),
                    None,
                    format!(
                        "node '{id}' references missing context policy '{}:{}{version_label}'",
                        pref.scope, pref.id
                    ),
                ));
            }
        }

        // Rule 10: EXECUTION_MISSING_TARGET_POLICY.
        let has_target_policy = if assume_policy_refs_cover_targets {
            !node.targets.is_empty() || !node.context.policy_refs.is_empty()
        } else {
            !node.targets.is_empty() || resolved_policy_has_targets
        };
        if node.profile == ExecutionProfile::Execution && node.requires_repo && !has_target_policy {
            issues.push(ValidationIssue::error(
                "EXECUTION_MISSING_TARGET_POLICY",
                Some(id.to_string()),
                None,
                format!(
                    "Execution node '{id}' requires repository access but declares no target access rule"
                ),
            ));
        }

        // Rule 11: INVALID_INPUT_PRODUCER.
        if !node.inputs.is_empty() {
            let ancestors = traverse_strict(id, &reverse_adj);
            for input in &node.inputs {
                if !node_map.contains_key(input.node_id.as_str()) {
                    issues.push(ValidationIssue::error(
                        "INVALID_INPUT_PRODUCER",
                        Some(id.to_string()),
                        None,
                        format!(
                            "node '{id}' input '{}' references missing producer node '{}'",
                            input.path, input.node_id
                        ),
                    ));
                } else if !ancestors.contains(&input.node_id) {
                    issues.push(ValidationIssue::error(
                        "INVALID_INPUT_PRODUCER",
                        Some(id.to_string()),
                        None,
                        format!(
                            "node '{id}' input '{}' references node '{}', which is not a strict forward ancestor",
                            input.path, input.node_id
                        ),
                    ));
                } else if !input.allow_if_branch_not_taken
                    && !start_nodes.is_empty()
                    && !unconditionally_reachable.contains(input.node_id.as_str())
                    && reachable_without(&start_nodes, id, input.node_id.as_str(), &forward_adj)
                {
                    issues.push(ValidationIssue::warning(
                        "INVALID_INPUT_PRODUCER",
                        Some(id.to_string()),
                        None,
                        format!(
                            "node '{id}' input '{}' depends on conditional-branch producer '{}' without allow_if_branch_not_taken: true",
                            input.path, input.node_id
                        ),
                    ));
                }
            }
        }

        // Rule 12: INVALID_PARTICIPANT_FOR_KIND.
        match node.kind {
            NodeKind::Approval => {
                if !matches!(
                    node.participant,
                    ParticipantSpec::Human { .. } | ParticipantSpec::HumanAgent { .. }
                ) {
                    issues.push(ValidationIssue::error(
                        "INVALID_PARTICIPANT_FOR_KIND",
                        Some(id.to_string()),
                        None,
                        format!("Approval node '{id}' must use a Human or HumanAgent participant"),
                    ));
                }
            }
            NodeKind::Start
            | NodeKind::End
            | NodeKind::Decision
            | NodeKind::Split
            | NodeKind::Join { .. } => {
                if !matches!(node.participant, ParticipantSpec::System) {
                    issues.push(ValidationIssue::warning(
                        "INVALID_PARTICIPANT_FOR_KIND",
                        Some(id.to_string()),
                        None,
                        format!("structural node '{id}' should use the System participant"),
                    ));
                }
            }
            NodeKind::Task => {}
        }
    }

    // -------------------------------------------------------------------------
    // Rule 6: INVALID_REVISION_TARGET
    // -------------------------------------------------------------------------
    for edge in valid_revision_edges {
        let ancestors = traverse_strict(edge.from.as_str(), &reverse_adj);
        if !ancestors.contains(&edge.to) {
            issues.push(ValidationIssue::error(
                "INVALID_REVISION_TARGET",
                Some(edge.from.clone()),
                Some(edge.id.clone()),
                format!(
                    "revision edge '{}' target '{}' is not a strict forward ancestor of '{}'",
                    edge.id, edge.to, edge.from
                ),
            ));
        }
    }

    issues
}

fn is_conditional_edge(edge: &EdgeDef) -> bool {
    !edge.is_default
        && edge
            .condition
            .as_ref()
            .is_some_and(|c| !matches!(c, ConditionExpr::Always))
}

fn compute_unconditionally_reachable<'a>(
    start_nodes: &[&'a str],
    node_map: &BTreeMap<&'a str, &'a NodeDef>,
    valid_forward_edges: &[&'a EdgeDef],
    out_forward_by_node: &BTreeMap<&'a str, Vec<&'a EdgeDef>>,
) -> BTreeSet<&'a str> {
    let mut adj: BTreeMap<&'a str, Vec<&'a str>> = BTreeMap::new();
    for &edge in valid_forward_edges {
        let from_is_branching_decision = node_map
            .get(edge.from.as_str())
            .is_some_and(|n| matches!(n.kind, NodeKind::Decision))
            && out_forward_by_node
                .get(edge.from.as_str())
                .is_some_and(|outs| outs.len() > 1);
        let is_branching = from_is_branching_decision
            || edge.is_default
            || edge
                .condition
                .as_ref()
                .is_some_and(|c| !matches!(c, ConditionExpr::Always));
        if !is_branching {
            adj.entry(edge.from.as_str())
                .or_default()
                .push(edge.to.as_str());
        }
    }

    let mut visited = BTreeSet::new();
    let mut queue = VecDeque::new();
    for &s in start_nodes {
        if visited.insert(s) {
            queue.push_back(s);
        }
    }
    while let Some(current) = queue.pop_front() {
        if let Some(neighbors) = adj.get(current) {
            for &next in neighbors {
                if visited.insert(next) {
                    queue.push_back(next);
                }
            }
        }
    }
    visited
}

fn reachable_without(
    start_nodes: &[&str],
    target: &str,
    excluded: &str,
    forward_adj: &BTreeMap<&str, Vec<&str>>,
) -> bool {
    let mut visited = BTreeSet::new();
    let mut queue = VecDeque::new();
    for &s in start_nodes {
        if s != excluded && visited.insert(s) {
            if s == target {
                return true;
            }
            queue.push_back(s);
        }
    }

    while let Some(current) = queue.pop_front() {
        if let Some(neighbors) = forward_adj.get(current) {
            for &next in neighbors {
                if next == excluded {
                    continue;
                }
                if next == target {
                    return true;
                }
                if visited.insert(next) {
                    queue.push_back(next);
                }
            }
        }
    }

    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{ArtifactRef, ConditionOp, PolicyScope, TargetAccessMode, TargetAccessRule};
    use serde_json::json;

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
            context: Default::default(),
            participant,
            profile: ExecutionProfile::Cognitive,
            requires_repo: false,
            targets: Vec::new(),
            automation: None,
            task_policy: Default::default(),
            inputs: Vec::new(),
            outputs: Vec::new(),
            governance: Default::default(),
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

    fn cond_edge(id: &str, from: &str, to: &str, field: &str, val: &str) -> EdgeDef {
        EdgeDef {
            id: id.into(),
            from: from.into(),
            to: to.into(),
            kind: EdgeKind::Forward,
            label: None,
            priority: 10,
            is_default: false,
            condition: Some(ConditionExpr::Compare {
                field: field.into(),
                op: ConditionOp::Eq,
                value: Some(json!(val)),
            }),
        }
    }

    fn default_edge(id: &str, from: &str, to: &str) -> EdgeDef {
        EdgeDef {
            id: id.into(),
            from: from.into(),
            to: to.into(),
            kind: EdgeKind::Forward,
            label: Some("default".into()),
            priority: 100,
            is_default: true,
            condition: None,
        }
    }

    fn wf(id: &str, nodes: Vec<NodeDef>, edges: Vec<EdgeDef>) -> WorkflowDef {
        WorkflowDef {
            id: id.into(),
            scope: PolicyScope::Workspace,
            name: id.into(),
            description: String::new(),
            version: 1,
            nodes,
            edges,
            updated_at: None,
        }
    }

    fn has_code(issues: &[ValidationIssue], code: &str, severity: IssueSeverity) -> bool {
        issues
            .iter()
            .any(|i| i.code == code && i.severity == severity)
    }

    fn all_policies(_: &PolicyRef) -> bool {
        true
    }

    #[test]
    fn valid_rich_workflow_with_split_join_decision_and_revision_passes_cleanly() {
        let mut build = node("build", NodeKind::Task);
        build.profile = ExecutionProfile::Execution;
        build.requires_repo = true;
        build.targets.push(TargetAccessRule {
            repo: "main-repo".into(),
            mode: TargetAccessMode::ReadWrite,
            allowed_paths: vec!["src".into()],
            excluded_paths: Vec::new(),
        });
        build.context.policy_refs.push(PolicyRef {
            scope: PolicyScope::Global,
            id: "base-rules".into(),
            version: Some(1),
        });
        build.inputs.push(ArtifactRef {
            node_id: "plan".into(),
            path: "plan.md".into(),
            required: true,
            require_approved: false,
            allow_if_branch_not_taken: false,
            allow_rejected_evidence: false,
        });

        let mut report = node("report", NodeKind::Task);
        report.inputs.push(ArtifactRef {
            node_id: "fast".into(),
            path: "fast.md".into(),
            required: false,
            require_approved: false,
            allow_if_branch_not_taken: true,
            allow_rejected_evidence: false,
        });

        let workflow = wf(
            "delivery-wf",
            vec![
                node("start", NodeKind::Start),
                node("plan", NodeKind::Task),
                node("split", NodeKind::Split),
                build,
                node("security", NodeKind::Task),
                node(
                    "join-a",
                    NodeKind::Join {
                        policy: JoinPolicy::AllActivated,
                    },
                ),
                node("decide", NodeKind::Decision),
                node("fast", NodeKind::Task),
                node("full", NodeKind::Task),
                node(
                    "join-b",
                    NodeKind::Join {
                        policy: JoinPolicy::Any {
                            cancel_remaining: true,
                        },
                    },
                ),
                report,
                node("approve", NodeKind::Approval),
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e1", "start", "plan"),
                fwd("e2", "plan", "split"),
                fwd("e3", "split", "build"),
                fwd("e4", "split", "security"),
                fwd("e5", "build", "join-a"),
                fwd("e6", "security", "join-a"),
                fwd("e7", "join-a", "decide"),
                cond_edge("e8", "decide", "fast", "result.outcome", "small"),
                default_edge("e9", "decide", "full"),
                fwd("e10", "fast", "join-b"),
                fwd("e11", "full", "join-b"),
                fwd("e12", "join-b", "report"),
                fwd("e13", "report", "approve"),
                fwd("e14", "approve", "end"),
                rev("r1", "approve", "plan"),
            ],
        );

        let issues = validate_workflow(&workflow, all_policies);
        assert!(issues.is_empty(), "expected no issues, got: {issues:?}");
        assert!(!has_errors(&issues));
    }

    #[test]
    fn rule_1_no_start_multiple_starts_and_no_end() {
        let no_start = wf("wf-1", vec![node("end", NodeKind::End)], vec![]);
        let issues = validate_workflow(&no_start, all_policies);
        assert!(has_code(&issues, "NO_START_NODE", IssueSeverity::Error));
        assert!(has_errors(&issues));

        let multi_start = wf(
            "wf-2",
            vec![
                node("s1", NodeKind::Start),
                node("s2", NodeKind::Start),
                node("end", NodeKind::End),
            ],
            vec![fwd("e1", "s1", "end"), fwd("e2", "s2", "end")],
        );
        let issues = validate_workflow(&multi_start, all_policies);
        assert!(has_code(
            &issues,
            "MULTIPLE_START_NODES",
            IssueSeverity::Error
        ));

        let no_end = wf("wf-3", vec![node("start", NodeKind::Start)], vec![]);
        let issues = validate_workflow(&no_end, all_policies);
        assert!(has_code(&issues, "NO_END_NODE", IssueSeverity::Error));
    }

    #[test]
    fn rule_1_invalid_id_duplicate_id_and_dangling_edge() {
        let workflow = wf(
            "bad id!",
            vec![
                node("start", NodeKind::Start),
                node("-bad-node", NodeKind::Task),
                node("end", NodeKind::End),
                node("end", NodeKind::End),
            ],
            vec![
                fwd("bad/edge", "start", "end"),
                fwd("dup-e", "start", "missing-node"),
                fwd("dup-e", "missing-src", "end"),
            ],
        );
        let issues = validate_workflow(&workflow, all_policies);

        assert!(
            issues
                .iter()
                .filter(|i| i.code == "INVALID_ID" && i.severity == IssueSeverity::Error)
                .count()
                >= 3
        );
        assert!(
            issues
                .iter()
                .filter(|i| i.code == "DUPLICATE_ID" && i.severity == IssueSeverity::Error)
                .count()
                >= 2
        );
        assert!(
            issues
                .iter()
                .filter(|i| i.code == "DANGLING_EDGE" && i.severity == IssueSeverity::Error)
                .count()
                == 2
        );
    }

    #[test]
    fn rule_2_forward_cycle_detected() {
        let workflow = wf(
            "cycle-wf",
            vec![
                node("start", NodeKind::Start),
                node("a", NodeKind::Task),
                node("b", NodeKind::Task),
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e1", "start", "a"),
                fwd("e2", "a", "b"),
                fwd("e3", "b", "a"),
                fwd("e4", "b", "end"),
            ],
        );
        let issues = validate_workflow(&workflow, all_policies);
        assert!(has_code(&issues, "FORWARD_CYCLE", IssueSeverity::Error));
    }

    #[test]
    fn rule_3_unreachable_node_detected() {
        let workflow = wf(
            "unreach-wf",
            vec![
                node("start", NodeKind::Start),
                node("island", NodeKind::Task),
                node("end", NodeKind::End),
            ],
            vec![fwd("e1", "start", "end")],
        );
        let issues = validate_workflow(&workflow, all_policies);
        assert!(has_code(&issues, "UNREACHABLE_NODE", IssueSeverity::Error));
        assert!(issues
            .iter()
            .any(|i| i.code == "UNREACHABLE_NODE" && i.node_id.as_deref() == Some("island")));
    }

    #[test]
    fn rule_4_implicit_convergence_not_allowed() {
        let workflow = wf(
            "conv-wf",
            vec![
                node("start", NodeKind::Start),
                node("split", NodeKind::Split),
                node("a", NodeKind::Task),
                node("b", NodeKind::Task),
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e1", "start", "split"),
                fwd("e2", "split", "a"),
                fwd("e3", "split", "b"),
                fwd("e4", "a", "end"),
                fwd("e5", "b", "end"),
            ],
        );
        let issues = validate_workflow(&workflow, all_policies);
        assert!(has_code(
            &issues,
            "IMPLICIT_CONVERGENCE_NOT_ALLOWED",
            IssueSeverity::Error
        ));
    }

    #[test]
    fn rule_5_invalid_join_in_degree_and_quorum_bounds() {
        let too_few = wf(
            "join-low",
            vec![
                node("start", NodeKind::Start),
                node(
                    "j",
                    NodeKind::Join {
                        policy: JoinPolicy::AllActivated,
                    },
                ),
                node("end", NodeKind::End),
            ],
            vec![fwd("e1", "start", "j"), fwd("e2", "j", "end")],
        );
        assert!(has_code(
            &validate_workflow(&too_few, all_policies),
            "INVALID_JOIN",
            IssueSeverity::Error
        ));

        for bad_count in [0, 3] {
            let quorum_bad = wf(
                "join-quorum",
                vec![
                    node("start", NodeKind::Start),
                    node("split", NodeKind::Split),
                    node("a", NodeKind::Task),
                    node("b", NodeKind::Task),
                    node(
                        "j",
                        NodeKind::Join {
                            policy: JoinPolicy::Quorum {
                                count: bad_count,
                                cancel_remaining: false,
                            },
                        },
                    ),
                    node("end", NodeKind::End),
                ],
                vec![
                    fwd("e1", "start", "split"),
                    fwd("e2", "split", "a"),
                    fwd("e3", "split", "b"),
                    fwd("e4", "a", "j"),
                    fwd("e5", "b", "j"),
                    fwd("e6", "j", "end"),
                ],
            );
            assert!(has_code(
                &validate_workflow(&quorum_bad, all_policies),
                "INVALID_JOIN",
                IssueSeverity::Error
            ));
        }
    }

    #[test]
    fn rule_6_invalid_revision_target_rejects_self_sibling_and_descendant() {
        let workflow = wf(
            "rev-wf",
            vec![
                node("start", NodeKind::Start),
                node("split", NodeKind::Split),
                node("a", NodeKind::Task),
                node("b", NodeKind::Task),
                node(
                    "j",
                    NodeKind::Join {
                        policy: JoinPolicy::AllActivated,
                    },
                ),
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e1", "start", "split"),
                fwd("e2", "split", "a"),
                fwd("e3", "split", "b"),
                fwd("e4", "a", "j"),
                fwd("e5", "b", "j"),
                fwd("e6", "j", "end"),
                rev("r-self", "a", "a"),
                rev("r-sibling", "a", "b"),
                rev("r-desc", "split", "j"),
            ],
        );
        let issues = validate_workflow(&workflow, all_policies);
        let rev_errors: Vec<&str> = issues
            .iter()
            .filter(|i| i.code == "INVALID_REVISION_TARGET" && i.severity == IssueSeverity::Error)
            .filter_map(|i| i.edge_id.as_deref())
            .collect();
        assert_eq!(rev_errors, vec!["r-self", "r-sibling", "r-desc"]);
    }

    #[test]
    fn rule_7_multiple_default_edges_rejected() {
        let workflow = wf(
            "multi-def",
            vec![
                node("start", NodeKind::Start),
                node("d", NodeKind::Decision),
                node("a", NodeKind::Task),
                node("b", NodeKind::Task),
                node(
                    "j",
                    NodeKind::Join {
                        policy: JoinPolicy::AllActivated,
                    },
                ),
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e1", "start", "d"),
                default_edge("e2", "d", "a"),
                default_edge("e3", "d", "b"),
                fwd("e4", "a", "j"),
                fwd("e5", "b", "j"),
                fwd("e6", "j", "end"),
            ],
        );
        let issues = validate_workflow(&workflow, all_policies);
        assert!(has_code(
            &issues,
            "MULTIPLE_DEFAULT_EDGES",
            IssueSeverity::Error
        ));
    }

    #[test]
    fn rule_8_decision_no_outgoing_error_and_missing_fallback_warning() {
        let no_out = wf(
            "dec-empty",
            vec![
                node("start", NodeKind::Start),
                node("d", NodeKind::Decision),
                node("end", NodeKind::End),
            ],
            vec![fwd("e1", "start", "d")],
        );
        assert!(has_code(
            &validate_workflow(&no_out, all_policies),
            "DECISION_NO_OUTGOING",
            IssueSeverity::Error
        ));

        let no_fallback = wf(
            "dec-warn",
            vec![
                node("start", NodeKind::Start),
                node("d", NodeKind::Decision),
                node("a", NodeKind::Task),
                node("b", NodeKind::Task),
                node(
                    "j",
                    NodeKind::Join {
                        policy: JoinPolicy::AllActivated,
                    },
                ),
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e1", "start", "d"),
                cond_edge("e2", "d", "a", "result.outcome", "x"),
                cond_edge("e3", "d", "b", "result.outcome", "y"),
                fwd("e4", "a", "j"),
                fwd("e5", "b", "j"),
                fwd("e6", "j", "end"),
            ],
        );
        let issues = validate_workflow(&no_fallback, all_policies);
        assert!(has_code(
            &issues,
            "DECISION_MISSING_FALLBACK",
            IssueSeverity::Warning
        ));
        assert!(!has_errors(&issues));
    }

    #[test]
    fn rule_8_a_single_conditional_way_needs_a_fallback_as_well() {
        let decision = |default_edge: bool| {
            let mut only_way = cond_edge("e2", "d", "a", "work_item.work_type", "bug");
            only_way.is_default = default_edge;
            wf(
                "dec-single",
                vec![
                    node("start", NodeKind::Start),
                    node("d", NodeKind::Decision),
                    node("a", NodeKind::Task),
                    node("end", NodeKind::End),
                ],
                vec![fwd("e1", "start", "d"), only_way, fwd("e3", "a", "end")],
            )
        };
        let has_warning = |workflow: &WorkflowDef| {
            has_code(
                &validate_workflow(workflow, all_policies),
                "DECISION_MISSING_FALLBACK",
                IssueSeverity::Warning,
            )
        };
        assert!(has_warning(&decision(false)));
        assert!(!has_warning(&decision(true)));
    }

    #[test]
    fn rule_9_missing_policy_checks_exact_scope_id_and_version() {
        let mut t = node("t", NodeKind::Task);
        t.context.policy_refs.push(PolicyRef {
            scope: PolicyScope::Global,
            id: "base".into(),
            version: Some(2),
        });
        t.context.policy_refs.push(PolicyRef {
            scope: PolicyScope::Workspace,
            id: "base".into(),
            version: Some(1),
        });

        let workflow = wf(
            "pol-wf",
            vec![
                node("start", NodeKind::Start),
                t,
                node("end", NodeKind::End),
            ],
            vec![fwd("e1", "start", "t"), fwd("e2", "t", "end")],
        );

        let issues = validate_workflow(&workflow, |p| {
            p.scope == PolicyScope::Global && p.id == "base" && p.version == Some(1)
        });
        let missing: Vec<&ValidationIssue> = issues
            .iter()
            .filter(|i| i.code == "MISSING_POLICY" && i.severity == IssueSeverity::Error)
            .collect();
        assert_eq!(missing.len(), 2);
    }

    #[test]
    fn rule_10_execution_missing_target_policy() {
        let mut exec = node("exec", NodeKind::Task);
        exec.profile = ExecutionProfile::Execution;
        exec.requires_repo = true;
        exec.targets.clear();

        let workflow = wf(
            "exec-wf",
            vec![
                node("start", NodeKind::Start),
                exec,
                node("end", NodeKind::End),
            ],
            vec![fwd("e1", "start", "exec"), fwd("e2", "exec", "end")],
        );
        assert!(has_code(
            &validate_workflow(&workflow, all_policies),
            "EXECUTION_MISSING_TARGET_POLICY",
            IssueSeverity::Error
        ));

        let mut no_repo = node("exec", NodeKind::Task);
        no_repo.profile = ExecutionProfile::Execution;
        no_repo.requires_repo = false;
        let ok_wf = wf(
            "exec-no-repo",
            vec![
                node("start", NodeKind::Start),
                no_repo,
                node("end", NodeKind::End),
            ],
            vec![fwd("e1", "start", "exec"), fwd("e2", "exec", "end")],
        );
        assert!(!has_errors(&validate_workflow(&ok_wf, all_policies)));

        // Convenience wrapper treats non-empty policy_refs as potentially covering targets.
        let mut via_ref = node("exec", NodeKind::Task);
        via_ref.profile = ExecutionProfile::Execution;
        via_ref.requires_repo = true;
        via_ref.context.policy_refs.push(PolicyRef {
            scope: PolicyScope::Workspace,
            id: "repo-policy".into(),
            version: Some(1),
        });
        let via_ref_wf = wf(
            "exec-via-policy",
            vec![
                node("start", NodeKind::Start),
                via_ref,
                node("end", NodeKind::End),
            ],
            vec![fwd("e1", "start", "exec"), fwd("e2", "exec", "end")],
        );
        assert!(!has_errors(&validate_workflow(&via_ref_wf, all_policies)));
    }

    #[test]
    fn rule_10_validate_workflow_with_policies_checks_resolved_targets() {
        let mut exec = node("exec", NodeKind::Task);
        exec.profile = ExecutionProfile::Execution;
        exec.requires_repo = true;
        exec.context.policy_refs.push(PolicyRef {
            scope: PolicyScope::Workspace,
            id: "repo-access".into(),
            version: Some(1),
        });

        let workflow = wf(
            "exec-policy-wf",
            vec![
                node("start", NodeKind::Start),
                exec,
                node("end", NodeKind::End),
            ],
            vec![fwd("e1", "start", "exec"), fwd("e2", "exec", "end")],
        );

        let policy_with_targets = ContextPolicyDef {
            id: "repo-access".into(),
            scope: PolicyScope::Workspace,
            name: "Repo Access".into(),
            description: String::new(),
            version: 1,
            mount: Vec::new(),
            reference: Vec::new(),
            exclude: Vec::new(),
            hard_exclude: Vec::new(),
            targets: vec![TargetAccessRule {
                repo: "main-repo".into(),
                mode: TargetAccessMode::ReadWrite,
                allowed_paths: vec!["src".into()],
                excluded_paths: Vec::new(),
            }],
            instruction_constraints: Vec::new(),
            updated_at: None,
        };
        let issues_ok = validate_workflow_with_policies(&workflow, |p| {
            (p.scope == PolicyScope::Workspace && p.id == "repo-access" && p.version == Some(1))
                .then(|| policy_with_targets.clone())
        });
        assert!(
            issues_ok.is_empty(),
            "expected no issues, got: {issues_ok:?}"
        );

        let mut policy_without_targets = policy_with_targets;
        policy_without_targets.targets.clear();
        let issues_err = validate_workflow_with_policies(&workflow, |p| {
            (p.scope == PolicyScope::Workspace && p.id == "repo-access" && p.version == Some(1))
                .then(|| policy_without_targets.clone())
        });
        assert!(has_code(
            &issues_err,
            "EXECUTION_MISSING_TARGET_POLICY",
            IssueSeverity::Error
        ));
        assert!(has_errors(&issues_err));
    }

    #[test]
    fn rule_11_invalid_input_producer_and_conditional_branch_warning() {
        let mut consumer = node("b", NodeKind::Task);
        consumer.inputs.push(ArtifactRef {
            node_id: "nonexistent".into(),
            path: "x.md".into(),
            required: true,
            require_approved: false,
            allow_if_branch_not_taken: false,
            allow_rejected_evidence: false,
        });
        consumer.inputs.push(ArtifactRef {
            node_id: "a".into(),
            path: "sib.md".into(),
            required: true,
            require_approved: false,
            allow_if_branch_not_taken: false,
            allow_rejected_evidence: false,
        });

        let sibling_wf = wf(
            "inp-err",
            vec![
                node("start", NodeKind::Start),
                node("split", NodeKind::Split),
                node("a", NodeKind::Task),
                consumer,
                node(
                    "j",
                    NodeKind::Join {
                        policy: JoinPolicy::AllActivated,
                    },
                ),
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e1", "start", "split"),
                fwd("e2", "split", "a"),
                fwd("e3", "split", "b"),
                fwd("e4", "a", "j"),
                fwd("e5", "b", "j"),
                fwd("e6", "j", "end"),
            ],
        );
        let issues = validate_workflow(&sibling_wf, all_policies);
        assert_eq!(
            issues
                .iter()
                .filter(|i| i.code == "INVALID_INPUT_PRODUCER" && i.severity == IssueSeverity::Error)
                .count(),
            2
        );

        let mut after = node("after", NodeKind::Task);
        after.inputs.push(ArtifactRef {
            node_id: "br1".into(),
            path: "br1.md".into(),
            required: true,
            require_approved: false,
            allow_if_branch_not_taken: false,
            allow_rejected_evidence: false,
        });
        let mut br1_follow = node("br1-follow", NodeKind::Task);
        br1_follow.inputs.push(ArtifactRef {
            node_id: "br1".into(),
            path: "br1.md".into(),
            required: true,
            require_approved: false,
            allow_if_branch_not_taken: false,
            allow_rejected_evidence: false,
        });
        let cond_wf = wf(
            "inp-warn",
            vec![
                node("start", NodeKind::Start),
                node("d", NodeKind::Decision),
                node("br1", NodeKind::Task),
                br1_follow,
                node("br2", NodeKind::Task),
                node(
                    "j",
                    NodeKind::Join {
                        policy: JoinPolicy::AllActivated,
                    },
                ),
                after,
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e1", "start", "d"),
                cond_edge("e2", "d", "br1", "result.outcome", "yes"),
                fwd("e2b", "br1", "br1-follow"),
                default_edge("e3", "d", "br2"),
                fwd("e4", "br1-follow", "j"),
                fwd("e5", "br2", "j"),
                fwd("e6", "j", "after"),
                fwd("e7", "after", "end"),
            ],
        );
        let issues = validate_workflow(&cond_wf, all_policies);
        assert!(has_code(
            &issues,
            "INVALID_INPUT_PRODUCER",
            IssueSeverity::Warning
        ));
        assert!(
            issues
                .iter()
                .all(|i| i.node_id.as_deref() != Some("br1-follow")),
            "same-branch consumer should not warn: {issues:?}"
        );
        assert!(!has_errors(&issues));
    }

    #[test]
    fn rule_12_invalid_participant_for_kind() {
        let mut approval = node("approve", NodeKind::Approval);
        approval.participant = ParticipantSpec::Agent {
            runner: "claude".into(),
            model: None,
            thinking_level: None,
        };
        let mut decision = node("d", NodeKind::Decision);
        decision.participant = ParticipantSpec::Human { role: None };

        let workflow = wf(
            "part-wf",
            vec![
                node("start", NodeKind::Start),
                approval,
                decision,
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e1", "start", "approve"),
                fwd("e2", "approve", "d"),
                fwd("e3", "d", "end"),
            ],
        );
        let issues = validate_workflow(&workflow, all_policies);
        assert!(issues
            .iter()
            .any(|i| i.code == "INVALID_PARTICIPANT_FOR_KIND"
                && i.severity == IssueSeverity::Error
                && i.node_id.as_deref() == Some("approve")));
        assert!(issues
            .iter()
            .any(|i| i.code == "INVALID_PARTICIPANT_FOR_KIND"
                && i.severity == IssueSeverity::Warning
                && i.node_id.as_deref() == Some("d")));
    }

    #[test]
    fn forward_ancestors_and_descendants_are_strict_and_cycle_safe() {
        let workflow = wf(
            "anc-wf",
            vec![
                node("start", NodeKind::Start),
                node("a", NodeKind::Task),
                node("b", NodeKind::Task),
                node("end", NodeKind::End),
            ],
            vec![
                fwd("e1", "start", "a"),
                fwd("e2", "a", "b"),
                fwd("e3", "b", "a"),
                fwd("e4", "b", "end"),
            ],
        );

        let anc_a = forward_ancestors(&workflow, "a");
        assert_eq!(
            anc_a,
            ["b", "start"].into_iter().map(String::from).collect()
        );
        let desc_a = forward_descendants(&workflow, "a");
        assert_eq!(desc_a, ["b", "end"].into_iter().map(String::from).collect());
        assert!(forward_ancestors(&workflow, "unknown").is_empty());
        assert!(forward_descendants(&workflow, "unknown").is_empty());
    }
}
