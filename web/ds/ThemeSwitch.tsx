import { RiMoonLine, RiSunLine } from "@remixicon/react";
import { useRef } from "react";
import { SelectionIndicator, ToggleButton, ToggleButtonGroup } from "react-aria-components";
import { IconButton } from "./Button";
import { cx } from "./cx";
import { focusRing } from "./styles";

export type Theme = "light" | "dark";

const THEMES = [
  { id: "light", label: "Light", Glyph: RiSunLine },
  { id: "dark", label: "Dark", Glyph: RiMoonLine },
] as const;

interface ThemeSwitchProps {
  theme: Theme;
  /** Also gets the control itself, so a transition can start from it. */
  onChange: (theme: Theme, control: Element | null) => void;
  /** `icon` is one button that offers the other theme; `wide` shows both. */
  variant: "icon" | "wide";
  className?: string;
}

export function ThemeSwitch({ theme, onChange, variant, className }: ThemeSwitchProps) {
  const groupRef = useRef<HTMLDivElement>(null);

  if (variant === "icon") {
    const other = theme === "dark" ? "light" : "dark";
    return (
      <IconButton
        icon={other === "light" ? RiSunLine : RiMoonLine}
        label={`Use ${other} mode`}
        onPress={({ target }) => onChange(other, target)}
        className={className}
      />
    );
  }

  return (
    <ToggleButtonGroup
      ref={groupRef}
      aria-label="Theme"
      selectionMode="single"
      disallowEmptySelection
      selectedKeys={[theme]}
      onSelectionChange={(keys) => {
        const picked = THEMES.find(({ id }) => keys.has(id));
        if (picked && picked.id !== theme) {
          onChange(picked.id, groupRef.current?.querySelector(`[data-theme-option="${picked.id}"]`) ?? null);
        }
      }}
      className={cx("flex w-full gap-1 rounded-card border border-line bg-ink/5 p-1", className)}
    >
      {THEMES.map(({ id, label, Glyph }) => (
        <ToggleButton
          key={id}
          id={id}
          data-theme-option={id}
          className={cx(
            "relative flex h-8 flex-1 cursor-pointer items-center justify-center gap-2 rounded-control text-compact text-ink-soft transition-colors duration-150 data-hovered:text-ink data-selected:text-ink",
            focusRing,
          )}
        >
          {/* The raised part slides to the theme that is picked. */}
          <SelectionIndicator className="absolute inset-0 rounded-control bg-surface shadow-rest motion-safe:transition-[translate,width] motion-safe:duration-250 motion-safe:ease-swift" />
          <Glyph aria-hidden className="relative size-4" />
          <span className="relative">{label}</span>
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );
}
