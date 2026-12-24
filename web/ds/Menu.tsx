import type { ReactElement } from "react";
import { Menu as AriaMenu, MenuItem, MenuTrigger, Popover, Text } from "react-aria-components";
import type { IconComponent } from "./Button";
import { cx } from "./cx";

export interface MenuOption<Id extends string> {
  id: Id;
  label: string;
  description?: string;
  icon?: IconComponent;
  isDanger?: boolean;
  isDisabled?: boolean;
}

interface MenuProps<Id extends string> {
  label: string;
  options: readonly MenuOption<Id>[];
  onPick: (id: Id) => void;
  /** The design system button that opens it. */
  children: ReactElement;
}

export function Menu<Id extends string>({ label, options, onPick, children }: MenuProps<Id>) {
  return (
    <MenuTrigger>
      {children}
      <Popover
        placement="bottom end"
        offset={6}
        className="min-w-56 rounded-card border border-line bg-surface p-1.5 shadow-float"
      >
        <AriaMenu aria-label={label} onAction={(key) => onPick(key as Id)} className="flex flex-col gap-0.5 outline-none">
          {options.map(({ id, label: text, description, icon: Glyph, isDanger, isDisabled }) => (
            <MenuItem
              key={id}
              id={id}
              textValue={text}
              isDisabled={isDisabled}
              className={cx(
                "flex cursor-pointer items-start gap-2.5 rounded-control px-2.5 py-2 outline-none data-focused:bg-hover data-focused:outline-hidden data-disabled:cursor-not-allowed data-disabled:opacity-50",
                isDanger ? "text-fail-text" : "text-ink",
              )}
            >
              {Glyph && <Glyph aria-hidden className="mt-0.5 size-4 shrink-0" />}
              <span className="flex flex-col">
                <Text slot="label" className="text-label">{text}</Text>
                {description && (
                  <Text slot="description" className="text-caption font-normal text-ink-muted">{description}</Text>
                )}
              </span>
            </MenuItem>
          ))}
        </AriaMenu>
      </Popover>
    </MenuTrigger>
  );
}
