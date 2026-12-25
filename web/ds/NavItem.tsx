import { Button as AriaButton } from "react-aria-components";
import { cx } from "./cx";
import { Icon, type IconName } from "./Icon";
import { withShortcut } from "./shortcut";
import { focusRing, inkFill, press, stateMotion } from "./styles";
import { Tooltip } from "./Tooltip";

interface NavItemProps {
  icon: IconName;
  label: string;
  isCurrent?: boolean;
  /** Icon only; the name moves to a tooltip. */
  isRail?: boolean;
  /** `label` is shown to people; `keys` is the aria-keyshortcuts form. */
  shortcut?: { label: string; keys: string };
  /** The list draws one mark that slides to the current page, so the item only changes its text colour. */
  hasSharedMark?: boolean;
  onPress?: () => void;
}

/** A page in the sidebar. The name fades instead of unmounting, so the sidebar can open and close smoothly. */
export function NavItem({ icon, label, isCurrent = false, isRail = false, shortcut, hasSharedMark = false, onPress }: NavItemProps) {
  const currentLook = hasSharedMark ? "text-surface" : inkFill;
  return (
    <Tooltip text={label} shortcut={shortcut?.label} placement="end" isDisabled={!isRail}>
      <AriaButton
        aria-label={label}
        aria-current={isCurrent ? "page" : undefined}
        render={withShortcut(shortcut?.keys)}
        onPress={onPress}
        className={cx(
          "relative flex h-9 w-full shrink-0 cursor-pointer items-center gap-3 overflow-hidden rounded-control px-2.25 text-label",
          stateMotion,
          press,
          isCurrent ? currentLook : "text-ink-soft data-hovered:bg-ink/6 data-hovered:text-ink",
          focusRing,
        )}
      >
        <Icon name={icon} />
        <span className={cx("whitespace-nowrap duration-200 motion-safe:transition-[opacity,translate]", isRail && "-translate-x-1 opacity-0 rtl:translate-x-1")}>{label}</span>
      </AriaButton>
    </Tooltip>
  );
}
