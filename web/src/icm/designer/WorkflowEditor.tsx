import { useState } from "react";
import "@xyflow/react/dist/style.css";
import type { NodeDef, NodeKind, WorkflowDef, WorkflowSummary } from "../types";
import { DEFAULT_COLUMN_NAME, UNGROUPED_COLUMN } from "./boardColumns";
import { ContextPreviewModal } from "./ContextPreviewModal";
import { EdgeConditionModal } from "./EdgeConditionModal";
import { CollapsedUngroupedRail } from "./editor/CollapsedUngroupedRail";
import { getColumnActions } from "./editor/columnActions";
import { DesktopOnlyNotice } from "./editor/DesktopOnlyNotice";
import { EditorHeader } from "./editor/EditorHeader";
import { insertNode, placeNewNode } from "./editor/nodePlacement";
import { PaletteMenuOverlay } from "./editor/PaletteMenuOverlay";
import type { PaletteTarget } from "./editor/paletteTarget";
import { useBoardColumns } from "./editor/useBoardColumns";
import { useCanvasView } from "./editor/useCanvasView";
import { useEditorResources } from "./editor/useEditorResources";
import { useEditorSelection } from "./editor/useEditorSelection";
import { useNodeLayout } from "./editor/useNodeLayout";
import { useUnsavedChangesGuard } from "./editor/useUnsavedChangesGuard";
import { useWorkflowDraft } from "./editor/useWorkflowDraft";
import { WorkflowCanvas } from "./editor/WorkflowCanvas";
import { NodeInspector } from "./NodeInspector";
import { EditWorkflowDetailsDialog } from "./WorkflowDetailsDialog";
import { ConfirmDialog } from "@/ds/Dialog";

// The run graph draws the same columns and dock.
export { BoardColumnsLayer } from "./editor/BoardColumnsLayer";
export { CanvasDock } from "./editor/CanvasDock";

export function WorkflowEditor({ workspaceId, initialWorkflow, summary, onBack, onDirtyChange }: {
  workspaceId: string; initialWorkflow: WorkflowDef; summary?: WorkflowSummary; onBack: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const workflow = useWorkflowDraft(workspaceId, initialWorkflow, summary);
  const { draft, updateDraft, dirty, busy } = workflow;
  const view = useCanvasView();
  const resources = useEditorResources(workspaceId, workflow.setError);
  useUnsavedChangesGuard(dirty, onDirtyChange);
  const board = useBoardColumns(draft, view.canvasWidth);
  const { columnToRemove, setColumnToRemove, countsByColumn } = board;
  const columnActions = getColumnActions(workflow, board, view);
  const layout = useNodeLayout(workflow, board, view);
  const selection = useEditorSelection();
  const { nodeId, setNodeId, edgeEdit, setEdgeEdit, paletteTarget, setPaletteTarget } = selection;
  const [editingDetails, setEditingDetails] = useState(false);
  const [preview, setPreview] = useState<NodeDef | null>(null);
  const [confirm, setConfirm] = useState(false);
  const selectedNode = draft.nodes.find(({ id }) => id === nodeId);

  function leave() {
    if (dirty) setConfirm(true);
    else onBack();
  }

  function addNode(type: NodeKind["type"], explicitTarget?: PaletteTarget) {
    const target = explicitTarget ?? paletteTarget ?? { kind: "column", column: board.columns[0] ?? DEFAULT_COLUMN_NAME };
    const node = placeNewNode(type, target, draft.nodes, board, layout);
    updateDraft((current) => insertNode(layout.materializeVisualPositions(current), node, target));

    board.setAutoVertical(false);
    setNodeId(node.id);
    setPaletteTarget(null);
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-ground text-ink">
      {/* Desktop-only screen notice */}
      <DesktopOnlyNotice onBack={leave} />

      {/* Desktop editor shell */}
      <div className="hidden h-full min-h-0 flex-col lg:flex">
        <EditorHeader workspaceId={workspaceId} workflow={workflow} onBack={leave} onEditDetails={() => setEditingDetails(true)} />

        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          {board.isUngroupedCollapsed && (
            <CollapsedUngroupedRail count={board.ungroupedCount} onExpand={columnActions.expandUngrouped} />
          )}
          <div ref={view.canvas} className="relative min-w-0 flex-1">
            {view.canvasWidth !== null && (
              <WorkflowCanvas
                workflow={workflow}
                board={board}
                columnActions={columnActions}
                layout={layout}
                selection={selection}
                view={view}
                onAddNode={addNode}
              />
            )}
            {paletteTarget && (
              <PaletteMenuOverlay
                target={paletteTarget}
                workflow={workflow}
                canvas={view.canvas}
                fallbackWidth={board.effectiveCanvasWidth}
                onSelect={(type) => addNode(type)}
                onClose={() => setPaletteTarget(null)}
              />
            )}
          </div>

          {selectedNode && (
            <div
              inert={busy}
              className="absolute inset-y-0 end-0 z-20 flex min-h-0 w-[580px] max-w-[calc(100%-48px)] overflow-hidden border-s border-line bg-surface shadow-float xl:w-[660px]"
            >
              <NodeInspector
                key={selectedNode.id}
                node={selectedNode}
                nodes={draft.nodes}
                edges={draft.edges}
                policies={resources.policies}
                actors={resources.actors}
                catalog={resources.catalog}
                boardGroups={board.allColumns}
                onAddBoardGroup={(name) => columnActions.moveNodeToNewColumn(selectedNode.id, name)}
                onClose={() => setNodeId(null)}
                onEditEdge={setEdgeEdit}
                onChange={(patch) => columnActions.patchNode(selectedNode.id, patch)}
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
        <ConfirmDialog
          isOpen
          isDanger
          title={`Remove "${columnToRemove}"?`}
          description={`${countsByColumn.get(columnToRemove) ?? 0} ${(countsByColumn.get(columnToRemove) ?? 0) === 1 ? "node" : "nodes"} will move to ${UNGROUPED_COLUMN} (marked not visible on the board).`}
          confirmLabel={`Move to ${UNGROUPED_COLUMN}`}
          cancelLabel="Cancel"
          onConfirm={() => columnActions.performRemoveColumn(columnToRemove)}
          onClose={() => setColumnToRemove(null)}
        />
      )}

      {confirm && (
        <ConfirmDialog
          isOpen
          isDanger
          title="Discard unsaved changes?"
          description="Your unsaved edits to this workflow draft will be lost."
          confirmLabel="Discard changes"
          cancelLabel="Keep editing"
          onConfirm={() => {
            setConfirm(false);
            onBack();
          }}
          onClose={() => setConfirm(false)}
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
