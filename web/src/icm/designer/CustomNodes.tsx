import type { ReactNode } from "react";
import { Handle, MarkerType, Position, type Edge, type Node, type NodeProps, type NodeTypes } from "@xyflow/react";
import {
  RiAddLine,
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

export const nodeSubtitles: Record<NodeKind["type"], string> = {
  start: "Entry point",
  task: "Work step",
  approval: "Human sign-off",
  decision: "One matching branch",
  split: "Parallel fan-out",
  join: "Wait & merge",
  end: "Finish path",
};

export interface NodeBranchMeta {
  outgoingForward: number;
  hasDefault: boolean;
  incomingForward: number;
}

export type FlowNode = Node<{
  definition: NodeDef;
  compact?: boolean;
  invalid?: boolean;
  status?: ReactNode;
  orientation?: "horizontal" | "vertical";
  branchMeta?: NodeBranchMeta;
  onQuickAdd?: (nodeId: string, anchorEl?: HTMLElement) => void;
  quickAddOpen?: boolean;
}, NodeKind["type"]>;

export function kindTileClass(kind: NodeKind["type"], profile: ExecutionProfile): string {
  switch (kind) {
    case "start":
      return "bg-status-lime-background text-status-lime-text";
    case "end":
      return "bg-status-rose-background text-status-rose-text";
    case "approval":
      return "bg-status-yellow-background text-status-yellow-text";
    case "decision":
      return "bg-status-purple-background text-status-purple-text";
    case "split":
    case "join":
      return "bg-status-cyan-background text-status-cyan-text";
    case "task":
      if (profile === "execution") return "bg-accent-100 text-accent-600";
      if (profile === "automation") return "bg-status-orange-background text-status-orange-text";
      return "bg-status-blue-background text-status-blue-text";
  }
}

export function KindIcon({ kind, profile, className }: {
  kind: NodeKind["type"]; profile: ExecutionProfile; className?: string;
}) {
  const cls = cx("size-4 shrink-0", className);
  switch (kind) {
    case "start":
      return <RiPlayCircleLine className={cx(cls, "text-status-lime-text")} />;
    case "end":
      return <RiFlagLine className={cx(cls, "text-status-rose-text")} />;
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

function taskProfileSubtitle(profile: ExecutionProfile): string {
  if (profile === "execution") return "Execution · Can edit";
  if (profile === "automation") return "Automation · Command";
  return "Cognitive · Read-only";
}

function formatJoinSummary(policy: Extract<NodeKind, { type: "join" }>["policy"]): string {
  if (policy.mode === "any") {
    return policy.cancel_remaining ? "First done · cancels rest" : "First branch done";
  }
  if (policy.mode === "quorum") {
    const base = `Wait for ${policy.count}`;
    return policy.cancel_remaining ? `${base} · cancels rest` : base;
  }
  return "All started branches";
}

function NodeCard({ data, selected, isConnectable }: NodeProps<FlowNode>) {
  const { definition, compact, invalid, status, orientation = "horizontal", branchMeta, onQuickAdd, quickAddOpen } = data;
  const vertical = orientation === "vertical";
  const kind = definition.kind.type;
  const isStructural =
    kind === "start" ||
    kind === "end" ||
    kind === "decision" ||
    kind === "split" ||
    kind === "join";
  const subtitle = kind === "task"
    ? taskProfileSubtitle(definition.profile)
    : nodeSubtitles[kind];
  const cardWidth = vertical ? "w-[188px]" : compact ? "w-44" : isStructural ? "w-48" : "w-56";

  return (
    <div
      className={cx(
        "group relative flex flex-col gap-2 rounded-xl border bg-background-primary-default text-text-primary shadow-xs transition-[border-color,box-shadow] duration-150",
        vertical ? `${cardWidth} px-3 py-2.5` : compact ? `${cardWidth} px-3 py-2.5` : `${cardWidth} p-3`,
        invalid
          ? "border-border-error-default ring-1 ring-border-error-default"
          : selected
            ? "border-text-primary shadow-sm ring-2 ring-border-focus-ring/25"
            : "border-separator-border hover:border-border-button-hover hover:shadow-sm",
      )}
    >
      {definition.kind.type !== "start" && (
        <Handle
          type="target"
          position={vertical ? Position.Top : Position.Left}
          isConnectable={isConnectable}
          className="!size-2 !border !border-background-primary-default !bg-text-tertiary"
        />
      )}

      {compact ? (
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            aria-hidden
            className={cx("grid size-7 shrink-0 place-items-center rounded-lg", kindTileClass(definition.kind.type, definition.profile))}
          >
            <KindIcon kind={definition.kind.type} profile={definition.profile} className="size-4" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="wrap-break-word text-body-2-semibold leading-tight text-text-primary">
              {definition.name}
            </span>
            <span className="truncate text-caption-2-regular text-text-tertiary">
              {subtitle}
            </span>
          </div>
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span
                aria-hidden
                className={cx("grid size-7 shrink-0 place-items-center rounded-lg", kindTileClass(definition.kind.type, definition.profile))}
              >
                <KindIcon kind={definition.kind.type} profile={definition.profile} className="size-4" />
              </span>
              <span className="truncate text-caption-1-semibold uppercase tracking-wide text-text-secondary">
                {subtitle}
              </span>
            </div>
            {definition.board_group && (
              <span className="truncate rounded-md bg-background-secondary-default px-1.5 py-0.5 text-caption-2-medium text-text-secondary">
                {definition.board_group}
              </span>
            )}
          </div>
          <span className="wrap-break-word text-body-medium leading-snug text-text-primary">
            {definition.name}
          </span>
        </>
      )}

      {!isStructural && (!compact || selected || definition.governance.approval_required) && (
        <div className="flex flex-wrap items-center gap-1.5 text-caption-1-regular text-text-secondary">
          {(!compact || selected) && (
            <span className="inline-flex items-center gap-1">
              <ParticipantIcon kind={definition.participant.kind} />
              {participantLabels[definition.participant.kind]}
            </span>
          )}
          {definition.governance.approval_required && (
            <Chip variant="caption" color="yellow" className="rounded-md px-2 py-0.5">Gate</Chip>
          )}
          {(!compact || selected) && definition.task_policy.managed_tasks?.task_group && (
            <Chip variant="caption" color="cyan" className="rounded-md px-2 py-0.5">
              {definition.task_policy.managed_tasks.task_group}
            </Chip>
          )}
        </div>
      )}

      {definition.kind.type === "decision" && branchMeta && (
        <div className="flex flex-wrap items-center gap-1">
          {branchMeta.outgoingForward === 0 ? (
            <Chip variant="caption" color="yellow" className="rounded-full px-2 py-0.5">
              Needs branches
            </Chip>
          ) : (
            <>
              <Chip variant="caption" color="purple" className="rounded-full px-2 py-0.5 tabular-nums">
                {branchMeta.outgoingForward} {branchMeta.outgoingForward === 1 ? "branch" : "branches"}
              </Chip>
              {branchMeta.hasDefault ? (
                <Chip variant="caption" color="neutral" className="rounded-full px-2 py-0.5">
                  Default
                </Chip>
              ) : (
                <Chip variant="caption" color="yellow" className="rounded-full px-2 py-0.5">
                  No default
                </Chip>
              )}
            </>
          )}
        </div>
      )}

      {definition.kind.type === "split" && branchMeta && (
        <div className="flex flex-wrap items-center gap-1">
          {branchMeta.outgoingForward < 2 ? (
            <Chip variant="caption" color="neutral" className="rounded-full px-2 py-0.5 tabular-nums">
              {branchMeta.outgoingForward === 0 ? "Needs 2+ branches" : "1 branch"}
            </Chip>
          ) : (
            <Chip variant="caption" color="cyan" className="rounded-full px-2 py-0.5 tabular-nums">
              {branchMeta.outgoingForward} parallel
            </Chip>
          )}
        </div>
      )}

      {definition.kind.type === "join" && (
        <div className="flex flex-wrap items-center gap-1">
          <Chip variant="caption" color="cyan" className="rounded-full px-2 py-0.5">
            {formatJoinSummary(definition.kind.policy)}
          </Chip>
          {branchMeta && branchMeta.incomingForward > 0 && (
            <span className="text-caption-2-medium text-text-tertiary tabular-nums">
              {branchMeta.incomingForward} in
            </span>
          )}
        </div>
      )}

      {invalid && (
        <Chip variant="caption" color="rose" className="self-start rounded-md px-2 py-0.5">
          Validation error
        </Chip>
      )}

      {status}

      {definition.kind.type !== "end" && (
        <Handle
          type="source"
          position={vertical ? Position.Bottom : Position.Right}
          isConnectable={isConnectable}
          className="!size-2 !border !border-background-primary-default !bg-text-tertiary"
        />
      )}

      {vertical && definition.kind.type !== "end" && onQuickAdd && (
        <button
          type="button"
          data-palette-trigger="true"
          aria-label={`Add step after ${definition.name}`}
          onClick={(event) => {
            event.stopPropagation();
            onQuickAdd(definition.id, event.currentTarget);
          }}
          className={cx(
            "nodrag nopan absolute -bottom-7 left-1/2 z-20 grid size-5 -translate-x-1/2 cursor-pointer place-items-center rounded-full border shadow-xs transition-[opacity,background-color,border-color,color,transform] duration-150",
            "outline-none focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-border-focus-ring",
            quickAddOpen
              ? "border-text-primary bg-text-primary text-background-primary-default opacity-100"
              : selected
                ? "border-border-button-hover bg-background-primary-default text-text-primary opacity-100 hover:border-text-primary hover:bg-text-primary hover:text-background-primary-default"
                : "border-border-button-default bg-background-primary-default text-foreground-icon-secondary opacity-0 group-hover:opacity-100 hover:border-text-primary hover:bg-text-primary hover:text-background-primary-default",
          )}
        >
          <RiAddLine aria-hidden className="size-3.5" />
        </button>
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
    : selected
      ? "var(--color-text-primary)"
      : state === "activated"
        ? "var(--color-status-blue-text)"
        : "var(--color-border-button-hover)";
  return {
    id: definition.id,
    source: definition.from,
    target: definition.to,
    selected,
    interactionWidth: 20,
    animated: state === "activated" && !revision,
    label: definition.label || (revision ? "Revision" : definition.is_default ? "Default" : undefined),
    labelStyle: { fill: "var(--color-text-secondary)", fontSize: 11, fontWeight: 500 },
    labelBgStyle: {
      fill: "var(--color-background-primary-default)",
      fillOpacity: 0.96,
      stroke: "var(--color-separator-border)",
      strokeWidth: 1,
    },
    labelBgPadding: [8, 4],
    labelBgBorderRadius: 999,
    style: {
      stroke,
      strokeWidth: selected || state === "activated" ? 2 : 1.5,
      strokeDasharray: revision || state === "not_taken" ? "5 4" : undefined,
      opacity: state === "not_taken" && !revision ? 0.55 : 1,
    },
    markerEnd: revision && !selected && !invalid
      ? undefined
      : { type: MarkerType.ArrowClosed, width: 12, height: 12, color: stroke },
  };
}
