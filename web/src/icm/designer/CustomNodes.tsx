import type { ReactNode } from "react";
import { Handle, Position, type EdgeTypes, type Node, type NodeProps, type NodeTypes } from "@xyflow/react";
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
import type { EdgeDef, EdgeState, ExecutionProfile, NodeDef, NodeKind, ParticipantSpec } from "../types";
import type { ComputedEdgeRoute } from "./edgeRouting";
import { WorkflowEdge, type WorkflowFlowEdge } from "./WorkflowEdge";
import { Tag } from "@/ds/Tag";
import { cx } from "@/ds/cx";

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
      return "bg-ink/6 text-ink";
    case "end":
      return "bg-fail/8 text-fail";
    case "approval":
      return "bg-ink/6 text-ink";
    case "decision":
      return "bg-ink/6 text-ink";
    case "split":
    case "join":
      return "bg-ink/6 text-ink";
    case "task":
      if (profile === "execution") return "bg-ink/8 text-ink";
      if (profile === "automation") return "bg-ink/6 text-ink";
      return "bg-ink/6 text-ink";
  }
}

export function KindIcon({ kind, profile, className }: {
  kind: NodeKind["type"]; profile: ExecutionProfile; className?: string;
}) {
  const cls = cx("size-4 shrink-0", className);
  switch (kind) {
    case "start":
      return <RiPlayCircleLine className={cx(cls, "text-ink")} />;
    case "end":
      return <RiFlagLine className={cx(cls, "text-fail")} />;
    case "approval":
      return <RiShieldCheckLine className={cx(cls, "text-ink")} />;
    case "decision":
      return <RiGitBranchLine className={cx(cls, "text-ink")} />;
    case "split":
      return <RiGitForkLine className={cx(cls, "text-ink")} />;
    case "join":
      return <RiGitMergeLine className={cx(cls, "text-ink")} />;
    case "task":
      if (profile === "execution") return <RiCodeSSlashLine className={cx(cls, "text-ink")} />;
      if (profile === "automation") return <RiTerminalBoxLine className={cx(cls, "text-ink")} />;
      return <RiBrainLine className={cx(cls, "text-ink")} />;
  }
}

function ParticipantIcon({ kind }: { kind: ParticipantSpec["kind"] }) {
  const cls = "size-3.5 shrink-0 text-ink-soft";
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
        "group relative flex flex-col gap-2 rounded-card border bg-surface text-ink shadow-rest transition-[border-color,box-shadow] duration-150",
        vertical ? `${cardWidth} px-3 py-2.5` : compact ? `${cardWidth} px-3 py-2.5` : `${cardWidth} p-3`,
        invalid
          ? "border-fail ring-1 ring-fail"
          : selected
            ? "border-ink shadow-rest ring-2 ring-ink/25"
            : "border-line hover:border-ink/35 hover:shadow-rest",
      )}
    >
      {definition.kind.type !== "start" && (
        <Handle
          type="target"
          position={vertical ? Position.Top : Position.Left}
          isConnectable={isConnectable}
          className="!z-30 !size-2.5 !border-[1.5px] !border-surface !bg-ink-soft transition-[transform,background-color] duration-150 after:absolute after:-inset-2 after:content-[''] hover:!scale-125 hover:!bg-ink"
        />
      )}

      {compact ? (
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            aria-hidden
            className={cx("grid size-7 shrink-0 place-items-center rounded-control", kindTileClass(definition.kind.type, definition.profile))}
          >
            <KindIcon kind={definition.kind.type} profile={definition.profile} className="size-4" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="wrap-break-word text-compact font-semibold leading-tight text-ink">
              {definition.name}
            </span>
            <span className="truncate text-micro font-normal text-ink-soft">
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
                className={cx("grid size-7 shrink-0 place-items-center rounded-control", kindTileClass(definition.kind.type, definition.profile))}
              >
                <KindIcon kind={definition.kind.type} profile={definition.profile} className="size-4" />
              </span>
              <span className="truncate text-caption font-semibold uppercase tracking-wide text-ink-soft">
                {subtitle}
              </span>
            </div>
            {definition.board_group && (
              <span className="truncate rounded-md bg-ground px-1.5 py-0.5 text-micro text-ink-soft">
                {definition.board_group}
              </span>
            )}
          </div>
          <span className="wrap-break-word text-label leading-snug text-ink">
            {definition.name}
          </span>
        </>
      )}

      {!isStructural && (!compact || selected || definition.governance.approval_required) && (
        <div className="flex flex-wrap items-center gap-1.5 text-caption font-normal text-ink-soft">
          {(!compact || selected) && (
            <span className="inline-flex items-center gap-1">
              <ParticipantIcon kind={definition.participant.kind} />
              {participantLabels[definition.participant.kind]}
            </span>
          )}
          {definition.governance.approval_required && (
            <Tag tone="strong" className="rounded-md px-2 py-0.5">Gate</Tag>
          )}
          {(!compact || selected) && definition.task_policy.managed_tasks?.task_group && (
            <Tag tone="outline" className="rounded-md px-2 py-0.5">
              {definition.task_policy.managed_tasks.task_group}
            </Tag>
          )}
        </div>
      )}

      {definition.kind.type === "decision" && branchMeta && (
        <div className="flex flex-wrap items-center gap-1">
          {branchMeta.outgoingForward === 0 ? (
            <Tag tone="strong" className="rounded-full px-2 py-0.5">
              Needs branches
            </Tag>
          ) : (
            <>
              <Tag tone="outline" className="rounded-full px-2 py-0.5 tabular-nums">
                {branchMeta.outgoingForward} {branchMeta.outgoingForward === 1 ? "branch" : "branches"}
              </Tag>
              {branchMeta.hasDefault ? (
                <Tag tone="outline" className="rounded-full px-2 py-0.5">
                  Default
                </Tag>
              ) : (
                <Tag tone="strong" className="rounded-full px-2 py-0.5">
                  No default
                </Tag>
              )}
            </>
          )}
        </div>
      )}

      {definition.kind.type === "split" && branchMeta && (
        <div className="flex flex-wrap items-center gap-1">
          {branchMeta.outgoingForward < 2 ? (
            <Tag tone="outline" className="rounded-full px-2 py-0.5 tabular-nums">
              {branchMeta.outgoingForward === 0 ? "Needs 2+ branches" : "1 branch"}
            </Tag>
          ) : (
            <Tag tone="outline" className="rounded-full px-2 py-0.5 tabular-nums">
              {branchMeta.outgoingForward} parallel
            </Tag>
          )}
        </div>
      )}

      {definition.kind.type === "join" && (
        <div className="flex flex-wrap items-center gap-1">
          <Tag tone="outline" className="rounded-full px-2 py-0.5">
            {formatJoinSummary(definition.kind.policy)}
          </Tag>
          {branchMeta && branchMeta.incomingForward > 0 && (
            <span className="text-micro text-ink-soft tabular-nums">
              {branchMeta.incomingForward} in
            </span>
          )}
        </div>
      )}

      {invalid && (
        <Tag tone="fail" className="self-start rounded-md px-2 py-0.5">
          Validation error
        </Tag>
      )}

      {status}

      {definition.kind.type !== "end" && (
        <Handle
          type="source"
          position={vertical ? Position.Bottom : Position.Right}
          isConnectable={isConnectable}
          className="!z-30 !size-2.5 !border-[1.5px] !border-surface !bg-ink-soft transition-[transform,background-color] duration-150 after:absolute after:-inset-2 after:content-[''] hover:!scale-125 hover:!bg-ink"
        />
      )}

      {vertical && definition.kind.type !== "end" && onQuickAdd && (
        <button
          type="button"
          data-palette-trigger="true"
          title="Add next step"
          aria-label={`Add step after ${definition.name}`}
          onClick={(event) => {
            event.stopPropagation();
            onQuickAdd(definition.id, event.currentTarget);
          }}
          className={cx(
            "nodrag nopan absolute end-2.5 -bottom-2.5 z-20 grid size-5 cursor-pointer place-items-center rounded-full border shadow-rest transition-[opacity,background-color,border-color,color,transform] duration-150",
            "outline-none focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ink",
            quickAddOpen
              ? "pointer-events-auto border-ink bg-ink text-surface opacity-100"
              : selected
                ? "pointer-events-auto border-ink/35 bg-surface text-ink opacity-100 hover:border-ink hover:bg-ink hover:text-surface"
                : "pointer-events-none border-line-strong bg-surface text-ink-soft opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 hover:border-ink hover:bg-ink hover:text-surface",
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

export const edgeTypes: EdgeTypes = {
  workflow: WorkflowEdge,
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

export function flowEdge(
  definition: EdgeDef,
  state?: EdgeState,
  selected = false,
  invalid = false,
  route?: ComputedEdgeRoute,
  onSelect?: (edge: EdgeDef) => void,
): WorkflowFlowEdge {
  const revision = definition.kind === "revision";
  return {
    id: definition.id,
    type: "workflow",
    source: definition.from,
    target: definition.to,
    selected,
    interactionWidth: 20,
    zIndex: selected ? 100 : invalid ? 40 : revision ? 20 : state === "activated" ? 15 : 5,
    data: {
      definition,
      state,
      invalid,
      route,
      onSelect,
    },
  };
}
