import type { ReactNode } from "react";
import { RiSparklingLine } from "@remixicon/react";
import { AgentChat } from "../components/AgentChat";
import { ContextResourcesPicker } from "../components/ContextResourcesPicker";
import { WorkspaceBranchPicker } from "../components/WorkspaceBranchPicker";
import { WorkspaceRightPanel } from "../components/WorkspaceRightPanel";
import type { TargetStatus } from "../types";
import { ChatHeader, ConnectionBar, type Connection } from "./ChatHeader";
import type { ChatPurpose } from "./chatRequest";
import { changesTab, citationTab, fileTab } from "./panelTabs";
import { proposalCard } from "./proposals";
import { sessionUrl } from "./sessionsApi";
import { sessionTitle } from "./sessionText";
import { SplitView } from "./SplitView";
import { StartScreen } from "./StartScreen";
import type { SidePanel } from "./useSidePanel";
import type { WorkspaceChat } from "./useWorkspaceChat";

/** Chats in a workspace are not about one work item; the shared chat view wants to know that. */
const NO_WORK_ITEM = "__workspace__";

const PLACEHOLDERS: Partial<Record<Connection, string>> = {
  reconnecting: "Reconnecting to agent…",
  disconnected: "Agent disconnected",
  closed: "Agent disconnected",
};

interface ChatPanelProps {
  open: WorkspaceChat;
  side: SidePanel;
  /** The project folder the workspace works in. */
  target?: TargetStatus;
  tags: string[];
  /** Sits before the name of the chat, such as a button that opens the list. */
  leading?: ReactNode;
  onNewChat: (purpose: ChatPurpose) => void;
  /** Shows a file in the directory of the workspace. */
  onOpenInDirectory: (file: { ref: string; line?: number }) => void;
  onManageContext: () => void;
  onOpenEmbeddingSettings: () => void;
  onBranchSwitched: () => void;
  onWorkItemsCreated: () => void;
  onOpenWorkItem: (item: string, workspace: string) => void;
  theme: "light" | "dark";
}

/** The open chat with its agent, and the terminal, files and changes beside it. */
export function ChatPanel({
  open, side, target, tags, leading, onNewChat, onOpenInDirectory, onManageContext, onOpenEmbeddingSettings,
  onBranchSwitched, onWorkItemsCreated, onOpenWorkItem, theme,
}: ChatPanelProps) {
  const { workspace, session, sessionId, connection } = open;
  const branch = target?.current_branch ?? target?.base_branch;
  const isEmpty = !sessionId && open.chat.messages.length === 0 && connection === "idle";
  const isIntake = open.purpose === "intake";

  return (
    <SplitView
      side={side.isOpen && (
        <WorkspaceRightPanel
          tabs={side.tabs}
          activeTabId={side.active}
          theme={theme}
          onSelectTab={side.selectTab}
          onCloseTab={side.closeTab}
          onNewTerminal={side.openTerminal}
          onCollapse={side.close}
          onOpenInDirectory={({ targetId, path, line }) => onOpenInDirectory({ ref: `${targetId}/${path}`, line })}
        />
      )}
    >
      <ChatHeader
        workspace={workspace}
        title={session ? sessionTitle(session) : undefined}
        isIntake={isIntake}
        error={open.error}
        leading={leading}
        isPanelOpen={side.isOpen}
        onTogglePanel={side.toggle}
      />
      <ConnectionBar
        connection={connection}
        onReconnect={open.retry}
        onResume={session && !session.archived ? () => open.resume(workspace, session) : undefined}
      />
      {isEmpty ? (
        <StartScreen workspace={workspace} onStart={onNewChat} />
      ) : (
        <>
          {isIntake && (
            <p className="flex shrink-0 items-center gap-2 border-b border-line bg-ground px-4 py-2 text-compact font-normal text-ink-soft">
              <RiSparklingLine aria-hidden className="size-3.5 shrink-0" />
              Paste your PRD or attach files below. Proposed atomic work items always require your confirmation before anything is created.
            </p>
          )}
          <AgentChat
            key={JSON.stringify([workspace, sessionId])}
            chat={open.chat}
            update={open.update}
            send={open.send}
            onSent={open.nameAfter}
            sessionId={sessionId}
            workspace={workspace}
            itemId={NO_WORK_ITEM}
            theme={theme}
            branch={branch}
            readOnly={Boolean(session?.archived)}
            connected={open.connected}
            disconnectedPlaceholder={PLACEHOLDERS[connection]}
            sessionUsageUrl={sessionId ? sessionUrl(workspace, sessionId, "usage") : undefined}
            attachmentUploadUrl={`/api/workspaces/${encodeURIComponent(workspace)}/attachments`}
            branchControl={<WorkspaceBranchPicker workspace={workspace} variant="compact" currentBranch={branch} onSwitched={onBranchSwitched} />}
            resourcesControl={
              <ContextResourcesPicker workspace={workspace} onManageResources={onManageContext} onOpenEmbeddingSettings={onOpenEmbeddingSettings} />
            }
            onOpenLocalFile={(citation) => side.show(fileTab(workspace, citation))}
            onOpenCitation={(citation) => {
              const tab = citationTab(workspace, citation);
              if (tab) side.show(tab);
            }}
            onReviewChanges={(file) => side.show(changesTab(workspace, file))}
            renderToolCall={(call, result) =>
              proposalCard(call, result, { workspace, branch, sessionId, tags, onWorkItemsCreated, onOpenWorkItem, onBranchSwitched })}
          />
        </>
      )}
    </SplitView>
  );
}
