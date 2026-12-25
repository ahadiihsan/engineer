import type { ReactNode } from "react";
import { RiAddLine, RiDeleteBinLine, RiInformationLine } from "@remixicon/react";
import { Button as AriaButton, Tooltip as AriaTooltip, TooltipTrigger } from "react-aria-components";
import { Select } from "@/ds/Select";
import { TextField } from "@/ds/TextField";
import { cx } from "@/ds/cx";

export type ChoiceOption<T extends string> = readonly [T, string] | readonly [T, string, string];

const INFO_TIP_DELAY_MS = 100;

/** A small "i" beside a label. Its text can run to a few lines, so it wraps. */
export function InfoTip({ text, label = "More information" }: { text: string; label?: string }) {
  return (
    <TooltipTrigger delay={INFO_TIP_DELAY_MS}>
      <AriaButton
        aria-label={label}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
        className="inline-flex size-4 shrink-0 cursor-help items-center justify-center rounded-full text-ink-soft outline-none transition-colors duration-150 data-hovered:text-ink data-focus-visible:ring-2 data-focus-visible:ring-ink"
      >
        <RiInformationLine aria-hidden className="size-3.5" />
      </AriaButton>
      <AriaTooltip
        placement="top"
        offset={8}
        className="max-w-72 rounded-control bg-ink px-2 py-1 font-sans text-caption font-normal text-pretty text-surface shadow-lift motion-safe:data-entering:animate-fade-in motion-safe:data-exiting:animate-fade-out"
      >
        {text}
      </AriaTooltip>
    </TooltipTrigger>
  );
}

/** A field label with an InfoTip after it. */
export function TipLabel({ text, tip }: { text: string; tip: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span>{text}</span>
      <InfoTip text={tip} label={`About ${text}`} />
    </span>
  );
}

export function Choice<T extends string>({
  label, tip, value, options, onChange, placeholder, disabled, triggerClassName,
}: {
  /** Empty when the row it sits in already says what it is: the placeholder names it then. */
  label: string;
  /** Explains the label, behind an InfoTip. */
  tip?: string;
  value: T | null;
  options: ReadonlyArray<ChoiceOption<T>>;
  onChange: (value: T) => void;
  placeholder?: string;
  disabled?: boolean;
  triggerClassName?: string;
}) {
  const selectedOption = options.find(([id]) => id === value);
  const isLabelOurs = Boolean(tip) || !label;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {tip && (
        <span className="text-label text-ink">
          <TipLabel text={label} tip={tip} />
        </span>
      )}
      <Select
        label={label || placeholder || "Choose"}
        isLabelHidden={isLabelOurs}
        size="small"
        className={cx("min-w-0", triggerClassName)}
        value={value}
        placeholder={placeholder}
        isDisabled={disabled}
        options={options.map(([id, title, description]) => ({ id, label: title, description }))}
        onChange={onChange}
      />
      {selectedOption?.[2] && (
        <p className="text-micro font-normal leading-snug text-ink-soft">
          {selectedOption[2]}
        </p>
      )}
    </div>
  );
}

export function Lines({ label, value, onChange, hint = "One per line" }: {
  label: ReactNode;
  value: string[];
  onChange: (value: string[]) => void;
  hint?: string;
}) {
  return (
    <TextField
      label={label}
      hint={hint}
      size="small"
      rows={2}
      value={value.join("\n")}
      onChange={(text) => onChange(text.split("\n"))}
      onBlur={() => {
        const lines = value.map((entry) => entry.trim()).filter(Boolean);
        if (lines.join("\n") !== value.join("\n")) onChange(lines);
      }}
    />
  );
}

export function Rows<T>({
  label,
  labelExtra,
  description,
  addLabel,
  itemLabel,
  addDisabled,
  items,
  create,
  onChange,
  children,
}: {
  label: string;
  labelExtra?: ReactNode;
  description?: ReactNode;
  addLabel?: string;
  itemLabel?: (item: T, index: number) => string;
  addDisabled?: boolean;
  items: T[];
  create: () => T;
  onChange: (items: T[]) => void;
  children: (item: T, update: (next: T) => void) => ReactNode;
}) {
  const buttonLabel = addLabel ?? `Add ${label.toLowerCase()}`;
  return (
    <div className="flex flex-col gap-2">
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <h4 className="text-compact text-ink">{label}</h4>
          {labelExtra}
        </div>
        {description && (
          <p className="mt-0.5 text-caption font-normal text-ink-soft">{description}</p>
        )}
      </div>
      {items.map((item, index) => (
        <div key={index} className="flex flex-col gap-2.5 rounded-card border border-line bg-surface p-3">
          <div className="flex items-center justify-between gap-2 border-b border-line pb-2">
            <span className="truncate text-caption font-semibold text-ink-soft">
              {itemLabel ? itemLabel(item, index) : `${label} #${index + 1}`}
            </span>
            <button
              type="button"
              aria-label={`Remove ${label} entry ${index + 1}`}
              title={`Remove ${label} entry ${index + 1}`}
              onClick={() => onChange(items.filter((_, i) => i !== index))}
              className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-ink-soft transition-colors duration-150 hover:bg-fail/8 hover:text-fail outline-none focus-visible:ring-2 focus-visible:ring-ink"
            >
              <RiDeleteBinLine aria-hidden className="size-3.5" />
            </button>
          </div>
          {children(item, (next) => onChange(items.map((old, i) => i === index ? next : old)))}
        </div>
      ))}
      {!addDisabled && (
        <button
          type="button"
          onClick={() => onChange([...items, create()])}
          className="flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-card border border-dashed border-line-strong bg-ground/40 px-3 text-compact text-ink-soft transition-colors duration-150 hover:border-ink/35 hover:bg-ground hover:text-ink outline-none focus-visible:ring-2 focus-visible:ring-ink"
        >
          <RiAddLine aria-hidden className="size-4 shrink-0" />
          <span>{buttonLabel}</span>
        </button>
      )}
    </div>
  );
}

export function readable(value: string) {
  return value.replaceAll("_", " ").replace(/^./, (first) => first.toUpperCase());
}

export function ErrorNotice({ message }: { message: string }) {
  return <p role="alert" className="rounded-card bg-fail/8 p-3 text-compact font-normal text-fail">{message}</p>;
}
