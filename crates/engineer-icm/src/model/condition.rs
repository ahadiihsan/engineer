//! Deterministic typed condition AST for forward edge routing.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Comparison operators supported by [`ConditionExpr::Compare`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConditionOp {
    Eq,
    Neq,
    In,
    NotIn,
    Gt,
    Gte,
    Lt,
    Lte,
    Contains,
    Exists,
    NotExists,
}

/// Deterministic boolean expression evaluated against run, work-item, result,
/// governance, task, and artifact state.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ConditionExpr {
    #[default]
    Always,
    Compare {
        field: String,
        op: ConditionOp,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        value: Option<Value>,
    },
    ArtifactExists {
        node_id: String,
        path: String,
    },
    All {
        conditions: Vec<ConditionExpr>,
    },
    Any {
        conditions: Vec<ConditionExpr>,
    },
    Not {
        condition: Box<ConditionExpr>,
    },
}

impl ConditionExpr {
    /// Whether any comparison in the expression reads `field`.
    pub fn reads(&self, field: &str) -> bool {
        match self {
            Self::Always | Self::ArtifactExists { .. } => false,
            Self::Compare { field: read, .. } => read == field,
            Self::All { conditions } | Self::Any { conditions } => {
                conditions.iter().any(|condition| condition.reads(field))
            }
            Self::Not { condition } => condition.reads(field),
        }
    }
}
