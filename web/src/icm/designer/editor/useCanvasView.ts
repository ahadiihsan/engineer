import { useLayoutEffect, useRef, useState } from "react";
import type { ReactFlowInstance } from "@xyflow/react";
import type { FlowNode } from "../CustomNodes";

export type CanvasView = ReturnType<typeof useCanvasView>;

/** The canvas element with its measured width, and the React Flow instance drawn in it. */
export function useCanvasView() {
  const [canvasWidth, setCanvasWidth] = useState<number | null>(null);
  const flow = useRef<ReactFlowInstance<FlowNode> | null>(null);
  const canvas = useRef<HTMLDivElement>(null);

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

  return { canvas, flow, canvasWidth };
}
