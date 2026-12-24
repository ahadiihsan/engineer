import type { Meta, StoryObj } from "@storybook/react-vite";
import { RiAddLine, RiArrowDownSLine, RiFolder3Line } from "@remixicon/react";
import { useState } from "react";
import { Button } from "../Button";
import { FilterGroup } from "../FilterGroup";
import { AppFrame } from "../navigation/AppFrame";
import { Sidebar } from "../navigation/Sidebar";
import { Topbar } from "../navigation/Topbar";
import type { NavigationItem } from "../navigation/types";
import { Status, type State } from "../Status";
import { SearchField } from "../TextField";
import { ThemeSwitch, type Theme } from "../ThemeSwitch";

const meta: Meta = { title: "In context/Shell and board", tags: ["!autodocs"], parameters: { isPage: true } };
export default meta;
type Story = StoryObj;

const PAGES: NavigationItem<string>[] = [
  { id: "dashboard", icon: "dashboard", label: "Dashboard" },
  { id: "workspaces", icon: "workspaces", label: "Workspaces" },
  { id: "chat", icon: "chat", label: "Chat" },
  { id: "board", icon: "board", label: "Board" },
  { id: "settings", icon: "settings", label: "Settings" },
  { id: "icm", icon: "icm", label: "ICM" },
];

interface Card { id: string; title: string; status?: { state: State; text: string } }

const COLUMNS: { title: string; cards: Card[] }[] = [
  {
    title: "Planning",
    cards: [
      { id: "SHOP-14", title: "Let customers save a cart for later", status: { state: "attention", text: "Needs you" } },
      { id: "SHOP-15", title: "Show delivery cost before checkout" },
    ],
  },
  {
    title: "In progress",
    cards: [
      { id: "SHOP-11", title: "Move receipts to the new template", status: { state: "live", text: "Running" } },
      { id: "SHOP-12", title: "Retry a failed card payment once", status: { state: "failed", text: "Failed" } },
    ],
  },
  { title: "Delivery", cards: [{ id: "SHOP-09", title: "Rename the discount field" }] },
];

function BoardCard({ id, title, status }: Card) {
  return (
    <button
      type="button"
      className="flex w-full cursor-pointer flex-col gap-2 rounded-card border border-line bg-surface p-3.5 text-start shadow-rest outline-none transition-colors hover:border-ink-soft focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ink"
    >
      <span className="flex w-full items-center justify-between gap-2">
        <span className="font-mono text-caption text-ink-soft">{id}</span>
        {status && <Status state={status.state}>{status.text}</Status>}
      </span>
      <span className="text-label">{title}</span>
    </button>
  );
}

function Toolbar() {
  const [filter, setFilter] = useState("all");
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
      <Button variant="quiet" icon={RiFolder3Line} trailingIcon={RiArrowDownSLine} className="bg-ground text-ink">
        shop
      </Button>
      <span aria-hidden className="mx-1 h-6 border-s border-line" />
      <FilterGroup
        label="Filter work items"
        value={filter}
        onChange={setFilter}
        options={[
          { id: "all", label: "All" },
          { id: "features", label: "Features" },
          { id: "issues", label: "Issues" },
          { id: "waiting", label: "Needs you", count: 1 },
        ]}
      />
      <div className="ms-auto flex min-w-0 items-center gap-2">
        <div className="w-60">
          <SearchField label="Search cards" placeholder="Search cards or #tag…" shortcut="⌘K" />
        </div>
        <Button variant="primary" icon={RiAddLine}>New work item</Button>
      </div>
    </div>
  );
}

function ShellDemo({ isTopbar = false, startsAsRail = false }: { isTopbar?: boolean; startsAsRail?: boolean }) {
  const [page, setPage] = useState("board");
  const [isRail, setRail] = useState(startsAsRail);
  const [theme, setTheme] = useState<Theme>("light");
  const variant = isTopbar || isRail ? "icon" : "wide";
  const shared = {
    items: PAGES,
    current: page,
    onSelect: setPage,
    // In Storybook the toolbar decides the theme, so this one only moves.
    tools: <ThemeSwitch variant={variant} theme={theme} onChange={setTheme} />,
  };
  return (
    <AppFrame
      hasSidebar={!isTopbar}
      navigation={
        isTopbar ? <Topbar {...shared} /> : <Sidebar {...shared} isRail={isRail} onToggle={() => setRail(!isRail)} />
      }
    >
      <h1 className="sr-only">Board</h1>
      <Toolbar />
      <div className="flex min-h-0 flex-1 gap-4 overflow-auto p-4">
        {COLUMNS.map(({ title, cards }) => (
          <section key={title} aria-label={title} className="flex min-w-56 flex-1 flex-col rounded-panel border border-line bg-ground">
            <header className="flex items-center gap-2 border-b border-line px-3.5 py-2.5">
              <h2 className="text-heading">{title}</h2>
              <span className="ms-auto font-mono text-caption text-ink-soft">{cards.length}</span>
            </header>
            <div className="flex flex-col gap-2.5 p-2.5">
              {cards.map((card) => <BoardCard key={card.id} {...card} />)}
            </div>
          </section>
        ))}
      </div>
    </AppFrame>
  );
}

export const WithSidebar: Story = { render: () => <ShellDemo /> };
export const WithRail: Story = { render: () => <ShellDemo startsAsRail /> };
export const WithTopbar: Story = { render: () => <ShellDemo isTopbar /> };
