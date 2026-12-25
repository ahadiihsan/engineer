//! Which step works on a managed task, and what the task may write.

use crate::context::validate_task_target_subset;
use crate::error::{IcmError, Result};
use crate::model::{ContextSnapshot, ExecutionProfile, ManagedTask, NodeDef, WorkflowDef};

/// Finds the step that works on `task`: the one it names, else the only coding step of its task
/// group, else the step that created it. This is the one rule for it: what a task may write, who
/// starts its agent, which step waits for it, and what is done again when work is sent back.
pub fn owning_node<'w>(workflow: &'w WorkflowDef, task: &ManagedTask) -> Result<&'w NodeDef> {
    let meta = &task.meta;
    if let Some(executor) = &meta.executor_node_id {
        return workflow.required_node(executor);
    }
    let coding_steps: Vec<_> = workflow
        .nodes
        .iter()
        .filter(|node| node.profile == ExecutionProfile::Execution && shares_group(node, task))
        .collect();
    let is_origin = |node: &&NodeDef| node.id == meta.origin_node_id;
    match coding_steps.as_slice() {
        [] => workflow.required_node(&meta.origin_node_id),
        [only] => Ok(only),
        several => several.iter().copied().find(is_origin).ok_or_else(|| {
            IcmError::ContractViolation(format!(
                "task '{}' could run in several steps of the group '{}'; set executor_node_id",
                meta.id,
                meta.task_group.as_deref().unwrap_or_default()
            ))
        }),
    }
}

/// Whether `node_id` is the step that works on `task`.
pub fn is_owned_by(workflow: &WorkflowDef, task: &ManagedTask, node_id: &str) -> bool {
    owning_node(workflow, task).is_ok_and(|owner| owner.id == node_id)
}

/// Whether `node` can only finish after `task`: its own tasks, and for a step that runs no agents
/// on tasks, such as a review, also the tasks of its group. When it is not clear which step runs a
/// task, every step of the group waits, so that the task is not forgotten.
pub fn waits_for(workflow: &WorkflowDef, node: &NodeDef, task: &ManagedTask) -> bool {
    match owning_node(workflow, task) {
        Ok(owner) if owner.id == node.id => true,
        Ok(_) => node.profile != ExecutionProfile::Execution && shares_group(node, task),
        Err(_) => shares_group(node, task),
    }
}

fn shares_group(node: &NodeDef, task: &ManagedTask) -> bool {
    let managed = node.task_policy.managed_tasks.as_ref();
    let group = managed.and_then(|policy| policy.task_group.as_deref());
    group.is_some() && group == task.meta.task_group.as_deref()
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// `plan` and `write` think, `api`, `web` and `solo` run agents on tasks.
    fn workflow(groups: &[(&str, &str, Option<&str>)]) -> WorkflowDef {
        let nodes: Vec<_> = groups
            .iter()
            .map(|(id, profile, group)| {
                json!({
                    "id": id, "name": id, "kind": { "type": "task" }, "profile": profile,
                    "requires_repo": false, "participant": { "kind": "agent", "runner": "claude" },
                    "task_policy": { "managed_tasks": { "task_group": group } },
                })
            })
            .collect();
        serde_json::from_value(json!({ "id": "w", "name": "w", "nodes": nodes })).expect("workflow")
    }

    fn task(origin: &str, executor: Option<&str>, group: Option<&str>) -> ManagedTask {
        let now = "2026-01-01T00:00:00Z";
        serde_json::from_value(json!({
            "meta": {
                "id": "t", "title": "T", "status": "open", "origin_node_id": origin,
                "origin_attempt": 1, "origin_epoch": 1, "executor_node_id": executor,
                "task_group": group, "created_at": now, "updated_at": now,
            },
            "body": "",
        }))
        .expect("task")
    }

    #[test]
    fn a_task_belongs_to_exactly_one_step() {
        let wf = workflow(&[
            ("plan", "cognitive", Some("api")),
            ("api", "execution", Some("api")),
            ("web", "execution", Some("web")),
            ("solo", "execution", None),
            ("write", "cognitive", Some("docs")),
        ]);
        let cases = [
            // The step it names wins, whatever group either of them has.
            (task("plan", Some("web"), None), "web"),
            (task("plan", Some("web"), Some("api")), "web"),
            (task("plan", Some("solo"), Some("api")), "solo"),
            // A step that plans tasks for its group does not run them itself.
            (task("plan", None, Some("api")), "api"),
            // Without a name or a coding step for its group it stays with the step that made it.
            (task("plan", None, Some("docs")), "plan"),
            (task("solo", None, None), "solo"),
            (task("solo", None, Some("unknown")), "solo"),
        ];
        for (task, owner) in cases {
            let meta = &task.meta;
            let owners: Vec<_> = wf
                .nodes
                .iter()
                .filter(|node| is_owned_by(&wf, &task, &node.id))
                .map(|node| node.id.as_str())
                .collect();
            assert_eq!(owners, [owner], "{meta:?}");
        }
    }

    #[test]
    fn a_step_waits_for_its_own_tasks_and_a_review_for_those_of_its_group() {
        let wf = workflow(&[
            ("plan", "cognitive", None),
            ("one", "execution", Some("api")),
            ("two", "execution", Some("api")),
            ("web", "execution", Some("web")),
            ("review", "cognitive", Some("api")),
        ]);
        let cases: [(ManagedTask, &[&str]); 4] = [
            (task("plan", Some("one"), Some("api")), &["one", "review"]),
            (task("plan", Some("web"), Some("api")), &["web", "review"]),
            (task("plan", Some("one"), None), &["one"]),
            // Nobody can tell which step runs this one, so it holds up all of them.
            (task("plan", None, Some("api")), &["one", "two", "review"]),
        ];
        for (task, expected) in cases {
            let waiting: Vec<_> = wf
                .nodes
                .iter()
                .filter(|node| waits_for(&wf, node, &task))
                .map(|node| node.id.as_str())
                .collect();
            assert_eq!(waiting, expected, "{:?}", task.meta);
        }
    }

    #[test]
    fn a_group_with_several_steps_needs_a_name_unless_one_of_them_made_the_task() {
        let wf = workflow(&[
            ("plan", "cognitive", None),
            ("one", "execution", Some("api")),
            ("two", "execution", Some("api")),
        ]);
        let unclear = task("plan", None, Some("api"));
        assert!(owning_node(&wf, &unclear).is_err());
        assert!(!is_owned_by(&wf, &unclear, "one"));
        assert!(is_owned_by(&wf, &task("two", None, Some("api")), "two"));
        assert!(is_owned_by(
            &wf,
            &task("plan", Some("one"), Some("api")),
            "one"
        ));
    }
}
