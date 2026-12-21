import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  RiBookmarkFill,
  RiBookmarkLine,
  RiFolderOpenLine,
} from "@remixicon/react";
import { Chip } from "@/components/base/badges/chip";
import { StatusDot } from "@/components/base/badges/status-dot";
import { Button } from "@/components/base/buttons/button";
import { Spinner } from "@/components/base/spinner/spinner";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { cx } from "@/utils/cx";
import type { DirectoryFilePreview, ResourceVectorStatus } from "../types";
import { formatBytes } from "../utils/attachments";
import { highlightCodeLines } from "../utils/highlight";
import { RichMarkdown } from "./RichMarkdown";

function statusDotColor(status?: ResourceVectorStatus | null): "green" | "yellow" | "indigo" {
  if (status === "synced") return "green";
  if (status === "indexing") return "indigo";
  return "yellow";
}

export function FilePreviewPane({
  workspace,
  fileRef,
  line,
  endLine,
  resourceId,
  active,
  theme = "light",
  onOpenInDirectory,
}: {
  workspace: string;
  fileRef?: string;
  line?: number;
  endLine?: number;
  resourceId?: string;
  active: boolean;
  theme?: "light" | "dark";
  onOpenInDirectory?: (target: { targetId: string; path: string; line?: number }) => void;
}) {
  const [preview, setPreview] = useState<DirectoryFilePreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [toggling, setToggling] = useState(false);
  const fade = useScrollFade();
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const normalizedLine = typeof line === "number" && line > 0 ? line : undefined;
  const normalizedEndLine = typeof endLine === "number" && endLine > 0 ? endLine : undefined;
  const rangeStart = normalizedLine ?? normalizedEndLine;
  const rangeEnd =
    rangeStart === undefined
      ? undefined
      : Math.max(rangeStart, normalizedEndLine ?? rangeStart);
  const rangeLabel =
    rangeStart === undefined
      ? null
      : rangeEnd !== undefined && rangeEnd > rangeStart
        ? `L${rangeStart}-L${rangeEnd}`
        : `L${rangeStart}`;

  const loadPreview = useCallback(async () => {
    const trimmedResourceId = resourceId?.trim();
    if (!workspace || (!fileRef && !trimmedResourceId)) return;
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams(
        trimmedResourceId
          ? { resource_id: trimmedResourceId }
          : { abs_path: fileRef ?? "" },
      );
      const res = await fetch(
        `/api/workspaces/${encodeURIComponent(workspace)}/directory/file?${params.toString()}`,
      );
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(err?.error || "Could not open cited file.");
      }
      const json: DirectoryFilePreview = await res.json();
      setPreview(json);
    } catch (err) {
      setPreview(null);
      setError(err instanceof Error ? err.message : "Could not open cited file.");
    } finally {
      setLoading(false);
    }
  }, [workspace, fileRef, resourceId]);

  useEffect(() => {
    void loadPreview();
  }, [loadPreview]);

  useEffect(() => {
    if (!active || !preview || rangeStart === undefined) return;
    const raf = window.requestAnimationFrame(() => {
      const el = scrollContainerRef.current?.querySelector(
        `[data-side-preview-line="${rangeStart}"]`,
      );
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [active, preview, rangeStart, rangeEnd]);

  const toggleContextLink = async () => {
    if (!preview) return;
    setToggling(true);
    setError("");
    try {
      if (preview.in_context && preview.resource_id) {
        const res = await fetch(
          `/api/workspaces/${encodeURIComponent(workspace)}/context-resources/${encodeURIComponent(preview.resource_id)}`,
          { method: "DELETE" },
        );
        if (!res.ok && res.status !== 204) {
          const err = await res.json().catch(() => null);
          throw new Error(err?.error || "Could not unlink resource.");
        }
      } else {
        const sourceKind =
          preview.target_id === "__workspace__" ? "workspace_file" : "directory_file";
        const body =
          sourceKind === "directory_file"
            ? { source_kind: sourceKind, target_id: preview.target_id, path: preview.path }
            : { source_kind: sourceKind, path: preview.path };
        const res = await fetch(
          `/api/workspaces/${encodeURIComponent(workspace)}/context-resources/link`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          },
        );
        if (!res.ok) {
          const err = await res.json().catch(() => null);
          throw new Error(err?.error || "Could not link resource.");
        }
      }
      await loadPreview();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Context update failed.");
    } finally {
      setToggling(false);
    }
  };

  const isMarkdown = useMemo(() => {
    const lower = preview?.filename.toLowerCase() ?? "";
    return lower.endsWith(".md") || lower.endsWith(".markdown");
  }, [preview?.filename]);

  const hasRange = rangeStart !== undefined;

  const highlightedLines = useMemo(() => {
    if (!preview || (isMarkdown && !hasRange)) return [];
    return highlightCodeLines(preview.content, preview.filename);
  }, [preview, isMarkdown, hasRange]);

  if (loading && !preview) {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 p-6 text-body-2-regular text-text-tertiary">
        <Spinner size="sm" />
        Loading file…
      </div>
    );
  }

  if (error && !preview) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
        <p className="text-body-2-medium text-text-error-primary">{error}</p>
        <p className="max-w-xs break-all font-mono text-caption-1-regular text-text-tertiary" dir="ltr">
          {fileRef || resourceId}
        </p>
      </div>
    );
  }

  if (!preview) return null;

  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-background-primary-default">
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-separator-border px-3.5 py-2.5">
        <div className="min-w-0">
          <p className="truncate text-body-2-semibold text-text-primary">{preview.filename}</p>
          <p className="truncate font-mono text-caption-1-regular text-text-tertiary" dir="ltr">
            {preview.target_id === "__workspace__"
              ? preview.path
              : `${preview.target_id}/${preview.path}`}
            {" · "}
            {formatBytes(preview.size)}
            {rangeLabel ? ` · ${rangeLabel}` : ""}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {preview.in_context && (
            <Chip
              variant="caption"
              color={preview.context_status === "synced" ? "lime" : "yellow"}
            >
              <StatusDot
                color={statusDotColor(preview.context_status)}
                halo={false}
                className="me-1"
              />
              {preview.context_status ?? "linked"}
            </Chip>
          )}
          <Button
            size="small"
            variant={preview.in_context ? "primary" : "secondary"}
            iconOnly
            leadingIcon={preview.in_context ? RiBookmarkFill : RiBookmarkLine}
            disabled={toggling}
            title={
              preview.in_context
                ? "Unlink from Context Resources"
                : "Include in Context Resources"
            }
            aria-label={
              preview.in_context
                ? "Unlink from Context Resources"
                : "Include in Context Resources"
            }
            onClick={() => void toggleContextLink()}
          />
          {onOpenInDirectory && preview.target_id !== "__workspace__" && (
            <Button
              size="small"
              variant="secondary"
              iconOnly
              leadingIcon={RiFolderOpenLine}
              title="Open in Directory view"
              aria-label="Open in Directory view"
              onClick={() =>
                onOpenInDirectory({
                  targetId: preview.target_id,
                  path: preview.path,
                  line: rangeStart,
                })
              }
            />
          )}
        </div>
      </div>

      {error && (
        <div className="shrink-0 border-b border-border-error-default bg-background-secondary-default px-3.5 py-1.5 text-caption-1-regular text-text-error-primary">
          {error}
        </div>
      )}

      {/* Content */}
      <div className="relative min-h-0 flex-1">
        <ScrollFade progress={fade.progress} />
        <div
          ref={scrollContainerRef}
          onScroll={fade.onScroll}
          className="h-full overflow-auto p-3.5"
        >
          {isMarkdown && !hasRange ? (
            <RichMarkdown content={preview.content} stripLeadingH1={false} theme={theme} />
          ) : (
            <div
              className="code-hljs font-mono text-caption-1-regular leading-5 text-text-primary"
              dir="ltr"
            >
              {highlightedLines.map((lineHtml, idx) => {
                const lineNum = idx + 1;
                const isHit =
                  rangeStart !== undefined &&
                  rangeEnd !== undefined &&
                  lineNum >= rangeStart &&
                  lineNum <= rangeEnd;
                return (
                  <div
                    key={lineNum}
                    data-side-preview-line={lineNum}
                    className={cx(
                      "flex gap-3 rounded px-1.5",
                      isHit && "bg-status-yellow-background",
                    )}
                  >
                    <span className="w-9 shrink-0 select-none text-end tabular-nums text-text-tertiary">
                      {lineNum}
                    </span>
                    <span
                      className="whitespace-pre"
                      dangerouslySetInnerHTML={{ __html: lineHtml || " " }}
                    />
                  </div>
                );
              })}
            </div>
          )}
          {preview.truncated && (
            <p className="mt-3 text-caption-1-regular text-text-tertiary">
              Preview truncated at 256 KB.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
