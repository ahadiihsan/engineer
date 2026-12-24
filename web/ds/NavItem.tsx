import { Button as AriaButton } from "react-aria-components";
import { cx } from "./cx";
import { Icon, type IconName } from "./Icon";
import { focusRing } from "./styles";
import { Tooltip } from "./Tooltip";

interface NavItemProps {
  icon: IconName;
  label: string;
  isCurrent?: boolean;
  /** Icon only; the name moves to a tooltip. */
  isCollapsed?: boolean;
  shortcut?: string;
  onPress?: () => void;
}

export function NavItem({ icon, label, isCurrent = false, isCollapsed = false, shortcut, onPress }: NavItemProps) {
  return (
    <Tooltip text={label} shortcut={shortcut} placement="end" isDisabled={!isCollapsed}>
      <AriaButton
        aria-label={label}
        aria-current={isCurrent ? "page" : undefined}
        onPress={onPress}
        className={cx(
          "flex h-9 shrink-0 cursor-pointer items-center gap-3 rounded-control px-2.25 text-label transition-colors duration-150",
          isCollapsed ? "w-9" : "w-full",
          isCurrent ? "bg-ink text-surface" : "text-ink-soft data-hovered:bg-ink/5 data-hovered:text-ink",
          focusRing,
        )}
      >
        <Icon name={icon} />
        {!isCollapsed && <span className="truncate">{label}</span>}
      </AriaButton>
    </Tooltip>
  );
}
