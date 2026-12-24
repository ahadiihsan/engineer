//! Actor directory, local authority enforcement label, and node participant specs.

use serde::{Deserialize, Serialize};

/// Describes how approval/actor authority is enforced.
///
/// In v1 there is no multi-user authentication server; local actor/role profiles are
/// recorded for audit provenance only and labeled honestly as `AdvisoryLocal`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AuthorityEnforcement {
    #[default]
    AdvisoryLocal,
}

/// Declarative local participant profile stored in `actors.yaml`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ActorProfile {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub roles: Vec<String>,
    #[serde(default)]
    pub description: String,
}

/// Workspace-scoped directory of local actors and advisory roles.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct ActorDirectory {
    #[serde(default)]
    pub enforcement: AuthorityEnforcement,
    #[serde(default)]
    pub actors: Vec<ActorProfile>,
}

/// Declares who performs or collaborates on a node, independent of execution profile
/// and governance approval authority.
///
/// Session isolation (`fresh_session`) intentionally lives solely on
/// [`crate::model::NodeContextSpec`] to keep a single source of truth.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ParticipantSpec {
    Human {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        role: Option<String>,
    },
    Agent {
        runner: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        thinking_level: Option<String>,
    },
    HumanAgent {
        runner: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        thinking_level: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        human_role: Option<String>,
    },
    #[default]
    System,
}
