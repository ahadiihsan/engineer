import { readable } from "../../fields";
import type { NodeDef, NodeExecution, WorkflowRefInfo } from "../../types";
import { ActionError } from "../runActions";
import { Button } from "@/ds/Button";
import { Tag } from "@/ds/Tag";
import { StageTimelineRail } from "./StageRail";
import type { useStageRail } from "./useStageRail";

const NO_EXECUTIONS: ReadonlyMap<string, NodeExecution> = new Map();

/** A work item without a run: what it is for and which steps starting it leads through. */
export function NotStartedView({ workspaceId, objective, workflow, stageNodes, rail, error, starting, onStart }: {
  workspaceId: string;
  objective: string | undefined;
  workflow: WorkflowRefInfo | null | undefined;
  stageNodes: NodeDef[];
  rail: ReturnType<typeof useStageRail>;
  error: unknown;
  starting: boolean;
  onStart: () => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface">
      <div className="flex min-h-0 flex-1">
        <StageTimelineRail
          stageNodes={stageNodes}
          executions={NO_EXECUTIONS}
          selectedKey="overview"
          taskCount={0}
          started={false}
          collapsed={rail.isCollapsed}
          onToggleCollapse={rail.toggle}
          onSelect={() => {}}
        />
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-6">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
            {Boolean(error) && <ActionError error={error} busy={starting} refresh={onStart} />}
            <div className="flex flex-wrap items-center gap-2 text-caption font-normal text-ink-soft">
              <span className="rounded-md bg-ground px-2 py-0.5 font-mono text-micro text-ink-soft">
                {workspaceId}
              </span>
              {workflow && <span>{workflow.name}</span>}
            </div>

            <section className="flex flex-col gap-2">
              <h3 className="text-heading text-ink">Objective</h3>
              <p className="whitespace-pre-wrap text-body text-ink-soft">
                {objective || "No objective provided."}
              </p>
            </section>

            {stageNodes.length > 0 && (
              <section className="flex flex-col gap-2.5">
                <h3 className="text-heading text-ink">Workflow steps</h3>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {stageNodes.map((node) => (
                    <div
                      key={node.id}
                      className="flex flex-col gap-1.5 rounded-card border border-line bg-surface p-3 opacity-75"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-compact font-semibold text-ink">{node.name}</span>
                        <Tag tone="outline">Pending</Tag>
                      </div>
                      <span className="text-micro font-normal text-ink-soft">
                        {node.board_group || "Unassigned"} · {readable(node.profile)}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
        </div>
      </div>
      <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-line bg-surface px-5 py-3">
        <span className="text-caption font-normal text-ink-soft">
          {workflow
            ? `Bound to ${workflow.name}`
            : "Assign a workflow to this workspace to start."}
        </span>
        <Button variant="primary" size="small" isDisabled={starting || !workflow} onPress={onStart}>
          {starting ? "Starting…" : "Start work item"}
        </Button>
      </footer>
    </div>
  );
}
