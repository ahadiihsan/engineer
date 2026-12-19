import type { ReactNode } from "react";
import { Handle, MarkerType, Position, type Edge, type Node, type NodeProps, type NodeTypes } from "@xyflow/react";
import { Chip } from "@/components/base/badges/chip";
import { cx } from "@/utils/cx";
import { readable } from "../fields";
import type { EdgeDef, EdgeState, NodeDef, NodeKind, ParticipantSpec } from "../types";

export const nodeLabels: Record<NodeKind["type"], string> = {
  start: "Start", task: "Work", approval: "Approval", decision: "Decision",
  split: "Split", join: "Join", end: "End",
};

export const participantLabels: Record<ParticipantSpec["kind"], string> = {
  human: "Human", agent: "Agent", human_agent: "HumanAgent", system: "System",
};

export type FlowNode = Node<{ definition: NodeDef; invalid?: boolean; status?: ReactNode }, NodeKind["type"]>;

function NodeCard({ data, selected, isConnectable }: NodeProps<FlowNode>) {
  const { definition, invalid, status } = data;
  return (
    <div className={cx(
      "flex w-40 flex-col gap-1.5 rounded-xl border bg-background-primary-default p-2.5 text-text-primary shadow-xs",
      invalid ? "border-border-error-default" : "border-border-button-default",
      selected && "ring-2 ring-border-focus-ring",
    )}>
      <Handle type="target" position={Position.Left} isConnectable={isConnectable} />
      <span className="text-caption-1-semibold text-text-secondary">{nodeLabels[definition.kind.type]}</span>
      <span className="wrap-break-word text-body-medium">{definition.name}</span>
      <div className="flex flex-wrap gap-1">
        <Chip variant="caption" color="soft">{readable(definition.profile)}</Chip>
        <Chip variant="caption" color="neutral">{participantLabels[definition.participant.kind]}</Chip>
        {definition.kind.type === "join" && <Chip variant="caption" color="cyan">{readable(definition.kind.policy.mode)}</Chip>}
        {invalid && <Chip variant="caption" color="rose">Validation error</Chip>}
      </div>
      {status}
      <Handle type="source" position={Position.Right} isConnectable={isConnectable} />
    </div>
  );
}

// All seven kinds use the same card layout. The typed definition controls the
// handles and kind-specific badges.
export const nodeTypes: NodeTypes = {
  start: NodeCard, task: NodeCard, approval: NodeCard, decision: NodeCard,
  split: NodeCard, join: NodeCard, end: NodeCard,
};

export function flowNode(definition: NodeDef, data: Omit<FlowNode["data"], "definition"> = {}): FlowNode {
  return {
    id: definition.id,
    type: definition.kind.type,
    position: { x: definition.position_x, y: definition.position_y },
    ariaLabel: definition.name,
    data: { definition, ...data },
  };
}

export function flowEdge(definition: EdgeDef, state?: EdgeState, selected = false, invalid = false): Edge {
  const revision = definition.kind === "revision";
  const stroke = invalid ? "var(--color-border-error-default)"
    : revision ? "var(--color-accent-500)"
    : state === "activated" ? "var(--color-status-blue-text)"
    : "var(--color-foreground-icon-tertiary)";
  return {
    id: definition.id,
    source: definition.from,
    target: definition.to,
    selected,
    interactionWidth: 20,
    label: definition.label || (revision ? "Revision" : definition.is_default ? "Default" : undefined),
    labelStyle: { fill: "var(--color-text-primary)" },
    labelBgStyle: { fill: "var(--color-background-primary-default)" },
    style: {
      stroke,
      strokeWidth: selected || state === "activated" ? 2.5 : 1.5,
      strokeDasharray: revision || state === "not_taken" ? "6 4" : undefined,
      opacity: state === "not_taken" && !revision ? 0.65 : 1,
    },
    markerEnd: { type: MarkerType.ArrowClosed, color: stroke },
  };
}
