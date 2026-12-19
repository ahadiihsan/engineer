//! Request and response DTOs for ICM workflow, policy, preview, and actor HTTP endpoints.

use engineer_icm::model::{
    ContextPolicyDef, ContextSnapshot, EnforcementLevel, NodeDef, PolicyRef, PolicyScope,
    WorkflowDef,
};
use engineer_icm::ValidationIssue;
use serde::{Deserialize, Serialize};

/// Request body for `POST /api/icm/workflows`.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct SaveWorkflowBody {
    pub(crate) workspace: String,
    pub(crate) workflow: WorkflowDef,
}

/// Request body for `POST /api/icm/workflows/from-template`.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct InstallTemplateBody {
    pub(crate) workspace: String,
    pub(crate) template_id: String,
    #[serde(default)]
    pub(crate) scope: Option<PolicyScope>,
    #[serde(default)]
    pub(crate) workflow_id: Option<String>,
    #[serde(default)]
    pub(crate) name: Option<String>,
}

/// Response body for `POST /api/icm/workflows/from-template`.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct InstallTemplateResponse {
    pub(crate) workflow: WorkflowDef,
    pub(crate) installed_policies: Vec<String>,
    pub(crate) reused_policies: Vec<String>,
}

/// Response body for `POST /api/icm/workflows/{scope}/{id}/validate`.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct ValidationResponse {
    pub(crate) valid: bool,
    pub(crate) issues: Vec<ValidationIssue>,
}

/// Request body for `POST /api/icm/policies`.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct SavePolicyBody {
    pub(crate) workspace: String,
    pub(crate) policy: ContextPolicyDef,
}

/// Request body for `POST /api/icm/policies/preview`.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct PolicyPreviewRequest {
    pub(crate) workspace: String,
    pub(crate) node: NodeDef,
    #[serde(default)]
    pub(crate) policy_refs: Vec<PolicyRef>,
    #[serde(default)]
    pub(crate) inline_policies: Vec<ContextPolicyDef>,
    #[serde(default)]
    pub(crate) work_item_id: Option<String>,
    #[serde(default)]
    pub(crate) run_id: Option<String>,
    #[serde(default)]
    pub(crate) session_isolation: Option<EnforcementLevel>,
}

/// Honest v1 enforcement classification for a single boundary in policy preview output.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct EnforcementBoundarySummary {
    pub(crate) boundary: &'static str,
    pub(crate) level: &'static str,
    pub(crate) label: &'static str,
    pub(crate) description: &'static str,
}

/// Response body for `POST /api/icm/policies/preview`.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct PolicyPreviewResponse {
    pub(crate) is_preview: bool,
    pub(crate) preview_note: String,
    pub(crate) snapshot: ContextSnapshot,
    pub(crate) enforcement: Vec<EnforcementBoundarySummary>,
}
