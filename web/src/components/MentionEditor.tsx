import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import type { ClipboardEvent, KeyboardEvent } from "react";
import {
  RiFileCodeLine,
  RiFileCopy2Line,
  RiFileList3Line,
  RiFileTextLine,
  RiFolderLine,
  RiImageLine,
  RiMusic2Line,
  RiTableLine,
  RiVideoLine,
} from "@remixicon/react";
import { cx } from "@/utils/cx";
import type { MentionFileItem } from "../types";
import { mentionLabel, serializeMentions } from "../utils/mentions";
import type { MentionKind, Segment } from "../utils/mentions";

export type { MentionKind, Segment };

const CHIP_CLASS =
  "mx-0.5 inline-flex max-w-full items-center gap-1 rounded-md border border-separator-border bg-background-tertiary-default px-1.5 py-px align-baseline text-caption-1-medium text-text-primary select-none";

export function normalizeSegments(segments: Segment[]): Segment[] {
  const out: Segment[] = [];
  for (const seg of segments) {
    if (seg.type === "text") {
      if (!seg.text) continue;
      const last = out[out.length - 1];
      if (last && last.type === "text") {
        last.text += seg.text;
        continue;
      }
      out.push({ type: "text", text: seg.text });
    } else {
      out.push(seg);
    }
  }
  return out;
}

function segmentsFromDom(root: HTMLElement): Segment[] {
  const out: Segment[] = [];
  const pushText = (t: string) => {
    if (t) out.push({ type: "text", text: t });
  };
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      pushText(node.textContent ?? "");
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    if (el.dataset?.mentionChip) {
      try {
        const p = JSON.parse(el.dataset.mentionChip) as {
          kind: MentionKind;
          target: string;
          path: string;
        };
        out.push({ type: "mention", kind: p.kind, target: p.target, path: p.path });
      } catch {
        pushText(el.textContent ?? "");
      }
      return;
    }
    if (el.tagName === "BR") {
      pushText("\n");
      return;
    }
    const isBlock = el.tagName === "DIV" || el.tagName === "P";
    const before = serializeMentions(out);
    el.childNodes.forEach(walk);
    if (isBlock) {
      const after = serializeMentions(out);
      if (after !== before && !after.endsWith("\n")) pushText("\n");
    }
  };
  root.childNodes.forEach(walk);
  return normalizeSegments(out);
}

function makeChip(seg: Extract<Segment, { type: "mention" }>): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.contentEditable = "false";
  chip.dataset.mentionChip = JSON.stringify({ kind: seg.kind, target: seg.target, path: seg.path });
  chip.className = CHIP_CLASS;
  chip.title = `@${seg.kind}:${mentionLabel(seg)}`;
  const at = document.createElement("span");
  at.setAttribute("aria-hidden", "true");
  at.className = "shrink-0 text-text-tertiary";
  at.textContent = "@";
  chip.appendChild(at);
  const iconSlot = document.createElement("span");
  iconSlot.dataset.mentionIcon = "";
  iconSlot.className = "inline-flex shrink-0 items-center text-foreground-icon-tertiary";
  chip.appendChild(iconSlot);
  const outer = document.createElement("span");
  outer.className = "truncate";
  const targetSpan = document.createElement("span");
  targetSpan.className = "text-text-tertiary";
  targetSpan.textContent = `${seg.target}/`;
  outer.appendChild(targetSpan);
  outer.appendChild(document.createTextNode(seg.path));
  chip.appendChild(outer);
  return chip;
}

function renderSegmentsInto(root: HTMLElement, segments: Segment[], iconHosts: Map<string, HTMLElement>) {
  root.textContent = "";
  for (const seg of segments) {
    if (seg.type === "text") {
      root.appendChild(document.createTextNode(seg.text));
    } else {
      const chip = makeChip(seg);
      const slot = chip.querySelector<HTMLElement>("[data-mention-icon]");
      const host = iconHosts.get(iconKey(seg));
      if (slot && host) slot.appendChild(host.cloneNode(true));
      root.appendChild(chip);
    }
  }
  if (root.lastChild == null || root.lastChild.nodeType !== Node.TEXT_NODE) {
    root.appendChild(document.createTextNode(""));
  }
}

function iconKey(seg: Extract<Segment, { type: "mention" }>): string {
  if (seg.kind === "dir") return "dir";
  const ext = seg.path.split(".").pop()?.toLowerCase() ?? "";
  if (["csv", "xls", "xlsx", "tsv"].includes(ext)) return "table";
  if (
    ["json", "ts", "tsx", "js", "jsx", "rs", "py", "go", "java", "c", "h", "cpp", "hpp", "cs", "rb", "php", "html", "css", "scss", "sh", "yml", "yaml", "toml"].includes(ext)
  )
    return "code";
  if (["mp4", "mov", "webm", "avi", "mkv"].includes(ext)) return "video";
  if (["png", "jpeg", "jpg", "gif", "webp", "svg", "ico", "bmp", "avif"].includes(ext)) return "image";
  if (["mp3", "wav", "ogg", "flac", "m4a"].includes(ext)) return "music";
  if (["pdf", "md", "txt", "doc", "docx", "log", "rtf"].includes(ext)) return "text";
  if (ext === "lock") return "list";
  return "file";
}

const ICON_COMPONENTS: Record<string, typeof RiFileCopy2Line> = {
  dir: RiFolderLine,
  table: RiTableLine,
  code: RiFileCodeLine,
  video: RiVideoLine,
  image: RiImageLine,
  music: RiMusic2Line,
  text: RiFileTextLine,
  list: RiFileList3Line,
  file: RiFileCopy2Line,
};

function placeCaretAfter(node: Node | null, root: HTMLElement) {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  if (node && node.nodeType === Node.TEXT_NODE) {
    range.setStart(node, node.textContent?.length ?? 0);
  } else if (node?.nextSibling?.nodeType === Node.TEXT_NODE) {
    range.setStart(node.nextSibling as Text, 0);
  } else if (root.lastChild?.nodeType === Node.TEXT_NODE) {
    range.setStart(root.lastChild as Text, (root.lastChild as Text).length);
  } else {
    range.setStart(root, root.childNodes.length);
  }
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
}

function caretTextNode(root: HTMLElement): { node: Text; offset: number } | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  let node: Node | null = range.startContainer;
  if (!root.contains(node)) return null;
  let offset = range.startOffset;
  if (node.nodeType !== Node.TEXT_NODE) {
    // Resolve element-boundary caret to the nearest text node.
    let resolved: Text | null = null;
    if (offset > 0) {
      let prev: Node | null = node.childNodes[offset - 1] ?? null;
      while (prev) {
        if (prev.nodeType === Node.TEXT_NODE) { resolved = prev as Text; offset = resolved.length; break; }
        const w = document.createTreeWalker(prev, NodeFilter.SHOW_TEXT);
        let last: Node | null = null;
        let n: Node | null;
        while ((n = w.nextNode())) last = n;
        if (last) { resolved = last as Text; offset = resolved.length; break; }
        prev = prev.previousSibling;
      }
    }
    if (!resolved && node.childNodes.length > 0) {
      const w = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      let first: Node | null = null;
      let n: Node | null;
      while ((n = w.nextNode())) { first = n; break; }
      if (first) { resolved = first as Text; offset = 0; }
    }
    if (!resolved) return null;
    node = resolved;
  }
  return { node: node as Text, offset };
}

function queryInText(text: string, offset: number): { query: string; start: number } | null {
  const before = text.slice(0, offset);
  const m = before.match(/(?:^|\s)@([^\s@]*)$/);
  if (!m || m.index == null) return null;
  return { query: m[1], start: m.index };
}

export interface MentionEditorHandle {
  insertMention: (item: MentionFileItem) => void;
  appendText: (text: string) => void;
  clear: () => void;
  focus: () => void;
  getSegments: () => Segment[];
}

export interface MentionEditorProps {
  onChange: (segments: Segment[]) => void;
  placeholder?: string;
  disabled?: boolean;
  onMentionQuery?: (query: string | null) => void;
  onSubmit?: () => void;
  onPasteFiles?: (files: File[]) => void;
  className?: string;
}

export const MentionEditor = forwardRef<MentionEditorHandle, MentionEditorProps>(
  function MentionEditor(
    { onChange, placeholder, disabled = false, onMentionQuery, onSubmit, onPasteFiles, className },
    ref
  ) {
    const rootRef = useRef<HTMLDivElement>(null);
    const templatesRef = useRef<Map<string, HTMLElement>>(new Map());
    const onChangeRef = useRef(onChange);
    const onMentionQueryRef = useRef(onMentionQuery);
    const onSubmitRef = useRef(onSubmit);
    const onPasteFilesRef = useRef(onPasteFiles);
    onChangeRef.current = onChange;
    onMentionQueryRef.current = onMentionQuery;
    onSubmitRef.current = onSubmit;
    onPasteFilesRef.current = onPasteFiles;

    useEffect(() => {
      const root = rootRef.current;
      if (!root) return;
      const hosts = new Map<string, HTMLElement>();
      const container = root.closest("[data-mention-editor]") ?? root.parentElement;
      container
        ?.querySelectorAll<HTMLElement>("[data-icon-template]")
        .forEach((t) => {
          hosts.set(t.dataset.iconTemplate ?? "", t);
        });
      templatesRef.current = hosts;
      renderSegmentsInto(root, [], hosts);
    }, []);

    const emit = () => {
      const root = rootRef.current;
      if (!root) return;
      onChangeRef.current(segmentsFromDom(root));
    };

    const reportQuery = () => {
      const cb = onMentionQueryRef.current;
      if (!cb) return;
      const root = rootRef.current;
      if (!root) return;
      const caret = caretTextNode(root);
      if (!caret) {
        cb(null);
        return;
      }
      const found = queryInText(caret.node.textContent ?? "", caret.offset);
      cb(found ? found.query : null);
    };

    const insertMention = (item: MentionFileItem) => {
      const root = rootRef.current;
      if (!root) return;
      const mention: Segment = { type: "mention", kind: item.kind, target: item.target, path: item.path };
      root.focus();
      const caret = caretTextNode(root);
      if (caret) {
        const text = caret.node.textContent ?? "";
        const found = queryInText(text, caret.offset);
        const qStart = found ? found.start : caret.offset;
        const leadingWs =
          found && /^\s/.test(text.slice(found.start, found.start + 1)) ? text[found.start] : "";
        const before = text.slice(0, qStart) + leadingWs;
        const after = text.slice(caret.offset);
        const parent = caret.node.parentNode;
        if (parent) {
          const beforeNode = document.createTextNode(before);
          const spaceNode = document.createTextNode(" " + after);
          const chip = makeChip(mention as Extract<Segment, { type: "mention" }>);
          const slot = chip.querySelector<HTMLElement>("[data-mention-icon]");
          const host = templatesRef.current.get(iconKey(mention as Extract<Segment, { type: "mention" }>));
          if (slot && host) slot.appendChild(host.cloneNode(true));
          parent.insertBefore(beforeNode, caret.node);
          parent.insertBefore(chip, caret.node);
          parent.insertBefore(spaceNode, caret.node);
          parent.removeChild(caret.node);
          placeCaretAfter(spaceNode, root);
          emit();
          // Caret is after the inserted space; clear popup query.
          onMentionQueryRef.current?.(null);
          return;
        }
      }
      // Fallback: append at end.
      const chip = makeChip(mention as Extract<Segment, { type: "mention" }>);
      const slot = chip.querySelector<HTMLElement>("[data-mention-icon]");
      const host = templatesRef.current.get(iconKey(mention as Extract<Segment, { type: "mention" }>));
      if (slot && host) slot.appendChild(host.cloneNode(true));
      root.appendChild(document.createTextNode(" "));
      root.appendChild(chip);
      const tail = document.createTextNode(" ");
      root.appendChild(tail);
      placeCaretAfter(tail, root);
      emit();
      onMentionQueryRef.current?.(null);
    };

    const appendText = (text: string) => {
      const root = rootRef.current;
      if (!root || !text) return;
      const current = segmentsFromDom(root);
      const serialized = serializeMentions(current);
      const lead = serialized.trim() ? " " : "";
      const last = root.lastChild;
      if (last && last.nodeType === Node.TEXT_NODE) {
        (last as Text).data += lead + text;
        placeCaretAfter(last, root);
      } else {
        const node = document.createTextNode(lead + text);
        root.appendChild(node);
        placeCaretAfter(node, root);
      }
      emit();
    };

    const clear = () => {
      const root = rootRef.current;
      if (!root) return;
      renderSegmentsInto(root, [], templatesRef.current);
      emit();
      onMentionQueryRef.current?.(null);
    };

    useImperativeHandle(ref, () => ({
      insertMention,
      appendText,
      clear,
      focus: () => rootRef.current?.focus(),
      getSegments: () => (rootRef.current ? segmentsFromDom(rootRef.current) : []),
    }));

    const handleInput = () => {
      emit();
      reportQuery();
    };

    const handleChipDeletion = (e: KeyboardEvent<HTMLDivElement>) => {
      const root = rootRef.current;
      if (!root) return;
      const caret = caretTextNode(root);
      if (!caret) return;
      const text = caret.node.textContent ?? "";
      if (e.key === "Backspace" && caret.offset === 0) {
        let prev: Node | null = caret.node.previousSibling;
        while (prev && prev.nodeType === Node.TEXT_NODE && !(prev.textContent)) prev = prev.previousSibling;
        if (prev && prev.nodeType === Node.ELEMENT_NODE && (prev as HTMLElement).dataset?.mentionChip) {
          e.preventDefault();
          const anchor = prev.previousSibling;
          prev.parentNode?.removeChild(prev);
          placeCaretAfter(anchor, root);
          emit();
        }
      } else if (e.key === "Delete" && caret.offset >= text.length) {
        let next: Node | null = caret.node.nextSibling;
        while (next && next.nodeType === Node.TEXT_NODE && !(next.textContent)) next = next.nextSibling;
        if (next && next.nodeType === Node.ELEMENT_NODE && (next as HTMLElement).dataset?.mentionChip) {
          e.preventDefault();
          const anchor = caret.node;
          next.parentNode?.removeChild(next);
          placeCaretAfter(anchor, root);
          emit();
        }
      }
    };

    const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
      if (disabled) return;
      if (e.nativeEvent.isComposing) return;
      if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        onSubmitRef.current?.();
        return;
      }
      if (e.key === "Enter" && e.shiftKey) {
        e.preventDefault();
        document.execCommand("insertLineBreak");
        return;
      }
      if (e.key === "Backspace" || e.key === "Delete") handleChipDeletion(e);
    };

    const handlePaste = (e: ClipboardEvent<HTMLDivElement>) => {
      const items = Array.from(e.clipboardData?.items ?? []);
      const files: File[] = [];
      for (const item of items) {
        if (item.kind === "file") {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
      if (files.length > 0) {
        e.preventDefault();
        onPasteFilesRef.current?.(files);
        return;
      }
      const text = e.clipboardData.getData("text/plain");
      if (text) {
        e.preventDefault();
        document.execCommand("insertText", false, text);
      }
    };

    return (
      <div data-mention-editor className={cx("relative", className)}>
        <div
          ref={rootRef}
          contentEditable={!disabled}
          suppressContentEditableWarning
          role="textbox"
          aria-multiline="true"
          aria-label="Message"
          spellCheck={false}
          data-placeholder={placeholder ?? ""}
          onInput={handleInput}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onClick={reportQuery}
          onKeyUp={(e) => {
            if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) reportQuery();
          }}
          onFocus={reportQuery}
          className={cx(
            "max-h-40 w-full overflow-y-auto whitespace-pre-wrap wrap-anywhere break-words bg-transparent px-1 py-0.5 text-body-2-regular leading-relaxed text-text-primary outline-none empty:before:text-text-placeholder empty:before:content-[attr(data-placeholder)]"
          )}
        />
        <div aria-hidden className="hidden">
          {Object.entries(ICON_COMPONENTS).map(([key, Icon]) => (
            <span key={key} data-icon-template={key}>
              <Icon className="size-3.5" />
            </span>
          ))}
        </div>
      </div>
    );
  }
);
