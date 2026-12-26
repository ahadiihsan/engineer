import { RiCheckLine, RiCloseLine, RiDashboardLine, RiFlowChart, RiSidebarFoldLine, RiSidebarUnfoldLine, RiTaskLine } from "@remixicon/react";
import type { ReactNode } from "react";
import { Button as AriaButton } from "react-aria-components";
import { IconButton, type IconComponent } from "@/ds/Button";
import { cx } from "@/ds/cx";
import { focusRing } from "@/ds/styles";
import { Tooltip } from "@/ds/Tooltip";
import { readable } from "../../fields";
import type { NodeDef, NodeExecStatus, NodeExecution } from "../../types";
import { ACTIVITY, needsReader, type AgentActivity } from "../agentActivity";

const HINTS: Partial<Record<NodeExecStatus, string>> = {
  awaiting_approval: "Needs review",
  waiting_human: "Needs input",
  running: "Running",
  blocked: "Blocked",
  failed: "Failed",
  skipped: "Skipped",
};
const NO_ACTIVITIES: ReadonlyMap<string, AgentActivity> = new Map();
const NEEDS_READER: readonly NodeExecStatus[] = ["awaiting_approval", "waiting_human"];
/** A step that has been reached: the line into it is drawn in ink. */
const REACHED: readonly NodeExecStatus[] = ["completed", "awaiting_approval", "waiting_human", "running", "ready", "blocked", "failed"];

/** The mark of one step. Done is filled, the step being worked on has a ring, what is still to come is hollow. */
function StepMark({ status, activity }: { status: NodeExecStatus; activity?: AgentActivity }) {
  if (status === "completed") {
    return (
      <span className="flex size-5 items-center justify-center rounded-full bg-ink bg-(image:--sheen-ink) text-surface shadow-ink">
        <RiCheckLine aria-hidden className="size-3" />
      </span>
    );
  }
  if (status === "failed" || status === "blocked") {
    return (
      <span className="flex size-5 items-center justify-center rounded-full border-[1.5px] border-fail bg-surface text-fail">
        <RiCloseLine aria-hidden className="size-3" />
      </span>
    );
  }
  if (status === "running" || NEEDS_READER.includes(status) || status === "ready") {
    const isSolid = NEEDS_READER.includes(status) || needsReader(activity);
    const isAtWork = status === "running" && (!activity || activity === "works");
    return (
      <span className="relative flex size-5 items-center justify-center rounded-full border-[1.5px] border-ink bg-surface">
        {isAtWork && <span aria-hidden className="absolute size-2 rounded-full bg-ink motion-safe:animate-halo" />}
        <span aria-hidden className={cx("rounded-full bg-ink", isSolid ? "size-3" : "size-2")} />
      </span>
    );
  }
  return (
    <span
      className={cx("size-5 rounded-full bg-surface", status === "skipped" ? "border border-dashed border-line-strong" : "border-[1.5px] border-line-strong")}
    />
  );
}

interface RailItemProps {
  isCurrent: boolean;
  isCollapsed: boolean;
  isDisabled?: boolean;
  /** Read aloud, and shown as a tooltip while the rail is collapsed. */
  name: string;
  lead: ReactNode;
  trailing?: ReactNode;
  children?: ReactNode;
  onPress: () => void;
}

function RailItem({ isCurrent, isCollapsed, isDisabled, name, lead, trailing, children, onPress }: RailItemProps) {
  return (
    <Tooltip text={name} placement="end" isDisabled={!isCollapsed}>
      <AriaButton
        aria-label={isCollapsed ? name : undefined}
        aria-current={isCurrent ? "step" : undefined}
        // Not the `disabled` attribute: a step that cannot be opened yet still shows its name on hover and focus.
        aria-disabled={isDisabled || undefined}
        data-muted={isDisabled || undefined}
        onPress={isDisabled ? undefined : onPress}
        className={cx(
          "group flex min-h-10 w-full cursor-pointer items-center rounded-control border text-start transition-[background-color,border-color,box-shadow,color] duration-150",
          isCollapsed ? "justify-center px-1" : "gap-2.5 px-2.5",
          isCurrent
            ? "border-line bg-surface text-ink shadow-rest"
            : "border-transparent text-ink-soft",
          !isCurrent && !isDisabled && "data-hovered:bg-ink/6 data-hovered:text-ink",
          "data-muted:cursor-not-allowed",
          focusRing,
          "data-focus-visible:ring-offset-0",
        )}
      >
        {lead}
        {!isCollapsed && (
          <span className="flex min-w-0 flex-1 items-center gap-2.5 group-data-muted:opacity-55">
            {children}
            {trailing}
          </span>
        )}
      </AriaButton>
    </Tooltip>
  );
}

function Glyph({ icon: Icon }: { icon: IconComponent }) {
  return (
    <span className="flex w-5 shrink-0 justify-center group-data-muted:opacity-55">
      <Icon aria-hidden className="size-4" />
    </span>
  );
}

interface StageRailProps {
  stageNodes: NodeDef[];
  executions: ReadonlyMap<string, NodeExecution>;
  /** `overview`, `tasks`, `graph` or `node:<id>`. */
  selectedKey: string;
  taskCount: number;
  /** What the agents of the running steps do, by step. */
  activities?: ReadonlyMap<string, AgentActivity>;
  /** Before the work item starts, the steps are only a preview. */
  started: boolean;
  collapsed: boolean;
  /** Left out where there is no room to show the names. */
  onToggleCollapse?: () => void;
  onSelect: (key: string) => void;
}

/** The steps a work item goes through, top to bottom, with the other ways to look at it below. */
export function StageTimelineRail({ stageNodes, executions, selectedKey, taskCount, activities = NO_ACTIVITIES, started, collapsed, onToggleCollapse, onSelect }: StageRailProps) {
  const statusOf = (node: NodeDef): NodeExecStatus => (started ? executions.get(node.id)?.status ?? "pending" : "pending");
  const counted = stageNodes.filter((node) => statusOf(node) !== "skipped");
  const doneCount = counted.filter((node) => statusOf(node) === "completed").length;
  const share = counted.length === 0 ? 0 : Math.round((doneCount / counted.length) * 100);
  /** The line below a step is ink once the work has passed along it. A skipped step does not break it. */
  const isLineDrawn = (index: number): boolean => {
    const before = stageNodes.slice(0, index + 1).reverse().find((node) => statusOf(node) !== "skipped");
    const after = stageNodes.slice(index + 1).find((node) => statusOf(node) !== "skipped");
    return Boolean(before && after && statusOf(before) === "completed" && REACHED.includes(statusOf(after)));
  };
  const toggleLabel = collapsed ? "Show step names" : "Hide step names";

  return (
    <nav
      aria-label="Work stages"
      className={cx(
        "flex shrink-0 flex-col border-e border-line bg-ground motion-safe:transition-[width] motion-safe:duration-300 motion-safe:ease-swift",
        collapsed ? "w-14" : "w-64",
      )}
    >
      <div className={cx("flex h-12 shrink-0 items-center gap-2 px-2", collapsed ? "justify-center" : "ps-4")}>
        {!collapsed && (
          <>
            <span className="text-caption text-ink-soft">Steps</span>
            {started && counted.length > 0 && (
              <span
                role="meter"
                aria-label="Steps done"
                aria-valuemin={0}
                aria-valuemax={counted.length}
                aria-valuenow={doneCount}
                className="flex flex-1 items-center gap-2 text-micro text-ink-soft tabular-nums"
              >
                <span className="h-1 flex-1 overflow-hidden rounded-full bg-ink/10">
                  <span className="block h-full rounded-full bg-ink transition-[width] duration-500 ease-swift" style={{ width: `${share}%` }} />
                </span>
                {doneCount}/{counted.length}
              </span>
            )}
          </>
        )}
        {onToggleCollapse && (
          <IconButton
            icon={collapsed ? RiSidebarUnfoldLine : RiSidebarFoldLine}
            label={toggleLabel}
            size="small"
            className={collapsed ? undefined : "ms-auto"}
            onPress={onToggleCollapse}
          />
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-2">
        <RailItem
          name="Overview"
          isCurrent={selectedKey === "overview"}
          isCollapsed={collapsed}
          lead={<Glyph icon={RiDashboardLine} />}
          onPress={() => onSelect("overview")}
        >
          <span className="truncate text-compact">Overview</span>
        </RailItem>

        {stageNodes.length > 0 && (
          <ol className="mt-1.5 flex flex-col border-t border-line pt-2">
            {stageNodes.map((node, index) => {
              const status = statusOf(node);
              const next = stageNodes[index + 1];
              const activity = activities.get(node.id);
              const hint = activity ? ACTIVITY[activity].label : started ? HINTS[status] : undefined;
              const isWaiting = NEEDS_READER.includes(status) || needsReader(activity);
              const subline = hint ?? node.board_group ?? undefined;
              return (
                <li key={node.id} className="relative">
                  {/* The line to the next step: ink once that step has been reached. */}
                  {next && (
                    <span
                      aria-hidden
                      className={cx(
                        "absolute top-1/2 h-full w-[1.5px] -translate-x-1/2 rtl:translate-x-1/2",
                        collapsed ? "start-1/2" : "start-[calc(0.625rem+0.625rem+1px)]",
                        isLineDrawn(index) ? "bg-ink" : "bg-line-strong",
                      )}
                    />
                  )}
                  <RailItem
                    name={`${node.name} (${activity ? ACTIVITY[activity].label : readable(status)})`}
                    isCurrent={selectedKey === `node:${node.id}`}
                    isCollapsed={collapsed}
                    isDisabled={status === "pending"}
                    lead={<span className="relative z-10 flex shrink-0"><StepMark status={status} activity={activity} /></span>}
                    onPress={() => onSelect(`node:${node.id}`)}
                  >
                    <span className="flex min-w-0 flex-1 flex-col py-1.5">
                      <span className={cx("truncate text-compact", status === "skipped" && "line-through decoration-ink-soft/60")}>
                        {node.name}
                        {/* The mark is a picture; the state is also said in words unless the line below says it. */}
                        {!hint && <span className="sr-only">, {readable(status)}</span>}
                      </span>
                      {subline && (
                        <span className={cx("truncate text-micro", isWaiting ? "text-ink" : status === "failed" || status === "blocked" ? "text-fail" : "font-normal text-ink-soft")}>
                          {subline}
                        </span>
                      )}
                    </span>
                  </RailItem>
                </li>
              );
            })}
          </ol>
        )}

        <div className="mt-auto flex flex-col gap-0.5 border-t border-line pt-2">
          <RailItem
            name={`Tasks (${taskCount})`}
            isCurrent={selectedKey === "tasks"}
            isCollapsed={collapsed}
            isDisabled={!started}
            lead={<Glyph icon={RiTaskLine} />}
            trailing={<span className="text-micro text-ink-soft tabular-nums">{taskCount}</span>}
            onPress={() => onSelect("tasks")}
          >
            <span className="flex-1 truncate text-compact">Tasks</span>
          </RailItem>
          {started && (
            <RailItem
              name="Workflow"
              isCurrent={selectedKey === "graph"}
              isCollapsed={collapsed}
              lead={<Glyph icon={RiFlowChart} />}
              onPress={() => onSelect("graph")}
            >
              <span className="truncate text-compact">Workflow</span>
            </RailItem>
          )}
        </div>
      </div>
    </nav>
  );
}
