import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { RiRefreshLine } from "@remixicon/react";
import { AlertDialog } from "@/components/base/modal/modal";
import { Button } from "@/ds/Button";
import { AppFrame } from "@/ds/navigation/AppFrame";
import { PageHeader } from "./app/PageHeader";
import { useAgentLimits } from "./app/useAgentLimits";
import { useDashboard } from "./app/useDashboard";
import { useSection } from "./app/useSection";
import { useServerSettings } from "./app/useServerSettings";
import { useWorkItems } from "./app/useWorkItems";
import { useWorkspaces } from "./app/useWorkspaces";
import { BoardPage, type OpenedItem } from "./board/BoardPage";
import { DashboardView } from "./components/DashboardView";
import { GcloudAuthModal } from "./components/GcloudSettings";
import { WorkspaceChatView, type WorkspaceChatLaunch } from "./components/WorkspaceChatView";
import { AddWorkspaceModal, WorkspaceEmptyState } from "./components/WorkspaceEmptyState";
import { EngineerSettings, type SettingsTab } from "./components/WorkspaceSettings";
import { AppNavigation } from "./navigation/AppNavigation";
import { useNavigation } from "./navigation/useNavigation";
import { enabledRunners } from "./utils/runners";
import { useThemeMode } from "./utils/theme";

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
  const [launch, setLaunch] = useState<WorkspaceChatLaunch | null>(null);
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
  const startIntake = (workspace: string) => {
    pages.open("workspaces");
    setLaunch({ nonce: Date.now(), workspace, runner, purpose: "intake", title: "PRD intake" });
  };

  const emptyState = hasNoWorkspace && section !== "settings" && section !== "icm" && (
    <WorkspaceEmptyState section={section} theme={theme} onAddWorkspace={addWorkspace} onOpenSettings={() => openSettings()} />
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
          onStartIntake={startIntake}
          onFilesChanged={dashboard.refresh}
          emptyState={emptyState}
        />

        {section === "workspaces" && <PageHeader title="Workspaces" />}
        {workspaces.length > 0 && (
          <div className={section === "workspaces" ? "flex min-h-0 flex-1 flex-col overflow-hidden" : "hidden"}>
            <WorkspaceChatView
              isVisible={section === "workspaces"}
              workspaces={workspaces}
              activeWorkspace={currentWorkspace}
              defaultRunner={runner}
              existingTags={work.tags}
              pendingLaunch={launch}
              onConsumeLaunch={() => setLaunch(null)}
              onWorkspacesChanged={selection.refresh}
              onWorkItemsCreated={() => void work.refresh()}
              onAddWorkspace={addWorkspace}
              onSelectWorkItem={openWorkItem}
              onOpenEmbeddingSettings={() => openSettings("embeddings")}
              theme={theme}
            />
          </div>
        )}
        {section === "workspaces" && emptyState}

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
            {emptyState || (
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
                theme={theme}
                onDirtyChange={pages.setDirty}
                onAddWorkspace={addWorkspace}
                onOpenSettings={() => openSettings()}
              />
            </Suspense>
          </>
        )}
      </AppFrame>

      <AddWorkspaceModal
        isOpen={isAddOpen}
        onOpenChange={setAddOpen}
        onCreated={async (id) => {
          await selection.refresh();
          selection.include(id);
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

      {pages.isLeaving && (
        <AlertDialog
          isOpen
          variant="danger"
          title="Discard unsaved changes?"
          description="Your unsaved edits to this workflow draft will be lost."
          confirmLabel="Discard changes"
          cancelLabel="Keep editing"
          onConfirm={pages.discard}
          onOpenChange={(open) => {
            if (!open) pages.stay();
          }}
        />
      )}
    </>
  );
}
