import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  Background,
  BackgroundVariant,
  ConnectionLineType,
  MiniMap,
  Panel,
  ReactFlow,
  useReactFlow,
  useViewport,
  type OnNodesChange,
  type ReactFlowInstance,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  RiAddLine,
  RiArrowLeftLine,
  RiArrowLeftSLine,
  RiArrowRightSLine,
  RiCheckLine,
  RiDeleteBinLine,
  RiEditLine,
  RiErrorWarningLine,
  RiEyeOffLine,
  RiFocus3Line,
  RiLayoutColumnLine,
  RiLayoutLine,
  RiPlayCircleLine,
  RiSubtractLine,
} from "@remixicon/react";
import { Chip } from "@/components/base/badges/chip";
import { StatusDot } from "@/components/base/badges/status-dot";
import { Button } from "@/components/base/buttons/button";
import { CloseButton } from "@/components/base/buttons/close-button";
import { AlertDialog } from "@/components/base/modal/modal";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { cx } from "@/utils/cx";
import * as icmApi from "../api";
import { readable } from "../fields";
import type {
  ActorProfile,
  EdgeDef,
  NodeDef,
  NodeKind,
  PolicySummary,
  ValidationResponse,
  WorkflowDef,
  WorkflowSummary,
  WorkspaceCatalogDto,
} from "../types";
import {
  BOARD_COLUMN_HEADER_HEIGHT,
  computeVerticalColumnLayout,
  DEFAULT_COLUMN_NAME,
  deriveBoardColumns,
  getColumnWidth,
  isUngroupedColumn,
  looksHorizontal,
  resolveNodeBoardGroup,
  UNGROUPED_COLUMN,
  VERTICAL_NODE_WIDTH,
  VERTICAL_TOP_PADDING,
} from "./boardColumns";
import { ContextPreviewModal } from "./ContextPreviewModal";
import { edgeTypes, flowEdge, flowNode, nodeLabels, nodeTypes, type FlowNode } from "./CustomNodes";
import { EdgeConditionModal } from "./EdgeConditionModal";
import { computeVerticalEdgeRoutes, estimateNodeHeight } from "./edgeRouting";
import { NodeInspector } from "./NodeInspector";
import { NodePaletteMenu } from "./NodePaletteMenu";
import { EditWorkflowDetailsDialog } from "./WorkflowDetailsDialog";

interface AnchorRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

type PaletteTarget =
  | { kind: "column"; column: string; anchor?: AnchorRect }
  | { kind: "afterNode"; nodeId: string; column: string; anchor?: AnchorRect };

function getCanvasRelativeAnchor(el: HTMLElement | undefined, container: HTMLDivElement | null): AnchorRect | undefined {
  if (!el || !container) return undefined;
  const er = el.getBoundingClientRect();
  const cr = container.getBoundingClientRect();
  return {
    left: er.left - cr.left,
    top: er.top - cr.top,
    right: er.right - cr.left,
    bottom: er.bottom - cr.top,
  };
}

function newNode(type: NodeKind["type"], x: number, y: number, boardGroup: string): NodeDef {
  return {
    id: `${type}-${crypto.randomUUID().slice(0, 8)}`,
    name: nodeLabels[type],
    description: "",
    instructions: "",
    instruction_constraints: [],
    kind: type === "join" ? { type, policy: { mode: "all_activated" } } : { type },
    context: { policy_refs: [], mount: [], reference: [], exclude: [], fresh_session: true, drift_policy: "warn_and_continue" },
    participant: type === "task" || type === "approval" ? { kind: "human" } : { kind: "system" },
    profile: "cognitive",
    requires_repo: false,
    targets: [],
    task_policy: { internal_tasks: [] },
    inputs: [],
    outputs: [],
    governance: {
      approval_required: type === "approval",
      approver_roles: [],
      allow_unlisted_ancestor_revision: false,
    },
    board_group: isUngroupedColumn(boardGroup) ? null : boardGroup,
    position_x: x,
    position_y: y,
  }
}

export function BoardColumnsLayer({
  columns,
  colWidth,
  countsByColumn,
  totalNodes,
  busy,
  hasStart,
  paletteTarget,
  readOnly = false,
  onRenameColumn,
  onRemoveColumn,
  onOpenColumnPalette,
  onAddStartNode,
  onCollapseUngrouped,
}: {
  columns: string[];
  colWidth: number;
  countsByColumn: Map<string, number>;
  totalNodes: number;
  busy: boolean;
  hasStart: boolean;
  paletteTarget: PaletteTarget | null;
  readOnly?: boolean;
  onRenameColumn?: (oldName: string, nextName: string) => void;
  onRemoveColumn?: (name: string) => void;
  onOpenColumnPalette?: (column: string, anchorEl?: HTMLElement) => void;
  onAddStartNode?: (column: string) => void;
  onCollapseUngrouped?: () => void;
}) {
  const { x, y, zoom } = useViewport();
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editingValue, setEditingValue] = useState("");
  const scaledWidth = colWidth * zoom;

  function startRename(index: number, current: string) {
    if (busy || readOnly || !onRenameColumn) return;
    setEditingIndex(index);
    setEditingValue(current);
  }

  function commitRename(index: number, current: string) {
    const trimmed = editingValue.trim();
    setEditingIndex(null);
    if (!trimmed || trimmed === current) return;
    onRenameColumn?.(current, trimmed);
  }

  return (
    <>
      {/* Background swimlanes synced horizontally with viewport */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 overflow-hidden"
        style={{ zIndex: 0 }}
      >
        <div
          className="absolute inset-y-0 left-0 flex"
          style={{ transform: `translateX(${x}px)` }}
        >
          {columns.map((column, index) => (
            <div
              key={`${column}-${index}`}
              className={cx(
                "h-full shrink-0 border-e border-separator-border",
                index === 0 && "border-s",
                index % 2 === 1 ? "bg-background-primary-default/35" : "bg-transparent",
              )}
              style={{ width: `${scaledWidth}px` }}
            />
          ))}
        </div>
      </div>

      {/* Empty-workflow Start card synced to x, y, and zoom */}
      {!readOnly && totalNodes === 0 && columns.length > 0 && onAddStartNode && (
        <div
          className="pointer-events-none absolute inset-0 overflow-hidden"
          style={{ zIndex: 5 }}
        >
          <div
            className="pointer-events-auto absolute -translate-x-1/2"
            style={{
              left: `${x + (colWidth / 2) * zoom}px`,
              top: `${y + (BOARD_COLUMN_HEADER_HEIGHT + VERTICAL_TOP_PADDING + 24) * zoom}px`,
            }}
          >
            <div className="flex w-64 flex-col items-center gap-3 rounded-2xl border border-dashed border-border-button-hover bg-background-primary-default/95 px-5 py-5 text-center shadow-xs">
              <div className="grid size-10 place-items-center rounded-xl bg-status-lime-background text-status-lime-text">
                <RiPlayCircleLine aria-hidden className="size-5" />
              </div>
              <div className="flex flex-col gap-0.5">
                <p className="text-body-semibold text-text-primary">Start in {columns[0]}</p>
                <p className="text-caption-1-regular text-text-secondary">
                  Add a Start node, then branch vertically or add more columns.
                </p>
              </div>
              <Button
                size="small"
                leadingIcon={RiAddLine}
                disabled={busy || hasStart}
                onClick={() => onAddStartNode(columns[0])}
              >
                Add Start node
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Sticky top column header bar */}
      <div
        className="pointer-events-auto absolute inset-x-0 top-0 flex border-b border-separator-border bg-background-primary-default"
        style={{ height: `${BOARD_COLUMN_HEADER_HEIGHT}px`, zIndex: 5 }}
      >
        <div className="relative min-w-0 flex-1 overflow-hidden">
          <div
            className="flex h-full items-center"
            style={{ transform: `translateX(${x}px)` }}
          >
            {columns.map((column, index) => {
              const count = countsByColumn.get(column) ?? 0;
              const ungrouped = isUngroupedColumn(column);
              const isEditing = !readOnly && editingIndex === index;
              const canRemove = !readOnly && !ungrouped && Boolean(onRemoveColumn);
              const isPaletteHere = paletteTarget?.kind === "column" && paletteTarget.column === column;
              return (
                <div
                  key={`header-${column}-${index}`}
                  className={cx(
                    "group/col flex h-full shrink-0 items-center justify-between gap-1.5 border-e border-separator-border",
                    scaledWidth < 190 ? "px-1.5" : "px-3",
                    index === 0 && "border-s",
                    ungrouped && "bg-background-secondary-default/60",
                  )}
                  style={{ width: `${scaledWidth}px` }}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    {ungrouped ? (
                      <div
                        title="Default ungrouped column. Nodes here are marked not visible on the board and this column cannot be deleted."
                        className="inline-flex min-w-0 items-center gap-1.5 px-1"
                      >
                        <RiEyeOffLine aria-hidden className="size-3.5 shrink-0 text-foreground-icon-tertiary" />
                        <span className="truncate text-body-2-semibold text-text-secondary">{column}</span>
                        {scaledWidth >= 220 && (
                          <Chip variant="caption" color="neutral" className="rounded-full px-2 py-0.5">
                            Not visible
                          </Chip>
                        )}
                      </div>
                    ) : isEditing ? (
                      <input
                        autoFocus
                        aria-label={`Rename column ${column}`}
                        value={editingValue}
                        onChange={(event) => setEditingValue(event.target.value)}
                        onBlur={() => commitRename(index, column)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") commitRename(index, column);
                          if (event.key === "Escape") setEditingIndex(null);
                        }}
                        className="h-7 w-full min-w-0 rounded-md border border-border-button-active bg-background-primary-default px-2 text-body-2-semibold text-text-primary outline-none focus:ring-2 focus:ring-border-focus-ring"
                      />
                    ) : readOnly ? (
                      <span
                        title={column}
                        className="truncate px-1 py-1 text-body-2-semibold text-text-primary"
                      >
                        {column}
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        title={column}
                        onClick={() => startRename(index, column)}
                        className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1 py-1 text-start transition-colors duration-150 hover:bg-background-secondary-default outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring disabled:cursor-not-allowed"
                      >
                        <span className="truncate text-body-2-semibold text-text-primary">{column}</span>
                        {scaledWidth >= 190 && (
                          <RiEditLine
                            aria-hidden
                            className="size-3 shrink-0 text-foreground-icon-tertiary opacity-0 transition-opacity duration-150 group-hover/col:opacity-100"
                          />
                        )}
                      </button>
                    )}
                    {scaledWidth >= 160 && (
                      <span className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-background-secondary-default px-1.5 text-caption-2-semibold text-text-secondary tabular-nums">
                        {count}
                      </span>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {!readOnly && onOpenColumnPalette && (
                      <button
                        type="button"
                        data-palette-trigger="true"
                        disabled={busy}
                        title={`Add node to ${column}`}
                        aria-label={`Add node to ${column}`}
                        onClick={(event) => onOpenColumnPalette(column, event.currentTarget)}
                        className={cx(
                          "inline-flex size-7 cursor-pointer items-center justify-center rounded-md transition-colors duration-150",
                          "outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                          "disabled:cursor-not-allowed disabled:opacity-50",
                          isPaletteHere
                            ? "bg-text-primary text-background-primary-default"
                            : "text-foreground-icon-secondary hover:bg-background-secondary-default hover:text-text-primary",
                        )}
                      >
                        <RiAddLine aria-hidden className="size-4" />
                      </button>
                    )}
                    {ungrouped && onCollapseUngrouped && (
                      <button
                        type="button"
                        title="Collapse No group"
                        aria-label="Collapse No group"
                        onClick={onCollapseUngrouped}
                        className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-foreground-icon-secondary transition-colors duration-150 hover:bg-background-secondary-default hover:text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                      >
                        <RiArrowLeftSLine aria-hidden className="size-4" />
                      </button>
                    )}
                    {canRemove && (
                      <button
                        type="button"
                        disabled={busy}
                        title={count > 0 ? `Remove column ${column} (moves ${count} ${count === 1 ? "node" : "nodes"} to ${UNGROUPED_COLUMN})` : `Remove column ${column}`}
                        aria-label={`Remove column ${column}`}
                        onClick={() => onRemoveColumn?.(column)}
                        className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-foreground-icon-tertiary transition-colors duration-150 hover:bg-notification-error-background hover:text-text-error-primary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <RiDeleteBinLine aria-hidden className="size-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </>
  );
}

export function CanvasDock({
  busy,
  hasNodes,
  onAutoLayout,
  onAddColumn,
  canvasRef,
  columnsCount,
  colWidth,
  minZoom,
  maxZoom,
  inspectorOpen,
  readOnly = false,
}: {
  busy: boolean;
  hasNodes: boolean;
  onAutoLayout?: () => void;
  onAddColumn?: () => void;
  canvasRef: { current: HTMLDivElement | null };
  columnsCount: number;
  colWidth: number;
  minZoom: number;
  maxZoom: number;
  inspectorOpen: boolean;
  readOnly?: boolean;
}) {
  const { zoomIn, zoomOut, getNodes, setViewport } = useReactFlow();
  const { zoom } = useViewport();
  const percent = `${Math.round(zoom * 100)}%`;

  function handleFit() {
    const el = canvasRef.current;
    if (!el) return;
    const width = el.clientWidth;
    const height = el.clientHeight;
    const topInset = BOARD_COLUMN_HEADER_HEIGHT + 24;
    const bottomInset = 92;
    const availableW = Math.max(width - 44, 200);
    const availableH = Math.max(height - topInset - bottomInset, 200);

    const nodes = getNodes();
    if (nodes.length === 0) {
      void setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 200 });
      return;
    }

    const totalBoardW = Math.max(columnsCount * colWidth, 1);
    let minY = Infinity;
    let maxY = -Infinity;
    for (const node of nodes) {
      const nh = node.measured?.height ?? 72;
      minY = Math.min(minY, node.position.y);
      maxY = Math.max(maxY, node.position.y + nh);
    }

    const contentH = Math.max(maxY - minY, 1);
    const fitH = availableH / contentH;
    const fitW = availableW / totalBoardW;
    // Never zoom out past the last column edge (minZoom).
    const nextZoom = Math.min(1, Math.max(minZoom, Math.min(fitW, fitH)));
    const nextY = topInset - minY * nextZoom;
    void setViewport({ x: 0, y: nextY, zoom: nextZoom }, { duration: 220 });
  }

  return (
    <Panel position={inspectorOpen ? "bottom-left" : "bottom-center"} className={cx("mb-4", inspectorOpen && "ms-4")}>
      <div className="relative flex items-center gap-1 rounded-2xl border border-separator-border bg-background-primary-default p-1.5 shadow-sm">
        {!readOnly && onAddColumn && (
          <button
            type="button"
            disabled={busy}
            title="Add a new board column"
            aria-label="Add board column"
            onClick={onAddColumn}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border-button-default bg-background-primary-default px-2.5 text-body-2-medium whitespace-nowrap text-text-primary transition-colors duration-150 hover:border-border-button-hover hover:bg-background-secondary-default outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RiLayoutColumnLine aria-hidden className="size-4 text-foreground-icon-secondary" />
            Add column
          </button>
        )}

        {!readOnly && hasNodes && onAutoLayout && (
          <>
            <span aria-hidden className="mx-0.5 h-5 w-px bg-separator-border" />
            <button
              type="button"
              disabled={busy}
              onClick={onAutoLayout}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border-button-default bg-background-primary-default px-2.5 text-body-2-medium whitespace-nowrap text-text-primary transition-colors duration-150 hover:border-border-button-hover hover:bg-background-secondary-default outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RiLayoutLine aria-hidden className="size-4 text-foreground-icon-secondary" />
              Auto-layout
            </button>
            <span aria-hidden className="mx-0.5 h-5 w-px bg-separator-border" />
          </>
        )}

        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="Zoom out"
            disabled={zoom <= minZoom + 0.005}
            onClick={() => void zoomOut({ duration: 160 })}
            className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg border border-border-button-default bg-background-primary-default text-foreground-icon-secondary transition-colors duration-150 hover:border-border-button-hover hover:bg-background-secondary-default hover:text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring disabled:cursor-not-allowed disabled:opacity-40"
          >
            <RiSubtractLine aria-hidden className="size-4" />
          </button>
          <span className="w-11 text-center text-body-2-medium text-text-secondary tabular-nums select-none">
            {percent}
          </span>
          <button
            type="button"
            aria-label="Zoom in"
            disabled={zoom >= maxZoom - 0.005}
            onClick={() => void zoomIn({ duration: 160 })}
            className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg border border-border-button-default bg-background-primary-default text-foreground-icon-secondary transition-colors duration-150 hover:border-border-button-hover hover:bg-background-secondary-default hover:text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring disabled:cursor-not-allowed disabled:opacity-40"
          >
            <RiAddLine aria-hidden className="size-4" />
          </button>
        </div>

        <span aria-hidden className="mx-0.5 h-5 w-px bg-separator-border" />

        <button
          type="button"
          aria-label="Fit workflow to view"
          onClick={handleFit}
          className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border-button-default bg-background-primary-default px-2.5 text-body-2-medium whitespace-nowrap text-text-primary transition-colors duration-150 hover:border-border-button-hover hover:bg-background-secondary-default outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
        >
          <RiFocus3Line aria-hidden className="size-4 text-foreground-icon-secondary" />
          Fit
        </button>
      </div>
    </Panel>
  );
}

export function WorkflowEditor({ workspaceId, initialWorkflow, summary, onBack, onDirtyChange }: {
  workspaceId: string; initialWorkflow: WorkflowDef; summary?: WorkflowSummary; onBack: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [policies, setPolicies] = useState<PolicySummary[]>([]);
  const [actors, setActors] = useState<ActorProfile[]>([]);
  const [catalog, setCatalog] = useState<WorkspaceCatalogDto | null>(null);
  const [draft, setDraft] = useState(initialWorkflow);
  const [columnOrder, setColumnOrder] = useState<string[]>(() => (
    deriveBoardColumns(initialWorkflow.nodes, initialWorkflow.edges)
  ));
  const [showUngrouped, setShowUngrouped] = useState(false);
  const [ungroupedCollapsed, setUngroupedCollapsed] = useState(() => {
    const initialCols = deriveBoardColumns(initialWorkflow.nodes, initialWorkflow.edges);
    const hasNamed = initialCols.some((name) => !isUngroupedColumn(name));
    const hasUngroupedWork = initialWorkflow.nodes.some(
      (node) => (node.kind.type === "task" || node.kind.type === "approval") && !node.board_group?.trim(),
    );
    return hasNamed && !hasUngroupedWork;
  });
  const [columnToRemove, setColumnToRemove] = useState<string | null>(null);
  const [canvasWidth, setCanvasWidth] = useState<number | null>(null);
  const [dirty, setDirty] = useState(false);
  const [hasDraft, setHasDraft] = useState(summary?.has_draft ?? true);
  const [latestVersion, setLatestVersion] = useState(summary?.latest_version ?? initialWorkflow.version);
  const [editingDetails, setEditingDetails] = useState(false);
  const [paletteTarget, setPaletteTarget] = useState<PaletteTarget | null>(null);
  const [issuesVisible, setIssuesVisible] = useState(true);
  const [validation, setValidation] = useState<ValidationResponse | null>(null);
  const [nodeId, setNodeId] = useState<string | null>(null);
  const [edgeEdit, setEdgeEdit] = useState<EdgeDef | null>(null);
  const [preview, setPreview] = useState<NodeDef | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [useAutoVertical, setUseAutoVertical] = useState(() => looksHorizontal(initialWorkflow.nodes));
  const [measuredSizes, setMeasuredSizes] = useState<Record<string, { width: number; height: number }>>({});
  const flow = useRef<ReactFlowInstance<FlowNode> | null>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const issueFade = useScrollFade();

  const allColumns = useMemo(
    () => deriveBoardColumns(draft.nodes, draft.edges, columnOrder, showUngrouped),
    [draft.nodes, draft.edges, columnOrder, showUngrouped],
  );
  const hasNamedColumns = allColumns.some((name) => !isUngroupedColumn(name));
  const canCollapseUngrouped = hasNamedColumns;
  const isUngroupedCollapsed = canCollapseUngrouped && ungroupedCollapsed;
  const columns = useMemo(
    () => (isUngroupedCollapsed ? allColumns.filter((name) => !isUngroupedColumn(name)) : allColumns),
    [allColumns, isUngroupedCollapsed],
  );
  const effectiveCanvasWidth = canvasWidth ?? 1200;
  const colWidth = getColumnWidth(Math.max(effectiveCanvasWidth, 640), columns.length);
  const totalBoardWidth = Math.max(columns.length * colWidth, 1);
  const availableCanvasWidth = Math.max(effectiveCanvasWidth, 1);
  const minZoomByColumns = Math.min(1, availableCanvasWidth / totalBoardWidth);
  const maxZoomByColumn = Math.max(1, availableCanvasWidth / Math.max(colWidth, 1));
  const maxBoardPanX = totalBoardWidth;

  const nodeGroupMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const node of draft.nodes) {
      map.set(node.id, resolveNodeBoardGroup(node, draft.nodes, draft.edges, allColumns));
    }
    return map;
  }, [draft.nodes, draft.edges, allColumns]);

  const countsByColumn = useMemo(() => {
    const counts = new Map<string, number>();
    for (const column of allColumns) counts.set(column, 0);
    for (const group of nodeGroupMap.values()) {
      counts.set(group, (counts.get(group) ?? 0) + 1);
    }
    return counts;
  }, [allColumns, nodeGroupMap]);
  const ungroupedCount = countsByColumn.get(UNGROUPED_COLUMN) ?? 0;

  const visibleNodeList = useMemo(
    () => (isUngroupedCollapsed
      ? draft.nodes.filter((node) => !isUngroupedColumn(nodeGroupMap.get(node.id) ?? ""))
      : draft.nodes),
    [draft.nodes, isUngroupedCollapsed, nodeGroupMap],
  );
  const visibleNodeIds = useMemo(() => new Set(visibleNodeList.map((node) => node.id)), [visibleNodeList]);
  const visibleEdgeList = useMemo(
    () => draft.edges.filter((edge) => visibleNodeIds.has(edge.from) && visibleNodeIds.has(edge.to)),
    [draft.edges, visibleNodeIds],
  );

  const visualPositions = useMemo(() => {
    if (!useAutoVertical) return null;
    return computeVerticalColumnLayout(draft.nodes, draft.edges, columns, colWidth);
  }, [useAutoVertical, draft.nodes, draft.edges, columns, colWidth]);

  const selectedNode = draft.nodes.find(({ id }) => id === nodeId);

  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const measure = () => {
      if (el.clientWidth > 0) setCanvasWidth(el.clientWidth);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    let active = true;
    const isGlobalOnly = !workspaceId || workspaceId === "__global__";
    Promise.allSettled([
      icmApi.listPolicies(isGlobalOnly ? "__global__" : workspaceId),
      isGlobalOnly ? Promise.resolve({ actors: [] }) : icmApi.getActors(workspaceId),
      isGlobalOnly ? Promise.resolve(null) : icmApi.getWorkspaceCatalog(workspaceId),
    ]).then(([contextPolicies, directory, wsCatalog]) => {
      if (!active) return;
      if (contextPolicies.status === "fulfilled") setPolicies(contextPolicies.value);
      if (directory.status === "fulfilled") setActors(directory.value.actors);
      if (wsCatalog.status === "fulfilled") setCatalog(wsCatalog.value);
      const failures = [contextPolicies, directory].filter((result) => result.status === "rejected");
      if (failures.length) setError(failures.map((result) => String(result.reason)).join("\n"));
    });
    return () => { active = false; };
  }, [workspaceId]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => () => {
    onDirtyChange?.(false);
  }, [onDirtyChange]);

  function materializeVisualPositions(current: WorkflowDef): WorkflowDef {
    if (!visualPositions) return current;
    return {
      ...current,
      nodes: current.nodes.map((node) => {
        const pos = visualPositions.get(node.id);
        return pos ? { ...node, position_x: pos.x, position_y: pos.y } : node;
      }),
    }
  }

  async function runAction(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function updateDraft(update: (current: WorkflowDef) => WorkflowDef, affectsValidation = true) {
    setDraft(update);
    setDirty(true);
    setNotice("");
    if (affectsValidation) setValidation(null);
  }

  async function persist(current: WorkflowDef) {
    const saved = await icmApi.saveWorkflowDraft(workspaceId, current.scope, current.id, current);
    setDraft(saved);
    setDirty(false);
    setHasDraft(true);
    return saved;
  }

  async function validate(current: WorkflowDef) {
    const result = await icmApi.validateWorkflow(workspaceId, current.scope, current.id, current);
    setValidation(result);
    setIssuesVisible(result.issues.length > 0);
    if (result.valid && result.issues.length === 0) setNotice("Valid");
    return result.valid;
  }

  function addColumn() {
    const namedCount = allColumns.filter((name) => !isUngroupedColumn(name)).length;
    let index = namedCount + 1;
    let candidate = `Stage ${index}`;
    while (allColumns.includes(candidate)) {
      index += 1;
      candidate = `Stage ${index}`;
    }
    setColumnOrder((prev) => [...deriveBoardColumns(draft.nodes, draft.edges, prev, showUngrouped), candidate]);
    if (namedCount === 0) {
      const hasUngroupedWork = draft.nodes.some(
        (node) => (node.kind.type === "task" || node.kind.type === "approval") && !node.board_group?.trim(),
      );
      if (!hasUngroupedWork) setUngroupedCollapsed(true);
    }
    setUseAutoVertical(true);
    if (columns.length >= 3) {
      window.setTimeout(() => {
        const nextWidth = getColumnWidth(Math.max(effectiveCanvasWidth - 44, 640), columns.length + 1);
        void flow.current?.setViewport({
          x: Math.min(0, availableCanvasWidth - (columns.length + 1) * nextWidth),
          y: 0,
          zoom: 1,
        }, { duration: 220 });
      }, 40);
    }
  }

  function renameColumn(oldName: string, nextName: string) {
    if (isUngroupedColumn(oldName)) return;
    if (isUngroupedColumn(nextName)) {
      setError(`"${UNGROUPED_COLUMN}" is reserved for ungrouped nodes.`);
      return;
    }
    if (columns.includes(nextName)) {
      setError(`A column named "${nextName}" already exists.`);
      return;
    }
    setColumnOrder(columns.map((name) => name === oldName ? nextName : name));
    const affected = draft.nodes.some((node) => node.board_group?.trim() === oldName);
    if (affected) {
      updateDraft((current) => ({
        ...current,
        nodes: current.nodes.map((node) => (
          node.board_group?.trim() === oldName ? { ...node, board_group: nextName } : node
        )),
      }), false);
    }
  }

  function performRemoveColumn(name: string) {
    if (isUngroupedColumn(name)) return;
    const assignedNodes = draft.nodes.filter((node) => nodeGroupMap.get(node.id) === name);
    const hasNodes = assignedNodes.length > 0;
    const explicitNodes = draft.nodes.some((node) => node.board_group?.trim() === name);

    setColumnOrder(columns.filter((column) => column !== name && !isUngroupedColumn(column)));
    if (hasNodes) {
      setShowUngrouped(true);
      setUngroupedCollapsed(false);
      setUseAutoVertical(true);
    }
    if (explicitNodes) {
      updateDraft((current) => ({
        ...current,
        nodes: current.nodes.map((node) => (
          node.board_group?.trim() === name ? { ...node, board_group: null } : node
        )),
      }), false);
    }
    setColumnToRemove(null);
  }

  function removeColumn(name: string) {
    if (isUngroupedColumn(name)) return;
    const count = countsByColumn.get(name) ?? 0;
    if (count > 0) {
      setColumnToRemove(name);
      return;
    }
    performRemoveColumn(name);
  }

  function getNodeDisplayPosition(node: NodeDef) {
    return visualPositions?.get(node.id) ?? { x: node.position_x, y: node.position_y };
  }

  function getNodeSize(node: NodeDef) {
    return measuredSizes[node.id] ?? { width: VERTICAL_NODE_WIDTH, height: estimateNodeHeight(node, true) };
  }

  function addNode(type: NodeKind["type"], explicitTarget?: PaletteTarget) {
    const target = explicitTarget ?? paletteTarget ?? { kind: "column", column: columns[0] ?? DEFAULT_COLUMN_NAME };
    const targetColumn = target.column;
    const colIdx = Math.max(0, columns.indexOf(targetColumn));

    let x = colIdx * colWidth + (colWidth - VERTICAL_NODE_WIDTH) / 2;
    let y = BOARD_COLUMN_HEADER_HEIGHT + VERTICAL_TOP_PADDING;

    if (target.kind === "afterNode") {
      const source = draft.nodes.find((node) => node.id === target.nodeId);
      if (source) {
        const sp = getNodeDisplayPosition(source);
        x = sp.x;
        y = sp.y + getNodeSize(source).height + 64;
      }
    } else {
      const inCol = draft.nodes.filter((node) => nodeGroupMap.get(node.id) === targetColumn);
      if (inCol.length > 0) {
        y = Math.max(...inCol.map((node) => getNodeDisplayPosition(node).y + getNodeSize(node).height)) + 64;
      }
    }

    const node = newNode(type, x, y, targetColumn);
    while (draft.nodes.some((existing) => {
      const ep = getNodeDisplayPosition(existing);
      return Math.abs(ep.x - node.position_x) < 120 && Math.abs(ep.y - node.position_y) < 88;
    })) {
      node.position_y += 108;
    }

    updateDraft((current) => {
      const base = materializeVisualPositions(current);
      const nextEdges = target.kind === "afterNode"
        ? [
          ...base.edges,
          {
            id: `edge-${crypto.randomUUID().slice(0, 8)}`,
            from: target.nodeId,
            to: node.id,
            kind: "forward" as const,
            priority: 0,
            is_default: false,
          },
        ]
        : base.edges;
      return { ...base, nodes: [...base.nodes, node], edges: nextEdges };
    });

    setUseAutoVertical(false);
    setNodeId(node.id);
    setPaletteTarget(null);
  }

  const onNodesChange: OnNodesChange<FlowNode> = (changes) => {
    let nextSizes: Record<string, { width: number; height: number }> | null = null;
    for (const change of changes) {
      if (change.type === "dimensions" && change.dimensions && change.dimensions.width > 0 && change.dimensions.height > 0) {
        const prev = measuredSizes[change.id];
        const w = Math.round(change.dimensions.width);
        const h = Math.round(change.dimensions.height);
        if (!prev || Math.abs(prev.width - w) > 1 || Math.abs(prev.height - h) > 1) {
          if (!nextSizes) nextSizes = { ...measuredSizes };
          nextSizes[change.id] = { width: w, height: h };
        }
      }
    }
    if (nextSizes) setMeasuredSizes(nextSizes);

    if (busy) return;
    const positions = new Map(
      [...changes].flatMap((change) => (
        change.type === "position" && change.position ? [[change.id, change.position] as const] : []
      )),
    );
    if (!positions.size) return;
    setUseAutoVertical(false);
    updateDraft((current) => {
      const base = materializeVisualPositions(current);
      return {
        ...base,
        nodes: base.nodes.map((node) => {
          const position = positions.get(node.id);
          return position ? { ...node, position_x: position.x, position_y: position.y } : node;
        }),
      }
    }, false);
  }

  function handleNodeDragStop(_: unknown, draggedNode: FlowNode) {
    if (busy) return;
    const centerX = draggedNode.position.x + VERTICAL_NODE_WIDTH / 2;
    const colIdx = Math.max(0, Math.min(columns.length - 1, Math.floor(centerX / colWidth)));
    const targetColumn = columns[colIdx];
    const nextGroup = isUngroupedColumn(targetColumn) ? null : targetColumn;
    const current = draft.nodes.find((node) => node.id === draggedNode.id);
    if (!current || (current.board_group?.trim() || null) === nextGroup) return;
    updateDraft((prev) => ({
      ...prev,
      nodes: prev.nodes.map((node) => (
        node.id === draggedNode.id ? { ...node, board_group: nextGroup } : node
      )),
    }), false);
  }

  function autoLayout() {
    const positions = computeVerticalColumnLayout(draft.nodes, draft.edges, columns, colWidth);
    updateDraft(
      (current) => ({
        ...current,
        nodes: current.nodes.map((node) => {
          const p = positions.get(node.id);
          return p ? { ...node, position_x: p.x, position_y: p.y } : node;
        }),
      }),
      false,
    );
    setUseAutoVertical(false);
    window.setTimeout(() => void flow.current?.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 220 }), 30);
  }

  function focusNode(id: string) {
    setNodeId(id);
    const node = flow.current?.getNode(id);
    if (node) void flow.current?.fitView({ nodes: [node], minZoom: 0.75, maxZoom: 1.05, duration: 180 });
  }

  const issues = validation?.issues ?? [];
  const errorCount = issues.filter((issue) => issue.severity === "error").length;
  const nextVersion = latestVersion + 1;
  const isGlobal = draft.scope === "global";
  const scopeMeta = `${isGlobal ? "Global" : workspaceId} · ${latestVersion > 0 ? `v${latestVersion}` : "Draft only"}`;
  const branchMetaByNode = useMemo(() => {
    const map = new Map<string, { outgoingForward: number; hasDefault: boolean; incomingForward: number }>();
    const ensure = (id: string) => {
      let entry = map.get(id);
      if (!entry) {
        entry = { outgoingForward: 0, hasDefault: false, incomingForward: 0 };
        map.set(id, entry);
      }
      return entry;
    };
    for (const edge of draft.edges) {
      if (edge.kind !== "forward") continue;
      const from = ensure(edge.from);
      from.outgoingForward += 1;
      if (edge.is_default) from.hasDefault = true;
      ensure(edge.to).incomingForward += 1;
    }
    return map;
  }, [draft.edges]);

  const hasStart = draft.nodes.some((node) => node.kind.type === "start");

  const edgeRoutes = useMemo(
    () => computeVerticalEdgeRoutes(
      visibleNodeList,
      visibleEdgeList,
      (node) => visualPositions?.get(node.id) ?? { x: node.position_x, y: node.position_y },
      (node) => measuredSizes[node.id] ?? { width: VERTICAL_NODE_WIDTH, height: estimateNodeHeight(node, true) },
    ),
    [visibleNodeList, visibleEdgeList, visualPositions, measuredSizes],
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-background-full text-text-primary">
      {/* Desktop-only screen notice */}
      <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center lg:hidden">
        <div className="grid size-12 place-items-center rounded-2xl bg-background-secondary-default text-foreground-icon-secondary">
          <RiLayoutColumnLine aria-hidden className="size-6" />
        </div>
        <div className="flex max-w-sm flex-col gap-1">
          <h2 className="text-title-3-semibold text-text-primary">Workflow Editor requires a desktop screen</h2>
          <p className="text-body-regular text-text-secondary">
            Expand your browser window to at least 1024px wide to edit board columns and vertical workflow connections.
          </p>
        </div>
        <Button variant="secondary" leadingIcon={RiArrowLeftLine} onClick={() => dirty ? setConfirm(true) : onBack()}>
          Back to workflows
        </Button>
      </div>

      {/* Desktop editor shell */}
      <div className="hidden h-full min-h-0 flex-col lg:flex">
        <header className="flex min-h-14 shrink-0 items-center gap-3 border-b border-separator-border bg-background-primary-default px-4 py-2">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => dirty ? setConfirm(true) : onBack()}
              aria-label="Back to workflows"
              className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-body-2-medium text-text-secondary transition-colors duration-150 hover:bg-background-secondary-default hover:text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RiArrowLeftLine aria-hidden className="size-4 rtl:rotate-180" />
              <span>Workflows</span>
            </button>

            <span aria-hidden className="h-5 w-px shrink-0 bg-separator-border" />

            <div className="flex min-w-0 flex-1 items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setEditingDetails(true)}
                aria-label={`Edit details for ${draft.name}`}
                title={draft.description ? `${draft.name} — ${draft.description}` : "Edit workflow details"}
                className="group inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-lg px-1.5 py-1 text-start transition-colors duration-150 hover:bg-background-secondary-default outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring disabled:cursor-not-allowed disabled:opacity-60"
              >
                <h2 className="truncate text-headline-semibold text-text-primary">{draft.name}</h2>
                <RiEditLine aria-hidden className="size-3.5 shrink-0 text-foreground-icon-tertiary transition-colors duration-150 group-hover:text-text-primary" />
              </button>

              <span className="inline-flex shrink-0 items-center rounded-full bg-background-secondary-default px-2.5 py-0.5 text-caption-1-medium text-text-secondary">
                {scopeMeta}
              </span>

              {dirty && (
                <Chip variant="caption" color="yellow" className="gap-1 rounded-full px-2.5 py-0.5">
                  <StatusDot color="yellow" halo={false} />
                  Unsaved
                </Chip>
              )}
            </div>
          </div>

          <div className="ms-auto flex shrink-0 items-center gap-2">
            {notice && !error && (
              <span role="status" className="inline-flex items-center gap-1 text-caption-1-medium text-status-lime-text">
                <RiCheckLine aria-hidden className="size-3.5" />
                {notice}
              </span>
            )}
            {validation && !issuesVisible && issues.length > 0 && (
              <button
                type="button"
                onClick={() => setIssuesVisible(true)}
                className={cx(
                  "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-caption-1-semibold transition-colors duration-150",
                  "outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                  errorCount > 0
                    ? "border-border-error-default bg-notification-error-background text-notification-error-foreground"
                    : "border-separator-border bg-status-yellow-background text-status-yellow-text",
                )}
              >
                <RiErrorWarningLine aria-hidden className="size-3.5" />
                {issues.length}
              </button>
            )}
            <Button
              variant="secondary"
              size="small"
              disabled={busy}
              onClick={() => void runAction(async () => { await validate(draft); })}
            >
              Validate
            </Button>
            <Button
              variant="secondary"
              size="small"
              disabled={busy || !dirty}
              onClick={() => void runAction(async () => { await persist(draft); setNotice("Saved"); })}
            >
              Save draft
            </Button>
            <Button
              size="small"
              disabled={busy || validation?.valid === false}
              onClick={() => {
                void runAction(async () => {
                  if (!await validate(draft)) return;
                  if (dirty || !hasDraft) await persist(draft);
                  const published = await icmApi.publishWorkflow(workspaceId, draft.scope, draft.id);
                  setDraft(published);
                  setLatestVersion(published.version);
                  setHasDraft(false);
                  setNotice(`Published v${published.version}`);
                });
              }}
            >
              Publish v{nextVersion}
            </Button>
          </div>
        </header>

        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          {isUngroupedCollapsed && (
            <button
              type="button"
              title="Expand No group column"
              aria-label={`Expand No group (${ungroupedCount})`}
              onClick={() => {
                setUngroupedCollapsed(false);
                if (!dirty) setUseAutoVertical(true);
              }}
              className="flex w-11 shrink-0 cursor-pointer flex-col items-center gap-3 border-e border-separator-border bg-background-primary-default py-3 text-text-secondary transition-colors duration-150 hover:bg-background-secondary-default hover:text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-border-focus-ring"
            >
              <RiArrowRightSLine aria-hidden className="size-4 shrink-0" />
              <RiEyeOffLine aria-hidden className="size-3.5 shrink-0 text-foreground-icon-tertiary" />
              {ungroupedCount > 0 && (
                <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-background-tertiary-default px-1 text-caption-2-semibold text-text-primary tabular-nums">
                  {ungroupedCount}
                </span>
              )}
              <span
                className="select-none text-caption-1-semibold tracking-wide text-text-tertiary"
                style={{ writingMode: "vertical-rl", transform: "rotate(180deg)" }}
              >
                {UNGROUPED_COLUMN}
              </span>
            </button>
          )}
          <div ref={canvas} className="relative min-w-0 flex-1">
            {canvasWidth !== null && (
            <ReactFlow<FlowNode>
              className="!bg-background-secondary-default [&_.react-flow__attribution]:!bg-transparent [&_.react-flow__attribution]:!text-text-tertiary [&_.react-flow__attribution]:!opacity-55 [&_.react-flow__attribution_a]:!text-text-tertiary"
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              connectionLineType={ConnectionLineType.SmoothStep}
              defaultViewport={{ x: 0, y: 0, zoom: 1 }}
              minZoom={minZoomByColumns}
              maxZoom={maxZoomByColumn}
              translateExtent={[[0, -160], [maxBoardPanX, 4000]]}
              onInit={(instance) => { flow.current = instance; }}
              nodes={visibleNodeList.map((node) => {
                const pos = getNodeDisplayPosition(node);
                const group = nodeGroupMap.get(node.id) ?? columns[0] ?? DEFAULT_COLUMN_NAME;
                return {
                  ...flowNode(
                    { ...node, position_x: pos.x, position_y: pos.y },
                    {
                      compact: true,
                      orientation: "vertical",
                      invalid: issues.some((issue) => issue.severity === "error" && issue.node_id === node.id),
                      branchMeta: branchMetaByNode.get(node.id),
                      quickAddOpen: paletteTarget?.kind === "afterNode" && paletteTarget.nodeId === node.id,
                      onQuickAdd: (sourceNodeId, anchorEl) => {
                        const anchor = getCanvasRelativeAnchor(anchorEl, canvas.current);
                        setPaletteTarget((prev) => (
                          prev?.kind === "afterNode" && prev.nodeId === sourceNodeId
                            ? null
                            : { kind: "afterNode", nodeId: sourceNodeId, column: group, anchor }
                        ));
                      },
                    },
                  ),
                  selected: node.id === nodeId,
                }
              })}
              edges={visibleEdgeList.map((edge) => flowEdge(
                edge,
                undefined,
                edgeEdit?.id === edge.id,
                issues.some((issue) => issue.severity === "error" && issue.edge_id === edge.id),
                edgeRoutes.get(edge.id),
                (selected) => { if (!busy) setEdgeEdit(selected); },
              ))}
              onNodesChange={onNodesChange}
              onNodeDragStop={handleNodeDragStop}
              onNodeClick={(_, node) => {
                setNodeId(node.id);
                setPaletteTarget(null);
              }}
              onNodeDoubleClick={(_, node) => focusNode(node.id)}
              onPaneClick={() => {
                setNodeId(null);
                setPaletteTarget(null);
              }}
              onEdgeClick={(_, edge) => {
                if (!busy) setEdgeEdit(draft.edges.find(({ id }) => id === edge.id) ?? null);
              }}
              onConnect={({ source, target }) => {
                if (!busy && source && target && source !== target) {
                  setEdgeEdit({ id: `edge-${crypto.randomUUID().slice(0, 8)}`, from: source, to: target, kind: "forward", priority: 0, is_default: false });
                }
              }}
              nodesDraggable={!busy}
              nodesConnectable={!busy}
              edgesReconnectable={false}
              deleteKeyCode={null}
              connectionLineStyle={{ stroke: "var(--color-text-tertiary)", strokeWidth: 1.5 }}
            >
              <Background
                variant={BackgroundVariant.Dots}
                gap={20}
                size={1.25}
                bgColor="var(--color-background-secondary-default)"
                color="var(--color-separator-border-strong)"
              />

              <BoardColumnsLayer
                columns={columns}
                colWidth={colWidth}
                countsByColumn={countsByColumn}
                totalNodes={draft.nodes.length}
                busy={busy}
                hasStart={hasStart}
                paletteTarget={paletteTarget}
                onRenameColumn={renameColumn}
                onRemoveColumn={removeColumn}
                onOpenColumnPalette={(column, anchorEl) => {
                  const anchor = getCanvasRelativeAnchor(anchorEl, canvas.current);
                  setPaletteTarget((prev) => (
                    prev?.kind === "column" && prev.column === column ? null : { kind: "column", column, anchor }
                  ));
                }}
                onAddStartNode={(column) => addNode("start", { kind: "column", column })}
                onCollapseUngrouped={canCollapseUngrouped ? () => {
                  setUngroupedCollapsed(true);
                  if (!dirty) setUseAutoVertical(true);
                } : undefined}
              />

              <CanvasDock
                busy={busy}
                hasNodes={draft.nodes.length > 0}
                canvasRef={canvas}
                columnsCount={columns.length}
                colWidth={colWidth}
                minZoom={minZoomByColumns}
                maxZoom={maxZoomByColumn}
                inspectorOpen={Boolean(selectedNode)}
                onAutoLayout={autoLayout}
                onAddColumn={addColumn}
              />

              {(error || (validation && issuesVisible && issues.length > 0)) && (
                <Panel position="top-right" className="mt-14 flex w-full max-w-sm flex-col gap-2">
                  {error && (
                    <div className="flex items-start gap-2 rounded-xl border border-border-error-default bg-notification-error-background p-3 shadow-sm">
                      <p role="alert" className="min-w-0 flex-1 text-body-2-regular text-notification-error-foreground">{error}</p>
                      <CloseButton size="xs" aria-label="Dismiss error" onClick={() => setError("")} />
                    </div>
                  )}
                  {validation && issuesVisible && issues.length > 0 && (
                    <section
                      aria-label="Validation issues"
                      className="flex flex-col gap-2 rounded-xl border border-separator-border bg-background-primary-default p-3 shadow-sm"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <RiErrorWarningLine aria-hidden className={cx("size-4 shrink-0", errorCount > 0 ? "text-text-error-primary" : "text-status-yellow-text")} />
                          <span role="status" className="text-body-2-semibold text-text-primary">
                            {issues.length} validation {issues.length === 1 ? "issue" : "issues"}
                          </span>
                        </div>
                        <CloseButton size="xs" aria-label="Dismiss validation issues" onClick={() => setIssuesVisible(false)} />
                      </div>
                      <div className="relative">
                        <ul onScroll={issueFade.onScroll} className="flex max-h-48 flex-col gap-1.5 overflow-y-auto pe-1">
                          {issues.map((issue, index) => {
                            const edge = draft.edges.find(({ id }) => id === issue.edge_id);
                            const clickable = Boolean(edge || issue.node_id);
                            return (
                              <li key={index} className="flex items-start gap-2 rounded-lg bg-background-secondary-default p-2 text-body-2-regular">
                                <Chip variant="caption" color={issue.severity === "error" ? "rose" : "yellow"} className="shrink-0 rounded-full px-2">
                                  {readable(issue.severity)}
                                </Chip>
                                {clickable ? (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => {
                                      if (edge) setEdgeEdit(edge);
                                      else if (issue.node_id) focusNode(issue.node_id);
                                    }}
                                    className="cursor-pointer text-start text-caption-1-medium text-text-primary hover:underline outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                                  >
                                    {issue.message}
                                  </button>
                                ) : (
                                  <span className="text-caption-1-regular text-text-secondary">{issue.message}</span>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                        <ScrollFade progress={issueFade.progress} surfaceClassName="from-background-primary-default" />
                      </div>
                    </section>
                  )}
                </Panel>
              )}

              {!selectedNode && draft.nodes.length > 5 && (
                <MiniMap
                  pannable
                  zoomable
                  bgColor="var(--color-background-primary-default)"
                  nodeColor="var(--color-border-button-default)"
                  nodeStrokeColor="var(--color-border-button-hover)"
                  nodeBorderRadius={4}
                  maskColor="color-mix(in srgb, var(--color-background-secondary-default) 55%, transparent)"
                  maskStrokeColor="var(--color-text-tertiary)"
                  maskStrokeWidth={1.25}
                  style={{ width: 148, height: 92 }}
                  className="!overflow-hidden !rounded-xl !border !border-separator-border !shadow-sm"
                />
              )}
            </ReactFlow>
            )}
            {paletteTarget && (() => {
              const menuW = 320;
              const containerW = canvas.current?.clientWidth ?? effectiveCanvasWidth;
              const containerH = canvas.current?.clientHeight ?? 700;
              const estMenuH = Math.min(520, containerH - 24);
              const anchor = paletteTarget.anchor;
              const style: CSSProperties = { position: "absolute", zIndex: 30 };

              if (paletteTarget.kind === "column") {
                style.left = anchor
                  ? Math.max(12, Math.min(anchor.right - menuW, containerW - menuW - 12))
                  : 16;
                style.top = anchor ? Math.min(anchor.bottom + 8, Math.max(12, containerH - estMenuH - 12)) : BOARD_COLUMN_HEADER_HEIGHT + 12;
              } else {
                const preferLeft = anchor ? anchor.right + 12 : containerW / 2 - menuW / 2;
                style.left = anchor && preferLeft + menuW + 12 <= containerW
                  ? preferLeft
                  : anchor
                    ? Math.max(12, Math.min(anchor.left - menuW / 2, containerW - menuW - 12))
                    : 16;
                const preferTop = anchor ? anchor.top - 16 : 80;
                style.top = Math.max(BOARD_COLUMN_HEADER_HEIGHT + 12, Math.min(preferTop, containerH - estMenuH - 12));
              }

              const sourceNode = paletteTarget.kind === "afterNode"
                ? draft.nodes.find((node) => node.id === paletteTarget.nodeId)
                : null;
              const title = paletteTarget.kind === "column"
                ? `Add to ${paletteTarget.column}`
                : "Add next step";
              const subtitle = paletteTarget.kind === "afterNode" && sourceNode
                ? `Connects from ${sourceNode.name} · ${paletteTarget.column}`
                : paletteTarget.kind === "column"
                  ? (isUngroupedColumn(paletteTarget.column) ? "Hidden from board view" : "Places step in this column")
                  : "Pick a step or flow control node";

              return (
                <div style={style}>
                  <NodePaletteMenu
                    busy={busy}
                    hasStart={hasStart}
                    title={title}
                    subtitle={subtitle}
                    onSelect={(type) => addNode(type)}
                    onClose={() => setPaletteTarget(null)}
                  />
                </div>
              );
            })()}
          </div>

          {selectedNode && (
            <div
              inert={busy}
              className="absolute inset-y-0 end-0 z-20 flex min-h-0 w-[580px] max-w-[calc(100%-48px)] overflow-hidden border-s border-separator-border bg-background-primary-default shadow-lg xl:w-[660px]"
            >
              <NodeInspector
                key={selectedNode.id}
                node={selectedNode}
                nodes={draft.nodes}
                edges={draft.edges}
                policies={policies}
                actors={actors}
                catalog={catalog}
                boardGroups={allColumns}
                onAddBoardGroup={(name) => {
                  const otherUngroupedWork = draft.nodes.some(
                    (node) => node.id !== selectedNode.id
                      && (node.kind.type === "task" || node.kind.type === "approval")
                      && !node.board_group?.trim(),
                  );
                  setColumnOrder((prev) => {
                    const existing = deriveBoardColumns(draft.nodes, draft.edges, prev, showUngrouped);
                    return existing.includes(name) ? prev : [...existing, name];
                  });
                  if (!hasNamedColumns && !otherUngroupedWork) {
                    setUngroupedCollapsed(true);
                  }
                  updateDraft((current) => ({
                    ...current,
                    nodes: current.nodes.map((node) => node.id === selectedNode.id ? { ...node, board_group: name } : node),
                  }));
                  setUseAutoVertical(true);
                }}
                onClose={() => setNodeId(null)}
                onEditEdge={setEdgeEdit}
                onChange={(patch) => {
                  updateDraft((current) => ({
                    ...current,
                    nodes: current.nodes.map((node) => node.id === selectedNode.id ? { ...node, ...patch } : node),
                  }));
                  if ("board_group" in patch) {
                    if (!patch.board_group) {
                      setShowUngrouped(true);
                      setUngroupedCollapsed(false);
                    }
                    setUseAutoVertical(true);
                  }
                }}
                onPreview={() => setPreview(selectedNode)}
                onRemove={() => {
                  updateDraft((current) => ({
                    ...current,
                    nodes: current.nodes.filter((node) => node.id !== selectedNode.id),
                    edges: current.edges.filter((edge) => edge.from !== selectedNode.id && edge.to !== selectedNode.id),
                  }));
                  setNodeId(null);
                }}
              />
            </div>
          )}
        </div>
      </div>

      {editingDetails && (
        <EditWorkflowDetailsDialog
          draft={draft}
          onClose={() => setEditingDetails(false)}
          onApply={(details) => {
            updateDraft((current) => ({ ...current, ...details }));
            setEditingDetails(false);
          }}
        />
      )}

      {columnToRemove && (
        <AlertDialog
          isOpen
          variant="danger"
          title={`Remove "${columnToRemove}"?`}
          description={`${countsByColumn.get(columnToRemove) ?? 0} ${(countsByColumn.get(columnToRemove) ?? 0) === 1 ? "node" : "nodes"} will move to ${UNGROUPED_COLUMN} (marked not visible on the board).`}
          confirmLabel={`Move to ${UNGROUPED_COLUMN}`}
          cancelLabel="Cancel"
          onConfirm={() => performRemoveColumn(columnToRemove)}
          onOpenChange={(open) => { if (!open) setColumnToRemove(null); }}
        />
      )}

      {confirm && (
        <AlertDialog
          isOpen
          variant="danger"
          title="Discard unsaved changes?"
          description="Your unsaved edits to this workflow draft will be lost."
          confirmLabel="Discard changes"
          cancelLabel="Keep editing"
          onConfirm={onBack}
          onOpenChange={(open) => { if (!open) setConfirm(false); }}
        />
      )}

      {edgeEdit && (
        <EdgeConditionModal
          key={edgeEdit.id}
          edge={edgeEdit}
          nodes={draft.nodes}
          edges={draft.edges}
          onClose={() => setEdgeEdit(null)}
          onRemove={() => {
            if (draft.edges.some(({ id }) => id === edgeEdit.id)) {
              updateDraft((current) => ({ ...current, edges: current.edges.filter(({ id }) => id !== edgeEdit.id) }));
            }
            setEdgeEdit(null);
          }}
          onSave={(edge) => {
            updateDraft((current) => ({
              ...current,
              edges: current.edges.some(({ id }) => id === edge.id)
                ? current.edges.map((old) => old.id === edge.id ? edge : old)
                : [...current.edges, edge],
            }));
            setEdgeEdit(null);
          }}
        />
      )}

      {preview && <ContextPreviewModal node={preview} workspaceId={workspaceId} onClose={() => setPreview(null)} />}
    </div>
  );
}
