import { RiArrowDownSLine, RiCheckLine } from "@remixicon/react";
import type { ReactNode } from "react";
import { Button, Label, ListBox, ListBoxItem, Popover, Select as AriaSelect, SelectValue } from "react-aria-components";
import { cx } from "./cx";
import { floatBox, floatRow, focusRing, popMotion, stateMotion } from "./styles";

export interface SelectOption<Id extends string> {
  id: Id;
  label: string;
  /** Under the label in the list, for a choice that needs a few more words. */
  description?: string;
  icon?: ReactNode;
  isDisabled?: boolean;
}

interface SelectProps<Id extends string> {
  label: string;
  /** The label is only read aloud, for a select that sits in a row of controls. */
  isLabelHidden?: boolean;
  options: readonly SelectOption<Id>[];
  /** `null` when nothing is picked yet: the placeholder shows. */
  value: Id | null;
  onChange: (id: Id) => void;
  placeholder?: string;
  size?: "small" | "medium";
  isDisabled?: boolean;
  className?: string;
}

/** Pick one from a list that is too long for a Segmented control. */
export function Select<Id extends string>({
  label,
  isLabelHidden = false,
  options,
  value,
  onChange,
  placeholder = "Choose…",
  size = "medium",
  isDisabled,
  className,
}: SelectProps<Id>) {
  return (
    <AriaSelect
      aria-label={isLabelHidden ? label : undefined}
      value={value}
      onChange={(key) => {
        const picked = options.find(({ id }) => id === key);
        if (picked) onChange(picked.id);
      }}
      placeholder={placeholder}
      isDisabled={isDisabled}
      className={cx("flex min-w-0 flex-col gap-1.5", className)}
    >
      {!isLabelHidden && <Label className="text-label text-ink">{label}</Label>}
      <Button
        className={cx(
          "group flex w-full cursor-pointer items-center justify-between gap-2 rounded-control border border-line-strong bg-surface text-ink shadow-rest",
          size === "small" ? "h-8 px-2.5 text-compact" : "h-10 px-3 text-body",
          stateMotion,
          "data-hovered:border-ink/35 data-pressed:bg-ground data-disabled:cursor-not-allowed data-disabled:bg-ground data-disabled:text-ink-soft data-disabled:shadow-none",
          focusRing,
        )}
      >
        {/* Only the words: the row in the list also has a check mark. */}
        <SelectValue className="truncate data-placeholder:text-ink-soft">
          {({ selectedText, isPlaceholder }) => (isPlaceholder ? placeholder : selectedText)}
        </SelectValue>
        <RiArrowDownSLine aria-hidden className="size-4 shrink-0 text-ink-soft transition-[rotate] duration-200 ease-swift group-aria-expanded:rotate-180" />
      </Button>
      <Popover
        offset={6}
        className={cx("flex max-h-80 min-w-(--trigger-width) flex-col p-1.5 font-sans", floatBox, popMotion)}
      >
        <ListBox items={options} className="flex min-h-0 flex-col gap-0.5 overflow-y-auto outline-none">
          {(option) => (
            <ListBoxItem
              id={option.id}
              textValue={option.label}
              isDisabled={option.isDisabled}
              className={cx("group flex items-center gap-2.5 px-2.5 py-2 text-ink data-selected:font-medium", size === "small" ? "text-compact" : "text-body", floatRow)}
            >
              {option.icon}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{option.label}</span>
                {option.description && <span className="text-caption font-normal text-pretty text-ink-soft">{option.description}</span>}
              </span>
              <RiCheckLine aria-hidden className="invisible size-4 shrink-0 group-data-selected:visible" />
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </AriaSelect>
  );
}
