import { ToggleButton, ToggleButtonGroup } from "react-aria-components";
import { cx } from "./cx";
import { focusRing, press, stateMotion } from "./styles";

export interface FilterOption<Id extends string> {
  id: Id;
  label: string;
  count?: number;
}

interface FilterGroupProps<Id extends string> {
  /** Read aloud; not shown. */
  label: string;
  options: readonly FilterOption<Id>[];
  value: Id;
  onChange: (id: Id) => void;
}

/** Pick one of a few. The picked one is filled with ink, like the current page in the sidebar. */
export function FilterGroup<Id extends string>({ label, options, value, onChange }: FilterGroupProps<Id>) {
  return (
    <ToggleButtonGroup
      aria-label={label}
      selectionMode="single"
      disallowEmptySelection
      selectedKeys={[value]}
      onSelectionChange={(keys) => {
        const picked = options.find(({ id }) => keys.has(id));
        if (picked && picked.id !== value) onChange(picked.id);
      }}
      className="flex flex-wrap gap-2"
    >
      {options.map(({ id, label: text, count }) => (
        <ToggleButton
          key={id}
          id={id}
          className={cx(
            "inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-control border border-line-strong bg-surface px-3 text-compact text-ink shadow-rest",
            stateMotion,
            press,
            "data-hovered:border-ink/35 data-hovered:bg-ground data-selected:border-ink data-selected:bg-ink data-selected:bg-(image:--sheen-ink) data-selected:text-surface data-selected:shadow-ink",
            focusRing,
          )}
        >
          {text}
          {count !== undefined && <span className="tabular-nums opacity-70">{count}</span>}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );
}
