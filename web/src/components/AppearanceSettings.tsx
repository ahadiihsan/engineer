import { RiCheckLine } from "@remixicon/react";
import { Radio, RadioGroup } from "react-aria-components";
import type { NavigationLayout } from "../types";
import { cx } from "@/ds/cx";
import { focusRing } from "@/ds/styles";

const NAVIGATION_OPTIONS: readonly { id: NavigationLayout; label: string; description: string }[] = [
  { id: "topbar", label: "Top bar", description: "Navigation across the top" },
  { id: "sidebar", label: "Sidebar", description: "Navigation along the left" },
];

/** A small drawing of each layout as it really looks: the menu sits on the page, the work on a white panel. */
function NavigationPreview({ layout }: { layout: NavigationLayout }) {
  const isSidebar = layout === "sidebar";
  const panel = (
    <span className="flex min-h-0 min-w-0 flex-1 flex-col gap-1.5 rounded-md border border-line bg-surface p-2 shadow-rest">
      <span className="h-1 w-1/3 shrink-0 rounded-full bg-line-strong" />
      <span className="grid min-h-0 flex-1 grid-cols-2 gap-1.5">
        <span className="rounded-sm border border-line bg-ground" />
        <span className="rounded-sm border border-line bg-ground" />
      </span>
    </span>
  );

  return (
    <span aria-hidden className="flex aspect-[3/2] w-full items-center justify-center rounded-control border border-line bg-ground p-3">
      {isSidebar ? (
        <span className="flex aspect-[3/2] w-full max-w-44 gap-1.5">
          <span className="flex w-1/4 shrink-0 flex-col gap-1 pt-1">
            <span className="h-2 rounded-sm bg-ink" />
            <span className="h-0.5 w-3/4 rounded-full bg-line-strong" />
            <span className="h-0.5 w-2/3 rounded-full bg-line-strong" />
            <span className="h-0.5 w-3/4 rounded-full bg-line-strong" />
          </span>
          {panel}
        </span>
      ) : (
        <span className="flex aspect-[3/2] w-full max-w-44 flex-col gap-1.5">
          <span className="flex shrink-0 items-center justify-center">
            <span className="flex items-center gap-1 rounded-full border border-line bg-surface p-0.5 shadow-rest">
              <span className="size-1.5 rounded-full bg-line-strong" />
              <span className="h-1.5 w-4 rounded-full bg-ink" />
              <span className="size-1.5 rounded-full bg-line-strong" />
              <span className="size-1.5 rounded-full bg-line-strong" />
            </span>
          </span>
          {panel}
        </span>
      )}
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
    <section className="@container/appearance flex flex-col overflow-hidden rounded-panel border border-line bg-surface shadow-rest">
      <header className="flex flex-col gap-0.5 border-b border-line px-4 py-3.5">
        <h2 className="text-heading text-ink">Appearance</h2>
        <p className="text-body text-pretty text-ink-soft">Choose where the main menu, agent usage, and theme switcher appear.</p>
      </header>
      <div className="flex flex-col gap-3 px-4 py-3.5">
        <h3 id="navigation-layout-label" className="text-label text-ink">Navigation layout</h3>
        <RadioGroup
          aria-labelledby="navigation-layout-label"
          value={navigationLayout}
          onChange={(picked) => {
            const option = NAVIGATION_OPTIONS.find(({ id }) => id === picked);
            if (option) onNavigationLayoutChange(option.id);
          }}
          className="grid grid-cols-1 items-stretch gap-4 @min-[25rem]/appearance:grid-cols-2"
        >
          {NAVIGATION_OPTIONS.map(({ id, label, description }) => (
            <Radio
              key={id}
              value={id}
              className={cx(
                "group relative flex min-w-0 cursor-pointer flex-col gap-3 rounded-card border border-line-strong bg-surface p-3 shadow-rest transition-[border-color,box-shadow,translate] duration-200 ease-swift",
                "data-hovered:border-ink/25 data-hovered:shadow-lift motion-safe:data-hovered:-translate-y-0.5 data-selected:border-ink data-selected:inset-ring data-selected:inset-ring-ink",
                focusRing,
              )}
            >
              <NavigationPreview layout={id} />
              <span className="flex flex-col gap-0.5">
                <span className="text-label text-ink">{label}</span>
                <span className="text-compact font-normal text-ink-soft">{description}</span>
              </span>
              <span aria-hidden className="absolute end-3 top-3 hidden size-6 items-center justify-center rounded-full bg-ink bg-(image:--sheen-ink) text-surface shadow-ink motion-safe:animate-pop-in group-data-selected:flex">
                <RiCheckLine className="size-4" />
              </span>
            </Radio>
          ))}
        </RadioGroup>
      </div>
    </section>
  );
}
