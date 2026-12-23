import { Background, Controls, ReactFlow } from "@xyflow/react";
import { Chip, type ChipColor } from "@/components/base/badges/chip";
import { edgeTypes, flowEdge, flowNode, nodeTypes, type FlowNode } from "../designer/CustomNodes";
import { readable } from "../fields";
import type { NodeExecution, NodeExecStatus, RunDetailDto } from "../types";

const statusColors: Record<NodeExecStatus, ChipColor> = {
  pending: "gray",
  ready: "cyan",
  blocked: "rose",
  running: "blue",
  waiting_human: "yellow",
  awaiting_approval: "purple",
  completed: "lime",
  failed: "rose",
  skipped: "neutral",
  superseded: "orange",
  cancelled: "soft",
};

export function NodeStatus({ execution }: { execution?: NodeExecution }) {
  const status = execution?.status ?? "pending";
  return <Chip variant="caption" color={statusColors[status]}>{readable(status)}</Chip>;
}

export function RunGraphCanvas({ run, selectedId, executions, onSelect }: {
  run: RunDetailDto; selectedId: string | null; executions: ReadonlyMap<string, NodeExecution>;
  onSelect: (nodeId: string) => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background-secondary-default">
      <div aria-label="Connection legend" className="flex flex-wrap gap-3 border-b border-separator-border bg-background-full px-4 py-2 text-caption-1-regular text-text-secondary">
        <span className="flex items-center gap-2"><span aria-hidden className="w-5 border-t-2 border-status-blue-text" />Activated</span>
        <span className="flex items-center gap-2"><span aria-hidden className="w-5 border-t-2 border-dashed border-foreground-icon-tertiary" />Not taken</span>
        <span className="flex items-center gap-2"><span aria-hidden className="w-5 border-t-2 border-dashed border-accent-500" />Revision</span>
      </div>
      <div className="min-h-0 flex-1">
        <ReactFlow<FlowNode>
          className="!bg-background-secondary-default"
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          nodes={run.workflow.nodes.map((node) => {
            const execution = executions.get(node.id);
            return {
              ...flowNode(node, { status: <div className="flex flex-wrap items-center gap-1">
                <NodeStatus execution={execution} />
                {execution && <>
                  <Chip variant="caption" color="soft">Attempt {execution.attempt}</Chip>
                  <Chip variant="caption" color="soft">Epoch {execution.epoch}</Chip>
                </>}
              </div> }),
              selected: selectedId === node.id,
            };
          })}
          edges={run.workflow.edges.map((edge) => flowEdge(edge, run.edge_states[edge.id]))}
          onNodeClick={(_, node) => onSelect(node.id)}
          nodesDraggable={false} nodesConnectable={false} edgesReconnectable={false}
          edgesFocusable={false} deleteKeyCode={null} fitView minZoom={0.1}
        >
          <Background
            gap={20}
            bgColor="var(--color-background-secondary-default)"
            color="var(--color-separator-border-strong)"
          />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
    </div>
  );
}
