import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { Button } from "@/ds/Button";
import { WorkspaceGroup } from "../WorkspaceGroup";
import { WorkspacePicker } from "../WorkspacePicker";
import { WorkspaceSidebar } from "../WorkspaceSidebar";
import { NO_ACTIONS } from "./sampleWorkspace";

const meta: Meta = { title: "Workspaces/Workspace list" };
export default meta;
type Story = StoryObj;

const nothing = () => {};
const Slot = ({ children }: { children: string }) => (
  <p className="rounded-control border border-dashed border-line-strong px-2 py-1 text-caption text-ink-soft">{children}</p>
);

/** The row holds the name, a menu, and a button for a new chat. What is inside comes from outside. */
export const Row: Story = {
  render: () => (
    <div className="flex w-60 flex-col gap-3">
      <WorkspaceGroup id="shop" isSelected {...NO_ACTIONS}><Slot>Content</Slot></WorkspaceGroup>
      <WorkspaceGroup id="payments" isSelected={false} {...NO_ACTIONS}><Slot>Content</Slot></WorkspaceGroup>
    </div>
  ),
};

function ListDemo({ workspaces, error }: { workspaces: string[]; error?: string }) {
  const [selected, setSelected] = useState(workspaces[0] ?? null);
  return (
    <aside aria-label="Workspaces" className="flex h-112 w-64 flex-col rounded-panel border border-line">
      <WorkspaceSidebar
        workspaces={workspaces}
        selected={selected}
        error={error}
        top={<Slot>Buttons</Slot>}
        renderContent={() => <Slot>Content</Slot>}
        onAdd={nothing}
        {...NO_ACTIONS}
        onSelect={setSelected}
      />
    </aside>
  );
}
/** Knows nothing about chats: the dashed boxes are where the page puts them. */
export const List: Story = { render: () => <ListDemo workspaces={["shop", "payments", "docs"]} /> };
export const EmptyList: Story = { render: () => <ListDemo workspaces={[]} /> };
export const ListWithError: Story = { render: () => <ListDemo workspaces={["shop"]} error="The folder could not be opened." /> };

export const Picker: Story = {
  render: () => <WorkspacePicker title="New chat workspace" workspaces={["shop", "payments", "docs"]} onPick={nothing} trigger={<Button>Pick a workspace</Button>} />,
};
