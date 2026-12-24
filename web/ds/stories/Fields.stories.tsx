import type { Meta, StoryObj } from "@storybook/react-vite";
import { SearchField, TextField } from "../TextField";

const meta: Meta = { title: "Components/Fields" };
export default meta;
type Story = StoryObj;

export const Text: Story = {
  render: () => (
    <div className="flex max-w-sm flex-col gap-6">
      <TextField label="Workspace name" placeholder="payments" hint="Lowercase letters, numbers and dashes." />
      <TextField label="Branch" defaultValue="main branch" error="A branch name can't contain spaces." />
      <TextField label="Description" rows={4} placeholder="What should be different when this is done?" />
      <TextField label="Repository" defaultValue="~/code/payments" isDisabled />
    </div>
  ),
};

export const Search: Story = {
  render: () => (
    <div className="flex max-w-sm flex-col gap-4">
      <SearchField label="Search cards" placeholder="Search cards or #tag…" shortcut="⌘K" />
      <SearchField label="Search files" defaultValue="checkout" />
    </div>
  ),
};
