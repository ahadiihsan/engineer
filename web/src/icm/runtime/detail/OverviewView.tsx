import type { NodeDef, NodeExecution, RunDetailDto } from "../../types";
import { NodeStatus } from "../RunGraphCanvas";
import { participantLabel } from "../step/access";
import { hasCodeToIntegrate } from "../tasks/trunkChecks";
import { Button } from "@/ds/Button";
import { cx } from "@/ds/cx";

export function OverviewView({ workspaceId, run, stageNodes, executions, currentNode, taskCount, onOpen }: {
  workspaceId: string;
  run: RunDetailDto;
  stageNodes: NodeDef[];
  executions: ReadonlyMap<string, NodeExecution>;
  currentNode: NodeDef | null;
  taskCount: number;
  onOpen: (tabKey: string) => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-6">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
        <div className="flex flex-wrap items-center gap-2 text-caption font-normal text-ink-soft">
          <span className="rounded-md bg-ground px-2 py-0.5 font-mono text-micro text-ink-soft">
            {workspaceId}
          </span>
          <span>{run.workflow.name}</span>
        </div>

        <section className="flex flex-col gap-2">
          <h3 className="text-heading text-ink">Objective</h3>
          <p className="whitespace-pre-wrap text-body text-ink-soft">
            {run.work_item.objective || "No objective provided."}
          </p>
        </section>

        <section className="flex flex-col gap-2.5">
          <h3 className="text-heading text-ink">Workflow progress</h3>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {stageNodes.map((node) => {
              const exec = executions.get(node.id);
              const status = exec?.status ?? "pending";
              const clickable = status !== "pending";
              return (
                <button
                  key={node.id}
                  type="button"
                  disabled={!clickable}
                  onClick={() => onOpen(`node:${node.id}`)}
                  className={cx(
                    "flex flex-col gap-1.5 rounded-card border border-line bg-surface p-3 text-start transition-colors duration-150",
                    clickable ? "cursor-pointer hover:border-ink/35 hover:bg-ground/40" : "cursor-not-allowed opacity-60",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-compact font-semibold text-ink">{node.name}</span>
                    <NodeStatus execution={exec} />
                  </div>
                  <span className="text-micro font-normal text-ink-soft">
                    {[node.board_group, participantLabel(node)].filter(Boolean).join(" · ")}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        <div className="flex flex-wrap gap-2">
          {currentNode && (currentNode.kind.type === "task" || currentNode.kind.type === "approval") && (
            <Button variant="primary" size="small" onPress={() => onOpen(`node:${currentNode.id}`)}>
              Open {currentNode.name}
            </Button>
          )}
          {run.status === "completed" && hasCodeToIntegrate(run.execution_state) && (
            <Button variant="primary" size="small" onPress={() => onOpen("tasks")}>Integrate the code</Button>
          )}
          {taskCount > 0 && (
            <Button size="small" variant="secondary" onPress={() => onOpen("tasks")}>
              View tasks ({taskCount})
            </Button>
          )}
          <Button size="small" variant="secondary" onPress={() => onOpen("graph")}>
            View workflow graph
          </Button>
        </div>
      </div>
    </div>
  );
}
