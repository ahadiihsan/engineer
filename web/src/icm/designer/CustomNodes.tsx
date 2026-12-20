import type { ReactNode } from "react";
import { Handle, MarkerType, Position, type Edge, type Node, type NodeProps, type NodeTypes } from "@xyflow/react";
import {
  RiBrainLine,
  RiCodeSSlashLine,
  RiCpuLine,
  RiFlagLine,
  RiGitBranchLine,
  RiGitForkLine,
  RiGitMergeLine,
  RiPlayCircleLine,
  RiRobot2Line,
  RiShieldCheckLine,
  RiTeamLine,
  RiTerminalBoxLine,
  RiUserLine,
} from "@remixicon/react";
import { Chip } from "@/components/base/badges/chip";
import { cx } from "@/utils/cx";
import { readable } from "../fields";
import type { EdgeDef, EdgeState, ExecutionProfile, NodeDef, NodeKind, ParticipantSpec } from "../types";

export const nodeLabels: Record<NodeKind["type"], string> = {
  start: "Start",
  task: "Work",
  approval: "Approval",
  decision: "Decision",
  split: "Split",
  join: "Join",
  end: "End",
};

export const participantLabels: Record<ParticipantSpec["kind"], string> = {
  human: "Human",
  agent: "Agent",
  human_agent: "Human + Agent",
  system: "System",
};

export type FlowNode = Node<{ definition: NodeDef; invalid?: boolean; status?: ReactNode }, NodeKind["type"]>;

function kindAccent(kind: NodeKind["type"], profile: ExecutionProfile): string {
  switch (kind) {
    case "start":
      return "border-s-4 border-s-status-lime-text";
    case "end":
      return "border-s-4 border-s-text-secondary";
    case "approval":
      return "border-s-4 border-s-status-yellow-text";
    case "decision":
      return "border-s-4 border-s-status-purple-text";
    case "split":
    case "join":
      return "border-s-4 border-s-status-cyan-text";
    case "task":
      if (profile === "execution") return "border-s-4 border-s-accent-500";
      if (profile === "automation") return "border-s-4 border-s-status-orange-text";
      return "border-s-4 border-s-status-blue-text";
  }
}

function KindIcon({ kind, profile }: { kind: NodeKind["type"]; profile: ExecutionProfile }) {
  const cls = "size-4 shrink-0";
  switch (kind) {
    case "start":
      return <RiPlayCircleLine className={cx(cls, "text-status-lime-text")} />;
    case "end":
      return <RiFlagLine className={cx(cls, "text-text-secondary")} />;
    case "approval":
      return <RiShieldCheckLine className={cx(cls, "text-status-yellow-text")} />;
    case "decision":
      return <RiGitBranchLine className={cx(cls, "text-status-purple-text")} />;
    case "split":
      return <RiGitForkLine className={cx(cls, "text-status-cyan-text")} />;
    case "join":
      return <RiGitMergeLine className={cx(cls, "text-status-cyan-text")} />;
    case "task":
      if (profile === "execution") return <RiCodeSSlashLine className={cx(cls, "text-accent-600")} />;
      if (profile === "automation") return <RiTerminalBoxLine className={cx(cls, "text-status-orange-text")} />;
      return <RiBrainLine className={cx(cls, "text-status-blue-text")} />;
  }
}

function ParticipantIcon({ kind }: { kind: ParticipantSpec["kind"] }) {
  const cls = "size-3.5 shrink-0 text-text-secondary";
  switch (kind) {
    case "human":
      return <RiUserLine className={cls} />;
    case "agent":
      return <RiRobot2Line className={cls} />;
    case "human_agent":
      return <RiTeamLine className={cls} />;
    case "system":
      return <RiCpuLine className={cls} />;
  }
}

function NodeCard({ data, selected, isConnectable }: NodeProps<FlowNode>) {
  const { definition, invalid, status } = data;
  const isStructural =
    definition.kind.type === "start" ||
    definition.kind.type === "end" ||
    definition.kind.type === "split" ||
    definition.kind.type === "join";

  return (
    <div
      className={cx(
        "flex flex-col gap-1.5 rounded-xl border bg-background-primary-default p-2.5 text-text-primary shadow-sm transition-shadow",
        isStructural ? "w-44" : "w-56",
        kindAccent(definition.kind.type, definition.profile),
        invalid ? "border-border-error-default ring-1 ring-border-error-default" : "border-separator-border",
        selected && "ring-2 ring-border-focus-ring shadow-md",
      )}
    >
      {definition.kind.type !== "start" && (
        <Handle type="target" position={Position.Left} isConnectable={isConnectable} className="!size-2.5 !bg-accent-500" />
      )}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <KindIcon kind={definition.kind.type} profile={definition.profile} />
          <span className="truncate text-caption-1-semibold uppercase tracking-wide text-text-secondary">
            {definition.kind.type === "task" ? readable(definition.profile) : nodeLabels[definition.kind.type]}
          </span>
        </div>
        {definition.board_group && (
          <span className="truncate rounded-md bg-background-secondary-default px-1.5 py-0.5 text-[10px] font-medium text-text-secondary">
            {definition.board_group}
          </span>
        )}
      </div>

      <span className="wrap-break-word text-body-medium leading-snug text-text-primary">
        {definition.name}
      </span>

      {!isStructural && (
        <div className="flex flex-wrap items-center gap-1.5 text-caption-1-regular text-text-secondary">
          <span className="inline-flex items-center gap-1">
            <ParticipantIcon kind={definition.participant.kind} />
            {participantLabels[definition.participant.kind]}
          </span>
          {definition.governance.approval_required && (
            <Chip variant="caption" color="yellow">Gate</Chip>
          )}
          {definition.task_policy.managed_tasks?.task_group && (
            <Chip variant="caption" color="cyan">{definition.task_policy.managed_tasks.task_group}</Chip>
          )}
        </div>
      )}

      {definition.kind.type === "join" && (
        <Chip variant="caption" color="cyan" className="self-start">
          {readable(definition.kind.policy.mode)}
        </Chip>
      )}

      {invalid && (
        <Chip variant="caption" color="rose" className="self-start">
          Validation error
        </Chip>
      )}

      {status}

      {definition.kind.type !== "end" && (
        <Handle type="source" position={Position.Right} isConnectable={isConnectable} className="!size-2.5 !bg-accent-500" />
      )}
    </div>
  );
}

export const nodeTypes: NodeTypes = {
  start: NodeCard,
  task: NodeCard,
  approval: NodeCard,
  decision: NodeCard,
  split: NodeCard,
  join: NodeCard,
  end: NodeCard,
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
  const stroke = invalid
    ? "var(--color-border-error-default)"
    : revision
      ? "var(--color-accent-500)"
      : state === "activated"
        ? "var(--color-status-blue-text)"
        : "var(--color-foreground-icon-tertiary)";
  return {
    id: definition.id,
    source: definition.from,
    target: definition.to,
    selected,
    interactionWidth: 20,
    animated: state === "activated" && !revision,
    label: definition.label || (revision ? "Revision" : definition.is_default ? "Default" : undefined),
    labelStyle: { fill: "var(--color-text-primary)", fontSize: 11, fontWeight: 500 },
    labelBgStyle: { fill: "var(--color-background-primary-default)", fillOpacity: 0.92 },
    labelBgPadding: [6, 3],
    labelBgBorderRadius: 6,
    style: {
      stroke,
      strokeWidth: selected || state === "activated" ? 2.5 : 1.5,
      strokeDasharray: revision || state === "not_taken" ? "6 4" : undefined,
      opacity: state === "not_taken" && !revision ? 0.55 : 1,
    },
    markerEnd: { type: MarkerType.ArrowClosed, color: stroke },
  };
}
