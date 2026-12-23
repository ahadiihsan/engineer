import { useState } from "react";
import { EdgeLabelRenderer, getSmoothStepPath, type Edge, type EdgeProps } from "@xyflow/react";
import { RiArrowGoBackLine } from "@remixicon/react";
import { cx } from "@/utils/cx";
import type { EdgeDef, EdgeState } from "../types";
import { arrowHeadPath, type CardinalDir, type ComputedEdgeRoute } from "./edgeRouting";

export interface WorkflowEdgeData extends Record<string, unknown> {
  definition: EdgeDef;
  state?: EdgeState;
  invalid?: boolean;
  route?: ComputedEdgeRoute;
  onSelect?: (edge: EdgeDef) => void;
}

export type WorkflowFlowEdge = Edge<WorkflowEdgeData, "workflow">;

function fallbackEndDir(targetPosition: EdgeProps["targetPosition"]): CardinalDir {
  switch (targetPosition) {
    case "left":
      return "right";
    case "right":
      return "left";
    case "bottom":
      return "up";
    case "top":
    default:
      return "down";
  }
}

export function WorkflowEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  selected,
  data,
}: EdgeProps<WorkflowFlowEdge>) {
  const [hovered, setHovered] = useState(false);

  const definition = data?.definition;
  const state = data?.state;
  const invalid = Boolean(data?.invalid);
  const route = data?.route;
  const revision = definition?.kind === "revision";
  const hasCondition = Boolean(definition?.condition);
  const isDefault = Boolean(definition?.is_default);
  const active = Boolean(selected || hovered);

  const [fallbackPath, fallbackLabelX, fallbackLabelY] = getSmoothStepPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    borderRadius: 12,
    offset: 20,
  });

  const path = route?.path ?? fallbackPath;
  const endX = route?.endX ?? targetX;
  const endY = route?.endY ?? targetY;
  const endDir = route?.endDir ?? fallbackEndDir(targetPosition);
  const labelX = route?.labelX ?? fallbackLabelX;
  const labelY = route?.labelY ?? fallbackLabelY;

  const labelText = definition
    ? definition.label || (revision ? "Revision" : isDefault ? "Default" : "")
    : "";

  const stroke = invalid
    ? "var(--color-border-error-default)"
    : selected
      ? revision
        ? "var(--color-accent-600)"
        : "var(--color-text-primary)"
      : hovered
        ? revision
          ? "var(--color-accent-500)"
          : "var(--color-text-secondary)"
        : state === "activated"
          ? "var(--color-status-blue-text)"
          : revision
            ? "var(--color-accent-500)"
            : "var(--color-text-tertiary)";

  const strokeOpacity = state === "not_taken" && !revision && !active ? 0.42 : revision ? (active ? 1 : 0.78) : active ? 1 : 0.65;
  const strokeWidth = active || state === "activated" ? 2 : 1.5;
  const arrowPath = arrowHeadPath(endX, endY, endDir, active ? 7.5 : 6.5, active ? 4.2 : 3.6);

  return (
    <>
      <g
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        className="react-flow__edge-workflow"
      >
        {/* Soft halo on hover/select so tracing long paths stays crisp over crossings */}
        {active && (
          <path
            d={path}
            fill="none"
            stroke="var(--color-background-primary-default)"
            strokeWidth={6}
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={0.9}
          />
        )}

        {/* Main connector path */}
        <path
          id={id}
          d={path}
          fill="none"
          stroke={stroke}
          strokeWidth={strokeWidth}
          strokeOpacity={strokeOpacity}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray={revision || state === "not_taken" ? "5 4" : undefined}
          className={cx(
            "transition-[stroke,stroke-width,stroke-opacity] duration-150",
            state === "activated" && !revision && "react-flow__edge-path-animated",
          )}
          style={state === "activated" && !revision ? { strokeDasharray: 6, animation: "dashdraw 0.6s linear infinite" } : undefined}
        />

        {/* Crisp tangent-aligned arrowhead */}
        <path
          d={arrowPath}
          fill={stroke}
          fillOpacity={strokeOpacity}
          className="transition-[fill,fill-opacity] duration-150"
        />

        {/* Generous invisible hit path */}
        <path
          d={path}
          fill="none"
          stroke="transparent"
          strokeWidth={18}
          className="react-flow__edge-interaction cursor-pointer"
        />
      </g>

      {labelText && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: "absolute",
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              pointerEvents: "all",
              zIndex: active ? 40 : revision ? 20 : 10,
            }}
            className="nodrag nopan"
          >
            <button
              type="button"
              onMouseEnter={() => setHovered(true)}
              onMouseLeave={() => setHovered(false)}
              onClick={(event) => {
                if (!definition || !data?.onSelect) return;
                event.stopPropagation();
                data.onSelect(definition);
              }}
              title={revision ? `Revision: ${labelText}` : `Connection: ${labelText}`}
              className={cx(
                "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-caption-2-medium leading-none whitespace-nowrap shadow-xs transition-[border-color,background-color,color,box-shadow] duration-150",
                data?.onSelect ? "cursor-pointer" : "cursor-default",
                invalid
                  ? "border-border-error-default bg-notification-error-background text-notification-error-foreground"
                  : revision
                    ? active
                      ? "border-accent-500 bg-background-primary-default text-accent-600 ring-2 ring-accent-500/20"
                      : "border-dashed border-accent-500/55 bg-background-primary-default text-accent-600"
                    : active
                      ? "border-text-primary bg-background-primary-default text-text-primary ring-2 ring-border-focus-ring/20"
                      : isDefault
                        ? "border-separator-border bg-background-secondary-default text-text-secondary"
                        : "border-separator-border bg-background-primary-default text-text-primary hover:border-border-button-hover",
              )}
            >
              {revision && <RiArrowGoBackLine aria-hidden className="size-2.5 shrink-0" />}
              {!revision && hasCondition && (
                <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-status-purple-text" />
              )}
              <span>{labelText}</span>
            </button>
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
