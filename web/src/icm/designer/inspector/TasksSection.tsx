import { InfoTip, Rows } from "../../fields";
import type { NodeDef } from "../../types";
import { InternalTaskRow } from "./InternalTaskRow";
import { listTaskGroups } from "./managedTasks";
import { ManagedTasksCard } from "./ManagedTasksCard";
import { Section } from "./Section";

export function TasksSection({
  tasks,
  allNodes,
  currentNodeId,
  onChange,
}: {
  tasks: NodeDef["task_policy"];
  allNodes: NodeDef[];
  currentNodeId: string;
  onChange: (next: NodeDef["task_policy"]) => void;
}) {
  const existingGroups = listTaskGroups(allNodes, currentNodeId);

  return (
    <Section
      title="Tasks"
      description="Configure either a fixed checklist inside this step, or how this step creates and runs sub-tasks across the workflow."
    >
      {/* 1. Dynamic sub-tasks (Managed tasks) */}
      <ManagedTasksCard tasks={tasks} existingGroups={existingGroups} onChange={onChange} />

      {/* 2. Static checklist (Internal tasks) */}
      <Rows
        label="Checklist (Internal tasks)"
        addLabel="Add checklist item"
        itemLabel={(task, index) => task.title.trim() || `Item #${index + 1}`}
        labelExtra={
          <InfoTip
            label="About Checklist items"
            text="Fixed items tracked right inside this step (e.g., verify tests, confirm migration). Separate from dynamic sub-tasks above."
          />
        }
        description="Fixed items to check off before this step completes."
        items={tasks.internal_tasks}
        create={() => ({ id: `task-${crypto.randomUUID().slice(0, 8)}`, title: "", required: true, allow_waiver: false })}
        onChange={(internal_tasks) => onChange({ ...tasks, internal_tasks })}
      >
        {(task, update) => <InternalTaskRow task={task} update={update} />}
      </Rows>
    </Section>
  );
}
