import { RiArrowDownSLine, RiCheckLine } from "@remixicon/react";
import { Button, Label, ListBox, ListBoxItem, Popover, Select as AriaSelect, SelectValue } from "react-aria-components";
import { cx } from "./cx";
import { focusRing } from "./styles";

export interface SelectOption<Id extends string> {
  id: Id;
  label: string;
}

interface SelectProps<Id extends string> {
  label: string;
  options: readonly SelectOption<Id>[];
  value: Id;
  onChange: (id: Id) => void;
  isDisabled?: boolean;
}

/** Pick one from a list that is too long for a FilterGroup. */
export function Select<Id extends string>({ label, options, value, onChange, isDisabled }: SelectProps<Id>) {
  return (
    <AriaSelect
      value={value}
      onChange={(key) => {
        const picked = options.find(({ id }) => id === key);
        if (picked) onChange(picked.id);
      }}
      isDisabled={isDisabled}
      className="flex min-w-0 flex-col gap-1.5"
    >
      <Label className="text-label text-ink">{label}</Label>
      <Button
        className={cx(
          "flex h-10 w-full cursor-pointer items-center justify-between gap-2 rounded-control border border-line-strong bg-surface px-3 text-body text-ink transition-colors",
          "data-hovered:border-ink-soft data-disabled:cursor-not-allowed data-disabled:bg-ground data-disabled:text-ink-soft",
          focusRing,
        )}
      >
        {/* Only the words: the row in the list also has a check mark. */}
        <SelectValue className="truncate">{({ selectedText }) => selectedText}</SelectValue>
        <RiArrowDownSLine aria-hidden className="size-4 shrink-0 text-ink-soft" />
      </Button>
      <Popover
        offset={6}
        className="flex min-w-(--trigger-width) flex-col rounded-card border border-line bg-surface p-1.5 font-sans shadow-float"
      >
        <ListBox items={options} className="flex min-h-0 flex-col gap-0.5 overflow-y-auto outline-none">
          {(option) => (
            <ListBoxItem
              id={option.id}
              textValue={option.label}
              className="group flex cursor-pointer items-center justify-between gap-3 rounded-control px-2.5 py-2 text-body text-ink outline-none data-focused:bg-ink/5 data-focused:outline-hidden"
            >
              {option.label}
              <RiCheckLine aria-hidden className="invisible size-4 shrink-0 group-data-selected:visible" />
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </AriaSelect>
  );
}
