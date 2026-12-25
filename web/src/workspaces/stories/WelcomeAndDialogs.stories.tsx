import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { Button } from "@/ds/Button";
import { AddWorkspaceDialog } from "../AddWorkspaceDialog";
import { RemoveWorkspaceDialog } from "../RemoveWorkspaceDialog";
import { Welcome } from "../Welcome";

const meta: Meta = { title: "Workspaces/Welcome and dialogs" };
export default meta;
type Story = StoryObj;

const nothing = () => {};

/** What every page shows until there is a workspace. */
export const FirstWorkspace: Story = { render: () => <Welcome page="workspaces" onAddWorkspace={nothing} onOpenSettings={nothing} onOpenDesigner={nothing} /> };

function DialogsDemo() {
  const [open, setOpen] = useState<"add" | "remove" | null>(null);
  const close = () => setOpen(null);
  return (
    <div className="flex gap-2">
      <Button onPress={() => setOpen("add")}>Add workspace</Button>
      <Button variant="danger" onPress={() => setOpen("remove")}>Remove workspace</Button>
      <AddWorkspaceDialog isOpen={open === "add"} onClose={close} onAdded={nothing} />
      <RemoveWorkspaceDialog workspace={open === "remove" ? "shop" : null} onClose={close} onRemoved={async () => true} />
    </div>
  );
}
/** Nothing is saved here: Storybook has no server. */
export const Dialogs: Story = { render: () => <DialogsDemo /> };
