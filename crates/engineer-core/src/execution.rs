use std::collections::{BTreeMap, HashMap};
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::{EngineerError, Result};
use crate::state::{TicketPriority, TicketSeverity, TicketStatus};

pub const EXECUTION_STATE_FILE: &str = "execution_state.yaml";

/// The branch that collects the merged tickets of an item.
pub fn work_branch(item_id: &str) -> String {
    format!("work/{item_id}")
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ExecState {
    #[default]
    Idle,
    #[serde(alias = "pending")]
    Queued,
    Running,
    AwaitingReview,
    NeedsCommit,
    Conflict,
    Merged,
    Failed,
    Interrupted,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct DiffStats {
    pub files_changed: u32,
    pub additions: u32,
    pub deletions: u32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct TicketExecutionState {
    #[serde(default)]
    pub exec_state: ExecState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub work_branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diff_stats: Option<DiffStats>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct WorkItemExecutionState {
    #[serde(default)]
    pub sequence_active: bool,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub work_trunks: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub tickets: BTreeMap<String, TicketExecutionState>,
}

#[derive(Debug, Clone)]
pub struct SchedulableTicket {
    pub id: String,
    pub status: TicketStatus,
    pub priority: TicketPriority,
    pub severity: TicketSeverity,
    pub order: u32,
    pub auto_work: bool,
    pub depends_on: Vec<String>,
}

pub fn load_execution_state(item_dir: &Path) -> Result<WorkItemExecutionState> {
    let path = item_dir.join(EXECUTION_STATE_FILE);
    if !path.exists() {
        return Ok(WorkItemExecutionState::default());
    }
    let raw = std::fs::read_to_string(&path).map_err(|source| EngineerError::Io {
        path: path.clone(),
        source,
    })?;
    if raw.trim().is_empty() {
        return Ok(WorkItemExecutionState::default());
    }
    Ok(serde_yaml::from_str(&raw)?)
}

pub fn save_execution_state(item_dir: &Path, state: &WorkItemExecutionState) -> Result<()> {
    let yaml = serde_yaml::to_string(state)?;
    crate::config::write_atomic(&item_dir.join(EXECUTION_STATE_FILE), yaml.as_bytes())
}

pub fn is_dependency_satisfied(
    dep_id: &str,
    tickets_by_id: &HashMap<&str, TicketStatus>,
    state: &WorkItemExecutionState,
) -> bool {
    if state
        .tickets
        .get(dep_id)
        .is_some_and(|t| t.exec_state == ExecState::Merged)
    {
        return true;
    }
    matches!(
        tickets_by_id.get(dep_id),
        Some(TicketStatus::Verification | TicketStatus::Done)
    )
}

pub fn select_next_tasks(
    tickets: &[SchedulableTicket],
    state: &WorkItemExecutionState,
    running_in_workspace: usize,
    max_parallel: usize,
) -> Vec<String> {
    let available_slots = max_parallel.saturating_sub(running_in_workspace);
    if available_slots == 0 {
        return Vec::new();
    }

    let tickets_by_id: HashMap<&str, TicketStatus> =
        tickets.iter().map(|t| (t.id.as_str(), t.status)).collect();

    let mut eligible: Vec<&SchedulableTicket> = tickets
        .iter()
        .filter(|t| t.status == TicketStatus::Ready && t.auto_work)
        .filter(|t| {
            let current_exec = state
                .tickets
                .get(&t.id)
                .map(|s| s.exec_state)
                .unwrap_or(ExecState::Idle);
            matches!(current_exec, ExecState::Idle | ExecState::Queued)
        })
        .filter(|t| {
            t.depends_on
                .iter()
                .all(|dep| is_dependency_satisfied(dep, &tickets_by_id, state))
        })
        .collect();

    eligible.sort_by(|a, b| {
        b.priority
            .rank()
            .cmp(&a.priority.rank())
            .then_with(|| b.severity.rank().cmp(&a.severity.rank()))
            .then_with(|| a.order.cmp(&b.order))
            .then_with(|| a.id.cmp(&b.id))
    });

    eligible
        .into_iter()
        .take(available_slots)
        .map(|t| t.id.clone())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn ticket(
        id: &str,
        status: TicketStatus,
        priority: TicketPriority,
        severity: TicketSeverity,
        order: u32,
        auto_work: bool,
        depends_on: Vec<&str>,
    ) -> SchedulableTicket {
        SchedulableTicket {
            id: id.to_string(),
            status,
            priority,
            severity,
            order,
            auto_work,
            depends_on: depends_on.into_iter().map(String::from).collect(),
        }
    }

    #[test]
    fn dependency_gating_blocks_until_merged_or_verification() {
        let tickets = vec![
            ticket(
                "T1",
                TicketStatus::InProgress,
                TicketPriority::Medium,
                TicketSeverity::Minor,
                1,
                true,
                vec![],
            ),
            ticket(
                "T2",
                TicketStatus::Ready,
                TicketPriority::High,
                TicketSeverity::Critical,
                2,
                true,
                vec!["T1"],
            ),
        ];

        let mut state = WorkItemExecutionState::default();
        state.tickets.insert(
            "T1".to_string(),
            TicketExecutionState {
                exec_state: ExecState::Running,
                ..Default::default()
            },
        );
        assert!(select_next_tasks(&tickets, &state, 0, 2).is_empty());

        state.tickets.get_mut("T1").unwrap().exec_state = ExecState::AwaitingReview;
        assert!(select_next_tasks(&tickets, &state, 0, 2).is_empty());

        state.tickets.get_mut("T1").unwrap().exec_state = ExecState::Merged;
        assert_eq!(select_next_tasks(&tickets, &state, 0, 2), vec!["T2"]);
    }

    #[test]
    fn ordering_uses_priority_then_severity_then_order() {
        let tickets = vec![
            ticket(
                "T-low",
                TicketStatus::Ready,
                TicketPriority::Low,
                TicketSeverity::Critical,
                0,
                true,
                vec![],
            ),
            ticket(
                "T-high-minor",
                TicketStatus::Ready,
                TicketPriority::High,
                TicketSeverity::Minor,
                0,
                true,
                vec![],
            ),
            ticket(
                "T-high-crit-2",
                TicketStatus::Ready,
                TicketPriority::High,
                TicketSeverity::Critical,
                2,
                true,
                vec![],
            ),
            ticket(
                "T-high-crit-1",
                TicketStatus::Ready,
                TicketPriority::High,
                TicketSeverity::Critical,
                1,
                true,
                vec![],
            ),
            ticket(
                "T-urgent",
                TicketStatus::Ready,
                TicketPriority::Urgent,
                TicketSeverity::Trivial,
                10,
                true,
                vec![],
            ),
        ];

        let state = WorkItemExecutionState::default();
        let selected = select_next_tasks(&tickets, &state, 0, 5);
        assert_eq!(
            selected,
            vec![
                "T-urgent",
                "T-high-crit-1",
                "T-high-crit-2",
                "T-high-minor",
                "T-low"
            ]
        );
    }

    #[test]
    fn concurrency_cap_and_auto_work_respected() {
        let tickets = vec![
            ticket(
                "T1",
                TicketStatus::Ready,
                TicketPriority::Urgent,
                TicketSeverity::Critical,
                1,
                false,
                vec![],
            ),
            ticket(
                "T2",
                TicketStatus::Ready,
                TicketPriority::High,
                TicketSeverity::Major,
                2,
                true,
                vec![],
            ),
            ticket(
                "T3",
                TicketStatus::Ready,
                TicketPriority::Medium,
                TicketSeverity::Minor,
                3,
                true,
                vec![],
            ),
        ];

        let state = WorkItemExecutionState::default();
        assert_eq!(select_next_tasks(&tickets, &state, 1, 2), vec!["T2"]);
        assert!(select_next_tasks(&tickets, &state, 2, 2).is_empty());
    }

    #[test]
    fn execution_state_yaml_round_trip() {
        let tmp = TempDir::new().unwrap();
        let loaded_empty = load_execution_state(tmp.path()).unwrap();
        assert_eq!(loaded_empty, WorkItemExecutionState::default());

        let mut state = WorkItemExecutionState {
            sequence_active: true,
            ..Default::default()
        };
        state
            .work_trunks
            .insert("app".to_string(), "work/FEAT-1".to_string());
        state.tickets.insert(
            "T1".to_string(),
            TicketExecutionState {
                exec_state: ExecState::AwaitingReview,
                work_branch: Some("work/FEAT-1/T1".to_string()),
                worktree_path: Some("/tmp/wt/T1".to_string()),
                session_id: Some("sess-123".to_string()),
                last_error: None,
                diff_stats: Some(DiffStats {
                    files_changed: 2,
                    additions: 15,
                    deletions: 3,
                }),
            },
        );
        save_execution_state(tmp.path(), &state).unwrap();
        let reloaded = load_execution_state(tmp.path()).unwrap();
        assert_eq!(reloaded, state);
    }
}
