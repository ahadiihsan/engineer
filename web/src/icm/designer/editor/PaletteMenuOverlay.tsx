import type { NodeKind } from "../../types";
import { NodePaletteMenu } from "../NodePaletteMenu";
import { getPaletteMenuStyle, getPaletteMenuTexts, type PaletteTarget } from "./paletteTarget";
import type { CanvasView } from "./useCanvasView";
import type { WorkflowDraft } from "./useWorkflowDraft";

export function PaletteMenuOverlay({ target, workflow, canvas, fallbackWidth, onSelect, onClose }: {
  target: PaletteTarget;
  workflow: WorkflowDraft;
  canvas: CanvasView["canvas"];
  /** Used while the canvas is not on the page. */
  fallbackWidth: number;
  onSelect: (type: NodeKind["type"]) => void;
  onClose: () => void;
}) {
  const { draft, busy, hasStart } = workflow;
  const containerW = canvas.current?.clientWidth ?? fallbackWidth;
  const containerH = canvas.current?.clientHeight ?? 700;
  const { title, subtitle } = getPaletteMenuTexts(target, draft.nodes);

  return (
    <div style={getPaletteMenuStyle(target, containerW, containerH)}>
      <NodePaletteMenu
        busy={busy}
        hasStart={hasStart}
        title={title}
        subtitle={subtitle}
        onSelect={onSelect}
        onClose={onClose}
      />
    </div>
  );
}
