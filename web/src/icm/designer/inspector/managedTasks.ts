import type { ManagedTaskPolicy, NodeDef, TaskPolicy } from "../../types";

export const initialManaged: ManagedTaskPolicy = {
  generates_tasks: false,
  executes_tasks: false,
  min_tasks_required: 0,
  max_parallel_tasks: 1,
  completion_rule: { mode: "all_done" },
};

export const managedRoleOptions = [
  {
    id: "none",
    title: "None",
    description: "No sub-tasks created or executed here.",
  },
  {
    id: "create",
    title: "Creates tasks",
    description: "Breaks work into sub-tasks for a later step.",
  },
  {
    id: "run",
    title: "Runs tasks",
    description: "Executes queued sub-tasks in worktrees.",
  },
  {
    id: "both",
    title: "Creates & runs",
    description: "Creates and executes sub-tasks in this step.",
  },
] as const;

export type ManagedRole = (typeof managedRoleOptions)[number]["id"];

export function getManagedRole(managed: ManagedTaskPolicy | null | undefined): ManagedRole {
  if (!managed) return "none";
  if (managed.generates_tasks && managed.executes_tasks) return "both";
  if (managed.generates_tasks) return "create";
  if (managed.executes_tasks) return "run";
  return "run";
}

/** Sets what a step does with sub-tasks, and keeps the settings that still apply. */
export function withManagedRole(tasks: TaskPolicy, nextRole: ManagedRole): TaskPolicy {
  const managed = tasks.managed_tasks;
  if (nextRole === "none") {
    return { ...tasks, managed_tasks: null };
  }
  const base = managed ?? initialManaged;
  if (nextRole === "create") {
    return {
      ...tasks,
      managed_tasks: {
        ...base,
        generates_tasks: true,
        executes_tasks: false,
        min_tasks_required: base.min_tasks_required > 0 ? base.min_tasks_required : 1,
        completion_rule: managed?.generates_tasks && !managed.executes_tasks
          ? base.completion_rule
          : { mode: "explicit_complete" },
      },
    };
  } else if (nextRole === "run") {
    return {
      ...tasks,
      managed_tasks: {
        ...base,
        generates_tasks: false,
        executes_tasks: true,
        min_tasks_required: 0,
        max_parallel_tasks: base.max_parallel_tasks >= 1 ? base.max_parallel_tasks : 1,
        completion_rule: managed?.executes_tasks && !managed.generates_tasks
          ? base.completion_rule
          : { mode: "all_done", allow_zero_done: false },
      },
    };
  } else {
    return {
      ...tasks,
      managed_tasks: {
        ...base,
        generates_tasks: true,
        executes_tasks: true,
        min_tasks_required: base.min_tasks_required > 0 ? base.min_tasks_required : 1,
        max_parallel_tasks: base.max_parallel_tasks >= 1 ? base.max_parallel_tasks : 1,
      },
    };
  }
}

/** The task groups that the other steps use, by name. */
export function listTaskGroups(allNodes: NodeDef[], currentNodeId: string): string[] {
  return [...new Set(
    allNodes
      .filter((candidate) => candidate.id !== currentNodeId)
      .map((candidate) => candidate.task_policy.managed_tasks?.task_group?.trim())
      .filter((group): group is string => Boolean(group)),
  )].sort();
}
