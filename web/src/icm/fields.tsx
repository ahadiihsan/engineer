import { cx } from "@/utils/cx";
import type { ReactNode } from "react";
import { RiAddLine, RiDeleteBinLine } from "@remixicon/react";
import { Select, SelectItem } from "@/components/base/select/select";
import { Textarea } from "@/components/base/textarea/textarea";

export type ChoiceOption<T extends string> = readonly [T, string] | readonly [T, string, string];

export function Choice<T extends string>({
  label, value, options, onChange, placeholder, disabled, triggerClassName,
}: {
  label: ReactNode;
  value: T | null;
  options: ReadonlyArray<ChoiceOption<T>>;
  onChange: (value: T) => void;
  placeholder?: string;
  disabled?: boolean;
  triggerClassName?: string;
}) {
  const hasDescriptions = options.some((option) => Boolean(option[2]));
  const selectedOption = options.find(([id]) => id === value);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Select
        label={label}
        size="sm"
        className="min-w-0"
        triggerClassName={cx("w-full", triggerClassName)}
        popoverClassName={hasDescriptions ? "max-w-[380px]" : undefined}
        selectedKey={value}
        placeholder={placeholder}
        isDisabled={disabled}
        renderValue={hasDescriptions
          ? () => <span className="truncate">{selectedOption?.[1] ?? placeholder ?? ""}</span>
          : undefined}
        onSelectionChange={(key) => {
          const option = options.find(([id]) => id === key);
          if (option) onChange(option[0]);
        }}
      >
        {options.map(([id, title, description]) => (
          <SelectItem key={id} id={id} textValue={title}>
            {description ? (
              <div className="flex flex-col gap-0.5 py-0.5">
                <span className="text-body-2-medium text-text-primary">{title}</span>
                <span className="whitespace-normal text-caption-1-regular leading-snug text-text-secondary">
                  {description}
                </span>
              </div>
            ) : title}
          </SelectItem>
        ))}
      </Select>
      {hasDescriptions && selectedOption?.[2] && (
        <p className="text-caption-2-regular leading-snug text-text-tertiary">
          {selectedOption[2]}
        </p>
      )}
    </div>
  );
}

export function Lines({ label, value, onChange, fieldClassName, hint = "One per line" }: {
  label: ReactNode;
  value: string[];
  onChange: (value: string[]) => void;
  fieldClassName?: string;
  hint?: string;
}) {
  return (
    <Textarea
      label={label}
      hint={hint}
      size="small"
      rows={2}
      fieldClassName={fieldClassName}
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
          <h4 className="text-body-2-medium text-text-primary">{label}</h4>
          {labelExtra}
        </div>
        {description && (
          <p className="mt-0.5 text-caption-1-regular text-text-tertiary">{description}</p>
        )}
      </div>
      {items.map((item, index) => (
        <div key={index} className="flex flex-col gap-2.5 rounded-xl border border-separator-border bg-background-primary-default p-3">
          <div className="flex items-center justify-between gap-2 border-b border-separator-border pb-2">
            <span className="truncate text-caption-1-semibold text-text-secondary">
              {itemLabel ? itemLabel(item, index) : `${label} #${index + 1}`}
            </span>
            <button
              type="button"
              aria-label={`Remove ${label} entry ${index + 1}`}
              title={`Remove ${label} entry ${index + 1}`}
              onClick={() => onChange(items.filter((_, i) => i !== index))}
              className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-foreground-icon-tertiary transition-colors duration-150 hover:bg-notification-error-background hover:text-text-error-primary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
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
          className="flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-dashed border-border-button-default bg-background-secondary-default/40 px-3 text-body-2-medium text-text-secondary transition-colors duration-150 hover:border-border-button-hover hover:bg-background-secondary-default hover:text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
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
  return <p role="alert" className="rounded-xl bg-notification-error-background p-3 text-body-2-regular text-notification-error-foreground">{message}</p>;
}
