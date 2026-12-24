import { useEffect, useRef, useState, type ReactNode } from "react";
import { SelectionIndicator, Tab, TabList, TabPanel, Tabs as AriaTabs } from "react-aria-components";
import type { IconComponent } from "./Button";
import { cx } from "./cx";
import { focusRing, riseIn } from "./styles";

export interface TabItem<Id extends string> {
  id: Id;
  label: string;
  icon?: IconComponent;
  /** How many things are inside. A text can say more, such as "3 · 1 waiting". */
  count?: number | string;
  content: ReactNode;
  /** Once opened, keeps what was typed while another tab is shown. */
  keepsState?: boolean;
}

interface TabsProps<Id extends string> {
  /** Read aloud; not shown. */
  label: string;
  tabs: readonly TabItem<Id>[];
  value: Id;
  onChange: (id: Id) => void;
}

/** The parts of one thing, one at a time. The open part fills the height that is left. */
export function Tabs<Id extends string>({ label, tabs, value, onChange }: TabsProps<Id>) {
  const [visited, setVisited] = useState<readonly Id[]>([value]);
  if (!visited.includes(value)) setVisited([...visited, value]);

  // On a narrow screen the open tab could sit outside the visible part of the strip.
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    strip.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [value]);

  return (
    <AriaTabs
      selectedKey={value}
      onSelectionChange={(key) => {
        const picked = tabs.find(({ id }) => id === key);
        if (picked && picked.id !== value) onChange(picked.id);
      }}
      className="flex min-h-0 flex-1 flex-col"
    >
      <TabList ref={strip} aria-label={label} className="flex shrink-0 gap-1 overflow-x-auto border-b border-line px-4">
        {tabs.map(({ id, label: text, icon: Glyph, count }) => (
          <Tab
            key={id}
            id={id}
            className={cx(
              "group relative inline-flex h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-control px-2 text-label text-ink-soft transition-colors duration-150",
              "data-hovered:text-ink data-selected:text-ink",
              focusRing,
              "data-focus-visible:ring-inset data-focus-visible:ring-offset-0",
            )}
          >
            {Glyph && <Glyph aria-hidden className="size-4 shrink-0" />}
            {text}
            {count !== undefined && (
              <span className="rounded-full bg-ink/6 px-1.5 text-caption tabular-nums text-ink-soft transition-colors duration-150 group-data-selected:bg-ink/10 group-data-selected:text-ink">
                {count}
              </span>
            )}
            {/* One line for the whole strip: it slides to the tab that is opened. */}
            <SelectionIndicator className="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-ink motion-safe:transition-[translate,width] motion-safe:duration-250 motion-safe:ease-swift" />
          </Tab>
        ))}
      </TabList>
      {tabs.map(({ id, content, keepsState }) => (
        <TabPanel
          key={id}
          id={id}
          shouldForceMount={keepsState && visited.includes(id)}
          className={cx("flex min-h-0 flex-1 flex-col data-inert:hidden", riseIn, focusRing, "data-focus-visible:ring-inset data-focus-visible:ring-offset-0")}
        >
          {content}
        </TabPanel>
      ))}
    </AriaTabs>
  );
}
