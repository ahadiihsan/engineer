import { useRef } from "react";
import { cx } from "@/ds/cx";
import { Sidebar } from "@/ds/navigation/Sidebar";
import { Topbar } from "@/ds/navigation/Topbar";
import { ThemeSwitch } from "@/ds/ThemeSwitch";
import { AgentLimitsMenu } from "../components/AgentLimitsMenu";
import type { AgentLimit, NavigationLayout } from "../types";
import { changeTheme, useThemeMode } from "../utils/theme";
import { MAIN_SECTIONS, type MainSection } from "./sections";
import { useSectionShortcuts } from "./useSectionShortcuts";

interface AppNavigationProps {
  section: MainSection;
  onSelect: (section: MainSection) => void;
  layout: NavigationLayout;
  isRail: boolean;
  onToggleSidebar?: () => void;
  limits: AgentLimit[];
  areLimitsLoading: boolean;
  onRefreshLimits: () => void;
}

/** The main menu with the agent limits and the theme switch, as a sidebar or a topbar. */
export function AppNavigation({
  section,
  onSelect,
  layout,
  isRail,
  onToggleSidebar,
  limits,
  areLimitsLoading,
  onRefreshLimits,
}: AppNavigationProps) {
  const navRef = useRef<HTMLElement>(null);
  const theme = useThemeMode();
  useSectionShortcuts(navRef, onSelect);

  const place = layout === "topbar" ? "topbar" : isRail ? "rail" : "sidebar";
  const tools = (
    <>
      <AgentLimitsMenu limits={limits} isLoading={areLimitsLoading} onRefresh={onRefreshLimits} place={place} />
      {place === "topbar" && limits.length > 0 && <span aria-hidden className="h-6 border-s border-line" />}
      <ThemeSwitch
        theme={theme}
        onChange={(next, control) => void changeTheme(next, control)}
        variant={place === "sidebar" ? "wide" : "icon"}
        className={cx(place === "rail" && "rounded-full border border-line bg-surface shadow-rest")}
      />
    </>
  );
  const shared = { items: MAIN_SECTIONS, current: section, onSelect, tools, navRef };

  return layout === "sidebar" ? (
    <Sidebar {...shared} isRail={isRail} onToggle={onToggleSidebar} />
  ) : (
    <Topbar {...shared} />
  );
}
