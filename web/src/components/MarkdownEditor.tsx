import { useId, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import {
  RiBold,
  RiCodeBoxLine,
  RiCodeLine,
  RiDoubleQuotesL,
  RiEditLine,
  RiEyeLine,
  RiFileTextLine,
  RiH2,
  RiItalic,
  RiLayoutColumnLine,
  RiLink,
  RiListCheck3,
  RiListOrdered,
  RiListUnordered,
} from "@remixicon/react";
import { RichMarkdown } from "./RichMarkdown";
import { Button } from "@/ds/Button";
import { ButtonGroup, GroupButton } from "@/ds/ButtonGroup";
import { cx } from "@/ds/cx";

type EditorMode = "write" | "split" | "preview";

export interface MarkdownEditorProps {
  label?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  theme?: "light" | "dark";
  template?: string;
  templateLabel?: string;
  fillHeight?: boolean;
  className?: string;
}

export function MarkdownEditor({
  label,
  value,
  onChange,
  placeholder,
  disabled = false,
  theme = "light",
  template,
  templateLabel = "Insert template",
  fillHeight = false,
  className,
}: MarkdownEditorProps) {
  const textareaId = useId();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [mode, setMode] = useState<EditorMode>("write");

  const focusSelection = (start: number, end: number) => {
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(start, end);
    });
  };

  const applyWrap = (before: string, after: string, fallback: string) => {
    const el = textareaRef.current;
    if (!el || disabled) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = value.slice(start, end);
    const inner = selected || fallback;
    const next = value.slice(0, start) + before + inner + after + value.slice(end);
    onChange(next);
    focusSelection(start + before.length, start + before.length + inner.length);
  };

  const applyLinePrefix = (prefix: string) => {
    const el = textareaRef.current;
    if (!el || disabled) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const lineStart = value.lastIndexOf("\n", start - 1) + 1;
    const lineEndIdx = value.indexOf("\n", end);
    const lineEnd = lineEndIdx === -1 ? value.length : lineEndIdx;
    const block = value.slice(lineStart, lineEnd);
    const lines = block.split("\n");
    const updated = lines.map((line) => (line.startsWith(prefix) ? line.slice(prefix.length) : `${prefix}${line}`)).join("\n");
    const next = value.slice(0, lineStart) + updated + value.slice(lineEnd);
    onChange(next);
    focusSelection(lineStart, lineStart + updated.length);
  };

  const applyCodeBlock = () => {
    const el = textareaRef.current;
    if (!el || disabled) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = value.slice(start, end) || "code";
    const needsLeadingNewline = start > 0 && value[start - 1] !== "\n";
    const prefix = needsLeadingNewline ? "\n```\n" : "```\n";
    const suffix = "\n```";
    const next = value.slice(0, start) + prefix + selected + suffix + value.slice(end);
    onChange(next);
    focusSelection(start + prefix.length, start + prefix.length + selected.length);
  };

  const handleInsertTemplate = () => {
    if (!template || disabled) return;
    const trimmed = value.trim();
    const next = trimmed ? `${value.replace(/\s+$/, "")}\n\n${template}` : template;
    onChange(next);
    if (mode === "preview") setMode("write");
    focusSelection(next.length, next.length);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (disabled) return;
    const mod = e.metaKey || e.ctrlKey;

    if (mod && !e.shiftKey && !e.altKey) {
      const key = e.key.toLowerCase();
      if (key === "b") {
        e.preventDefault();
        applyWrap("**", "**", "bold text");
        return;
      }
      if (key === "i") {
        e.preventDefault();
        applyWrap("*", "*", "italic text");
        return;
      }
      if (key === "k") {
        e.preventDefault();
        applyWrap("[", "](https://)", "link text");
        return;
      }
    }

    if (e.key === "Enter" && !e.shiftKey && !mod && !e.altKey) {
      const el = e.currentTarget;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      if (start !== end) return;

      const lineStart = value.lastIndexOf("\n", start - 1) + 1;
      const currentLine = value.slice(lineStart, start);
      const listMatch = currentLine.match(/^(\s*)(- \[[ xX]\] |- |\* |> |(\d+)\. )(.*)$/);
      if (!listMatch) return;

      e.preventDefault();
      const [, indent, marker, numStr, content] = listMatch;
      if (!content.trim()) {
        // Exit list when pressing Enter on an empty list item
        const next = value.slice(0, lineStart) + value.slice(start);
        onChange(next);
        focusSelection(lineStart, lineStart);
        return;
      }

      const nextMarker = numStr ? `${Number(numStr) + 1}. ` : marker.startsWith("- [") ? "- [ ] " : marker;
      const insertion = `\n${indent}${nextMarker}`;
      const next = value.slice(0, start) + insertion + value.slice(end);
      onChange(next);
      const cursor = start + insertion.length;
      focusSelection(cursor, cursor);
    }
  };

  const lineCount = value ? value.split("\n").length : 0;

  return (
    <div className={cx("flex flex-col gap-1.5", fillHeight && "min-h-0 flex-1", className)}>
      {label && (
        <div className="flex shrink-0 items-center justify-between gap-2">
          <label htmlFor={textareaId} className="text-label text-ink">{label}</label>
          <span className="rounded-md bg-ink/6 px-1.5 py-0.5 text-caption text-ink-soft">
            Markdown
          </span>
        </div>
      )}

      <div
        className={cx(
          "flex flex-col overflow-hidden rounded-control border border-line-strong bg-surface focus-within:ring-2 focus-within:ring-ink",
          fillHeight && "min-h-0 flex-1",
        )}
      >
        {/* Toolbar + View Mode Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-ground px-2.5 py-2">
          <div className={cx("flex flex-wrap items-center gap-1.5", mode === "preview" && "pointer-events-none opacity-45")}>
            <ButtonGroup label="Text formatting">
              <GroupButton
                icon={RiH2}
                label="Heading"
                isDisabled={disabled || mode === "preview"}
                onPress={() => applyLinePrefix("## ")}
              />
              <GroupButton
                icon={RiBold}
                label="Bold"
                isDisabled={disabled || mode === "preview"}
                onPress={() => applyWrap("**", "**", "bold text")}
              />
              <GroupButton
                icon={RiItalic}
                label="Italic"
                isDisabled={disabled || mode === "preview"}
                onPress={() => applyWrap("*", "*", "italic text")}
              />
              <GroupButton
                icon={RiCodeLine}
                label="Inline code"
                isDisabled={disabled || mode === "preview"}
                onPress={() => applyWrap("`", "`", "code")}
              />
              <GroupButton
                icon={RiCodeBoxLine}
                label="Code block"
                isDisabled={disabled || mode === "preview"}
                onPress={applyCodeBlock}
              />
            </ButtonGroup>

            <ButtonGroup label="Lists and blocks">
              <GroupButton
                icon={RiListUnordered}
                label="Bullet list"
                isDisabled={disabled || mode === "preview"}
                onPress={() => applyLinePrefix("- ")}
              />
              <GroupButton
                icon={RiListOrdered}
                label="Numbered list"
                isDisabled={disabled || mode === "preview"}
                onPress={() => applyLinePrefix("1. ")}
              />
              <GroupButton
                icon={RiListCheck3}
                label="Checklist"
                isDisabled={disabled || mode === "preview"}
                onPress={() => applyLinePrefix("- [ ] ")}
              />
              <GroupButton
                icon={RiDoubleQuotesL}
                label="Quote"
                isDisabled={disabled || mode === "preview"}
                onPress={() => applyLinePrefix("> ")}
              />
              <GroupButton
                icon={RiLink}
                label="Link"
                isDisabled={disabled || mode === "preview"}
                onPress={() => applyWrap("[", "](https://)", "link text")}
              />
            </ButtonGroup>
          </div>

          <div className="ms-auto flex items-center gap-2">
            {template && (
              <Button
                variant="quiet"
                size="small"
                icon={RiFileTextLine}
                isDisabled={disabled}
                onPress={handleInsertTemplate}
              >
                {templateLabel}
              </Button>
            )}
            <ButtonGroup label="Editor view mode">
              <GroupButton
                icon={RiEditLine}
                isSelected={mode === "write"}
                onPress={() => setMode("write")}
              >
                Write
              </GroupButton>
              <GroupButton
                icon={RiLayoutColumnLine}
                isSelected={mode === "split"}
                className="hidden md:inline-flex"
                onPress={() => setMode("split")}
              >
                Split
              </GroupButton>
              <GroupButton
                icon={RiEyeLine}
                isSelected={mode === "preview"}
                onPress={() => setMode("preview")}
              >
                Preview
              </GroupButton>
            </ButtonGroup>
          </div>
        </div>

        {/* Editor / Preview Surface */}
        <div
          className={cx(
            fillHeight ? "min-h-[280px] flex-1" : "h-[340px] min-h-0",
            mode === "split" && "grid grid-cols-1 divide-y divide-line md:grid-cols-2 md:divide-x md:divide-y-0",
          )}
        >
          {mode !== "preview" && (
            <textarea
              id={textareaId}
              ref={textareaRef}
              value={value}
              onChange={(e) => onChange(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={disabled}
              placeholder={placeholder}
              spellCheck
              className={cx(
                "block h-full min-h-0 w-full resize-none border-0 bg-surface p-3.5 outline-none",
                "font-mono text-body text-ink placeholder:text-ink-soft",
                "disabled:cursor-not-allowed disabled:text-ink-soft",
              )}
            />
          )}

          {mode !== "write" && (
            <div className="h-full min-h-0 overflow-auto bg-ground/40 p-3.5">
              <RichMarkdown
                content={value}
                theme={theme}
                stripLeadingH1={false}
                emptyMessage="Nothing to preview yet. Switch to Write or start typing Markdown."
              />
            </div>
          )}
        </div>

        {/* Status Bar */}
        <div className="flex items-center justify-between gap-2 border-t border-line bg-ground px-3 py-1.5 text-caption font-normal text-ink-soft">
          <span className="truncate">
            GFM Markdown &amp; Mermaid supported
            <span className="hidden sm:inline"> · ⌘B bold · ⌘I italic · ⌘K link</span>
          </span>
          <span className="shrink-0 tabular-nums">
            {lineCount} {lineCount === 1 ? "line" : "lines"} · {value.length} chars
          </span>
        </div>
      </div>
    </div>
  );
}
