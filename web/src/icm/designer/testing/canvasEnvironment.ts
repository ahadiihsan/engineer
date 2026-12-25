import { act } from "@testing-library/react";
import { vi } from "vitest";

const CANVAS_WIDTH = 1200;
const CANVAS_HEIGHT = 800;

/** Long enough for React Flow to measure its nodes, and to measure them again after the editor stored the sizes. */
const SETTLE_MS = 30;

/** Waits until the canvas has drawn its edges, which it does only between measured nodes. */
export async function settleCanvas() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  });
}

/** jsdom has no layout. This gives React Flow the sizes it needs to draw nodes and edges. */
export function stubCanvasLayout() {
  vi.stubGlobal("ResizeObserver", class {
    private readonly notify: ResizeObserverCallback;
    private readonly targets = new Set<Element>();
    constructor(notify: ResizeObserverCallback) {
      this.notify = notify;
    }
    observe(target: Element) {
      this.targets.add(target);
      setTimeout(() => {
        if (this.targets.has(target)) this.notify([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver);
      });
    }
    unobserve(target: Element) {
      this.targets.delete(target);
    }
    disconnect() {
      this.targets.clear();
    }
  });
  vi.stubGlobal("DOMMatrixReadOnly", class {
    m22 = 1;
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(CANVAS_WIDTH);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(CANVAS_HEIGHT);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(240);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(80);
}
