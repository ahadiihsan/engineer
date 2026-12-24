import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { Button } from "@/ds/Button";
import { AgentPickDialog } from "../AgentPickDialog";
import { DeleteChatDialog } from "../DeleteChatDialog";
import type { ChatPurpose } from "../chatRequest";
import { ARCHIVED } from "./sampleChats";

const meta: Meta = { title: "Chat/Dialogs" };
export default meta;
type Story = StoryObj;

function PickDemo() {
  const [purpose, setPurpose] = useState<ChatPurpose | null>(null);
  const close = () => setPurpose(null);
  return (
    <div className="flex gap-2">
      <Button onPress={() => setPurpose("general")}>New chat</Button>
      <Button onPress={() => setPurpose("intake")}>New PRD intake</Button>
      {purpose && <AgentPickDialog purpose={purpose} workspace="shop" defaultRunner="claude" onClose={close} onPick={close} />}
    </div>
  );
}
/** The last step before a chat. Picking the agent starts it. */
export const PickAgent: Story = { render: () => <PickDemo /> };

function DeleteDemo() {
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      <Button variant="danger" onPress={() => setOpen(true)}>Delete chat</Button>
      <DeleteChatDialog session={isOpen ? ARCHIVED : null} onClose={() => setOpen(false)} onDelete={async () => {}} />
    </>
  );
}
export const DeleteChat: Story = { render: () => <DeleteDemo /> };
