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
import { Button } from "@/components/base/buttons/button";
import { ButtonGroup, ButtonGroupItem } from "@/components/base/buttons/button-group";
import { Label } from "@/components/base/input/label";
import { cx } from "@/utils/cx";
import { RichMarkdown } from "./RichMarkdown";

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
          <Label htmlFor={textareaId}>{label}</Label>
          <span className="rounded-md bg-background-tertiary-default px-1.5 py-0.5 text-caption-1-medium text-text-secondary">
            Markdown
          </span>
        </div>
      )}

      <div
        className={cx(
          "flex flex-col overflow-hidden rounded-2lg border border-border-button-default bg-background-primary-default focus-within:ring-2 focus-within:ring-border-focus-ring",
          fillHeight && "min-h-0 flex-1",
        )}
      >
        {/* Toolbar + View Mode Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-separator-border bg-background-secondary-default px-2.5 py-2">
          <div className={cx("flex flex-wrap items-center gap-1.5", mode === "preview" && "pointer-events-none opacity-45")}>
            <ButtonGroup size="small" aria-label="Text formatting">
              <ButtonGroupItem
                iconOnly
                leadingIcon={RiH2}
                aria-label="Heading"
                title="Heading (## )"
                disabled={disabled || mode === "preview"}
                onClick={() => applyLinePrefix("## ")}
              />
              <ButtonGroupItem
                iconOnly
                leadingIcon={RiBold}
                aria-label="Bold"
                title="Bold (⌘B)"
                disabled={disabled || mode === "preview"}
                onClick={() => applyWrap("**", "**", "bold text")}
              />
              <ButtonGroupItem
                iconOnly
                leadingIcon={RiItalic}
                aria-label="Italic"
                title="Italic (⌘I)"
                disabled={disabled || mode === "preview"}
                onClick={() => applyWrap("*", "*", "italic text")}
              />
              <ButtonGroupItem
                iconOnly
                leadingIcon={RiCodeLine}
                aria-label="Inline code"
                title="Inline code"
                disabled={disabled || mode === "preview"}
                onClick={() => applyWrap("`", "`", "code")}
              />
              <ButtonGroupItem
                iconOnly
                leadingIcon={RiCodeBoxLine}
                aria-label="Code block"
                title="Code block"
                disabled={disabled || mode === "preview"}
                onClick={applyCodeBlock}
              />
            </ButtonGroup>

            <ButtonGroup size="small" aria-label="Lists and blocks">
              <ButtonGroupItem
                iconOnly
                leadingIcon={RiListUnordered}
                aria-label="Bullet list"
                title="Bullet list"
                disabled={disabled || mode === "preview"}
                onClick={() => applyLinePrefix("- ")}
              />
              <ButtonGroupItem
                iconOnly
                leadingIcon={RiListOrdered}
                aria-label="Numbered list"
                title="Numbered list"
                disabled={disabled || mode === "preview"}
                onClick={() => applyLinePrefix("1. ")}
              />
              <ButtonGroupItem
                iconOnly
                leadingIcon={RiListCheck3}
                aria-label="Checklist"
                title="Checklist"
                disabled={disabled || mode === "preview"}
                onClick={() => applyLinePrefix("- [ ] ")}
              />
              <ButtonGroupItem
                iconOnly
                leadingIcon={RiDoubleQuotesL}
                aria-label="Quote"
                title="Quote"
                disabled={disabled || mode === "preview"}
                onClick={() => applyLinePrefix("> ")}
              />
              <ButtonGroupItem
                iconOnly
                leadingIcon={RiLink}
                aria-label="Link"
                title="Link (⌘K)"
                disabled={disabled || mode === "preview"}
                onClick={() => applyWrap("[", "](https://)", "link text")}
              />
            </ButtonGroup>
          </div>

          <div className="ms-auto flex items-center gap-2">
            {template && (
              <Button
                variant="ghost"
                size="small"
                leadingIcon={RiFileTextLine}
                disabled={disabled}
                onClick={handleInsertTemplate}
              >
                {templateLabel}
              </Button>
            )}
            <ButtonGroup size="small" aria-label="Editor view mode">
              <ButtonGroupItem
                leadingIcon={RiEditLine}
                selected={mode === "write"}
                onClick={() => setMode("write")}
              >
                Write
              </ButtonGroupItem>
              <ButtonGroupItem
                leadingIcon={RiLayoutColumnLine}
                selected={mode === "split"}
                className="hidden md:inline-flex"
                onClick={() => setMode("split")}
              >
                Split
              </ButtonGroupItem>
              <ButtonGroupItem
                leadingIcon={RiEyeLine}
                selected={mode === "preview"}
                onClick={() => setMode("preview")}
              >
                Preview
              </ButtonGroupItem>
            </ButtonGroup>
          </div>
        </div>

        {/* Editor / Preview Surface */}
        <div
          className={cx(
            fillHeight ? "min-h-[280px] flex-1" : "h-[340px] min-h-0",
            mode === "split" && "grid grid-cols-1 divide-y divide-separator-border md:grid-cols-2 md:divide-x md:divide-y-0",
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
                "block h-full min-h-0 w-full resize-none border-0 bg-background-primary-default p-3.5 outline-none",
                "font-mono text-body-regular text-text-primary placeholder:text-text-tertiary",
                "disabled:cursor-not-allowed disabled:text-input-disabled-text",
              )}
            />
          )}

          {mode !== "write" && (
            <div className="h-full min-h-0 overflow-auto bg-background-secondary-default/40 p-3.5">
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
        <div className="flex items-center justify-between gap-2 border-t border-separator-border bg-background-secondary-default px-3 py-1.5 text-caption-1-regular text-text-tertiary">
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
