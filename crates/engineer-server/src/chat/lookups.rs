//! Which of ecplane's own workflow tools an agent may use without asking, at every approval level.
//!
//! They only tell the agent about its own work, and change nothing.

use std::path::{Path, PathBuf};

use engineer_icm::IcmStore;
use serde_json::Value;

use super::ChatLaunchConfig;

/// What the agent of one chat may look up.
#[derive(Debug, Clone)]
pub(crate) struct Lookups {
    workspace: String,
    /// The step that the chat belongs to, if it belongs to one.
    step: Option<OwnStep>,
}

#[derive(Debug, Clone)]
struct OwnStep {
    store: IcmStore,
    item_id: String,
    run_id: String,
    node_id: String,
}

impl Lookups {
    pub(crate) fn of(cfg: &ChatLaunchConfig) -> Self {
        Self::new(
            &cfg.workspace,
            &cfg.item_id,
            cfg.stage.as_deref(),
            &cfg.item_dir,
            &cfg.artifacts_dir,
        )
    }

    fn new(
        workspace: &str,
        item_id: &str,
        stage: Option<&str>,
        item_dir: &Path,
        artifacts_dir: &Path,
    ) -> Self {
        Self {
            workspace: workspace.to_owned(),
            step: stage.and_then(|node_id| OwnStep::of(item_id, node_id, item_dir, artifacts_dir)),
        }
    }

    #[cfg(test)]
    pub(crate) fn in_workspace(workspace: &str) -> Self {
        Self {
            workspace: workspace.to_owned(),
            step: None,
        }
    }

    /// `tool` is the name that ecplane gives it, without the prefix of the agent. The caller makes
    /// sure that the tool really is ecplane's.
    pub(crate) fn allow(&self, tool: &str, input: &Value) -> bool {
        let is_own_workspace = match &input["workspace"] {
            Value::Null => true,
            workspace => *workspace == *self.workspace,
        };
        let is_own_step = || self.step.as_ref().filter(|step| step.is_named_in(input));
        is_own_workspace
            && match tool {
                "icm_list_runs" | "icm_propose_work_items" => true,
                "icm_read_reference" => is_own_step().is_some(),
                "icm_get_node_context" => is_own_step().is_some_and(OwnStep::has_started),
                _ => false,
            }
    }
}

impl OwnStep {
    /// Chats of a step keep their records in the folder of the run.
    fn of(item_id: &str, node_id: &str, item_dir: &Path, artifacts_dir: &Path) -> Option<Self> {
        // Runs are never in the global folder, so it does not matter here.
        let store = IcmStore::new(PathBuf::new(), artifacts_dir);
        let run_id = item_dir.file_name()?.to_str()?;
        (store.run_dir(item_id, run_id).ok()? == item_dir).then(|| Self {
            item_id: item_id.to_owned(),
            run_id: run_id.to_owned(),
            node_id: node_id.to_owned(),
            store,
        })
    }

    fn is_named_in(&self, input: &Value) -> bool {
        input["work_item_id"] == *self.item_id
            && input["run_id"] == *self.run_id
            && input["node_id"] == *self.node_id
    }

    /// Before that, asking for its assignment is more than a lookup: it starts the step if it can
    /// start, and otherwise works out a context, which writes files.
    fn has_started(&self) -> bool {
        let Ok(run) = self.store.load_run(&self.item_id, &self.run_id) else {
            return false;
        };
        run.latest_execution(&self.node_id).is_some_and(|latest| {
            let context = self.store.load_context_snapshot(
                &self.item_id,
                &self.run_id,
                &self.node_id,
                latest.attempt,
            );
            !latest.status.can_start() && context.is_ok()
        })
    }
}

#[cfg(test)]
#[path = "lookups_tests.rs"]
mod tests;
