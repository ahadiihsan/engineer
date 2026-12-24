import { Button as AriaButton } from "react-aria-components";
import { cx } from "../cx";
import { Icon } from "../Icon";
import { Logo } from "../Logo";
import { NavItem } from "../NavItem";
import { focusRing, inkFill } from "../styles";
import { Tooltip } from "../Tooltip";
import type { NavigationProps } from "./types";

const SIDEBAR_ID = "app-sidebar";
/** The height of an item plus the gap to the next one. */
const ITEM_STEP_REM = 2.5;

interface SidebarProps<Id extends string> extends NavigationProps<Id> {
  /** Icons only. */
  isRail?: boolean;
  /** Leave out when there is no room to open the sidebar. */
  onToggle?: () => void;
}

/** The logo. In a rail it turns into the button that opens the sidebar. */
function SidebarHeader({ isRail, onToggle }: { isRail: boolean; onToggle?: () => void }) {
  const action = isRail ? "Expand sidebar" : "Collapse sidebar";
  return (
    <div className="relative my-2 h-12 shrink-0">
      {onToggle && (
        <Tooltip text={action} placement="end">
          <AriaButton
            aria-label={action}
            aria-expanded={!isRail}
            aria-controls={SIDEBAR_ID}
            onPress={onToggle}
            className={cx(
              "peer absolute top-2 z-10 flex size-8 cursor-pointer items-center justify-center rounded-control text-ink-soft transition-opacity duration-150 data-hovered:bg-ink/5 data-hovered:text-ink",
              isRail
                ? "start-2.5 opacity-0 data-focus-visible:opacity-100 data-hovered:opacity-100 group-has-[[data-rail-space]:hover]/sidebar:opacity-100"
                : "end-2.5",
              focusRing,
            )}
          >
            <Icon name="sidebar" className="size-4.5 rtl:-scale-x-100" />
          </AriaButton>
        </Tooltip>
      )}
      <Logo
        isMarkOnly={isRail}
        className={cx(
          "absolute start-3 top-1/2 -translate-y-1/2 text-[1.775rem] transition-opacity duration-150",
          isRail &&
            "peer-data-focus-visible:opacity-0 peer-data-hovered:opacity-0 group-has-[[data-rail-space]:hover]/sidebar:opacity-0",
        )}
      />
    </div>
  );
}

export function Sidebar<Id extends string>({
  items,
  current,
  onSelect,
  tools,
  navRef,
  isRail = false,
  onToggle,
}: SidebarProps<Id>) {
  const currentIndex = items.findIndex(({ id }) => id === current);
  return (
    <aside
      id={SIDEBAR_ID}
      className={cx(
        "app-sidebar group/sidebar ms-0.5 flex min-h-0 flex-col overflow-hidden py-2 sm:py-3",
        "motion-safe:transition-[width] motion-safe:duration-300 motion-safe:ease-[cubic-bezier(0.22,1,0.36,1)]",
        isRail ? "w-13" : "w-54",
      )}
    >
      <SidebarHeader isRail={isRail} onToggle={onToggle} />
      <nav
        ref={navRef}
        aria-label="Main navigation"
        className="relative flex min-h-0 flex-col gap-1 overflow-x-hidden overflow-y-auto px-2 py-1"
      >
        {/* One mark for the whole list: it slides to the page that is opened. */}
        {currentIndex >= 0 && (
          <span
            aria-hidden
            style={{ translate: `0 ${currentIndex * ITEM_STEP_REM}rem` }}
            className={cx("pointer-events-none absolute inset-x-2 top-1 h-9 rounded-control motion-safe:transition-[translate] motion-safe:duration-300 motion-safe:ease-swift", inkFill)}
          />
        )}
        {items.map(({ id, ...item }) => (
          <NavItem key={id} {...item} isRail={isRail} isCurrent={id === current} hasSharedMark onPress={() => onSelect(id)} />
        ))}
      </nav>
      {/* The empty part of a rail opens it too. The labelled button above does the same for keyboards. */}
      {isRail && onToggle ? (
        <div aria-hidden data-rail-space onClick={onToggle} className="flex-1 cursor-ew-resize" />
      ) : (
        <div className="flex-1" />
      )}
      <div className={cx("flex shrink-0 flex-col gap-2 px-1 py-1", isRail && "items-center")}>{tools}</div>
    </aside>
  );
}
