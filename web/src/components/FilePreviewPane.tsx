import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  RiBookmarkFill,
  RiBookmarkLine,
  RiFolderOpenLine,
} from "@remixicon/react";
import type { DirectoryFilePreview, ResourceVectorStatus } from "../types";
import { formatBytes } from "../utils/attachments";
import { highlightCodeLines } from "../utils/highlight";
import { RichMarkdown } from "./RichMarkdown";
import { IconButton } from "@/ds/Button";
import { ScrollFade, useScrollFade } from "@/ds/ScrollFade";
import { Spinner } from "@/ds/Spinner";
import { Status, type State } from "@/ds/Status";
import { cx } from "@/ds/cx";

function contextState(status?: ResourceVectorStatus | null): State {
  if (status === "synced") return "done";
  if (status === "indexing") return "live";
  if (status === "error" || status === "missing") return "failed";
  return "idle";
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
      <div className="flex flex-1 items-center justify-center gap-2 p-6 text-compact font-normal text-ink-soft">
        <Spinner size="small" />
        Loading file…
      </div>
    );
  }

  if (error && !preview) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
        <p className="text-compact text-fail">{error}</p>
        <p className="max-w-xs break-all font-mono text-caption font-normal text-ink-soft" dir="ltr">
          {fileRef || resourceId}
        </p>
      </div>
    );
  }

  if (!preview) return null;

  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-surface">
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-3.5 py-2.5">
        <div className="min-w-0">
          <p className="truncate text-compact font-semibold text-ink">{preview.filename}</p>
          <p className="truncate font-mono text-caption font-normal text-ink-soft" dir="ltr">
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
            <Status state={contextState(preview.context_status)}>{preview.context_status ?? "linked"}</Status>
          )}
          <IconButton
            size="small"
            variant={preview.in_context ? "primary" : "secondary"}
            icon={preview.in_context ? RiBookmarkFill : RiBookmarkLine}
            isDisabled={toggling}
            label={
              preview.in_context
                ? "Unlink from Context Resources"
                : "Include in Context Resources"
            }
            onPress={() => void toggleContextLink()}
          />
          {onOpenInDirectory && preview.target_id !== "__workspace__" && (
            <IconButton
              size="small"
              variant="secondary"
              icon={RiFolderOpenLine}
              label="Open in Directory view"
              onPress={() =>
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
        <div className="shrink-0 border-b border-fail bg-ground px-3.5 py-1.5 text-caption font-normal text-fail">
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
              className="code-hljs font-mono text-caption font-normal leading-5 text-ink"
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
                      isHit && "bg-ink/6",
                    )}
                  >
                    <span className="w-9 shrink-0 select-none text-end tabular-nums text-ink-soft">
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
            <p className="mt-3 text-caption font-normal text-ink-soft">
              Preview truncated at 256 KB.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
