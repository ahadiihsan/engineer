import { Button as AriaButton } from "react-aria-components";
import { cx } from "../cx";
import { Logo } from "../Logo";
import { withShortcut } from "../shortcut";
import { focusRing, inkFill, press, stateMotion } from "../styles";
import { Tooltip } from "../Tooltip";
import type { NavigationProps } from "./types";

/** One row on a wide screen. On a narrow one the pages move to a second row. */
export function Topbar<Id extends string>({ items, current, onSelect, tools, navRef }: NavigationProps<Id>) {
  return (
    <header className="app-topbar grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 border-b border-line bg-surface px-3 py-2 sm:px-5 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] md:py-3 xl:px-6">
      <div className="flex items-center gap-4 ps-1">
        <Logo className="text-[2.25rem] md:text-[2.5625rem]" />
        <span aria-hidden className="hidden h-6 border-s border-line md:block" />
      </div>
      <nav
        ref={navRef}
        aria-label="Main navigation"
        className="col-span-2 row-start-2 flex flex-wrap items-center justify-center gap-0.5 p-1 md:col-span-1 md:col-start-2 md:row-start-1"
      >
        {items.map(({ id, label, shortcut }) => (
          <Tooltip key={id} text={label} shortcut={shortcut?.label} placement="bottom" isDisabled={!shortcut}>
            <AriaButton
              aria-current={id === current ? "page" : undefined}
              render={withShortcut(shortcut?.keys)}
              onPress={() => onSelect(id)}
              className={cx(
                "h-11 flex-1 cursor-pointer rounded-control px-1.5 text-compact sm:flex-none sm:px-4 md:h-10",
                stateMotion,
                press,
                id === current ? inkFill : "font-normal text-ink-soft data-hovered:bg-ink/6 data-hovered:text-ink",
                focusRing,
              )}
            >
              {label}
            </AriaButton>
          </Tooltip>
        ))}
      </nav>
      <div className="col-start-2 row-start-1 flex items-center gap-2 justify-self-end md:col-start-3">{tools}</div>
    </header>
  );
}
