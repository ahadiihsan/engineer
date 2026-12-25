import type { Meta, StoryObj } from "@storybook/react-vite";
import { RiAddLine, RiFileList3Line } from "@remixicon/react";
import { useState } from "react";
import { Button } from "../Button";
import { ConfirmDialog, Dialog } from "../Dialog";
import { EmptyState } from "../EmptyState";
import { Notice } from "../Notice";
import { Skeleton } from "../Skeleton";
import { Select } from "../Select";
import { Tabs } from "../Tabs";
import { Tag } from "../Tag";
import { TextField } from "../TextField";

const meta: Meta = { title: "Components/Dialogs, tabs and notices" };
export default meta;
type Story = StoryObj;

function FormDemo() {
  const [isOpen, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <Button icon={RiAddLine} onPress={() => setOpen(true)}>Add workspace</Button>
      <Dialog
        isOpen={isOpen}
        onClose={close}
        onSubmit={close}
        title="Add workspace"
        description="A workspace keeps the work items, files and chats of one project."
        footer={
          <>
            <Button onPress={close}>Cancel</Button>
            <Button type="submit" variant="primary">Add workspace</Button>
          </>
        }
      >
        <TextField autoFocus label="Name" placeholder="payments" />
      </Dialog>
    </>
  );
}
/** One short task above the page. Escape, the cross and a click beside it close it. */
export const FormDialog: Story = { render: () => <FormDemo /> };

function ConfirmDemo() {
  const [isOpen, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <Button variant="danger" onPress={() => setOpen(true)}>Delete file</Button>
      <ConfirmDialog
        isOpen={isOpen}
        onClose={close}
        onConfirm={close}
        title="Delete notes.md?"
        description="The file is deleted from disk. This can't be undone."
        confirmLabel="Delete"
        isDanger
      />
    </>
  );
}
/** Before something that is hard to undo. The safe button has focus. */
export const Confirm: Story = { render: () => <ConfirmDemo /> };

function TabsDemo() {
  const [value, setValue] = useState("files");
  return (
    <div className="flex h-64 flex-col rounded-card border border-line">
      <Tabs
        label="Parts of payments"
        value={value}
        onChange={setValue}
        tabs={[
          { id: "files", label: "Files", count: 2, content: <p className="p-4 text-body text-ink-soft">Two files</p> },
          { id: "context", label: "Context", count: 0, content: <EmptyState title="Nothing here yet" icon={RiFileList3Line}>Files agents can search show up here.</EmptyState> },
          { id: "settings", label: "Settings", keepsState: true, content: <div className="p-4"><TextField label="Name" /></div> },
        ]}
      />
    </div>
  );
}
export const PartsOfOneThing: Story = { render: () => <TabsDemo /> };

export const StillLoading: Story = {
  render: () => (
    <div className="max-w-sm rounded-panel border border-line shadow-rest">
      <Skeleton label="Loading chats" rows={5} className="p-4" />
    </div>
  ),
};

function SelectDemo() {
  const [value, setValue] = useState("squash");
  return (
    <div className="max-w-xs">
      <Select
        label="How finished work is merged"
        value={value}
        onChange={setValue}
        options={[
          { id: "squash", label: "Squash into one commit" },
          { id: "rebase", label: "Rebase, no merge commit" },
          { id: "merge", label: "Merge commit" },
        ]}
      />
    </div>
  );
}
export const PickFromAList: Story = { render: () => <SelectDemo /> };

export const Notices: Story = {
  render: () => (
    <div className="flex max-w-lg flex-col gap-3">
      <Notice tone="error" action={<Button size="small">Try again</Button>}>Could not load the files.</Notice>
      <Notice>The settings are saved.</Notice>
    </div>
  ),
};

export const Tags: Story = {
  render: () => (
    <div className="flex gap-2">
      <Tag>Archived</Tag>
      <Tag>In context</Tag>
    </div>
  ),
};
