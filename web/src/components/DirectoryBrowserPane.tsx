import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  RiArrowDownSLine,
  RiArrowRightSLine,
  RiBookmarkFill,
  RiBookmarkLine,
  RiFileTextLine,
  RiFolderLine,
  RiFolderOpenLine,
  RiGitRepositoryLine,
} from "@remixicon/react";
import { Chip } from "@/components/base/badges/chip";
import { StatusDot } from "@/components/base/badges/status-dot";
import { Button } from "@/components/base/buttons/button";
import { SearchField } from "@/components/base/search-field/search-field";
import { Spinner } from "@/components/base/spinner/spinner";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { cx } from "@/utils/cx";
import type {
  DirectoryEntry,
  DirectoryFilePreview,
  DirectoryListResponse,
  DirectoryRoot,
  ResourceVectorStatus,
} from "../types";
import { formatBytes } from "../utils/attachments";
import { highlightCodeLines } from "../utils/highlight";
import { RichMarkdown, type LocalFileCitation } from "./RichMarkdown";

function statusDotColor(status?: ResourceVectorStatus | null): "green" | "yellow" | "indigo" {
  if (status === "synced") return "green";
  if (status === "indexing") return "indigo";
  return "yellow";
}

function keyFor(targetId: string, path: string): string {
  return `${targetId}::${path}`;
}

export function DirectoryBrowserPane({
  workspaceId,
  workspaceName,
  initialFile,
  onContextChanged,
}: {
  workspaceId: string;
  workspaceName: string;
  initialFile?: LocalFileCitation | null;
  onContextChanged: () => void;
}) {
  const [roots, setRoots] = useState<DirectoryRoot[]>([]);
  const [workspaceExpanded, setWorkspaceExpanded] = useState(true);
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set());
  const [childrenMap, setChildrenMap] = useState<Record<string, DirectoryEntry[]>>({});
  const [loadingKeys, setLoadingKeys] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("");
  const [error, setError] = useState("");

  const [selected, setSelected] = useState<{ targetId: string; path: string } | null>(null);
  const [highlightLine, setHighlightLine] = useState<number | null>(null);
  const [preview, setPreview] = useState<DirectoryFilePreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [togglingKey, setTogglingKey] = useState<string | null>(null);

  const treeFade = useScrollFade();
  const previewFade = useScrollFade();
  const workspaceIdRef = useRef(workspaceId);
  workspaceIdRef.current = workspaceId;
  const previewRequestRef = useRef(0);

  const loadFolder = useCallback(
    async (targetId: string, path: string) => {
      const wsId = workspaceId;
      const k = keyFor(targetId, path);
      setLoadingKeys((prev) => new Set(prev).add(k));
      setError("");
      try {
        const params = new URLSearchParams({ target_id: targetId, path });
        const res = await fetch(
          `/api/workspaces/${encodeURIComponent(wsId)}/directory?${params.toString()}`,
        );
        if (!res.ok) {
          const err = await res.json().catch(() => null);
          throw new Error(err?.error || "Could not list directory.");
        }
        const json: DirectoryListResponse = await res.json();
        if (workspaceIdRef.current !== wsId) return;
        setRoots(json.roots);
        setChildrenMap((prev) => ({ ...prev, [k]: json.entries }));
      } catch (err) {
        if (workspaceIdRef.current === wsId) {
          setError(err instanceof Error ? err.message : "Could not list directory.");
        }
      } finally {
        if (workspaceIdRef.current === wsId) {
          setLoadingKeys((prev) => {
            const next = new Set(prev);
            next.delete(k);
            return next;
          });
        }
      }
    },
    [workspaceId],
  );

  useEffect(() => {
    setRoots([]);
    setExpandedKeys(new Set());
    setChildrenMap({});
    setLoadingKeys(new Set());
    setSelected(null);
    setPreview(null);
    setPreviewLoading(false);
    setError("");
    if (!workspaceId) return;
    const controller = new AbortController();
    fetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/directory`, {
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("Could not load targets."))))
      .then((json: DirectoryListResponse) => {
        if (!controller.signal.aborted && workspaceIdRef.current === workspaceId) {
          setRoots(json.roots);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted && workspaceIdRef.current === workspaceId) {
          setError(err instanceof Error ? err.message : "Could not load targets.");
        }
      });
    return () => controller.abort();
  }, [workspaceId]);

  const toggleFolder = (targetId: string, path: string) => {
    const k = keyFor(targetId, path);
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(k)) {
        next.delete(k);
      } else {
        next.add(k);
        if (!childrenMap[k]) {
          void loadFolder(targetId, path);
        }
      }
      return next;
    });
  };

  const openFile = async (targetId: string, path: string, line?: number) => {
    const wsId = workspaceId;
    const requestId = ++previewRequestRef.current;
    setSelected({ targetId, path });
    setHighlightLine(line ?? null);
    setPreviewLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ target_id: targetId, path });
      const res = await fetch(
        `/api/workspaces/${encodeURIComponent(wsId)}/directory/file?${params.toString()}`,
      );
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(err?.error || "Could not open file preview.");
      }
      const json: DirectoryFilePreview = await res.json();
      if (workspaceIdRef.current === wsId && requestId === previewRequestRef.current) {
        setPreview(json);
      }
    } catch (err) {
      if (workspaceIdRef.current === wsId && requestId === previewRequestRef.current) {
        setError(err instanceof Error ? err.message : "Could not open file preview.");
      }
    } finally {
      if (workspaceIdRef.current === wsId && requestId === previewRequestRef.current) {
        setPreviewLoading(false);
      }
    }
  };

  useEffect(() => {
    if (!workspaceId || !initialFile?.ref) return;
    let cancelled = false;
    setPreviewLoading(true);
    setHighlightLine(initialFile.line ?? null);
    setError("");

    const params = new URLSearchParams({ abs_path: initialFile.ref });
    fetch(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/directory/file?${params.toString()}`,
    )
      .then(async (res) => {
        if (!res.ok) {
          const err = await res.json().catch(() => null);
          throw new Error(err?.error || "Could not open cited file.");
        }
        return res.json() as Promise<DirectoryFilePreview>;
      })
      .then((json) => {
        if (cancelled) return;
        setPreview(json);
        setSelected({ targetId: json.target_id, path: json.path });
        if (json.target_id !== "__workspace__") {
          const segments = json.path.split("/").slice(0, -1);
          const toExpand: string[] = [""];
          let acc = "";
          for (const seg of segments) {
            acc = acc ? `${acc}/${seg}` : seg;
            toExpand.push(acc);
          }
          setExpandedKeys((prev) => {
            const next = new Set(prev);
            for (const dir of toExpand) next.add(keyFor(json.target_id, dir));
            return next;
          });
          for (const dir of toExpand) {
            void loadFolder(json.target_id, dir);
          }
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Could not open cited file.");
        }
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [workspaceId, initialFile?.ref, initialFile?.line, loadFolder]);

  useEffect(() => {
    if (!preview || !highlightLine) return;
    const raf = window.requestAnimationFrame(() => {
      const el = document.querySelector(`[data-preview-line="${highlightLine}"]`);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [preview, highlightLine]);

  const toggleContextLink = async (entry: {
    targetId: string;
    path: string;
    inContext: boolean;
    resourceId: string | null;
  }) => {
    const k = keyFor(entry.targetId, entry.path);
    setTogglingKey(k);
    setError("");
    try {
      if (entry.inContext && entry.resourceId) {
        const res = await fetch(
          `/api/workspaces/${encodeURIComponent(workspaceId)}/context-resources/${encodeURIComponent(entry.resourceId)}`,
          { method: "DELETE" },
        );
        if (!res.ok && res.status !== 204) {
          const err = await res.json().catch(() => null);
          throw new Error(err?.error || "Could not unlink resource.");
        }
      } else {
        const res = await fetch(
          `/api/workspaces/${encodeURIComponent(workspaceId)}/context-resources/link`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              source_kind: "directory_file",
              target_id: entry.targetId,
              path: entry.path,
            }),
          },
        );
        if (!res.ok) {
          const err = await res.json().catch(() => null);
          throw new Error(err?.error || "Could not link resource.");
        }
      }

      const parentPath = entry.path.includes("/")
        ? entry.path.slice(0, entry.path.lastIndexOf("/"))
        : "";
      await loadFolder(entry.targetId, parentPath);
      if (selected && selected.targetId === entry.targetId && selected.path === entry.path) {
        await openFile(entry.targetId, entry.path);
      }
      onContextChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Context resource update failed.");
    } finally {
      setTogglingKey(null);
    }
  };

  const needle = filter.trim().toLowerCase();

  const renderNodes = (targetId: string, parentPath: string, depth: number) => {
    const k = keyFor(targetId, parentPath);
    const items = childrenMap[k] ?? [];
    const filtered = needle
      ? items.filter(
          (item) =>
            item.is_dir ||
            item.name.toLowerCase().includes(needle) ||
            item.path.toLowerCase().includes(needle),
        )
      : items;

    if (loadingKeys.has(k) && items.length === 0) {
      return (
        <div
          className="flex items-center gap-2 py-1.5 text-caption-1-regular text-text-tertiary"
          style={{ paddingInlineStart: `${depth * 14 + 24}px` }}
        >
          <Spinner size="sm" />
          Loading…
        </div>
      );
    }

    if (filtered.length === 0) {
      return null;
    }

    return filtered.map((item) => {
      const nodeKey = keyFor(item.target_id, item.path);
      const isExpanded = expandedKeys.has(nodeKey);
      const isSelected =
        selected?.targetId === item.target_id && selected?.path === item.path;

      if (item.is_dir) {
        return (
          <div key={nodeKey}>
            <button
              type="button"
              onClick={() => toggleFolder(item.target_id, item.path)}
              className="group flex w-full cursor-pointer items-center gap-1.5 rounded-md py-1 pe-2 text-start text-body-2-regular text-text-primary transition-colors duration-150 hover:bg-background-secondary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
              style={{ paddingInlineStart: `${depth * 14 + 8}px` }}
            >
              {isExpanded ? (
                <RiArrowDownSLine className="size-4 shrink-0 text-foreground-icon-tertiary" aria-hidden />
              ) : (
                <RiArrowRightSLine className="size-4 shrink-0 text-foreground-icon-tertiary" aria-hidden />
              )}
              {isExpanded ? (
                <RiFolderOpenLine className="size-4 shrink-0 text-foreground-icon-secondary" aria-hidden />
              ) : (
                <RiFolderLine className="size-4 shrink-0 text-foreground-icon-secondary" aria-hidden />
              )}
              <span className="truncate">{item.name}</span>
            </button>
            {isExpanded && renderNodes(item.target_id, item.path, depth + 1)}
          </div>
        );
      }

      return (
        <div
          key={nodeKey}
          className={cx(
            "group flex items-center gap-1.5 rounded-md pe-1 transition-colors duration-150 hover:bg-background-secondary-hover",
            isSelected && "bg-background-secondary-default",
          )}
          style={{ paddingInlineStart: `${depth * 14 + 24}px` }}
        >
          <button
            type="button"
            onClick={() => void openFile(item.target_id, item.path)}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 py-1 text-start text-body-2-regular text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
          >
            <RiFileTextLine className="size-4 shrink-0 text-foreground-icon-tertiary" aria-hidden />
            <span className="truncate">{item.name}</span>
            {item.in_context && (
              <StatusDot
                color={statusDotColor(item.context_status)}
                halo={false}
                className="ms-1"
              />
            )}
          </button>
          <button
            type="button"
            disabled={togglingKey === nodeKey}
            onClick={() =>
              void toggleContextLink({
                targetId: item.target_id,
                path: item.path,
                inContext: item.in_context,
                resourceId: item.resource_id,
              })
            }
            title={
              item.in_context
                ? "Unlink from Context Resources (keeps original file)"
                : "Include in Context Resources (no copy/move)"
            }
            aria-label={
              item.in_context
                ? `Unlink ${item.name} from Context Resources`
                : `Include ${item.name} in Context Resources`
            }
            className={cx(
              "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-foreground-icon-tertiary transition-colors duration-150 hover:bg-background-tertiary-default hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
              item.in_context && "text-accent-600",
            )}
          >
            {item.in_context ? (
              <RiBookmarkFill className="size-3.5" aria-hidden />
            ) : (
              <RiBookmarkLine className="size-3.5" aria-hidden />
            )}
          </button>
        </div>
      );
    });
  };

  const isMarkdown = useMemo(() => {
    const lower = preview?.filename.toLowerCase() ?? "";
    return lower.endsWith(".md") || lower.endsWith(".markdown");
  }, [preview?.filename]);

  const highlightedLines = useMemo(() => {
    if (!preview || (isMarkdown && !highlightLine)) return [];
    return highlightCodeLines(preview.content, preview.filename);
  }, [preview, isMarkdown, highlightLine]);

  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[minmax(280px,340px)_1fr]">
      {/* Left: VS Code–style multi-root tree */}
      <div className="flex min-h-0 flex-col overflow-hidden rounded-3xl border border-border-button-default bg-background-primary-default">
        <div className="flex flex-col gap-2 border-b border-separator-border p-3">
          <SearchField
            value={filter}
            onChange={setFilter}
            placeholder="Filter loaded paths…"
            aria-label="Filter directory files"
          />
        </div>
        <div className="relative min-h-0 flex-1">
          <ScrollFade progress={treeFade.progress} />
          <div
            onScroll={treeFade.onScroll}
            className="h-full overflow-y-auto p-2"
          >
            <button
              type="button"
              onClick={() => setWorkspaceExpanded((v) => !v)}
              className="flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-start text-caption-1-semibold text-text-secondary uppercase tracking-wide transition-colors duration-150 hover:bg-background-secondary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
            >
              {workspaceExpanded ? (
                <RiArrowDownSLine className="size-4 shrink-0" aria-hidden />
              ) : (
                <RiArrowRightSLine className="size-4 shrink-0" aria-hidden />
              )}
              <span className="truncate">{workspaceName} (Workspace)</span>
            </button>

            {workspaceExpanded && (
              <div className="mt-1 flex flex-col gap-0.5">
                {roots.length === 0 ? (
                  <p className="px-3 py-4 text-caption-1-regular text-text-tertiary">
                    No target repositories configured for this workspace.
                  </p>
                ) : (
                  roots.map((root) => {
                    const rk = keyFor(root.target_id, "");
                    const isOpen = expandedKeys.has(rk);
                    return (
                      <div key={root.target_id}>
                        <button
                          type="button"
                          onClick={() => toggleFolder(root.target_id, "")}
                          className="flex w-full cursor-pointer items-center gap-1.5 rounded-md py-1.5 pe-2 ps-2 text-start text-body-2-medium text-text-primary transition-colors duration-150 hover:bg-background-secondary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                        >
                          {isOpen ? (
                            <RiArrowDownSLine className="size-4 shrink-0 text-foreground-icon-tertiary" aria-hidden />
                          ) : (
                            <RiArrowRightSLine className="size-4 shrink-0 text-foreground-icon-tertiary" aria-hidden />
                          )}
                          <RiGitRepositoryLine className="size-4 shrink-0 text-foreground-icon-secondary" aria-hidden />
                          <span className="truncate">{root.name}</span>
                          {!root.exists && (
                            <Chip variant="caption" color="rose" className="ms-auto">
                              Missing
                            </Chip>
                          )}
                        </button>
                        {isOpen && renderNodes(root.target_id, "", 1)}
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Right: Read-only preview */}
      <div className="flex min-h-0 flex-col overflow-hidden rounded-3xl border border-border-button-default bg-background-primary-default">
        {error && (
          <div className="border-b border-border-error-default bg-background-secondary-default px-4 py-2 text-caption-1-medium text-text-error-primary">
            {error}
          </div>
        )}
        {!selected ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-10 text-center">
            <RiFileTextLine className="size-8 text-foreground-icon-quaternary" aria-hidden />
            <p className="text-body-medium text-text-primary">Select a file to preview</p>
            <p className="max-w-sm text-body-2-regular text-text-secondary">
              Click the bookmark icon on any file to link it into Context Resources without copying.
            </p>
          </div>
        ) : previewLoading ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-body-2-regular text-text-tertiary">
            <Spinner size="sm" />
            Loading preview…
          </div>
        ) : preview ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-separator-border px-5 py-3">
              <div className="min-w-0">
                <p className="truncate text-body-semibold text-text-primary">{preview.filename}</p>
                <p className="truncate font-mono text-caption-1-regular text-text-tertiary" dir="ltr">
                  {preview.target_id === "__workspace__" ? preview.path : `${preview.target_id}/${preview.path}`} · {formatBytes(preview.size)}
                  {highlightLine ? ` · Line ${highlightLine}` : ""}
                </p>
              </div>
              <div className="flex items-center gap-2">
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
                    {preview.context_status ?? "in context"}
                  </Chip>
                )}
                <Button
                  size="small"
                  variant={preview.in_context ? "secondary" : "primary"}
                  leadingIcon={preview.in_context ? RiBookmarkFill : RiBookmarkLine}
                  disabled={togglingKey === keyFor(preview.target_id, preview.path)}
                  onClick={() =>
                    void toggleContextLink({
                      targetId: preview.target_id,
                      path: preview.path,
                      inContext: preview.in_context,
                      resourceId: preview.resource_id,
                    })
                  }
                >
                  {preview.in_context ? "Unlink from Context" : "Include in Context"}
                </Button>
              </div>
            </div>
            <div className="relative min-h-0 flex-1">
              <ScrollFade progress={previewFade.progress} />
              <div onScroll={previewFade.onScroll} className="h-full overflow-y-auto p-4">
                {isMarkdown && !highlightLine ? (
                  <RichMarkdown
                    content={preview.content}
                    stripLeadingH1={false}
                    theme={
                      typeof document !== "undefined" &&
                      document.documentElement.classList.contains("dark")
                        ? "dark"
                        : "light"
                    }
                  />
                ) : (
                  <div className="code-hljs overflow-x-auto font-mono text-caption-1-regular leading-5 text-text-primary" dir="ltr">
                    {highlightedLines.map((lineHtml, idx) => {
                      const lineNum = idx + 1;
                      const isHit = highlightLine === lineNum;
                      return (
                        <div
                          key={lineNum}
                          data-preview-line={lineNum}
                          className={cx(
                            "flex gap-3 rounded px-1.5",
                            isHit && "bg-status-yellow-background",
                          )}
                        >
                          <span className="w-10 shrink-0 select-none text-end tabular-nums text-text-tertiary">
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
          </>
        ) : null}
      </div>
    </div>
  );
}
