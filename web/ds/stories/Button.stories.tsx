import type { Meta, StoryObj } from "@storybook/react-vite";
import { RiAddLine, RiArrowRightLine, RiDeleteBinLine, RiRefreshLine } from "@remixicon/react";
import { Button, IconButton } from "../Button";

const meta = {
  title: "Components/Button",
  component: Button,
  args: { children: "New work item", variant: "primary", size: "medium" },
  parameters: { controls: { include: ["children", "variant", "size", "icon", "trailingIcon", "isPending", "isDisabled", "onPress"] } },
  argTypes: {
    variant: { control: "inline-radio", options: ["primary", "secondary", "quiet", "danger"] },
    size: { control: "inline-radio", options: ["small", "medium"] },
  },
} satisfies Meta<typeof Button>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Playground: Story = {};

export const Variants: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="primary" icon={RiAddLine}>New work item</Button>
      <Button icon={RiRefreshLine}>Refresh</Button>
      <Button variant="quiet" trailingIcon={RiArrowRightLine}>Review board</Button>
      <Button variant="danger" icon={RiDeleteBinLine}>Delete run</Button>
    </div>
  ),
};

export const Small: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3">
      <Button size="small" variant="primary">Approve</Button>
      <Button size="small">Ask for changes</Button>
      <Button size="small" variant="quiet">Skip</Button>
      <Button size="small" variant="danger">Stop agent</Button>
    </div>
  ),
};

export const WorkingAndDisabled: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="primary" isPending>Approve</Button>
      <Button isPending>Refresh</Button>
      <Button variant="primary" isDisabled>Approve</Button>
      <Button isDisabled>Refresh</Button>
    </div>
  ),
};

export const IconOnly: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3">
      <IconButton icon={RiRefreshLine} label="Refresh" />
      <IconButton icon={RiAddLine} label="New work item" variant="primary" />
      <IconButton icon={RiDeleteBinLine} label="Delete run" variant="secondary" size="small" />
    </div>
  ),
};
