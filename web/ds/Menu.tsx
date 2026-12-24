import { Fragment, type ReactElement } from "react";
import { Menu as AriaMenu, MenuItem, MenuTrigger, Popover, Separator, Text } from "react-aria-components";
import type { IconComponent } from "./Button";
import { cx } from "./cx";

export interface MenuOption<Id extends string> {
  id: Id;
  label: string;
  description?: string;
  icon?: IconComponent;
  /** Deletes or removes something. A line keeps it apart from the options above. */
  isDanger?: boolean;
  isDisabled?: boolean;
}

interface MenuProps<Id extends string> {
  label: string;
  options: readonly MenuOption<Id>[];
  onPick: (id: Id) => void;
  placement?: "bottom end" | "bottom start";
  /** The design system button that opens it. */
  children: ReactElement;
}

export function Menu<Id extends string>({ label, options, onPick, placement = "bottom end", children }: MenuProps<Id>) {
  return (
    <MenuTrigger>
      {children}
      <Popover
        placement={placement}
        offset={6}
        className="min-w-56 rounded-card border border-line bg-surface p-1.5 shadow-float"
      >
        <AriaMenu aria-label={label} onAction={(key) => onPick(key as Id)} className="flex flex-col gap-0.5 outline-none">
          {options.map(({ id, label: text, description, icon: Glyph, isDanger, isDisabled }, index) => (
            <Fragment key={id}>
              {isDanger && index > 0 && <Separator className="my-1 border-t border-line" />}
              <MenuItem
                id={id}
                textValue={text}
                isDisabled={isDisabled}
                className={cx(
                  "flex cursor-pointer items-start gap-2.5 rounded-control px-2.5 py-2 outline-none data-focused:bg-ink/5 data-focused:outline-hidden data-disabled:cursor-not-allowed data-disabled:opacity-50",
                  isDanger ? "text-fail" : "text-ink",
                )}
              >
                {Glyph && <Glyph aria-hidden className="mt-0.5 size-4 shrink-0" />}
                <span className="flex flex-col">
                  <Text slot="label" className="text-label">{text}</Text>
                  {description && (
                    <Text slot="description" className="text-caption font-normal text-ink-soft">{description}</Text>
                  )}
                </span>
              </MenuItem>
            </Fragment>
          ))}
        </AriaMenu>
      </Popover>
    </MenuTrigger>
  );
}
