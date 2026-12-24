import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { RiRefreshLine } from "@remixicon/react";
import { Button } from "@/ds/Button";
import { ConfirmDialog } from "@/ds/Dialog";
import { AppFrame } from "@/ds/navigation/AppFrame";
import { PageHeader } from "./app/PageHeader";
import { useAgentLimits } from "./app/useAgentLimits";
import { useDashboard } from "./app/useDashboard";
import { useSection } from "./app/useSection";
import { useServerSettings } from "./app/useServerSettings";
import { useWorkItems } from "./app/useWorkItems";
import { useWorkspaces } from "./app/useWorkspaces";
import { BoardPage, type OpenedItem } from "./board/BoardPage";
import { ChatPage } from "./chat/ChatPage";
import type { ChatRequest } from "./chat/chatRequest";
import { DashboardView } from "./components/DashboardView";
import { GcloudAuthModal } from "./components/GcloudSettings";
import { AppNavigation } from "./navigation/AppNavigation";
import { useNavigation } from "./navigation/useNavigation";
import { EngineerSettings, type SettingsTab } from "./settings/EngineerSettings";
import { enabledRunners } from "./utils/runners";
import { useThemeMode } from "./utils/theme";
import { AddWorkspaceDialog } from "./workspaces/AddWorkspaceDialog";
import type { WorkspacePlace } from "./workspaces/places";
import { Welcome } from "./workspaces/Welcome";
import { WorkspacesPage } from "./workspaces/WorkspacesPage";

const IcmWorkspaceView = lazy(() => import("./icm/IcmWorkspaceView"));

/** The frame of ecplane: the menu, the open page, and the few things several pages share. */
export function App() {
  const theme = useThemeMode();
  const navigation = useNavigation();
  const pages = useSection();
  const limits = useAgentLimits();
  const server = useServerSettings();
  const selection = useWorkspaces();
  const work = useWorkItems(selection);
  const dashboard = useDashboard(pages.section === "dashboard");
  const [opened, setOpened] = useState<OpenedItem | null>(null);
  const [chatRequest, setChatRequest] = useState<ChatRequest | null>(null);
  const [place, setPlace] = useState<WorkspacePlace | null>(null);
  const [isAddOpen, setAddOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("agents");

  const { workspaces, selected, primary } = selection;
  const { section } = pages;
  const runner = enabledRunners(server.agents)[0] ?? "codex";
  const currentWorkspace = opened && selected.includes(opened.workspace) ? opened.workspace : primary;
  const hasNoWorkspace = selection.isLoaded && workspaces.length === 0;

  // A removed workspace takes its open work item with it.
  useEffect(() => {
    if (!selection.isLoaded) return;
    setOpened((prev) => (prev && !workspaces.some(({ id }) => id === prev.workspace) ? null : prev));
  }, [selection.isLoaded, workspaces]);

  const addWorkspace = useCallback(() => setAddOpen(true), []);
  const openSettings = (tab: SettingsTab = settingsTab) => {
    setSettingsTab(tab);
    pages.open("settings");
  };
  const openWorkItem = (itemId: string, workspace = primary) => {
    if (workspace) selection.include(workspace);
    pages.open("board");
    setOpened({ workspace, itemId });
  };
  const forgetChatRequest = useCallback(() => setChatRequest(null), []);
  const openChat = (request: ChatRequest) => {
    pages.open("chat");
    setChatRequest(request);
  };
  const openWorkspace = (next: WorkspacePlace) => {
    pages.open("workspaces");
    setPlace(next);
  };

  const welcome = hasNoWorkspace && (section === "dashboard" || section === "board" || section === "chat") && (
    <Welcome page={section} onAddWorkspace={addWorkspace} onOpenSettings={() => openSettings()} />
  );

  return (
    <>
      <AppFrame
        hasSidebar={navigation.layout === "sidebar"}
        pageRef={navigation.pageRef}
        navigation={
          <AppNavigation
            section={section}
            onSelect={pages.select}
            layout={navigation.layout}
            isRail={navigation.isRail}
            onToggleSidebar={navigation.toggleSidebar}
            limits={limits.limits}
            areLimitsLoading={limits.isLoading}
            onRefreshLimits={() => void limits.refresh(true)}
          />
        }
      >
        <BoardPage
          isVisible={section === "board"}
          view={pages.boardView}
          onChangeView={pages.changeBoardView}
          selection={selection}
          work={work}
          opened={opened}
          onOpen={setOpened}
          agentSettings={server.agents}
          theme={theme}
          onAddWorkspace={addWorkspace}
          onStartIntake={(workspace) => openChat({ workspace, start: { runner, purpose: "intake", title: "PRD intake" } })}
          onFilesChanged={dashboard.refresh}
          emptyState={welcome}
        />

        {section === "workspaces" && (
          <WorkspacesPage
            selection={selection}
            place={place}
            onMove={setPlace}
            onLeave={pages.leave}
            onDirtyChange={pages.setDirty}
            onAdd={addWorkspace}
            onOpenChat={(workspace) => openChat({ workspace })}
            onOpenWorkItem={(itemId, workspace) => pages.leave(() => openWorkItem(itemId, workspace))}
            onOpenEmbeddingSettings={() => pages.leave(() => openSettings("embeddings"))}
            theme={theme}
          />
        )}

        {section === "chat" && <PageHeader title="Chat" />}
        {section === "chat" && welcome}
        {/* Stays in the page while another one is open, so a running chat keeps its connection. */}
        {workspaces.length > 0 && (
          <div className={section === "chat" ? "flex min-h-0 flex-1 flex-col overflow-hidden" : "hidden"}>
            <ChatPage
              isVisible={section === "chat"}
              workspaces={workspaces}
              workspace={currentWorkspace}
              defaultRunner={runner}
              tags={work.tags}
              request={chatRequest}
              onRequestHandled={forgetChatRequest}
              onWorkspacesChanged={selection.refresh}
              onWorkItemsCreated={() => void work.refresh()}
              onOpenWorkItem={openWorkItem}
              onOpenWorkspace={openWorkspace}
              onOpenEmbeddingSettings={() => openSettings("embeddings")}
              theme={theme}
            />
          </div>
        )}

        {section === "dashboard" && (
          <>
            <PageHeader title="Dashboard">
              {!hasNoWorkspace && (
                <span className="text-caption text-ink-soft">All {dashboard.summary?.workspaces.length ?? workspaces.length} workspaces</span>
              )}
              {!hasNoWorkspace && (
                <Button size="small" icon={RiRefreshLine} isPending={dashboard.isLoading} onPress={() => void dashboard.refresh()}>
                  Refresh
                </Button>
              )}
            </PageHeader>
            {welcome || (
              <DashboardView
                selectedWorkspaces={selected}
                workspaces={workspaces}
                agentSettings={server.agents}
                dashboard={dashboard.summary}
                onSelectWorkItem={openWorkItem}
                onToggleWorkspace={selection.toggle}
              />
            )}
          </>
        )}

        {section === "settings" && (
          <>
            <PageHeader title="Settings" />
            <EngineerSettings
              workspaces={workspaces}
              gcloudStatus={server.gcloud.status}
              checkingGcloud={server.gcloud.isChecking}
              settingsVersion={server.version}
              onCheckGcloud={server.gcloud.check}
              onOpenGcloudModal={() => server.gcloud.setSignInOpen(true)}
              onAgentsChanged={server.setAgents}
              navigationLayout={navigation.layout}
              onNavigationLayoutChange={navigation.changeLayout}
              initialTab={settingsTab}
            />
          </>
        )}

        {section === "icm" && (
          <>
            <h1 id="engineer-page-title" tabIndex={-1} className="sr-only">ICM</h1>
            <Suspense fallback={<p role="status" className="p-4 text-body text-ink-soft">Loading ICM…</p>}>
              <IcmWorkspaceView
                workspaceId={currentWorkspace}
                workspaces={workspaces}
                onDirtyChange={pages.setDirty}
                onAddWorkspace={addWorkspace}
                onOpenSettings={() => openSettings()}
              />
            </Suspense>
          </>
        )}
      </AppFrame>

      <AddWorkspaceDialog
        isOpen={isAddOpen}
        onClose={() => setAddOpen(false)}
        onAdded={async (id) => {
          await selection.refresh();
          selection.include(id);
          if (section === "workspaces") setPlace({ id, tab: "folders" });
        }}
      />

      <GcloudAuthModal
        isOpen={server.gcloud.isSignInOpen}
        status={server.gcloud.status}
        checking={server.gcloud.isChecking}
        disabling={server.gcloud.isDisabling}
        onRecheck={() => server.gcloud.check(false)}
        onStatusUpdated={server.gcloud.setStatus}
        onProceed={() => server.gcloud.setSignInOpen(false)}
        onDisableGcloud={server.gcloud.disable}
      />

      <ConfirmDialog
        isOpen={pages.isLeaving}
        onClose={pages.stay}
        onConfirm={pages.discard}
        title="Discard unsaved changes?"
        description="Your changes are not saved yet and will be lost."
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        isDanger
      />
    </>
  );
}
