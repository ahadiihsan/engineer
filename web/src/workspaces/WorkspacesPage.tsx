import { useEffect, useRef, useState } from "react";
import { RiMenuLine } from "@remixicon/react";
import { IconButton } from "@/ds/Button";
import { cx } from "@/ds/cx";
import { AgentPickDialog } from "../chat/AgentPickDialog";
import { ChatPanel } from "../chat/ChatPanel";
import type { ChatPurpose, ChatRequest } from "../chat/chatRequest";
import { DeleteChatDialog } from "../chat/DeleteChatDialog";
import { NewChatButtons } from "../chat/NewChatButtons";
import { SessionList } from "../chat/SessionList";
import { useChats } from "../chat/useChats";
import { useSidePanel } from "../chat/useSidePanel";
import type { LocalFileCitation } from "../components/RichMarkdown";
import type { SessionRecord, WorkspaceSummary } from "../types";
import { useAction } from "../utils/useAction";
import { openFolder } from "./api";
import { WorkspaceFiles, type FilesTab } from "./files/WorkspaceFiles";
import { RemoveWorkspaceDialog } from "./RemoveWorkspaceDialog";
import { SettingsPanel } from "./settings/SettingsPanel";
import { WorkspaceSidebar } from "./WorkspaceSidebar";

const LIST_ID = "workspace-list";

/** What is shown beside the list. */
type View = { kind: "chat" } | { kind: "settings"; workspace: string } | { kind: "files"; workspace: string; tab?: FilesTab; file?: LocalFileCitation };
const CHAT: View = { kind: "chat" };

/** The browser takes the focus away a moment after a button is gone. */
const FOCUS_CHECK_MS = 50;

interface WorkspacesPageProps {
  isVisible: boolean;
  /** At least one. */
  workspaces: WorkspaceSummary[];
  /** The workspace that is open at first. */
  workspace: string;
  defaultRunner: string;
  tags?: string[];
  /** A chat that another page asked for. */
  request?: ChatRequest | null;
  /** Called once the request was carried out, so it never runs again. */
  onRequestHandled: () => void;
  /** Loads the workspaces again. False when that failed. */
  onChanged: () => Promise<boolean>;
  /** Runs what leaves the settings, after asking about unsaved changes. */
  onLeave: (action: () => void) => void;
  onDirtyChange: (isDirty: boolean) => void;
  onAdd: () => void;
  onWorkItemsCreated: () => void;
  onOpenWorkItem: (item: string, workspace: string) => void;
  onOpenEmbeddingSettings: () => void;
  theme: "light" | "dark";
}

/** The workspaces with their chats, and beside them the open chat, or the files or settings of a workspace. */
export function WorkspacesPage({
  isVisible, workspaces, workspace: firstWorkspace, defaultRunner, tags = [], request, onRequestHandled,
  onChanged, onLeave, onDirtyChange, onAdd, onWorkItemsCreated, onOpenWorkItem, onOpenEmbeddingSettings, theme,
}: WorkspacesPageProps) {
  const chats = useChats(workspaces, firstWorkspace || workspaces[0].id, isVisible);
  const { open } = chats;
  const { start, openWorkspace } = open;
  const side = useSidePanel(open.workspace);
  const folder = useAction();
  const [view, setView] = useState<View>(CHAT);
  const [isListOpen, setListOpen] = useState(false);
  const [newChat, setNewChat] = useState<{ purpose: ChatPurpose; workspace: string } | null>(null);
  const [doomedChat, setDoomedChat] = useState<{ workspace: string; session: SessionRecord } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  const find = (id: string) => workspaces.find((entry) => entry.id === id);
  const viewed = view.kind === "chat" ? undefined : find(view.workspace);
  const isChat = !viewed;

  const handled = useRef<ChatRequest | null>(null);
  useEffect(() => {
    if (!request || handled.current === request) return;
    handled.current = request;
    onRequestHandled();
    setListOpen(false);
    setView(CHAT);
    start({ workspace: request.workspace, ...request.start });
  }, [request, onRequestHandled, start]);

  const isGone = !find(open.workspace);
  const fallback = workspaces[0].id;
  useEffect(() => {
    if (isGone) openWorkspace(fallback);
  }, [isGone, fallback, openWorkspace]);

  /** Shows something else beside the list, unless unsaved settings hold it back. */
  const show = (next: View, also?: () => void) => {
    const go = () => {
      setListOpen(false);
      setView(next);
      also?.();
    };
    // The settings that are open already keep their changes, so there is nothing to ask.
    if (JSON.stringify(next) === JSON.stringify(view)) go();
    else onLeave(go);
  };
  const showOf = (id: string, next: View) => show(next, () => chats.select(id));
  const askForAgent = (purpose: ChatPurpose, workspace: string) => setNewChat({ purpose, workspace });
  const ids = workspaces.map(({ id }) => id);

  // The button that changed the view may be gone. The keyboard then goes on in what is shown now.
  const listRef = useRef<HTMLElement>(null);
  const viewRef = useRef<HTMLElement>(null);
  const shown = useRef({ view, isListOpen });
  useEffect(() => {
    if (shown.current.view === view && shown.current.isListOpen === isListOpen) return;
    shown.current = { view, isListOpen };
    const timer = window.setTimeout(() => {
      if (document.activeElement === document.body) (isListOpen ? listRef : viewRef).current?.focus();
    }, FOCUS_CHECK_MS);
    return () => window.clearTimeout(timer);
  }, [view, isListOpen]);

  const listToggle = (
    <IconButton
      size="small"
      icon={RiMenuLine}
      label={isListOpen ? "Hide workspace list" : "Show workspace list"}
      aria-expanded={isListOpen}
      aria-controls={LIST_ID}
      className="-ms-2 @min-[42rem]/shell:hidden"
      onPress={() => setListOpen(!isListOpen)}
    />
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden @min-[42rem]/shell:flex-row">
      {(isListOpen || !isChat) && <div className="shrink-0 border-b border-line px-4 py-1.5 @min-[42rem]/shell:hidden">{listToggle}</div>}
      <aside
        ref={listRef}
        id={LIST_ID}
        tabIndex={-1}
        aria-label="Workspace chats"
        className={cx(
          "outline-none min-h-0 min-w-0 flex-1 flex-col border-line @min-[42rem]/shell:flex @min-[42rem]/shell:w-64 @min-[42rem]/shell:flex-none @min-[42rem]/shell:border-e",
          isListOpen ? "flex" : "hidden",
        )}
      >
        <WorkspaceSidebar
          workspaces={ids}
          selected={isChat ? open.workspace : null}
          error={chats.error || folder.error}
          top={<NewChatButtons workspaces={ids} onPick={askForAgent} />}
          onSelect={(id) => showOf(id, CHAT)}
          onNewChat={(id) => askForAgent("general", id)}
          onOpenSettings={(id) => showOf(id, { kind: "settings", workspace: id })}
          onManageFiles={(id) => showOf(id, { kind: "files", workspace: id })}
          onOpenFolder={(id) => {
            chats.clearError();
            void folder.run(() => openFolder(id));
          }}
          onRemove={setRemoving}
          onAdd={onAdd}
          renderContent={(id) => (
            <SessionList
              sessions={chats.byWorkspace[id]}
              hasFailed={chats.failed.includes(id)}
              openId={isChat && id === open.workspace ? open.sessionId : null}
              isOpenAnswering={open.connected ? open.chat.activeTurn : undefined}
              onStart={() => askForAgent("general", id)}
              onOpen={(session) => show(CHAT, () => chats.openSession(id, session))}
              onArchive={(session, archived) => {
                folder.clearError();
                void chats.archive(id, session, archived);
              }}
              onDelete={(session) => setDoomedChat({ workspace: id, session })}
            />
          )}
        />
      </aside>

      <section ref={viewRef} tabIndex={-1} aria-label="Open workspace" className={cx("outline-none min-h-0 min-w-0 flex-1 flex-col overflow-hidden @min-[42rem]/shell:flex", isListOpen ? "hidden" : "flex")}>
        {/* Another page discards unsaved settings, so they start again when this one is back. */}
        {viewed && view.kind === "settings" && isVisible && (
          <SettingsPanel
            key={viewed.id}
            workspace={viewed}
            onChanged={onChanged}
            onDirtyChange={onDirtyChange}
            onManageFiles={() => show({ kind: "files", workspace: viewed.id })}
            onBack={() => show(CHAT)}
            onSaved={() => setView(CHAT)}
          />
        )}
        {viewed && view.kind === "files" && (
          <WorkspaceFiles
            key={JSON.stringify(view)}
            workspace={viewed}
            firstTab={view.tab}
            file={view.file}
            onBack={() => setView(CHAT)}
            onOpenWorkItem={(item) => {
              setView(CHAT);
              onOpenWorkItem(item, viewed.id);
            }}
            onOpenEmbeddingSettings={onOpenEmbeddingSettings}
            theme={theme}
          />
        )}
        {isChat && (
          <ChatPanel
            open={open}
            side={side}
            target={find(open.workspace)?.targets[0]}
            tags={tags}
            leading={!isListOpen && listToggle}
            onNewChat={(purpose) => askForAgent(purpose, open.workspace)}
            onOpenInDirectory={(file) => setView({ kind: "files", workspace: open.workspace, tab: "directory", file })}
            onManageContext={() => setView({ kind: "files", workspace: open.workspace, tab: "context" })}
            onOpenEmbeddingSettings={onOpenEmbeddingSettings}
            onBranchSwitched={() => void onChanged()}
            onWorkItemsCreated={onWorkItemsCreated}
            onOpenWorkItem={onOpenWorkItem}
            theme={theme}
          />
        )}
      </section>

      {newChat && (
        <AgentPickDialog
          {...newChat}
          defaultRunner={defaultRunner}
          onClose={() => setNewChat(null)}
          onPick={(runner) => {
            const { purpose, workspace } = newChat;
            setNewChat(null);
            show(CHAT, () => start({ workspace, runner, purpose, title: purpose === "intake" ? "PRD intake" : undefined }));
          }}
        />
      )}
      <DeleteChatDialog
        session={doomedChat?.session ?? null}
        onClose={() => setDoomedChat(null)}
        onDelete={async () => {
          if (doomedChat) await chats.remove(doomedChat.workspace, doomedChat.session);
        }}
      />
      <RemoveWorkspaceDialog workspace={removing} onClose={() => setRemoving(null)} onRemoved={onChanged} />
    </div>
  );
}
