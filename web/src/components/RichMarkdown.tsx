import { useEffect, useId, useMemo, useRef } from "react";
import DOMPurify from "dompurify";
import { marked } from "marked";
import mermaid from "mermaid";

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
  const hashMatch = href.match(/#L(\d+)(?:-L?\d+)?$/i);
  if (hashMatch) {
    line = Number.parseInt(hashMatch[1], 10);
  } else {
    const colonMatch = href.match(/:(\d+)(?::\d+)?$/);
    if (colonMatch) {
      line = Number.parseInt(colonMatch[1], 10);
    }
  }

  const isFileUri = href.startsWith("file://");
  const isAbsPath = href.startsWith("/");
  const isRelFile =
    !href.includes("://") &&
    (/\.[a-zA-Z0-9]{1,10}(?:#L\d+(?:-L?\d+)?|:\d+(?::\d+)?)?$/.test(href) || line != null);

  if (isFileUri || isAbsPath || isRelFile) {
    return { ref: href, line: line && Number.isFinite(line) && line > 0 ? line : undefined };
  }
  return null;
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
}: RichMarkdownProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const renderIdPrefix = useId().replace(/:/g, "");
  const effectiveIdPrefix = idPrefix ?? `${renderIdPrefix}-heading`;

  const trimmed = useMemo(() => cleanMarkdown(content, stripLeadingH1), [content, stripLeadingH1]);
  const safeHtml = useMemo(() => {
    if (!trimmed) return "";
    const rawHtml = marked.parse(trimmed) as string;
    return DOMPurify.sanitize(rawHtml, {
      USE_PROFILES: { html: true },
    });
  }, [trimmed]);

  useEffect(() => {
    const root = containerRef.current;
    if (!root || !trimmed) return;

    // Always restore clean sanitized HTML before applying search marks or Mermaid SVGs
    root.innerHTML = safeHtml;

    // Tag headings with deterministic IDs for Outline scrolling
    const headingEls = Array.from(root.querySelectorAll("h1, h2, h3"));
    headingEls.forEach((el, idx) => {
      el.id = `${effectiveIdPrefix}-${idx}`;
    });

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
  }, [safeHtml, theme, trimmed, renderIdPrefix, searchQuery, idPrefix]);

  if (!trimmed) {
    return <div className="rich-md-empty">{emptyMessage}</div>;
  }

  return (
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
  );
}
