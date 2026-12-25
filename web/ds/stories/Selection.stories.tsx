import type { Meta, StoryObj } from "@storybook/react-vite";
import { RiAddLine, RiChat3Line, RiDeleteBinLine } from "@remixicon/react";
import { useState } from "react";
import { Button } from "../Button";
import { FilterGroup } from "../FilterGroup";
import { Menu } from "../Menu";
import { NavItem } from "../NavItem";
import { Status } from "../Status";

const meta: Meta = { title: "Components/Selection and status" };
export default meta;
type Story = StoryObj;

function FilterDemo() {
  const [value, setValue] = useState("all");
  return (
    <FilterGroup
      label="Filter work items"
      value={value}
      onChange={setValue}
      options={[
        { id: "all", label: "All" },
        { id: "features", label: "Features" },
        { id: "issues", label: "Issues" },
        { id: "waiting", label: "Needs you", count: 2 },
      ]}
    />
  );
}
export const Filters: Story = { render: () => <FilterDemo /> };

export const Navigation: Story = {
  render: () => (
    <div className="flex gap-10">
      <nav aria-label="Expanded" className="flex w-52 flex-col gap-1">
        <NavItem icon="dashboard" label="Dashboard" />
        <NavItem icon="board" label="Board" isCurrent />
        <NavItem icon="settings" label="Settings" />
      </nav>
      <nav aria-label="Collapsed" className="flex flex-col gap-1">
        <NavItem icon="dashboard" label="Dashboard" isRail shortcut={{ label: "Option + 1", keys: "Alt+1" }} />
        <NavItem icon="board" label="Board" isRail isCurrent shortcut={{ label: "Option + 3", keys: "Alt+3" }} />
        <NavItem icon="settings" label="Settings" isRail shortcut={{ label: "Option + 4", keys: "Alt+4" }} />
      </nav>
    </div>
  ),
};

export const Menus: Story = {
  render: () => (
    <div className="flex min-h-64 justify-center">
      <Menu
        label="New work item"
        onPick={() => undefined}
        options={[
          { id: "manual", label: "Write it myself", description: "Create one work item", icon: RiAddLine },
          { id: "agent", label: "With an agent", description: "Split a document into work items", icon: RiChat3Line },
          { id: "delete", label: "Delete draft", icon: RiDeleteBinLine, isDanger: true },
        ]}
      >
        <Button variant="primary" icon={RiAddLine}>New work item</Button>
      </Menu>
    </div>
  ),
};

export const States: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-6">
      <Status state="idle">Not started</Status>
      <Status state="live">Running</Status>
      <Status state="attention">Needs you</Status>
      <Status state="done">Done</Status>
      <Status state="failed">Failed</Status>
    </div>
  ),
};
