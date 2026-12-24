import { RiArrowDownSLine, RiCheckLine } from "@remixicon/react";
import { Button, Label, ListBox, ListBoxItem, Popover, Select as AriaSelect, SelectValue } from "react-aria-components";
import { cx } from "./cx";
import { floatBox, floatRow, focusRing, popMotion, stateMotion } from "./styles";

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
          "group flex h-10 w-full cursor-pointer items-center justify-between gap-2 rounded-control border border-line-strong bg-surface px-3 text-body text-ink shadow-rest",
          stateMotion,
          "data-hovered:border-ink/35 data-pressed:bg-ground data-disabled:cursor-not-allowed data-disabled:bg-ground data-disabled:text-ink-soft data-disabled:shadow-none",
          focusRing,
        )}
      >
        {/* Only the words: the row in the list also has a check mark. */}
        <SelectValue className="truncate">{({ selectedText }) => selectedText}</SelectValue>
        <RiArrowDownSLine aria-hidden className="size-4 shrink-0 text-ink-soft transition-[rotate] duration-200 ease-swift group-aria-expanded:rotate-180" />
      </Button>
      <Popover
        offset={6}
        className={cx("flex min-w-(--trigger-width) flex-col p-1.5 font-sans", floatBox, popMotion)}
      >
        <ListBox items={options} className="flex min-h-0 flex-col gap-0.5 overflow-y-auto outline-none">
          {(option) => (
            <ListBoxItem
              id={option.id}
              textValue={option.label}
              className={cx("group flex items-center justify-between gap-3 px-2.5 py-2 text-body text-ink data-selected:font-medium", floatRow)}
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
