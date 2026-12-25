import { useMemo, useState, type KeyboardEvent } from "react";
import { RiCloseLine, RiPriceTag3Line } from "@remixicon/react";
import { Tag } from "@/ds/Tag";
import { cx } from "@/ds/cx";

export function normalizeTag(raw: string): string {
  return raw
    .trim()
    .replace(/^#+/, "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .join("-");
}

export function normalizeTags(raw: string[]): string[] {
  const out: string[] = [];
  for (const item of raw) {
    const cleaned = normalizeTag(item);
    if (cleaned && !out.includes(cleaned)) out.push(cleaned);
  }
  return out;
}

export function TagChip({
  tag,
  onRemove,
  onClick,
  active,
  className,
}: {
  tag: string;
  onRemove?: () => void;
  onClick?: () => void;
  active?: boolean;
  className?: string;
}) {
  const interactive = Boolean(onClick);
  const content = (
    <Tag
      tone={active ? "outline" : "soft"}
      className={cx(
        "gap-1 rounded-md px-1.5 py-0.5 text-caption",
        interactive && "cursor-pointer hover:bg-ink/6",
        className,
      )}
    >
      <span className="text-ink-soft">#</span>
      <span>{tag}</span>
      {onRemove && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          aria-label={`Remove tag ${tag}`}
          className="inline-flex size-3.5 items-center justify-center rounded-sm text-ink-soft outline-none transition-colors duration-150 hover:text-ink focus-visible:ring-2 focus-visible:ring-ink"
        >
          <RiCloseLine aria-hidden className="size-3" />
        </button>
      )}
    </Tag>
  );

  if (interactive) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-pressed={active}
        className="inline-flex rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ink"
      >
        {content}
      </button>
    );
  }
  return content;
}

export function TagInput({
  label,
  tags,
  onChange,
  suggestions = [],
  placeholder = "Add tag…",
  disabled = false,
  compact = false,
  className,
}: {
  label?: string;
  tags: string[];
  onChange: (next: string[]) => void;
  suggestions?: string[];
  placeholder?: string;
  disabled?: boolean;
  compact?: boolean;
  className?: string;
}) {
  const [draft, setDraft] = useState("");
  const [focused, setFocused] = useState(false);

  const commit = (raw: string) => {
    const parts = raw.split(",").map(normalizeTag).filter(Boolean);
    if (parts.length === 0) return;
    const next = [...tags];
    for (const part of parts) {
      if (!next.includes(part)) next.push(part);
    }
    if (next.length !== tags.length) onChange(next);
    setDraft("");
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      commit(draft);
    } else if (e.key === "Backspace" && !draft && tags.length > 0) {
      onChange(tags.slice(0, -1));
    }
  };

  const availableSuggestions = useMemo(() => {
    const q = normalizeTag(draft);
    return suggestions
      .filter((s) => !tags.includes(s))
      .filter((s) => !q || s.includes(q))
      .slice(0, 6);
  }, [suggestions, tags, draft]);

  return (
    <div className={cx("flex flex-col gap-1.5", className)}>
      {label && (
        <span className="text-caption text-ink-soft">{label}</span>
      )}
      <div
        className={cx(
          "flex flex-wrap items-center gap-1.5 rounded-card border border-line-strong bg-surface transition-colors duration-150",
          compact ? "min-h-8 px-2 py-1" : "min-h-10 px-2.5 py-1.5",
          focused && "border-ink ring-2 ring-ink/20",
          disabled && "opacity-60",
        )}
      >
        {tags.length === 0 && compact && (
          <RiPriceTag3Line aria-hidden className="size-3.5 shrink-0 text-ink-soft" />
        )}
        {tags.map((tag) => (
          <TagChip
            key={tag}
            tag={tag}
            onRemove={disabled ? undefined : () => onChange(tags.filter((t) => t !== tag))}
          />
        ))}
        {!disabled && (
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            onFocus={() => setFocused(true)}
            onBlur={() => {
              setFocused(false);
              if (draft.trim()) commit(draft);
            }}
            placeholder={tags.length === 0 ? placeholder : "Add…"}
            className={cx(
              "min-w-20 flex-1 bg-transparent text-ink placeholder:text-ink-soft outline-none",
              compact ? "text-caption font-normal" : "text-compact font-normal",
            )}
          />
        )}
      </div>
      {focused && availableSuggestions.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-micro font-normal text-ink-soft">Existing:</span>
          {availableSuggestions.map((s) => (
            <button
              key={s}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                commit(s);
              }}
              className="rounded-md bg-ground px-1.5 py-0.5 text-micro text-ink-soft transition-colors duration-150 hover:bg-ink/6 hover:text-ink"
            >
              #{s}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
