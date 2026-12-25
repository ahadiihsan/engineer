import { useState } from "react";
import * as icmApi from "../../api";
import { Choice, Lines } from "../../fields";
import type {
  ManagedTask, ManagedTaskAgentConfig, ManagedTaskPriority, ManagedTaskSeverity, NodeExecution, RunDetailDto,
  WorkspaceCatalogDto,
} from "../../types";
import { ActionError, useRunAction } from "../runActions";
import { Button } from "@/ds/Button";
import { DialogBody, DialogFooter, DialogFrame, DialogHeader } from "@/ds/Dialog";
import { Switch } from "@/ds/Switch";
import { TextField } from "@/ds/TextField";
import { TaskAgentConfigField } from "./TaskAgentConfigField";
import { TaskDependencyPicker } from "./TaskDependencyPicker";
import { PRIORITY_OPTIONS, SEVERITY_OPTIONS } from "./taskModel";

export function AddTaskModal({
  workspaceId,
  run,
  tasks,
  executions,
  catalog,
  refresh,
  onClose,
}: {
  workspaceId: string;
  run: RunDetailDto;
  tasks: ManagedTask[];
  executions: ReadonlyMap<string, NodeExecution>;
  refresh: () => Promise<void>;
  catalog: WorkspaceCatalogDto | null;
  onClose: () => void;
}) {
  const [originId, setOriginId] = useState<string | null>(() =>
    run.workflow.nodes.find((node) => node.task_policy.managed_tasks?.generates_tasks && executions.get(node.id)?.status === "running")?.id
      ?? run.workflow.nodes.find(({ id }) => executions.has(id))?.id
      ?? null,
  );
  const [executor, setExecutor] = useState("auto");
  const [group, setGroup] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [priority, setPriority] = useState<ManagedTaskPriority>("medium");
  const [severity, setSeverity] = useState<ManagedTaskSeverity>("minor");
  const [orderText, setOrderText] = useState("");
  const [autoWork, setAutoWork] = useState(true);
  const [agentConfig, setAgentConfig] = useState<ManagedTaskAgentConfig>({ mode: "default" });
  const [repo, setRepo] = useState("");
  const [paths, setPaths] = useState<string[]>([]);
  const [dependsOn, setDependsOn] = useState<string[]>([]);
  const action = useRunAction(refresh);
  const origin = run.workflow.nodes.find(({ id }) => id === originId);
  const executors = run.workflow.nodes.filter((node) => node.profile === "execution");
  const executorId = executor.startsWith("node:") ? executor.slice(5) : null;
  const execNode = executors.find(({ id }) => id === executorId);
  const taskGroup = group ?? origin?.task_policy.managed_tasks?.task_group ?? execNode?.task_policy.managed_tasks?.task_group ?? "";
  const originExecution = origin && executions.get(origin.id);
  const nodeOptions = run.workflow.nodes.filter(({ id }) => executions.has(id)).map(({ id, name }): [string, string] => [id, name]);
  const parsedOrder = orderText.trim() === "" ? null : Number.parseInt(orderText.trim(), 10);
  const validOrder = parsedOrder === null || (Number.isFinite(parsedOrder) && parsedOrder >= 0);

  return (
    <DialogFrame size="medium" isOpen onOpenChange={(open) => { if (!open && !action.busy) onClose(); }}>
      <DialogHeader title="New Managed Task" description="Create a run-scoped task with scheduling, agent, and dependency rules." />
      <DialogBody className="flex flex-col gap-4">
        <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
        <div className="flex flex-col gap-3">
          <TextField label="Title" size="small" placeholder="Implement token refresh endpoint" value={title} onChange={setTitle} isDisabled={action.busy} />
          <TextField label="Task description" size="small" rows={4} placeholder="Acceptance criteria, technical notes, and scope details…" value={body} onChange={setBody} isDisabled={action.busy} />
        </div>

        <div className="flex flex-col gap-3 border-t border-line pt-3.5">
          <span className="text-caption font-semibold text-ink-soft">Scheduling</span>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Choice<ManagedTaskPriority> label="Priority" value={priority} options={PRIORITY_OPTIONS} onChange={setPriority} disabled={action.busy} />
            <Choice<ManagedTaskSeverity> label="Severity" value={severity} options={SEVERITY_OPTIONS} onChange={setSeverity} disabled={action.busy} />
            <TextField
              label="Order (optional)"
              size="small"
              type="number"
              placeholder="Auto"
              value={orderText}
              onChange={setOrderText}
              isDisabled={action.busy}
              isInvalid={!validOrder}
            />
          </div>
          <div className="flex items-center justify-between gap-3 pt-1">
            <div className="flex flex-col">
              <span className="text-compact text-ink">Auto-work</span>
              <span className="text-micro font-normal text-ink-soft">
                Allow the execution runner to pick up this task automatically once dependencies are satisfied.
              </span>
            </div>
            <Switch
              aria-label="Enable auto-work"
              isSelected={autoWork}
              isDisabled={action.busy}
              onChange={setAutoWork}
            />
          </div>
        </div>

        <div className="flex flex-col gap-3 border-t border-line pt-3.5">
          <span className="text-caption font-semibold text-ink-soft">Routing & Agent</span>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Choice label="Origin node" value={originId} options={nodeOptions} onChange={setOriginId} disabled={action.busy} />
            <Choice
              label="Executor"
              value={executor}
              options={[
                ["auto", "Resolve from task group or origin"],
                ...executors.map(({ id, name }): [string, string] => [`node:${id}`, name]),
              ]}
              onChange={setExecutor}
              disabled={action.busy}
            />
          </div>
          <TextField label="Task group" size="small" value={taskGroup} onChange={setGroup} isDisabled={action.busy} />
          <TaskAgentConfigField value={agentConfig} catalog={catalog} disabled={action.busy} onChange={setAgentConfig} />
        </div>

        <div className="flex flex-col gap-3 border-t border-line pt-3.5">
          <span className="text-caption font-semibold text-ink-soft">Dependencies & Scope</span>
          <TaskDependencyPicker
            taskId={null}
            allTasks={tasks}
            selected={dependsOn}
            editable
            disabled={action.busy}
            onChange={setDependsOn}
          />
          <TextField
            label="Target repository"
            hint="Leave blank when the executor has one target."
            size="small"
            value={repo}
            onChange={setRepo}
            isDisabled={action.busy}
          />
          <div inert={action.busy}>
            <Lines label="Target paths" value={paths} onChange={setPaths} />
          </div>
        </div>
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" isDisabled={action.busy} onPress={onClose}>Cancel</Button>
        <Button
          variant="primary"
          isDisabled={!title.trim() || !originExecution || !validOrder || action.busy}
          onPress={async () => {
            if (!originExecution || !validOrder) return;
            const success = await action.perform(() =>
              icmApi.createTask(
                workspaceId,
                run.id,
                {
                  title: title.trim(),
                  body,
                  priority,
                  severity,
                  order: parsedOrder,
                  auto_work: autoWork,
                  agent_config: agentConfig,
                  origin_node_id: originExecution.node_id,
                  expected_attempt: originExecution.attempt,
                  executor_node_id: executorId,
                  task_group: taskGroup.trim() || null,
                  target_repo: repo.trim() || null,
                  target_paths: paths.map((path) => path.trim()).filter(Boolean),
                  depends_on: dependsOn,
                },
                { work_item_id: run.work_item_id },
              ),
            );
            if (success) onClose();
          }}
        >
          Create Task
        </Button>
      </DialogFooter>
    </DialogFrame>
  );
}
