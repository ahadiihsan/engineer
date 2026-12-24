import { useEffect, useRef, useState } from "react";
import { cx } from "@/ds/cx";
import { ConfirmDialog } from "@/ds/Dialog";
import { AgentChat } from "../components/AgentChat";
import { ContextResourcesPicker } from "../components/ContextResourcesPicker";
import { WorkspaceBranchPicker } from "../components/WorkspaceBranchPicker";
import { WorkspaceRightPanel } from "../components/WorkspaceRightPanel";
import type { SessionRecord, WorkspaceSummary } from "../types";
import { messageOf } from "../utils/request";
import { useAction } from "../utils/useAction";
import type { WorkspacePlace } from "../workspaces/places";
import { ChatHeader, ConnectionBar } from "./ChatHeader";
import type { ChatPurpose, ChatRequest } from "./chatRequest";
import { NewChatDialog } from "./NewChatDialog";
import { changesTab, citationTab, fileTab } from "./panelTabs";
import { proposalCard } from "./proposals";
import { SessionList } from "./SessionList";
import { archiveSession, deleteSession, sessionUrl } from "./sessionsApi";
import { sessionTitle } from "./sessionText";
import { SplitView } from "./SplitView";
import { StartScreen } from "./StartScreen";
import { useSessions } from "./useSessions";
import { useSidePanel } from "./useSidePanel";
import { useWorkspaceChat } from "./useWorkspaceChat";

/** Chats in a workspace are not about one work item; the shared chat view wants to know that. */
const NO_WORK_ITEM = "__workspace__";

interface ChatPageProps {
  isVisible: boolean;
  /** At least one. */
  workspaces: WorkspaceSummary[];
  /** The workspace that is open at first. */
  workspace: string;
  defaultRunner: string;
  tags?: string[];
  /** What another page asked for. */
  request?: ChatRequest | null;
  /** Called once the request was carried out, so it never runs again. */
  onRequestHandled: () => void;
  onWorkspacesChanged: () => Promise<unknown>;
  onWorkItemsCreated: () => void;
  onOpenWorkItem: (item: string, workspace: string) => void;
  onOpenWorkspace: (place: WorkspacePlace) => void;
  onOpenEmbeddingSettings: () => void;
  theme: "light" | "dark";
}

/** Chats with agents about a whole workspace. */
export function ChatPage({
  isVisible,
  workspaces,
  workspace: firstWorkspace,
  defaultRunner,
  tags = [],
  request,
  onRequestHandled,
  onWorkspacesChanged,
  onWorkItemsCreated,
  onOpenWorkItem,
  onOpenWorkspace,
  onOpenEmbeddingSettings,
  theme,
}: ChatPageProps) {
  const sessions = useSessions(workspaces, isVisible);
  const open = useWorkspaceChat(sessions, firstWorkspace || workspaces[0].id);
  const { workspace, session, sessionId } = open;
  const panel = useSidePanel(workspace);
  const [newChat, setNewChat] = useState<{ purpose: ChatPurpose; workspace: string } | null>(null);
  const [doomed, setDoomed] = useState<{ workspace: string; session: SessionRecord } | null>(null);
  const [isListOpen, setListOpen] = useState(false);
  const [archiveError, setArchiveError] = useState("");
  const deleting = useAction();

  const { start, openWorkspace } = open;
  const handled = useRef<ChatRequest | null>(null);
  useEffect(() => {
    if (!request || handled.current === request) return;
    handled.current = request;
    onRequestHandled();
    setListOpen(false);
    if (request.start) start({ workspace: request.workspace, ...request.start });
    else if (request.workspace !== workspace) openWorkspace(request.workspace);
  }, [request, onRequestHandled, workspace, start, openWorkspace]);

  // The workspace may have been removed on its own page.
  const isGone = !workspaces.some(({ id }) => id === workspace);
  const fallback = workspaces[0].id;
  useEffect(() => {
    if (isGone) openWorkspace(fallback);
  }, [isGone, fallback, openWorkspace]);

  // Another chat may be opened while one is archived or deleted.
  const shown = useRef({ workspace, sessionId });
  shown.current = { workspace, sessionId };
  const closeIfOpen = (id: string, entry: SessionRecord) => {
    if (shown.current.workspace === id && shown.current.sessionId === entry.id) openWorkspace(id);
  };
  const archive = async (id: string, entry: SessionRecord, archived: boolean) => {
    setArchiveError("");
    try {
      await archiveSession(id, entry.id, archived);
      closeIfOpen(id, entry);
      await sessions.refresh(id);
    } catch (cause) {
      setArchiveError(messageOf(cause));
    }
  };
  const closeDelete = () => {
    deleting.clearError();
    setDoomed(null);
  };
  const remove = ({ workspace: id, session: entry }: { workspace: string; session: SessionRecord }) =>
    deleting.run(async () => {
      await deleteSession(id, entry.id);
      closeIfOpen(id, entry);
      sessions.forget(id, entry.id);
      closeDelete();
    });

  const target = workspaces.find(({ id }) => id === workspace)?.targets[0];
  const branch = target?.current_branch ?? target?.base_branch;
  const reloadWorkspaces = () => void onWorkspacesChanged();
  const isEmpty = !sessionId && open.chat.messages.length === 0 && open.connection === "idle";

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <aside
        aria-label="Chats"
        className={cx(
          "min-h-0 w-full shrink-0 flex-col border-line @min-[42rem]/shell:flex @min-[42rem]/shell:w-64 @min-[42rem]/shell:border-e",
          isListOpen ? "flex" : "hidden",
        )}
      >
        <SessionList
          workspaces={workspaces}
          sessions={sessions.byWorkspace}
          open={open}
          failed={sessions.failed}
          error={archiveError}
          onHide={() => setListOpen(false)}
          onNewChat={(purpose, id = workspace) => setNewChat({ purpose, workspace: id })}
          onOpenWorkspace={(id) => {
            setListOpen(false);
            openWorkspace(id);
          }}
          onOpenSession={(id, entry) => {
            setListOpen(false);
            const isInUse = ["connecting", "connected", "reconnecting"].includes(open.connection);
            if (workspace === id && sessionId === entry.id && isInUse) return;
            void open.openSession(id, entry);
          }}
          onArchive={(id, entry, archived) => void archive(id, entry, archived)}
          onDelete={(id, entry) => setDoomed({ workspace: id, session: entry })}
        />
      </aside>

      <section aria-label="Open chat" className={cx("min-h-0 min-w-0 flex-1 @min-[42rem]/shell:flex", isListOpen ? "hidden" : "flex")}>
        <SplitView
          side={panel.isOpen && (
            <WorkspaceRightPanel
              tabs={panel.tabs}
              activeTabId={panel.active}
              theme={theme}
              onSelectTab={panel.selectTab}
              onCloseTab={panel.closeTab}
              onNewTerminal={panel.openTerminal}
              onCollapse={panel.close}
              onOpenInDirectory={({ targetId, path, line }) =>
                onOpenWorkspace({ id: workspace, tab: "folders", file: { ref: `${targetId}/${path}`, line } })}
            />
          )}
        >
          <ChatHeader
            open={open}
            onShowList={() => setListOpen(true)}
            onManageWorkspace={() => onOpenWorkspace({ id: workspace, tab: "folders" })}
            isPanelOpen={panel.isOpen}
            onTogglePanel={panel.toggle}
          />
          <ConnectionBar open={open} />
          {isEmpty ? (
            <StartScreen workspace={workspace} onStart={(purpose) => setNewChat({ purpose, workspace })} />
          ) : (
            <>
              {open.purpose === "intake" && (
                <p className="shrink-0 border-b border-line px-4 py-2 text-body text-ink-soft">
                  Paste your PRD or attach files below. Nothing is created until you confirm it.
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
                disconnectedPlaceholder={
                  open.connection === "reconnecting" ? "Reconnecting to agent…"
                    : open.connection === "closed" || open.connection === "disconnected" ? "Agent disconnected"
                    : undefined
                }
                sessionUsageUrl={sessionId ? sessionUrl(workspace, sessionId, "usage") : undefined}
                attachmentUploadUrl={`/api/workspaces/${encodeURIComponent(workspace)}/attachments`}
                branchControl={<WorkspaceBranchPicker workspace={workspace} variant="compact" currentBranch={branch} onSwitched={reloadWorkspaces} />}
                resourcesControl={
                  <ContextResourcesPicker
                    workspace={workspace}
                    onManageResources={() => onOpenWorkspace({ id: workspace, tab: "context" })}
                    onOpenEmbeddingSettings={onOpenEmbeddingSettings}
                  />
                }
                onOpenLocalFile={(citation) => panel.show(fileTab(workspace, citation))}
                onOpenCitation={(citation) => {
                  const tab = citationTab(workspace, citation);
                  if (tab) panel.show(tab);
                }}
                onReviewChanges={(file) => panel.show(changesTab(workspace, file))}
                renderToolCall={(call, result) =>
                  proposalCard(call, result, {
                    workspace, branch, sessionId, tags, onWorkItemsCreated, onOpenWorkItem, onBranchSwitched: reloadWorkspaces,
                  })}
              />
            </>
          )}
        </SplitView>
      </section>

      {newChat && (
        <NewChatDialog
          {...newChat}
          workspaces={workspaces}
          defaultRunner={defaultRunner}
          onClose={() => setNewChat(null)}
          onStart={(id, runner) => {
            const { purpose } = newChat;
            setNewChat(null);
            setListOpen(false);
            start({ workspace: id, runner, purpose, title: purpose === "intake" ? "PRD intake" : undefined });
          }}
        />
      )}
      <ConfirmDialog
        isOpen={doomed !== null}
        onClose={closeDelete}
        onConfirm={() => doomed && void remove(doomed)}
        title={doomed ? `Delete “${sessionTitle(doomed.session)}”?` : "Delete chat?"}
        description="The chat and its messages are deleted from disk. This can't be undone."
        confirmLabel="Delete"
        isDanger
        isPending={deleting.isPending}
        error={deleting.error}
      />
    </div>
  );
}
