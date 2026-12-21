import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ChatCitation } from "../types";

interface CitationPopoverProps {
  id: string;
  citation: ChatCitation;
  anchorRef: { current: HTMLElement | null };
  onPointerEnter: () => void;
  onPointerLeave: () => void;
}

interface PopoverPosition {
  top: number;
  left: number;
  placement: "top" | "bottom";
}

function positiveLine(value: number | undefined): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const line = Math.trunc(value);
  return line > 0 ? line : undefined;
}

function formatPathWithRange(
  path: string | undefined,
  start: number | undefined,
  end: number | undefined
): string | null {
  const trimmed = path?.trim();
  if (!trimmed) return null;
  if (start !== undefined && end !== undefined && end !== start) {
    return `${trimmed}:${start}-${end}`;
  }
  if (start !== undefined) return `${trimmed}:${start}`;
  if (end !== undefined) return `${trimmed}:${end}`;
  return trimmed;
}

function formatLineLabel(start: number | undefined, end: number | undefined): string | null {
  if (start !== undefined && end !== undefined && end !== start) {
    return `Lines ${start}–${end}`;
  }
  if (start !== undefined) return `Line ${start}`;
  if (end !== undefined) return `Line ${end}`;
  return null;
}

function citationFields(citation: ChatCitation) {
  const title = citation.title?.trim() ?? "";
  const path = citation.path?.trim() ?? "";
  const symbol = citation.symbol?.trim() ?? "";
  const excerpt = citation.excerpt?.trim() ?? "";
  const start = positiveLine(citation.start_line);
  const rawEnd = positiveLine(citation.end_line);
  const end = start !== undefined && rawEnd !== undefined && rawEnd < start ? start : rawEnd;
  const location = formatPathWithRange(path, start, end);
  const titleIsPath = Boolean(location && title && (title === path || path.endsWith(`/${title}`)));
  let primaryTitle: string | null = title || location;
  if (citation.kind === "code" && location && titleIsPath) {
    primaryTitle = location;
  }
  const rangeAlreadyShown = Boolean(primaryTitle && location && primaryTitle === location);
  const rangeLabel = rangeAlreadyShown ? null : formatLineLabel(start, end);
  const kindLabel = citation.kind === "resource" ? "Resource" : "Code";
  return { symbol, excerpt, kindLabel, primaryTitle, rangeLabel };
}

export function citationAriaLabel(citation: ChatCitation): string {
  const { primaryTitle } = citationFields(citation);
  return primaryTitle ? `Citation ${citation.id}: ${primaryTitle}` : `Citation ${citation.id}`;
}

export function CitationPopover({
  id,
  citation,
  anchorRef,
  onPointerEnter,
  onPointerLeave,
}: CitationPopoverProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState<PopoverPosition | null>(null);

  useLayoutEffect(() => {
    const updatePosition = () => {
      const anchor = anchorRef.current;
      const popover = popoverRef.current;
      if (!anchor || !popover) return;
      const triggerRect = anchor.getBoundingClientRect();
      const popoverRect = popover.getBoundingClientRect();
      const margin = 8;
      const gap = 6;
      const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
      const viewportHeight = document.documentElement.clientHeight || window.innerHeight;
      const width = popoverRect.width;
      const height = popoverRect.height;

      const aboveTop = triggerRect.top - gap - height;
      const belowTop = triggerRect.bottom + gap;
      const fitsAbove = aboveTop >= margin;
      const fitsBelow = belowTop + height <= viewportHeight - margin;
      let placement: "top" | "bottom" = "top";
      let top = aboveTop;
      if (!fitsAbove) {
        if (fitsBelow) {
          placement = "bottom";
          top = belowTop;
        } else {
          const spaceAbove = triggerRect.top - margin;
          const spaceBelow = viewportHeight - margin - triggerRect.bottom;
          placement = spaceAbove >= spaceBelow ? "top" : "bottom";
          top = placement === "top" ? aboveTop : belowTop;
        }
      }
      const maxTop = Math.max(margin, viewportHeight - margin - height);
      top = Math.min(Math.max(top, margin), maxTop);

      const centeredLeft = triggerRect.left + triggerRect.width / 2 - width / 2;
      const maxLeft = Math.max(margin, viewportWidth - margin - width);
      const left = Math.min(Math.max(centeredLeft, margin), maxLeft);

      setPosition((prev) =>
        prev && prev.top === top && prev.left === left && prev.placement === placement
          ? prev
          : { top, left, placement }
      );
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [anchorRef, citation]);

  if (typeof document === "undefined") return null;

  const { symbol, excerpt, kindLabel, primaryTitle, rangeLabel } = citationFields(citation);

  return createPortal(
    <div
      id={id}
      ref={popoverRef}
      role="tooltip"
      data-placement={position?.placement ?? "top"}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      style={{
        position: "fixed",
        top: position?.top ?? 0,
        left: position?.left ?? 0,
        visibility: position ? "visible" : "hidden",
        maxHeight: "calc(100vh - 16px)",
      }}
      className="z-50 w-72 max-w-[calc(100vw-16px)] overflow-y-auto rounded-xl border border-separator-border bg-background-primary-default p-3 text-start text-text-primary shadow-lg"
    >
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2">
          <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full border border-separator-border bg-background-secondary-default text-caption-2-semibold tabular-nums text-text-secondary">
            {citation.id}
          </span>
          <span className="rounded-md bg-accent-50 px-1.5 py-0.5 text-caption-2-semibold text-accent-600">
            {kindLabel}
          </span>
        </div>
        {primaryTitle && (
          <div className="text-caption-1-semibold text-text-primary wrap-anywhere">
            {primaryTitle}
          </div>
        )}
        {symbol && (
          <div className="font-mono text-caption-2-medium text-text-secondary wrap-anywhere">
            {symbol}
          </div>
        )}
        {rangeLabel && (
          <div className="text-caption-2-medium text-text-tertiary">{rangeLabel}</div>
        )}
        {excerpt && (
          <p className="line-clamp-4 text-caption-1-regular text-text-secondary wrap-anywhere">
            {excerpt}
          </p>
        )}
      </div>
    </div>,
    document.body
  );
}
