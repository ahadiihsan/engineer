import { RiCheckLine } from "@remixicon/react";
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control";
import { cx } from "@/utils/cx";
import type { NavigationLayout } from "../types";

const navigationOptions = [
  { id: "topbar", label: "Top bar", description: "Navigation across the top" },
  { id: "sidebar", label: "Sidebar", description: "Navigation along the left" },
] as const;

function NavigationPreview({ layout }: { layout: NavigationLayout }) {
  const sidebar = layout === "sidebar";

  return (
    <span aria-hidden className="flex aspect-[3/2] w-full items-center justify-center rounded-lg border border-separator-border bg-background-full p-3">
      <span className={cx(
        "flex aspect-[3/2] w-full max-w-44 overflow-hidden rounded-md border border-separator-border bg-background-primary-default shadow-xs",
        !sidebar && "flex-col",
      )}>
        <span className={cx(
          "flex shrink-0 gap-1 bg-text-primary p-1.5 text-background-primary-default",
          sidebar ? "w-1/4 flex-col" : "h-5 items-center",
        )}>
          {["w-4", "w-3", "w-2.5"].map((width) => (
            <span key={width} className={cx("h-0.5 max-w-full shrink-0 rounded-full bg-current opacity-60", width)} />
          ))}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-1.5 p-2">
          <span className="h-1 w-1/3 shrink-0 rounded-full bg-border-button-default" />
          <span className="grid min-h-0 flex-1 grid-cols-2 gap-1.5">
            <span className="rounded-sm border border-separator-border bg-background-secondary-default" />
            <span className="rounded-sm border border-separator-border bg-background-secondary-default" />
          </span>
          <span className="h-1 w-2/3 shrink-0 rounded-full bg-separator-border" />
        </span>
      </span>
    </span>
  );
}

export function AppearanceSettings({
  navigationLayout,
  onNavigationLayoutChange,
}: {
  navigationLayout: NavigationLayout;
  onNavigationLayoutChange: (layout: NavigationLayout) => void;
}) {
  return (
    <section className="@container/appearance flex flex-col gap-5">
      <h2 className="text-title-2-semibold tracking-tight text-text-primary">Appearance</h2>
      <div className="flex flex-col gap-1">
        <h3 id="navigation-layout-label" className="text-body-semibold text-text-primary">Navigation layout</h3>
        <p className="text-body-regular text-text-secondary">Choose where the main menu, agent usage, and theme switcher appear.</p>
      </div>
      <SegmentedControl
        variant="plain"
        aria-labelledby="navigation-layout-label"
        selectedKeys={[navigationLayout]}
        onSelectionChange={(keys) => onNavigationLayoutChange(keys.has("sidebar") ? "sidebar" : "topbar")}
        className="grid max-w-xl grid-cols-1 items-stretch gap-4 @min-[25rem]/appearance:grid-cols-2"
      >
        {navigationOptions.map(({ id, label, description }) => (
          <SegmentedControlItem
            key={id}
            id={id}
            aria-labelledby={`navigation-layout-${id}`}
            aria-describedby={`navigation-description-${id}`}
            className="group flex min-w-0 flex-col items-stretch justify-start gap-3 rounded-panel border border-line bg-surface p-3 text-start whitespace-normal shadow-rest transition-[border-color,box-shadow,translate] duration-200 ease-swift hover:border-ink/25 hover:shadow-lift motion-safe:hover:-translate-y-0.5 data-selected:border-ink data-selected:ring-1 data-selected:ring-inset data-selected:ring-ink focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-border-focus-ring"
          >
            <NavigationPreview layout={id} />
            <span className="flex flex-col gap-1">
              <span id={`navigation-layout-${id}`} className="text-body-semibold text-text-primary">{label}</span>
              <span id={`navigation-description-${id}`} className="text-body-2-regular text-text-secondary">{description}</span>
            </span>
            <span aria-hidden className="absolute end-3 top-3 hidden size-6 items-center justify-center rounded-full bg-ink bg-(image:--sheen-ink) text-surface shadow-ink motion-safe:animate-pop-in group-data-selected:flex">
              <RiCheckLine className="size-4" />
            </span>
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    </section>
  );
}
