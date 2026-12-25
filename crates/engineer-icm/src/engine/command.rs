//! What can be asked of a run, and what the caller has to do about the answer.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::engine::finish::CompleteNodeInput;
use crate::model::{
    ApprovalRecord, IcmWorkItem, InternalTaskStatus, ManagedTask, NodeResult, ResolvedInput,
    RunExecutionState, WorkflowDef, WorkflowRun,
};

/// Everything the engine reads to decide on a command and never changes itself.
#[derive(Debug, Clone, Copy)]
pub struct RunFacts<'a> {
    pub workflow: &'a WorkflowDef,
    pub work_item: &'a IcmWorkItem,
    pub tasks: &'a [ManagedTask],
    pub execution: &'a RunExecutionState,
}

/// One change to a run.
#[derive(Debug, Clone, PartialEq)]
pub enum RunCommand {
    /// Acts on one attempt of a node. Refused when that attempt is not the latest.
    Node {
        node_id: String,
        attempt: u32,
        action: NodeAction,
    },
    ResolveReconciliation {
        item_id: String,
        actor_id: String,
        note: String,
    },
    /// Settles a task that was sent back.
    DecideTask {
        task_id: String,
        decision: TaskDecision,
        actor_id: String,
    },
    /// Asks what to do with the code that a task merged before, because it gets cancelled.
    AskAboutCancelled { task_id: String },
}

/// What becomes of a task that was sent back.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskDecision {
    /// Still wanted, with the work it has.
    Retain,
    /// Do it again.
    Rework,
    /// No longer wanted.
    Cancel,
}

impl RunCommand {
    pub fn node(node_id: impl Into<String>, attempt: u32, action: NodeAction) -> Self {
        Self::Node {
            node_id: node_id.into(),
            attempt,
            action,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum NodeAction {
    Start {
        inputs: Vec<ResolvedInput>,
    },
    RequestHumanInput,
    /// Answers a question, or adds a remark while the node is still being worked on.
    SubmitHumanInput,
    UpdateInternalTask {
        task_id: String,
        status: InternalTaskStatus,
        waiver: Waiver,
    },
    Complete {
        submission: CompleteNodeInput,
        artifact_digests: BTreeMap<String, String>,
    },
    /// Approves, rejects or sends back the submission named by the record.
    Decide {
        record: ApprovalRecord,
        artifact_digests: BTreeMap<String, String>,
    },
    Revise {
        target_node_id: String,
        reason: String,
        actor_id: String,
    },
    Retry,
    Reopen,
    Fail {
        reason: String,
    },
    Cancel,
}

/// Why an internal task was skipped, and by whom. Only kept on skipped tasks.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Waiver {
    pub reason: Option<String>,
    pub waived_by: Option<String>,
}

/// Something that follows from an accepted command and lies outside the run itself.
#[derive(Debug, Clone, PartialEq)]
pub enum RunEffect {
    /// The node can be started now.
    NodeReady { node_id: String },
    /// The node could not start. The run records why and must still be saved.
    NodeBlocked { node_id: String, reason: String },
    /// The node gets a fresh attempt.
    AttemptCreated { node_id: String, attempt: u32 },
    /// The attempt has a result to store next to its artifacts.
    ResultRecorded {
        node_id: String,
        attempt: u32,
        result: NodeResult,
    },
    /// The managed task changed and must be saved.
    TaskChanged { task: Box<ManagedTask> },
}

/// The run after a command, together with what the caller has to do about it.
#[derive(Debug, Clone, PartialEq)]
pub struct Applied {
    pub run: WorkflowRun,
    pub effects: Vec<RunEffect>,
}

impl Applied {
    /// The reason a node could not start, if that is what happened.
    pub fn blocked_reason(&self) -> Option<&str> {
        self.effects.iter().find_map(|effect| match effect {
            RunEffect::NodeBlocked { reason, .. } => Some(reason.as_str()),
            _ => None,
        })
    }

    pub fn ready_nodes(&self) -> Vec<String> {
        self.effects
            .iter()
            .filter_map(|effect| match effect {
                RunEffect::NodeReady { node_id } => Some(node_id.clone()),
                _ => None,
            })
            .collect()
    }

    pub fn new_attempt(&self) -> Option<u32> {
        self.effects.iter().find_map(|effect| match effect {
            RunEffect::AttemptCreated { attempt, .. } => Some(*attempt),
            _ => None,
        })
    }

    /// The node and attempt that got a result, and the result itself.
    pub fn recorded_result(&self) -> Option<(&str, u32, &NodeResult)> {
        self.effects.iter().find_map(|effect| match effect {
            RunEffect::ResultRecorded {
                node_id,
                attempt,
                result,
            } => Some((node_id.as_str(), *attempt, result)),
            _ => None,
        })
    }

    pub fn changed_tasks(&self) -> impl Iterator<Item = &ManagedTask> {
        self.effects.iter().filter_map(|effect| match effect {
            RunEffect::TaskChanged { task } => Some(task.as_ref()),
            _ => None,
        })
    }
}
