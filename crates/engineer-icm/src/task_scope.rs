//! Which step works on a managed task, and what the task may write.

use crate::context::validate_task_target_subset;
use crate::error::{IcmError, Result};
use crate::model::{ContextSnapshot, ExecutionProfile, ManagedTask, NodeDef, WorkflowDef};

/// Finds the step that works on `task`: the one it names, else the only execution step of its
/// task group, else the step that created it.
pub fn owning_node<'w>(workflow: &'w WorkflowDef, task: &ManagedTask) -> Result<&'w NodeDef> {
    let meta = &task.meta;
    if let Some(executor) = &meta.executor_node_id {
        return workflow.required_node(executor);
    }
    if let Some(group) = &meta.task_group {
        let mut in_group = workflow.nodes.iter().filter(|node| {
            let managed = node.task_policy.managed_tasks.as_ref();
            node.profile == ExecutionProfile::Execution
                && managed.and_then(|policy| policy.task_group.as_ref()) == Some(group)
        });
        match (in_group.next(), in_group.next()) {
            (Some(only), None) => return Ok(only),
            (Some(_), Some(_)) => {
                return Err(IcmError::ContractViolation(format!(
                "task '{}' could run in several steps of the group '{group}'; set executor_node_id",
                meta.id
            )))
            }
            (None, _) => {}
        }
    }
    workflow.required_node(&meta.origin_node_id)
}

/// The repository a task works in. A task may leave it out when its step has only one.
pub fn task_repo(task: &ManagedTask, context: &ContextSnapshot) -> Result<String> {
    let id = &task.meta.id;
    match (&task.meta.target_repo, context.targets.as_slice()) {
        (Some(repo), _) if repo.trim().is_empty() => Err(IcmError::ScopeViolation(format!(
            "task '{id}' has an empty target_repo"
        ))),
        (Some(repo), _) => Ok(repo.clone()),
        (None, [only]) => Ok(only.repo.clone()),
        (None, targets) => Err(IcmError::ScopeViolation(format!(
            "task '{id}' must specify target_repo when node '{}' authorizes {} target(s)",
            context.node_id,
            targets.len()
        ))),
    }
}

/// The repository and paths a task may write. Fails when it asks for more than its step has.
pub fn task_allowed_paths(
    task: &ManagedTask,
    context: &ContextSnapshot,
) -> Result<(String, Vec<String>)> {
    let repo = task_repo(task, context)?;
    let wanted = &task.meta.target_paths;
    validate_task_target_subset(&context.targets, &repo, wanted)?;
    if !wanted.is_empty() {
        return Ok((repo, wanted.clone()));
    }
    let find = |name: &str| context.targets.iter().find(|target| target.repo == name);
    let allowed = find(&repo)
        .or_else(|| find("*"))
        .map(|target| target.allowed_paths.clone());
    Ok((repo, allowed.unwrap_or_default()))
}
