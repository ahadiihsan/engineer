import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import DOMPurify from "dompurify";
import { marked } from "marked";
import mermaid from "mermaid";
import type { ChatCitation } from "../types";
import { linkRemoteImages } from "../utils/remoteImages";
import { CitationPopover, citationAriaLabel } from "./CitationPopover";

marked.setOptions({
  gfm: true,
  breaks: true,
});

export interface MarkdownHeading {
  index: number;
  level: number;
  text: string;
}

export function cleanMarkdown(raw: string, stripLeadingH1: boolean): string {
  let text = raw.replace(/\r\n/g, "\n").trim();
  if (text.startsWith("---\n")) {
    const endIdx = text.indexOf("\n---\n", 4);
    if (endIdx !== -1) {
      text = text.slice(endIdx + 5).trim();
    }
  }
  if (stripLeadingH1) {
    text = text.replace(/^#\s+[^\n]+\n*/, "").trim();
  }
  return text;
}

export function extractMarkdownHeadings(raw: string, stripLeadingH1 = true): MarkdownHeading[] {
  const cleaned = cleanMarkdown(raw, stripLeadingH1);
  const headings: MarkdownHeading[] = [];
  let inFence = false;
  let idx = 0;

  for (const line of cleaned.split("\n")) {
    if (line.trim().startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = line.match(/^(#{1,3})\s+(.+)$/);
    if (m) {
      headings.push({
        index: idx++,
        level: m[1].length,
        text: m[2].replace(/[`*_]/g, "").trim(),
      });
    }
  }
  return headings;
}

export interface LocalFileCitation {
  ref: string;
  line?: number;
  endLine?: number;
}

/**
 * Detects agent-cited local file paths (`file:///...`, `/abs/path:42`, `repo/src/foo.ts#L12`, etc.)
 * and extracts an optional 1-based line number. Returns `null` for web/mail/anchor/API links.
 */
export function parseLocalFileHref(rawHref: string): LocalFileCitation | null {
  const href = rawHref.trim();
  if (!href) return null;
  if (
    href.startsWith("#") ||
    href.startsWith("http://") ||
    href.startsWith("https://") ||
    href.startsWith("mailto:") ||
    href.startsWith("tel:") ||
    href.startsWith("data:") ||
    href.startsWith("/api/")
  ) {
    return null;
  }

  let line: number | undefined;
  let endLine: number | undefined;
  const hashMatch = href.match(/#L(\d+)(?:-L?(\d+))?$/i);
  if (hashMatch) {
    line = Number.parseInt(hashMatch[1], 10);
    if (hashMatch[2] !== undefined) {
      endLine = Number.parseInt(hashMatch[2], 10);
    }
  } else {
    const colonMatch = href.match(/:(\d+)(?:-(\d+))?(?::\d+)?$/);
    if (colonMatch) {
      line = Number.parseInt(colonMatch[1], 10);
      if (colonMatch[2] !== undefined) {
        endLine = Number.parseInt(colonMatch[2], 10);
      }
    }
  }

  const isFileUri = href.startsWith("file://");
  const isAbsPath = href.startsWith("/");
  const isRelFile =
    !href.includes("://") &&
    (/\.[a-zA-Z0-9]{1,10}(?:#L\d+(?:-L?\d+)?|:\d+(?:-\d+)?(?::\d+)?)?$/.test(href) ||
      line != null ||
      endLine != null);

  if (isFileUri || isAbsPath || isRelFile) {
    const validLine =
      line !== undefined && Number.isFinite(line) && line > 0 ? line : undefined;
    let validEndLine =
      endLine !== undefined && Number.isFinite(endLine) && endLine > 0
        ? endLine
        : undefined;
    if (validLine !== undefined && validEndLine !== undefined && validEndLine < validLine) {
      validEndLine = validLine;
    }
    const citation: LocalFileCitation = { ref: href, line: validLine };
    if (validEndLine !== undefined) {
      citation.endLine = validEndLine;
    }
    return citation;
  }
  return null;
}

const CITATION_CLOSE_GRACE_MS = 120;

function CitationChip({
  citation,
  onOpenCitation,
}: {
  citation: ChatCitation;
  onOpenCitation?: (citation: ChatCitation) => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const tooltipId = `citation-tooltip-${useId().replace(/:/g, "")}`;
  const ariaLabel = citationAriaLabel(citation);

  const cancelScheduledClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const closeNow = useCallback(() => {
    cancelScheduledClose();
    setOpen(false);
  }, [cancelScheduledClose]);

  const scheduleClose = useCallback(() => {
    cancelScheduledClose();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setOpen(false);
    }, CITATION_CLOSE_GRACE_MS);
  }, [cancelScheduledClose]);

  const openNow = useCallback(() => {
    cancelScheduledClose();
    setOpen(true);
  }, [cancelScheduledClose]);

  const setTriggerRef = useCallback((element: HTMLElement | null) => {
    triggerRef.current = element;
  }, []);

  useEffect(() => cancelScheduledClose, [cancelScheduledClose]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeNow();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, closeNow]);

  const popover = open ? (
    <CitationPopover
      id={tooltipId}
      citation={citation}
      anchorRef={triggerRef}
      onPointerEnter={openNow}
      onPointerLeave={scheduleClose}
    />
  ) : null;

  if (citation.resolvable) {
    return (
      <>
        <button
          ref={setTriggerRef}
          type="button"
          aria-label={ariaLabel}
          aria-describedby={open ? tooltipId : undefined}
          onPointerEnter={openNow}
          onPointerLeave={scheduleClose}
          onFocus={openNow}
          onBlur={closeNow}
          onClick={() => {
            closeNow();
            onOpenCitation?.(citation);
          }}
          className="inline-flex cursor-pointer items-center justify-center rounded-full border border-separator-border-strong bg-background-secondary-default px-1.5 text-caption-2-semibold tabular-nums text-text-secondary outline-none transition-colors hover:border-accent-500 hover:bg-accent-50 hover:text-accent-600 focus-visible:border-accent-500 focus-visible:text-accent-600 focus-visible:ring-2 focus-visible:ring-border-focus-ring"
        >
          {citation.id}
        </button>
        {popover}
      </>
    );
  }

  return (
    <>
      <span
        ref={setTriggerRef}
        role="button"
        tabIndex={0}
        aria-disabled="true"
        aria-label={ariaLabel}
        aria-describedby={open ? tooltipId : undefined}
        onPointerEnter={openNow}
        onPointerLeave={scheduleClose}
        onFocus={openNow}
        onBlur={closeNow}
        className="inline-flex cursor-default items-center justify-center rounded-full border border-dashed border-separator-border-strong bg-background-secondary-default px-1.5 text-caption-2-semibold tabular-nums text-text-tertiary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
      >
        {citation.id}
      </span>
      {popover}
    </>
  );
}

interface RichMarkdownProps {
  content: string;
  theme?: "light" | "dark";
  emptyMessage?: string;
  stripLeadingH1?: boolean;
  searchQuery?: string;
  idPrefix?: string;
  onSelectArtifact?: (file: string) => void;
  onOpenLocalFile?: (citation: LocalFileCitation) => void;
  citations?: ChatCitation[];
  onOpenCitation?: (citation: ChatCitation) => void;
}

interface CitationMount {
  key: string;
  citation: ChatCitation;
  node: HTMLSpanElement;
}

export function RichMarkdown({
  content,
  theme = "light",
  emptyMessage = "No content yet.",
  stripLeadingH1 = true,
  searchQuery = "",
  idPrefix,
  onSelectArtifact,
  onOpenLocalFile,
  citations,
  onOpenCitation,
}: RichMarkdownProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [citationMounts, setCitationMounts] = useState<CitationMount[]>([]);
  const mountGenerationRef = useRef(0);
  const renderIdPrefix = useId().replace(/:/g, "");
  const effectiveIdPrefix = idPrefix ?? `${renderIdPrefix}-heading`;

  const trimmed = useMemo(() => cleanMarkdown(content, stripLeadingH1), [content, stripLeadingH1]);
  const safeHtml = useMemo(() => {
    if (!trimmed) return "";
    const rawHtml = marked.parse(trimmed) as string;
    return DOMPurify.sanitize(linkRemoteImages(rawHtml), {
      USE_PROFILES: { html: true },
    });
  }, [trimmed]);
  const citationMap = useMemo(() => {
    const map = new Map<string, ChatCitation>();
    for (const citation of citations ?? []) {
      map.set(citation.citation_marker ?? `[${citation.id}]`, citation);
    }
    return map;
  }, [citations]);

  useEffect(() => {
    const root = containerRef.current;
    if (!root || !trimmed) {
      setCitationMounts((prev) => (prev.length === 0 ? prev : []));
      return;
    }

    // Always restore clean sanitized HTML before applying search marks or Mermaid SVGs
    root.innerHTML = safeHtml;

    // Tag headings with deterministic IDs for Outline scrolling
    const headingEls = Array.from(root.querySelectorAll("h1, h2, h3"));
    headingEls.forEach((el, idx) => {
      el.id = `${effectiveIdPrefix}-${idx}`;
    });

    const nextMounts: Array<{ citation: ChatCitation; node: HTMLSpanElement }> = [];
    if (citationMap.size > 0) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const textNodes: Text[] = [];
      let node = walker.nextNode();
      while (node) {
        const parent = node.parentElement;
        if (parent && !parent.closest("script, style, code, pre, a, .mermaid-diagram")) {
          textNodes.push(node as Text);
        }
        node = walker.nextNode();
      }

      for (const textNode of textNodes) {
        const text = textNode.textContent ?? "";
        if (!text.includes("[")) continue;
        const pattern = /\[(?:\d+|cite:[0-9a-f]+(?:-\d+)?)\]/g;
        const matches: Array<{ start: number; end: number; citation: ChatCitation }> = [];
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(text)) !== null) {
          const citation = citationMap.get(match[0]);
          if (citation) {
            matches.push({ start: match.index, end: match.index + match[0].length, citation });
          }
        }
        if (matches.length === 0) continue;

        const fragment = document.createDocumentFragment();
        let cursor = 0;
        for (const entry of matches) {
          if (entry.start > cursor) {
            fragment.appendChild(document.createTextNode(text.slice(cursor, entry.start)));
          }
          const mount = document.createElement("span");
          mount.dataset.citationId = String(entry.citation.id);
          mount.style.setProperty("display", "inline-flex");
          mount.style.setProperty("align-items", "center");
          mount.style.setProperty("vertical-align", "baseline");
          mount.style.setProperty("margin-inline", "2px");
          fragment.appendChild(mount);
          nextMounts.push({ citation: entry.citation, node: mount });
          cursor = entry.end;
        }
        if (cursor < text.length) {
          fragment.appendChild(document.createTextNode(text.slice(cursor)));
        }
        textNode.replaceWith(fragment);
      }
    }

    if (nextMounts.length === 0) {
      setCitationMounts((prev) => (prev.length === 0 ? prev : []));
    } else {
      const generation = ++mountGenerationRef.current;
      setCitationMounts(
        nextMounts.map((mount, index) => ({
          key: `${generation}-${mount.citation.id}-${index}`,
          citation: mount.citation,
          node: mount.node,
        }))
      );
    }

    // Highlight search matches inside text nodes (skipping code/svg)
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const matches: Text[] = [];
      let node = walker.nextNode();
      while (node) {
        const parentTag = node.parentElement?.tagName;
        if (
          parentTag !== "SCRIPT" &&
          parentTag !== "STYLE" &&
          !node.parentElement?.closest(".mermaid-diagram") &&
          node.textContent &&
          node.textContent.toLowerCase().includes(q)
        ) {
          matches.push(node as Text);
        }
        node = walker.nextNode();
      }

      let firstMark: HTMLElement | null = null;
      for (const textNode of matches) {
        const text = textNode.textContent ?? "";
        const lower = text.toLowerCase();
        const frag = document.createDocumentFragment();
        let cursor = 0;
        let pos = lower.indexOf(q, cursor);
        while (pos !== -1) {
          if (pos > cursor) {
            frag.appendChild(document.createTextNode(text.slice(cursor, pos)));
          }
          const mark = document.createElement("mark");
          mark.className = "md-search-hit";
          mark.textContent = text.slice(pos, pos + q.length);
          if (!firstMark) firstMark = mark;
          frag.appendChild(mark);
          cursor = pos + q.length;
          pos = lower.indexOf(q, cursor);
        }
        if (cursor < text.length) {
          frag.appendChild(document.createTextNode(text.slice(cursor)));
        }
        textNode.replaceWith(frag);
      }

      if (firstMark) {
        firstMark.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }

    const codeBlocks = Array.from(root.querySelectorAll("pre > code.language-mermaid"));
    if (codeBlocks.length === 0) return;

    mermaid.initialize({
      startOnLoad: false,
      theme: theme === "dark" ? "dark" : "default",
      securityLevel: "strict",
    });

    let cancelled = false;

    const renderDiagrams = async () => {
      for (let idx = 0; idx < codeBlocks.length; idx++) {
        const codeEl = codeBlocks[idx];
        const preEl = codeEl.parentElement;
        if (!preEl) continue;
        const graphDef = codeEl.textContent ?? "";
        const diagramId = `mmd-${renderIdPrefix}-${idx}-${Date.now()}`;
        try {
          const { svg } = await mermaid.render(diagramId, graphDef);
          if (cancelled) return;
          const wrapper = document.createElement("div");
          wrapper.className = "mermaid-diagram";
          wrapper.innerHTML = svg;
          const diagram = wrapper.querySelector("svg");
          if (diagram && !diagram.hasAttribute("aria-labelledby") && !diagram.hasAttribute("aria-label")) {
            diagram.setAttribute("aria-label", `Mermaid diagram ${idx + 1}`);
          }

          const source = document.createElement("details");
          const summary = document.createElement("summary");
          summary.className = "min-h-6 cursor-pointer text-caption-1-medium text-text-secondary";
          summary.textContent = `Diagram source (${idx + 1})`;
          const sourceCode = preEl.cloneNode(true) as HTMLPreElement;
          sourceCode.tabIndex = 0;
          source.append(summary, sourceCode);
          wrapper.append(source);
          preEl.replaceWith(wrapper);
        } catch {
          // Keep original code block if mermaid syntax is incomplete/invalid
        }
      }
    };

    renderDiagrams();
    return () => {
      cancelled = true;
    };
  }, [safeHtml, theme, trimmed, renderIdPrefix, searchQuery, idPrefix, citationMap]);

  if (!trimmed) {
    return <div className="rich-md-empty">{emptyMessage}</div>;
  }

  return (
    <>
      <div
        ref={containerRef}
        className="rich-md"
        onClick={(e) => {
          const anchor = (e.target as HTMLElement | null)?.closest("a");
          if (!anchor) return;
          const href = anchor.getAttribute("href")?.trim();
          if (!href) return;
          const normalized = href.replace(/^\.\//, "");
          if (onSelectArtifact && normalized.startsWith("evidence/") && normalized.endsWith(".md")) {
            e.preventDefault();
            onSelectArtifact(normalized);
            return;
          }
          if (onOpenLocalFile) {
            const citation = parseLocalFileHref(href);
            if (citation) {
              e.preventDefault();
              onOpenLocalFile(citation);
            }
          }
        }}
        dangerouslySetInnerHTML={{ __html: safeHtml }}
      />
      {citationMounts.map((mount) => {
        return createPortal(
          <CitationChip citation={mount.citation} onOpenCitation={onOpenCitation} />,
          mount.node,
          mount.key
        );
      })}
    </>
  );
}
