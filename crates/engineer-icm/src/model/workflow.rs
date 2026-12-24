//! Workflow definition, edges, and pinned policy reference keys.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::error::{IcmError, Result};
use crate::model::condition::ConditionExpr;
use crate::model::node::NodeDef;
use crate::model::policy::PolicyScope;

/// Classification of a directed edge in a workflow graph.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EdgeKind {
    #[default]
    Forward,
    Revision,
}

/// Directed edge connecting two nodes in a [`WorkflowDef`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EdgeDef {
    pub id: String,
    pub from: String,
    pub to: String,
    #[serde(default)]
    pub kind: EdgeKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default)]
    pub priority: i32,
    #[serde(default)]
    pub is_default: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub condition: Option<ConditionExpr>,
}

/// Concrete published policy version pinned when a workflow run starts.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
pub struct PinnedPolicyRef {
    pub scope: PolicyScope,
    pub id: String,
    pub version: u32,
}

impl PinnedPolicyRef {
    /// Returns the collision-free composite key `"{scope}:{id}@{version}"`.
    pub fn key(&self) -> String {
        format!("{}:{}@{}", self.scope, self.id, self.version)
    }
}

/// Directed workflow definition (draft or immutable published version).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WorkflowDef {
    pub id: String,
    #[serde(default)]
    pub scope: PolicyScope,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub version: u32,
    #[serde(default)]
    pub nodes: Vec<NodeDef>,
    #[serde(default)]
    pub edges: Vec<EdgeDef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<DateTime<Utc>>,
}

impl WorkflowDef {
    /// Looks up a node by its ID.
    pub fn node(&self, node_id: &str) -> Option<&NodeDef> {
        self.nodes.iter().find(|n| n.id == node_id)
    }

    /// Looks up a node that has to be there.
    pub fn required_node(&self, node_id: &str) -> Result<&NodeDef> {
        self.node(node_id).ok_or_else(|| {
            IcmError::NotFound(format!(
                "node '{node_id}' not found in workflow '{}'",
                self.id
            ))
        })
    }

    /// Returns all outgoing [`EdgeKind::Forward`] edges from `node_id`,
    /// deterministically ordered by `priority ASC, id ASC`.
    pub fn outgoing_forward_edges(&self, node_id: &str) -> Vec<&EdgeDef> {
        let mut edges: Vec<&EdgeDef> = self
            .edges
            .iter()
            .filter(|e| e.kind == EdgeKind::Forward && e.from == node_id)
            .collect();
        edges.sort_by(|a, b| a.priority.cmp(&b.priority).then_with(|| a.id.cmp(&b.id)));
        edges
    }

    /// Returns all incoming [`EdgeKind::Forward`] edges targeting `node_id`.
    pub fn incoming_forward_edges(&self, node_id: &str) -> Vec<&EdgeDef> {
        self.edges
            .iter()
            .filter(|e| e.kind == EdgeKind::Forward && e.to == node_id)
            .collect()
    }
}
