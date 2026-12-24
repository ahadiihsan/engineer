import type { ChatCitation } from "../types";

/** The literal marker the model writes in prose to reference this citation. */
export function citationMarker(citation: ChatCitation): string {
  return citation.citation_marker ?? `[${citation.id}]`;
}

// Fenced blocks (closed or running to the end) and inline code spans.
const CODE_SOURCE = [
  "^[ \\t>]*(?:(?:[-*+]|\\d+[.)])[ \\t]+)*(?<fence>`{3,}|~{3,})[^\\n`]*\\n[\\s\\S]*?(?:^[ \\t>]*\\k<fence>[`~]*[ \\t]*$|(?![\\s\\S]))",
  "(?<!`)(?<ticks>`+)(?!`)(?:(?!\\n[ \\t]*\\n)[\\s\\S])*?(?<!`)\\k<ticks>(?!`)",
].join("|");

/**
 * Removes citation markers from message markdown so pasted prose has no dangling
 * references. Only markers backed by a citation are removed, and code is left as is.
 */
export function stripCitationMarkers(text: string, citations: ChatCitation[] = []): string {
  if (citations.length === 0) return text;
  const marker = `(?:${citations
    .map((citation) => citationMarker(citation).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|")})(?!\\()`;
  const run = `${marker}(?:,?[ \\t]*${marker})*`;
  const pattern = new RegExp(
    `(?<code>${CODE_SOURCE})|^(?<indent>[ \\t]*)${run}[ \\t]*|[ \\t]*${run}`,
    "gm",
  );
  return text.replace(pattern, (...args) => {
    const { code, indent } = args[args.length - 1] as Record<string, string | undefined>;
    return code ?? indent ?? "";
  });
}

const CHIP_SELECTOR = "[data-citation-id]";

function isChip(node: Node | null): boolean {
  return node instanceof Element && node.matches(CHIP_SELECTOR);
}

/**
 * Clones the selection without citation chips. Returns null when the selection has
 * no chips, so the browser's own copy can run.
 */
export function selectionWithoutCitations(range: Range): HTMLElement | null {
  const fragment = range.cloneContents();
  const chips = Array.from(fragment.querySelectorAll(CHIP_SELECTOR));
  if (chips.length === 0) return null;

  for (const chip of chips) {
    const next = chip.nextSibling;
    if (next instanceof Text && isChip(next.nextSibling) && /^\s*,?\s*$/.test(next.data)) {
      next.remove();
    }
  }
  for (const chip of chips) {
    const previous = chip.previousSibling;
    if (previous instanceof Text) previous.data = previous.data.replace(/[ \t\u00a0]+$/, "");
    chip.remove();
  }
  fragment.querySelectorAll("button").forEach((button) => button.remove());

  // cloneContents drops the common ancestor, so restore list, table and inline formatting.
  let content: Node = fragment;
  let ancestor =
    range.commonAncestorContainer instanceof Element
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;
  while (ancestor?.closest(".rich-md") && !ancestor.matches(".rich-md")) {
    const wrapper = ancestor.cloneNode(false);
    wrapper.appendChild(content);
    content = wrapper;
    ancestor = ancestor.parentElement;
  }

  const root = document.createElement("div");
  root.appendChild(content);
  return root;
}

/** Copy handler for a transcript: keeps citation chips out of copied selections. */
export function copySelectionWithoutCitations(event: {
  target: EventTarget;
  clipboardData: DataTransfer;
  preventDefault: () => void;
}) {
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
  const root = selectionWithoutCitations(selection.getRangeAt(0));
  if (!root) return;

  const html = root.innerHTML;
  // innerText only yields line breaks between blocks while the element is rendered.
  root.style.cssText = "position:fixed;top:0;left:-9999px";
  document.body.appendChild(root);
  const plain = root.innerText ?? root.textContent ?? "";
  root.remove();

  event.clipboardData.setData("text/plain", plain);
  event.clipboardData.setData("text/html", html);
  event.preventDefault();
}
