import type { CSSProperties } from "react";
import type { NodeDef } from "../../types";
import { BOARD_COLUMN_HEADER_HEIGHT, isUngroupedColumn } from "../boardColumns";

interface AnchorRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Where a node picked from the palette goes, and the button that opened the palette. */
export type PaletteTarget =
  | { kind: "column"; column: string; anchor?: AnchorRect }
  | { kind: "afterNode"; nodeId: string; column: string; anchor?: AnchorRect };

export function getCanvasRelativeAnchor(el: HTMLElement | undefined, container: HTMLDivElement | null): AnchorRect | undefined {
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

/** Keeps the palette next to the button that opened it, and inside the canvas. */
export function getPaletteMenuStyle(target: PaletteTarget, containerW: number, containerH: number): CSSProperties {
  const menuW = 320;
  const estMenuH = Math.min(520, containerH - 24);
  const anchor = target.anchor;
  const style: CSSProperties = { position: "absolute", zIndex: 30 };

  if (target.kind === "column") {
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
  return style;
}

export function getPaletteMenuTexts(target: PaletteTarget, nodes: NodeDef[]): { title: string; subtitle: string } {
  const sourceNode = target.kind === "afterNode"
    ? nodes.find((node) => node.id === target.nodeId)
    : null;
  const title = target.kind === "column"
    ? `Add to ${target.column}`
    : "Add next step";
  const subtitle = target.kind === "afterNode" && sourceNode
    ? `Connects from ${sourceNode.name} · ${target.column}`
    : target.kind === "column"
      ? (isUngroupedColumn(target.column) ? "Hidden from board view" : "Places step in this column")
      : "Pick a step or flow control node";
  return { title, subtitle };
}
