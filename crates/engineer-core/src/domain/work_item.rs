//! Pure work-item and ticket domain types and state transition rules (zero I/O).

use std::fmt;

use chrono::{DateTime, Local, Utc};
use serde::{Deserialize, Serialize};

use crate::error::{EngineerError, Result};

/// Kind of work item entering the control plane.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum WorkType {
    Feature,
    Issue,
}

/// The 8 canonical lifecycle stages.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum Stage {
    Triage,
    Brief,
    Spec,
    Design,
    Tickets,
    Dev,
    Verification,
    Delivery,
}

impl Stage {
    /// Returns the next stage in the standard linear flow.
    pub fn next(self) -> Option<Self> {
        match self {
            Self::Triage => Some(Self::Brief),
            Self::Brief => Some(Self::Spec),
            Self::Spec => Some(Self::Design),
            Self::Design => Some(Self::Tickets),
            Self::Tickets => Some(Self::Dev),
            Self::Dev => Some(Self::Verification),
            Self::Verification => Some(Self::Delivery),
            Self::Delivery => None,
        }
    }

    /// Returns the artifact filename required before advancing past this stage, if any.
    pub fn required_artifact(self) -> Option<&'static str> {
        match self {
            Self::Brief => Some("brief.md"),
            Self::Spec => Some("spec.md"),
            Self::Design => Some("design.md"),
            _ => None,
        }
    }

    /// Returns the canonical lowercase name.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Triage => "triage",
            Self::Brief => "brief",
            Self::Spec => "spec",
            Self::Design => "design",
            Self::Tickets => "tickets",
            Self::Dev => "dev",
            Self::Verification => "verification",
            Self::Delivery => "delivery",
        }
    }
}

impl fmt::Display for Stage {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Gate status controlling whether a stage can advance.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Gate {
    Pending,
    AwaitingApproval,
    Passed,
    RewindRequired,
    Bypassed,
}

/// YAML frontmatter for `<artifacts_dir>/active-work/<ID>/README.md`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WorkItemMeta {
    pub id: String,
    pub title: String,
    #[serde(rename = "type")]
    pub work_type: WorkType,
    pub stage: Stage,
    pub gate: Gate,
    pub rewind_target: Option<Stage>,
    pub active_ticket: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub draft: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub github_issue: Option<GitHubIssueVersion>,
}

/// Normalizes freeform work item tags: trim, lowercase, collapse whitespace to `-`,
/// drop empties, and deduplicate while preserving first-seen order.
pub fn normalize_tags(raw: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for tag in raw {
        let cleaned = tag
            .trim()
            .trim_start_matches('#')
            .to_lowercase()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join("-");
        if cleaned.is_empty() {
            continue;
        }
        if !out.contains(&cleaned) {
            out.push(cleaned);
        }
    }
    out
}

/// Validates that a work item ID is safe to use as a single directory name.
pub fn validate_work_item_id(id: &str) -> Result<()> {
    if id.is_empty() || id == "." || id == ".." || id.contains(['/', '\\']) {
        return Err(EngineerError::InvalidTransition(
            "Invalid work item ID".to_string(),
        ));
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitHubAssignee {
    pub login: String,
    #[serde(default, alias = "avatarUrl", skip_serializing_if = "Option::is_none")]
    pub avatar_url: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct GitHubIssueMetadata {
    pub issue_type: Option<String>,
    pub assignees: Vec<GitHubAssignee>,
    pub state: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitHubIssueVersion {
    pub url: String,
    pub updated_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub issue_type: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub assignees: Vec<GitHubAssignee>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<String>,
    pub(crate) inquiry_sha256: String,
}

pub enum GitHubSync {
    Imported,
    Updated,
    Unchanged,
}

/// Execution status for a single ticket file.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TicketStatus {
    #[serde(alias = "pending")]
    Ready,
    InProgress,
    Verification,
    Done,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TicketPriority {
    Urgent,
    High,
    #[default]
    Medium,
    Low,
}

impl TicketPriority {
    pub fn rank(self) -> u8 {
        match self {
            Self::Urgent => 3,
            Self::High => 2,
            Self::Medium => 1,
            Self::Low => 0,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TicketSeverity {
    Critical,
    Major,
    #[default]
    Minor,
    Trivial,
}

impl TicketSeverity {
    pub fn rank(self) -> u8 {
        match self {
            Self::Critical => 3,
            Self::Major => 2,
            Self::Minor => 1,
            Self::Trivial => 0,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TaskAgentMode {
    #[default]
    Default,
    Custom,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct TaskAgentConfig {
    #[serde(default)]
    pub mode: TaskAgentMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking_level: Option<String>,
}

fn default_auto_work() -> bool {
    true
}

/// YAML frontmatter for `tickets/ticket-XX.md`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TicketMeta {
    pub id: String,
    pub parent: String,
    pub status: TicketStatus,
    pub target_repo: String,
    #[serde(default)]
    pub target_paths: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub depends_on: Vec<String>,
    #[serde(default)]
    pub priority: TicketPriority,
    #[serde(default)]
    pub severity: TicketSeverity,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub order: Option<u32>,
    #[serde(default = "default_auto_work")]
    pub auto_work: bool,
    #[serde(default)]
    pub agent_config: TaskAgentConfig,
}

/// Pure parity check warnings when an upstream artifact is edited while downstream artifacts exist.
pub fn evaluate_stage_parity(
    edited_file: &str,
    has_brief: bool,
    has_spec: bool,
    has_design: bool,
    has_tickets: bool,
) -> Vec<String> {
    let mut warnings = Vec::new();
    match edited_file {
        "inquiry.md" => {
            if has_brief {
                warnings.push(
                    "inquiry.md edited — verify brief.md still reflects the inquiry.".to_string(),
                );
            }
        }
        "brief.md" => {
            if has_spec {
                warnings.push(
                    "brief.md edited — verify spec.md still matches scope & goals.".to_string(),
                );
            }
            if has_design {
                warnings.push("brief.md edited — verify design.md still aligns.".to_string());
            }
        }
        "spec.md" => {
            if has_design {
                warnings.push(
                    "spec.md edited — verify design.md still satisfies all rules.".to_string(),
                );
            }
            if has_tickets {
                warnings.push(
                    "spec.md edited — verify tasks under tickets/ are still accurate.".to_string(),
                );
            }
        }
        "design.md" if has_tickets => {
            warnings.push(
                "design.md edited — verify tasks under tickets/ match the updated design."
                    .to_string(),
            );
        }
        _ => {}
    }
    warnings
}

/// Appends a timestamped entry to `## Revision Log` in `README.md`.
pub fn append_revision_log(body: &mut String, tag: &str, message: &str) {
    let timestamp = Local::now().format("%Y-%m-%d %H:%M");
    let line = format!("- `{timestamp}` `{tag}`: {message}\n");
    if let Some((start, revisions)) = body.split_once("\n## Revision Log\n") {
        if let Some(next_heading) = revisions.find("\n## ") {
            let offset = start.len() + "\n## Revision Log\n".len() + next_heading;
            body.insert_str(offset, &format!("\n{line}"));
            return;
        }
    }
    if !body.ends_with('\n') {
        body.push('\n');
    }
    body.push_str(&line);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stage_linear_progression_and_required_artifacts() {
        assert_eq!(Stage::Triage.next(), Some(Stage::Brief));
        assert_eq!(Stage::Brief.next(), Some(Stage::Spec));
        assert_eq!(Stage::Spec.next(), Some(Stage::Design));
        assert_eq!(Stage::Design.next(), Some(Stage::Tickets));
        assert_eq!(Stage::Tickets.next(), Some(Stage::Dev));
        assert_eq!(Stage::Dev.next(), Some(Stage::Verification));
        assert_eq!(Stage::Verification.next(), Some(Stage::Delivery));
        assert_eq!(Stage::Delivery.next(), None);

        assert_eq!(Stage::Brief.required_artifact(), Some("brief.md"));
        assert_eq!(Stage::Spec.required_artifact(), Some("spec.md"));
        assert_eq!(Stage::Design.required_artifact(), Some("design.md"));
        assert_eq!(Stage::Triage.required_artifact(), None);
        assert_eq!(Stage::Dev.required_artifact(), None);
    }

    #[test]
    fn normalize_tags_cleans_and_deduplicates_preserving_order() {
        let input = vec![
            "  #Backend ".into(),
            "High Priority".into(),
            "backend".into(),
            "   ".into(),
            "##".into(),
        ];
        assert_eq!(normalize_tags(&input), vec!["backend", "high-priority"]);
    }

    #[test]
    fn validate_work_item_id_rejects_traversal() {
        assert!(validate_work_item_id("FEAT-001").is_ok());
        assert!(validate_work_item_id("").is_err());
        assert!(validate_work_item_id("..").is_err());
        assert!(validate_work_item_id("a/b").is_err());
        assert!(validate_work_item_id("a\\b").is_err());
    }

    #[test]
    fn evaluate_stage_parity_warns_only_for_downstream_artifacts() {
        assert_eq!(
            evaluate_stage_parity("inquiry.md", true, true, true, true).len(),
            1
        );
        assert_eq!(
            evaluate_stage_parity("inquiry.md", false, true, true, true).len(),
            0
        );
        assert_eq!(
            evaluate_stage_parity("brief.md", true, true, true, true).len(),
            2
        );
        assert_eq!(
            evaluate_stage_parity("spec.md", true, true, false, true).len(),
            1
        );
        assert_eq!(
            evaluate_stage_parity("design.md", true, true, true, false).len(),
            0
        );
        assert_eq!(
            evaluate_stage_parity("README.md", true, true, true, true).len(),
            0
        );
    }
}
