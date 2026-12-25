import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import type { SessionRecord } from "../../types";
import { NewChatButtons } from "../NewChatButtons";
import { SessionList } from "../SessionList";
import { CHATS } from "./sampleChats";

const meta: Meta = { title: "Chat/Chat list" };
export default meta;
type Story = StoryObj;

const nothing = () => {};

function ListDemo({ sessions, hasFailed }: { sessions?: SessionRecord[]; hasFailed?: boolean }) {
  const [chats, setChats] = useState(sessions);
  const [openId, setOpenId] = useState<string | null>("c2");
  return (
    <div className="flex w-60 flex-col gap-0.5">
      <SessionList
        sessions={chats}
        hasFailed={hasFailed}
        openId={openId}
        onStart={nothing}
        onOpen={({ id }) => setOpenId(id)}
        onArchive={({ id }, archived) => setChats(chats?.map((chat) => (chat.id === id ? { ...chat, archived } : chat)))}
        onDelete={({ id }) => setChats(chats?.filter((chat) => chat.id !== id))}
      />
    </div>
  );
}

/** A dot means the agent is running, a spinner that it is answering. Point at a chat to archive it. */
export const Chats: Story = { render: () => <ListDemo sessions={CHATS} /> };
export const Empty: Story = { render: () => <ListDemo sessions={[]} /> };
export const Loading: Story = { render: () => <ListDemo /> };
export const Failed: Story = { render: () => <ListDemo hasFailed /> };

/** With several workspaces, both buttons ask for the workspace first. */
export const NewChat: Story = {
  render: () => (
    <div className="flex w-60 flex-col gap-1.5">
      <NewChatButtons workspaces={["shop", "payments", "docs"]} onPick={nothing} />
    </div>
  ),
};
