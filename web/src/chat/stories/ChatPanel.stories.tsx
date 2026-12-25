import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { ChatHeader, ConnectionBar } from "../ChatHeader";
import { StartScreen } from "../StartScreen";

const meta: Meta = { title: "Chat/Chat panel" };
export default meta;
type Story = StoryObj;

const nothing = () => {};

function HeaderDemo(props: { title?: string; isIntake?: boolean; error?: string }) {
  const [isPanelOpen, setPanelOpen] = useState(false);
  return <ChatHeader workspace="shop" isPanelOpen={isPanelOpen} onTogglePanel={() => setPanelOpen(!isPanelOpen)} {...props} />;
}

export const Header: Story = {
  render: () => (
    <div className="flex flex-col gap-6">
      <HeaderDemo />
      <HeaderDemo title="Plan the receipts redesign" />
      <HeaderDemo title="Checkout for guests" isIntake />
      <HeaderDemo title="Why does checkout time out?" error="The agent could not be started." />
    </div>
  ),
};

/** Shown below the header only while the agent can't be reached. */
export const Connection: Story = {
  render: () => (
    <div className="flex flex-col gap-6">
      <ConnectionBar connection="reconnecting" onReconnect={nothing} />
      <ConnectionBar connection="disconnected" onReconnect={nothing} />
      <ConnectionBar connection="closed" onReconnect={nothing} onResume={nothing} />
    </div>
  ),
};

export const Start: Story = {
  render: () => <div className="flex h-96 flex-col"><StartScreen workspace="shop" onStart={nothing} /></div>,
};
