import { Button as AriaButton } from "react-aria-components";
import { cx } from "../cx";
import { Icon } from "../Icon";
import { Logo } from "../Logo";
import { withShortcut } from "../shortcut";
import { focusRing, inkFill, press, stateMotion } from "../styles";
import { Tooltip } from "../Tooltip";
import type { NavigationProps } from "./types";

/**
 * The pages as a dock above the page panel: icons, and the name of the one that is open.
 * It sits on the ground like the sidebar does, so both ways of navigating look like one app.
 */
export function Topbar<Id extends string>({ items, current, onSelect, tools, navRef }: NavigationProps<Id>) {
  return (
    <header className="app-topbar grid grid-cols-[auto_minmax(0,1fr)_auto] items-center sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] gap-x-1.5 px-2 pt-2 sm:gap-x-4 sm:px-5 sm:pt-3">
      <div className="flex items-center sm:ps-1">
        <Logo className="text-[2rem] max-sm:hidden" />
        {/* On a phone only the symbol, and on the narrowest none: the menu and tools need the whole row. */}
        <Logo isMarkOnly className="text-[1.775rem] max-[374px]:hidden sm:hidden [&>span]:hidden" />
      </div>
      <nav
        ref={navRef}
        aria-label="Main navigation"
        className="flex min-w-0 items-center max-w-full gap-0.5 justify-self-center overflow-x-auto rounded-full border border-line bg-surface p-1 shadow-rest [scrollbar-width:none]"
      >
        {items.map(({ id, label, icon, shortcut }) => {
          const isCurrent = id === current;
          return (
            <Tooltip key={id} text={label} shortcut={shortcut?.label} placement="bottom">
              <AriaButton
                aria-label={label}
                aria-current={isCurrent ? "page" : undefined}
                render={withShortcut(shortcut?.keys)}
                onPress={() => onSelect(id)}
                className={cx(
                  "flex h-9 min-w-9 shrink-0 cursor-pointer items-center justify-center rounded-full px-2.25",
                  stateMotion,
                  press,
                  isCurrent ? inkFill : "text-ink-soft data-hovered:bg-ink/6 data-hovered:text-ink",
                  focusRing,
                  "data-focus-visible:ring-offset-0",
                )}
              >
                <Icon name={icon} />
                {/* The name opens beside the icon of the page that is shown, and closes on the one that was left. */}
                <span
                  aria-hidden
                  className={cx(
                    "grid max-sm:hidden motion-safe:transition-[grid-template-columns,opacity,margin] motion-safe:duration-300 motion-safe:ease-swift",
                    isCurrent ? "ms-2 me-1 grid-cols-[1fr] opacity-100" : "grid-cols-[0fr] opacity-0",
                  )}
                >
                  <span className="overflow-hidden text-compact whitespace-nowrap">{label}</span>
                </span>
              </AriaButton>
            </Tooltip>
          );
        })}
      </nav>
      <div className="flex items-center justify-end gap-1 sm:gap-2">{tools}</div>
    </header>
  );
}
