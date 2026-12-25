import type { Meta, StoryObj } from "@storybook/react-vite";
import { RiAddLine, RiArrowLeftSLine, RiArrowRightSLine, RiCodeLine, RiEyeLine, RiLayoutColumnLine } from "@remixicon/react";
import { useState } from "react";
import { Button } from "../Button";
import { ButtonGroup, GroupButton } from "../ButtonGroup";
import { DialogBody, DialogFooter, DialogFrame, DialogHeader } from "../Dialog";
import { Segmented } from "../Segmented";
import { Spinner } from "../Spinner";
import { Switch } from "../Switch";
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from "../Table";
import { Tag } from "../Tag";

const meta: Meta = { title: "Components/Controls" };
export default meta;
type Story = StoryObj;

function SwitchDemo() {
  const [isOn, setIsOn] = useState(true);
  return (
    <div className="flex flex-col gap-3">
      <Switch isSelected={isOn} onChange={setIsOn}>
        Start the next step automatically
      </Switch>
      <Switch>Ask before merging</Switch>
      <Switch isDisabled>Not available here</Switch>
    </div>
  );
}
export const Switches: Story = { render: () => <SwitchDemo /> };

function SegmentedDemo() {
  const [view, setView] = useState<"preview" | "source" | "split">("preview");
  const [scope, setScope] = useState<"workspace" | "global">("workspace");
  return (
    <div className="flex flex-col items-start gap-4">
      <Segmented
        label="How to show the file"
        value={view}
        onChange={setView}
        options={[
          { id: "preview", label: "Preview", icon: RiEyeLine },
          { id: "source", label: "Source", icon: RiCodeLine },
          { id: "split", label: "Side by side", icon: RiLayoutColumnLine },
        ]}
      />
      <Segmented
        label="Scope"
        size="small"
        value={scope}
        onChange={setScope}
        options={[
          { id: "workspace", label: "This workspace" },
          { id: "global", label: "Everywhere" },
        ]}
      />
    </div>
  );
}
/** One of a few. The ink mark slides to the choice. */
export const SegmentedChoice: Story = { render: () => <SegmentedDemo /> };

function GroupDemo() {
  const [isSource, setIsSource] = useState(false);
  return (
    <div className="flex items-center gap-4">
      <ButtonGroup label="Move between work items">
        <GroupButton icon={RiArrowLeftSLine} label="Previous work item" />
        <GroupButton icon={RiArrowRightSLine} label="Next work item" />
      </ButtonGroup>
      <ButtonGroup label="View">
        <GroupButton icon={RiEyeLine} label="Preview" isSelected={!isSource} onPress={() => setIsSource(false)} />
        <GroupButton icon={RiCodeLine} label="Source" isSelected={isSource} onPress={() => setIsSource(true)} />
      </ButtonGroup>
    </div>
  );
}
export const ButtonGroups: Story = { render: () => <GroupDemo /> };

/** Four tones. Red is kept for what failed. */
export const Tags: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-2">
      <Tag>billing</Tag>
      <Tag tone="outline">Workspace</Tag>
      <Tag tone="strong">Unsaved</Tag>
      <Tag tone="fail">Hard exclusion</Tag>
    </div>
  ),
};

export const SmallButtonsAndSpinners: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-4">
      <Button size="tiny" variant="primary" icon={RiAddLine} tip="Starts a fresh attempt">
        Start step
      </Button>
      <Button size="tiny" variant="secondary">
        Refresh
      </Button>
      <Spinner size="small" label="Loading" />
      <Spinner label="Loading" />
      <Spinner size="large" label="Loading" />
    </div>
  ),
};

const INPUTS = [
  { id: 1, path: "planning / plan.md", status: "Resolved", attempt: "1 · Epoch 1" },
  { id: 2, path: "planning / tasks.json", status: "Resolved", attempt: "1 · Epoch 1" },
  { id: 3, path: "backend_dev / api-notes.md", status: "Missing", attempt: "—" },
];

export const Tables: Story = {
  render: () => (
    <div className="max-w-2xl">
      <Table label="Input resolution">
        <TableHeader>
          <TableColumn isRowHeader>Artifact</TableColumn>
          <TableColumn>Status</TableColumn>
          <TableColumn>Producer attempt</TableColumn>
        </TableHeader>
        <TableBody items={INPUTS}>
          {(input) => (
            <TableRow id={input.id}>
              <TableCell>{input.path}</TableCell>
              <TableCell>
                <Tag tone={input.status === "Missing" ? "fail" : "soft"}>{input.status}</Tag>
              </TableCell>
              <TableCell>{input.attempt}</TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </div>
  ),
};

function FrameDemo({ placement }: { placement: "center" | "end" }) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" onPress={() => setIsOpen(true)}>
        {placement === "end" ? "Open a drawer" : "Open a window"}
      </Button>
      <DialogFrame isOpen={isOpen} onOpenChange={setIsOpen} placement={placement} size="medium">
        <DialogHeader title="Backend dev" description="Attempt 1 · Epoch 1" />
        <DialogBody className="flex flex-col gap-3">
          <p className="text-body text-pretty text-ink-soft">
            The frame, header, body and footer are separate parts, for windows whose inside is more than a form.
          </p>
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onPress={() => setIsOpen(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogFrame>
    </>
  );
}
/** The same parts, centred or sliding in from the end of the screen. */
export const WindowAndDrawer: Story = {
  render: () => (
    <div className="flex gap-3">
      <FrameDemo placement="center" />
      <FrameDemo placement="end" />
    </div>
  ),
};
