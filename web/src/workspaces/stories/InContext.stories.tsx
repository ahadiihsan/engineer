import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { ChatHeader } from "../../chat/ChatHeader";
import { NewChatButtons } from "../../chat/NewChatButtons";
import { SessionList } from "../../chat/SessionList";
import { StartScreen } from "../../chat/StartScreen";
import { CHATS } from "../../chat/stories/sampleChats";
import { WorkspaceSidebar } from "../WorkspaceSidebar";
import { NO_ACTIONS } from "./sampleWorkspace";

const meta: Meta = { title: "In context/Workspaces", tags: ["!autodocs"], parameters: { isPage: true } };
export default meta;
type Story = StoryObj;

const nothing = () => {};
const WORKSPACES = ["shop", "payments"];

function PageDemo() {
  const [place, setPlace] = useState<{ workspace: string; chat: string | null }>({ workspace: "shop", chat: null });
  const chat = CHATS.find(({ id }) => id === place.chat);
  return (
    <div className="flex h-dvh">
      <aside aria-label="Workspace chats" className="flex w-64 shrink-0 flex-col border-e border-line">
        <WorkspaceSidebar
          workspaces={WORKSPACES}
          selected={place.workspace}
          top={<NewChatButtons workspaces={WORKSPACES} onPick={nothing} />}
          renderContent={(workspace) => (
            <SessionList
              sessions={workspace === "shop" ? CHATS : []}
              openId={workspace === place.workspace ? place.chat : null}
              onStart={nothing}
              onOpen={({ id }) => setPlace({ workspace, chat: id })}
              onArchive={nothing}
              onDelete={nothing}
            />
          )}
          onAdd={nothing}
          {...NO_ACTIONS}
          onSelect={(workspace) => setPlace({ workspace, chat: null })}
        />
      </aside>
      <main className="flex min-w-0 flex-1 flex-col">
        <ChatHeader workspace={place.workspace} title={chat?.title ?? undefined} isPanelOpen={false} onTogglePanel={nothing} />
        {!chat && <StartScreen workspace={place.workspace} onStart={nothing} />}
      </main>
    </div>
  );
}
/** The workspace parts and the chat parts, put together the way the page does it. */
export const Page: Story = { render: () => <PageDemo /> };
