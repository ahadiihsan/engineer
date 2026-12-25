import { Fragment, type ReactElement } from "react";
import { Menu as AriaMenu, MenuItem, MenuTrigger, Popover, Separator, Text } from "react-aria-components";
import type { IconComponent } from "./Button";
import { cx } from "./cx";
import { floatBox, floatRow, popMotion } from "./styles";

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
        className={cx("min-w-56 p-1.5 font-sans", floatBox, popMotion)}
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
                  "flex items-start gap-2.5 px-2.5 py-2",
                  floatRow,
                  isDanger ? "text-fail data-focused:bg-fail/8" : "text-ink",
                )}
              >
                {Glyph && <Glyph aria-hidden className={cx("mt-0.5 size-4 shrink-0", !isDanger && "text-ink-soft")} />}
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
