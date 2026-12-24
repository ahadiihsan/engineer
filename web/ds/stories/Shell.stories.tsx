import type { Meta, StoryObj } from "@storybook/react-vite";
import { RiAddLine, RiArrowDownSLine, RiFolder3Line, RiLayoutLeftLine } from "@remixicon/react";
import { useState } from "react";
import { Button, IconButton } from "../Button";
import { cx } from "../cx";
import { FilterGroup } from "../FilterGroup";
import type { IconName } from "../Icon";
import { NavItem } from "../NavItem";
import { Status, type State } from "../Status";
import { SearchField } from "../TextField";

const meta: Meta = { title: "In context/Shell and board", tags: ["!autodocs"], parameters: { isPage: true } };
export default meta;
type Story = StoryObj;

const PAGES: { icon: IconName; label: string }[] = [
  { icon: "dashboard", label: "Dashboard" },
  { icon: "workspaces", label: "Workspaces" },
  { icon: "board", label: "Board" },
  { icon: "settings", label: "Settings" },
  { icon: "icm", label: "ICM" },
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

function Sidebar({ page, onPage }: { page: string; onPage: (page: string) => void }) {
  const [isCollapsed, setCollapsed] = useState(false);
  return (
    <aside className={cx("my-3 flex shrink-0 flex-col gap-3 px-2", isCollapsed ? "w-13" : "w-54")}>
      <div className="flex h-12 items-center justify-between ps-2">
        {!isCollapsed && (
          <>
            <img src="/ecplane-logo-light.webp" alt="ecplane" width={4096} height={1403} className="h-9 w-auto dark:hidden" />
            <img src="/ecplane-logo-dark.webp" alt="ecplane" width={4096} height={1403} className="hidden h-9 w-auto dark:block" />
          </>
        )}
        <IconButton
          size="small"
          icon={RiLayoutLeftLine}
          label={isCollapsed ? "Expand sidebar" : "Collapse sidebar"}
          onPress={() => setCollapsed((current) => !current)}
          className={cx(isCollapsed && "-ms-1.5")}
        />
      </div>
      <nav aria-label="Main navigation" className="flex flex-col gap-1">
        {PAGES.map(({ icon, label }) => (
          <NavItem
            key={label}
            icon={icon}
            label={label}
            isCollapsed={isCollapsed}
            isCurrent={page === label}
            onPress={() => onPage(label)}
          />
        ))}
      </nav>
    </aside>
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

function ShellDemo() {
  const [page, setPage] = useState("Board");
  return (
    <div className="flex h-dvh min-h-150 bg-ground">
      <Sidebar page={page} onPage={setPage} />
      <main className="my-3 me-4 flex min-w-0 flex-1 flex-col overflow-hidden rounded-shell border border-line bg-surface shadow-rest">
        <h1 className="sr-only">{page}</h1>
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
      </main>
    </div>
  );
}

export const Board: Story = { render: () => <ShellDemo /> };
