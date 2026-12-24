import { SelectionIndicator, ToggleButton, ToggleButtonGroup } from "react-aria-components";
import type { IconComponent } from "./Button";
import { cx } from "./cx";
import { focusRing } from "./styles";

export interface SegmentOption<Id extends string> {
  id: Id;
  label: string;
  icon?: IconComponent;
  isDisabled?: boolean;
}

interface SegmentedProps<Id extends string> {
  /** Read aloud; not shown. */
  label: string;
  options: readonly SegmentOption<Id>[];
  value: Id;
  onChange: (id: Id) => void;
  size?: "small" | "medium";
  /** Each choice takes an equal share of the width. */
  isWide?: boolean;
  isDisabled?: boolean;
  className?: string;
}

/** Two to four ways of the same thing, one of them on. The raised part slides to the one that is picked. */
export function Segmented<Id extends string>({
  label,
  options,
  value,
  onChange,
  size = "medium",
  isWide = false,
  isDisabled,
  className,
}: SegmentedProps<Id>) {
  return (
    <ToggleButtonGroup
      aria-label={label}
      selectionMode="single"
      disallowEmptySelection
      isDisabled={isDisabled}
      selectedKeys={[value]}
      onSelectionChange={(keys) => {
        const picked = options.find(({ id }) => keys.has(id));
        if (picked && picked.id !== value) onChange(picked.id);
      }}
      className={cx(
        "gap-0.5 rounded-control border border-line bg-ink/5 p-0.5 data-disabled:opacity-50",
        isWide ? "flex w-full" : "inline-flex",
        className,
      )}
    >
      {options.map(({ id, label: text, icon: Glyph, isDisabled: isOff }) => (
        <ToggleButton
          key={id}
          id={id}
          isDisabled={isOff}
          className={cx(
            "relative flex cursor-pointer items-center justify-center gap-1.5 rounded-[calc(var(--radius-control)-2px)] text-compact text-ink-soft transition-colors duration-150 select-none",
            "data-hovered:text-ink data-selected:text-ink data-disabled:cursor-not-allowed data-disabled:opacity-50",
            size === "small" ? "h-6.5 px-2" : "h-8 px-3",
            isWide && "flex-1",
            focusRing,
            "data-focus-visible:ring-offset-0",
          )}
        >
          <SelectionIndicator className="absolute inset-0 rounded-[calc(var(--radius-control)-2px)] bg-surface shadow-rest motion-safe:transition-[translate,width] motion-safe:duration-250 motion-safe:ease-swift" />
          {Glyph && <Glyph aria-hidden className="relative size-4 shrink-0" />}
          <span className="relative truncate">{text}</span>
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );
}
