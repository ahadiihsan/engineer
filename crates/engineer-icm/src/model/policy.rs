//! Reusable context policies, target access rules, enforcement labels, and frozen snapshots.

use std::fmt;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

/// Scope namespace for workflow and context-policy definitions.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Default, Serialize, Deserialize,
)]
#[serde(rename_all = "snake_case")]
pub enum PolicyScope {
    Global,
    #[default]
    Workspace,
}

impl fmt::Display for PolicyScope {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Global => f.write_str("global"),
            Self::Workspace => f.write_str("workspace"),
        }
    }
}

/// Reference from a node to a reusable context policy.
///
/// When `version` is `Some(v)`, run start pins exact version `v`; when `None`,
/// run start resolves and pins the latest published version.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PolicyRef {
    #[serde(default)]
    pub scope: PolicyScope,
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<u32>,
}

/// Controls whether a resolved source file is checked live via SHA-256 or copied
/// immutably into the attempt directory.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResourceResolutionMode {
    #[default]
    LiveWithHashCheck,
    CapturedCopy,
}

/// Explicit operational response when a live source file drifts mid-attempt.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DriftPolicy {
    #[default]
    WarnAndContinue,
    BlockUntilRefreshed,
}

/// A mountable or on-demand reference context source.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ContextSource {
    WorkItemFile {
        path: String,
        #[serde(default)]
        resolution_mode: ResourceResolutionMode,
    },
    NodeArtifact {
        node_id: String,
        path: String,
        #[serde(default)]
        resolution_mode: ResourceResolutionMode,
    },
    RepoFile {
        repo: String,
        path: String,
        #[serde(default)]
        resolution_mode: ResourceResolutionMode,
    },
    WorkspaceFile {
        path: String,
        #[serde(default)]
        resolution_mode: ResourceResolutionMode,
    },
    InlineNote {
        name: String,
        content: String,
        #[serde(default)]
        resolution_mode: ResourceResolutionMode,
    },
}

impl ContextSource {
    /// Returns the source's configured resolution mode.
    pub fn resolution_mode(&self) -> ResourceResolutionMode {
        match self {
            Self::WorkItemFile {
                resolution_mode, ..
            }
            | Self::NodeArtifact {
                resolution_mode, ..
            }
            | Self::RepoFile {
                resolution_mode, ..
            }
            | Self::WorkspaceFile {
                resolution_mode, ..
            }
            | Self::InlineNote {
                resolution_mode, ..
            } => *resolution_mode,
        }
    }
}

/// Access mode for a repository target rule.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TargetAccessMode {
    #[default]
    ReadOnly,
    ReadWrite,
}

/// Repository access rule attached to a context policy or node.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TargetAccessRule {
    pub repo: String,
    #[serde(default)]
    pub mode: TargetAccessMode,
    #[serde(default)]
    pub allowed_paths: Vec<String>,
    #[serde(default)]
    pub excluded_paths: Vec<String>,
}

/// Reusable context policy definition (draft or immutable published version).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ContextPolicyDef {
    pub id: String,
    #[serde(default)]
    pub scope: PolicyScope,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub version: u32,
    #[serde(default)]
    pub mount: Vec<ContextSource>,
    #[serde(default)]
    pub reference: Vec<ContextSource>,
    #[serde(default)]
    pub exclude: Vec<String>,
    #[serde(default)]
    pub hard_exclude: Vec<String>,
    #[serde(default)]
    pub targets: Vec<TargetAccessRule>,
    #[serde(default)]
    pub instruction_constraints: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<DateTime<Utc>>,
}

/// Honestly reports whether a boundary is technically enforced or advisory in v1.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EnforcementLevel {
    Enforced,
    #[default]
    Advisory,
}

/// Resolution outcome for an individual [`crate::model::ArtifactRef`] input contract.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InputResolutionStatus {
    Resolved,
    MissingRequired,
    MissingOptional,
    ExcludedByPolicy,
    Superseded,
    ProducerNotActivated,
    Unapproved,
    RejectedProducer,
}

/// Resolved status and lineage metadata for a node's declared input artifact.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolvedInput {
    pub node_id: String,
    pub path: String,
    pub required: bool,
    pub status: InputResolutionStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub producer_attempt: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub producer_epoch: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

impl ResolvedInput {
    /// The name by which an agent can ask for this document.
    pub fn logical_source(&self) -> String {
        artifact_source(&self.node_id, &self.path)
    }
}

/// Names an artifact of a step, in the way that context lists and read requests spell it.
pub(crate) fn artifact_source(node_id: &str, path: &str) -> String {
    format!("artifact:{node_id}:{path}")
}

/// Concrete resolved context file captured in a node attempt snapshot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolvedFile {
    pub logical_source: String,
    pub resolved_path: String,
    #[serde(default)]
    pub resolution_mode: ResourceResolutionMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub captured_path: Option<String>,
    pub sha256: String,
    pub size_bytes: u64,
    #[serde(default)]
    pub enforcement: EnforcementLevel,
}

/// Effective target access rule after composing policies and clamping by execution profile.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolvedTarget {
    pub repo: String,
    pub mode: TargetAccessMode,
    #[serde(default)]
    pub allowed_paths: Vec<String>,
    #[serde(default)]
    pub excluded_paths: Vec<String>,
    #[serde(default)]
    pub clamped_by_profile: bool,
    #[serde(default)]
    pub enforcement: EnforcementLevel,
}

/// Frozen context snapshot materialized at node attempt start (`context_snapshot.yaml`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ContextSnapshot {
    pub node_id: String,
    pub attempt: u32,
    pub epoch: u32,
    pub fresh_session: bool,
    pub session_isolation: EnforcementLevel,
    #[serde(default)]
    pub drift_policy: DriftPolicy,
    #[serde(default)]
    pub artifact_write_enforcement: EnforcementLevel,
    #[serde(default)]
    pub reference_allowlist_enforcement: EnforcementLevel,
    #[serde(default)]
    pub fs_isolation_enforcement: EnforcementLevel,
    #[serde(default)]
    pub policy_keys: Vec<String>,
    #[serde(default)]
    pub mounted_files: Vec<ResolvedFile>,
    #[serde(default)]
    pub reference_files: Vec<ResolvedFile>,
    #[serde(default)]
    pub excluded_paths: Vec<String>,
    #[serde(default)]
    pub hard_excluded_paths: Vec<String>,
    #[serde(default)]
    pub targets: Vec<ResolvedTarget>,
    #[serde(default)]
    pub instruction_constraints: Vec<String>,
    #[serde(default)]
    pub inputs: Vec<ResolvedInput>,
    pub resolved_at: DateTime<Utc>,
}

impl ContextSnapshot {
    /// The documents of earlier steps that this attempt builds on and may read.
    pub fn earlier_documents(&self) -> impl Iterator<Item = &ResolvedInput> {
        self.inputs.iter().filter(|input| {
            input.status == InputResolutionStatus::Resolved && input.resolved_path.is_some()
        })
    }
}
