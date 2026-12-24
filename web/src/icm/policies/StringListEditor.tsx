import { useState, type KeyboardEvent } from "react";
import { RiAddLine, RiCloseLine } from "@remixicon/react";
import { Button } from "@/ds/Button";
import { Tag, type TagTone } from "@/ds/Tag";
import { TextField } from "@/ds/TextField";
import { cx } from "@/ds/cx";

export function StringListEditor({
  items,
  onChange,
  placeholder,
  addLabel = "Add",
  emptyText,
  mono = true,
  tone = "soft",
  ariaLabel,
  disabled = false,
}: {
  items: string[];
  onChange: (next: string[]) => void;
  placeholder: string;
  addLabel?: string;
  emptyText: string;
  mono?: boolean;
  tone?: TagTone;
  ariaLabel: string;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState("");

  const addCurrent = () => {
    const cleaned = draft.trim();
    if (!cleaned) return;
    if (items.includes(cleaned)) {
      setDraft("");
      return;
    }
    onChange([...items, cleaned]);
    setDraft("");
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      addCurrent();
    }
  };

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-end gap-2" onKeyDown={handleKeyDown}>
        <TextField
          aria-label={ariaLabel}
          placeholder={placeholder}
          size="small"
          className="min-w-0 flex-1"
          inputClassName={mono ? "font-mono text-caption font-normal [direction:ltr]" : undefined}
          value={draft}
          isDisabled={disabled}
          onChange={setDraft}
        />
        <Button
          variant="secondary"
          size="small"
          icon={RiAddLine}
          isDisabled={disabled || !draft.trim()}
          onPress={addCurrent}
        >
          {addLabel}
        </Button>
      </div>

      {items.length === 0 ? (
        <p className="rounded-card border border-dashed border-line bg-ground px-3 py-2 text-caption font-normal text-ink-soft">
          {emptyText}
        </p>
      ) : (
        <ul className="flex flex-wrap gap-1.5" aria-label={`${ariaLabel} items`}>
          {items.map((item) => (
            <li key={item}>
              <Tag
                tone={tone}
                className="gap-1.5 rounded-control px-2 py-1"
              >
                <span
                  dir={mono ? "ltr" : undefined}
                  className={cx(
                    "break-all",
                    mono ? "font-mono text-caption" : "text-caption",
                  )}
                >
                  {item}
                </span>
                {!disabled && (
                  <button
                    type="button"
                    aria-label={`Remove ${item}`}
                    onClick={() => onChange(items.filter((entry) => entry !== item))}
                    className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm opacity-75 outline-none transition-opacity duration-150 hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ink"
                  >
                    <RiCloseLine className="size-3.5" aria-hidden />
                  </button>
                )}
              </Tag>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
