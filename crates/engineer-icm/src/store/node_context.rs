//! What a step gets to see: its pinned policies, and the files and limits they lead to.

use std::collections::BTreeMap;
use std::path::PathBuf;

use chrono::{DateTime, Utc};

use crate::context::{resolve_context_snapshot, ResolveContextInput};
use crate::engine::{NodeAction, RunCommand};
use crate::error::{IcmError, Result};
use crate::model::{
    ContextPolicyDef, ContextSnapshot, EnforcementLevel, NodeDef, PinnedPolicyRef, PolicyRef,
    WorkflowRun,
};
use crate::store::{IcmStore, OpenRun};

/// Where the workspace of a run keeps its files, and how well a session there is shut off.
#[derive(Debug, Clone)]
pub struct Workplace {
    pub artifacts_dir: PathBuf,
    pub repo_roots: BTreeMap<String, PathBuf>,
    pub session_isolation: EnforcementLevel,
}

impl IcmStore {
    /// The policies of a step in the versions that the run was started with.
    pub fn pinned_policies(
        &self,
        run: &WorkflowRun,
        node: &NodeDef,
    ) -> Result<Vec<ContextPolicyDef>> {
        let refs = node.context.policy_refs.iter();
        refs.map(|policy| {
            let pinned = find_pinned(run, policy)?;
            self.load_policy_version(pinned.scope, &pinned.id, pinned.version)
        })
        .collect()
    }

    /// Works out the context of an attempt from the files as they are now, without storing it.
    pub fn resolve_context(
        &self,
        workplace: &Workplace,
        run: &WorkflowRun,
        node: &NodeDef,
        attempt: u32,
        now: DateTime<Utc>,
    ) -> Result<ContextSnapshot> {
        resolve_context_snapshot(ResolveContextInput {
            node,
            attempt,
            epoch: run.epoch,
            run,
            policies: &self.pinned_policies(run, node)?,
            artifacts_dir: &workplace.artifacts_dir,
            work_item_dir: &self.work_item_dir(&run.work_item_id)?,
            run_dir: &self.run_dir(&run.work_item_id, &run.id)?,
            repo_roots: &workplace.repo_roots,
            session_isolation: workplace.session_isolation,
            now,
        })
    }

    /// The context an attempt was started with, or what it would get if it started now.
    pub fn node_context(
        &self,
        workplace: &Workplace,
        run: &WorkflowRun,
        node: &NodeDef,
        attempt: u32,
        now: DateTime<Utc>,
    ) -> Result<ContextSnapshot> {
        match self.load_context_snapshot(&run.work_item_id, &run.id, &node.id, attempt) {
            Err(IcmError::NotFound(_)) => self.resolve_context(workplace, run, node, attempt, now),
            loaded => loaded,
        }
    }
}

impl OpenRun<'_> {
    /// Starts an attempt and stores the context it starts with. An attempt whose inputs are
    /// missing is stored as blocked and reported as [`IcmError::InputBlocked`].
    pub fn start_node(
        &mut self,
        workplace: &Workplace,
        node_id: &str,
        attempt: u32,
        now: DateTime<Utc>,
    ) -> Result<ContextSnapshot> {
        // Reading the inputs is only worth it for an attempt that can start.
        let latest = self.run.latest_attempt(node_id, attempt)?;
        if !latest.status.can_start() {
            return Err(IcmError::InvalidTransition(format!(
                "cannot start node '{node_id}' from status {:?}",
                latest.status
            )));
        }
        let node = self.workflow.required_node(node_id)?;
        let snapshot = self
            .store
            .resolve_context(workplace, &self.run, node, attempt, now)?;
        let inputs = snapshot.inputs.clone();
        let start = RunCommand::node(node_id, attempt, NodeAction::Start { inputs });
        let applied = self.apply(start, now)?;
        let (item_id, run_id) = (&self.run.work_item_id, &self.run.id);
        self.store
            .save_context_snapshot(item_id, run_id, node_id, attempt, &snapshot)?;
        self.commit(&applied)?;
        match applied.blocked_reason() {
            Some(reason) => Err(IcmError::InputBlocked(reason.to_owned())),
            None => Ok(snapshot),
        }
    }
}

fn find_pinned<'r>(run: &'r WorkflowRun, policy: &PolicyRef) -> Result<&'r PinnedPolicyRef> {
    let found = match policy.version {
        Some(version) => {
            let exact = PinnedPolicyRef {
                scope: policy.scope,
                id: policy.id.clone(),
                version,
            };
            run.pinned_policies.get(&exact.key())
        }
        None => run
            .pinned_policies
            .values()
            .filter(|pinned| pinned.scope == policy.scope && pinned.id == policy.id)
            .max_by_key(|pinned| pinned.version),
    };
    found.ok_or_else(|| {
        let version = policy.version.map_or(String::new(), |v| format!("@{v}"));
        IcmError::NotFound(format!(
            "policy '{}:{}{version}' is not pinned in run '{}'",
            policy.scope, policy.id, run.id
        ))
    })
}
