import { useState } from "react";
import type { EdgeDef } from "../../types";
import type { PaletteTarget } from "./paletteTarget";

export type EditorSelection = ReturnType<typeof useEditorSelection>;

/** What is open for editing: a node, a connection, or the palette for a new node. */
export function useEditorSelection() {
  const [paletteTarget, setPaletteTarget] = useState<PaletteTarget | null>(null);
  const [nodeId, setNodeId] = useState<string | null>(null);
  const [edgeEdit, setEdgeEdit] = useState<EdgeDef | null>(null);

  return { nodeId, setNodeId, edgeEdit, setEdgeEdit, paletteTarget, setPaletteTarget };
}
