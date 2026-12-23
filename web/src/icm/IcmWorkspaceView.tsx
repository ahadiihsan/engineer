import { useCallback, useState } from "react";
import { AlertDialog } from "@/components/base/modal/modal";
import { Tab, TabList, TabPanel, Tabs } from "@/components/base/tabs/tabs";
import { cx } from "@/utils/cx";
import type { WorkspaceSummary } from "../types";
import { WorkflowDesigner } from "./designer/WorkflowDesigner";
import { PolicyLibraryView } from "./policies/PolicyLibraryView";
import { RunBoardView } from "./runtime/RunBoardView";

const views = [
  { id: "runs", label: "Runs", Component: RunBoardView },
  { id: "designer", label: "Workflow Designer", Component: WorkflowDesigner },
  { id: "policies", label: "Context Policies", Component: PolicyLibraryView },
] as const;

type IcmViewId = (typeof views)[number]["id"];

const ICM_VIEW_KEY = "engineer.icm.activeView";

function readIcmView(): IcmViewId {
  try {
    const saved = window.sessionStorage.getItem(ICM_VIEW_KEY);
    return views.some((view) => view.id === saved) ? (saved as IcmViewId) : "runs";
  } catch {
    return "runs";
  }
}

export default function IcmWorkspaceView({ workspaceId, workspaces, onDirtyChange }: {
  workspaceId: string; workspaces: WorkspaceSummary[]; onDirtyChange?: (dirty: boolean) => void;
}) {
  const [activeView, setActiveView] = useState<IcmViewId>(readIcmView);
  const [visited, setVisited] = useState<Set<string>>(() => new Set([activeView]));
  const [editorDirty, setEditorDirty] = useState(false);
  const [pendingView, setPendingView] = useState<IcmViewId | null>(null);
  const [discardSignal, setDiscardSignal] = useState(0);

  const handleDirtyChange = useCallback((dirty: boolean) => {
    setEditorDirty(dirty);
    onDirtyChange?.(dirty);
  }, [onDirtyChange]);

  const switchView = useCallback((view: IcmViewId) => {
    setActiveView(view);
    setVisited((previous) => previous.has(view) ? previous : new Set([...previous, view]));
    try {
      window.sessionStorage.setItem(ICM_VIEW_KEY, view);
    } catch {
      // ignore storage errors
    }
  }, []);

  if (!workspaceId) return <p className="grid flex-1 place-items-center p-4 text-body-regular text-text-secondary">Add a workspace to use ICM.</p>;
  return (
    <>
      <Tabs
        aria-label="ICM workspace"
        selectedKey={activeView}
        className="flex min-h-0 flex-1 flex-col"
        onSelectionChange={(key) => {
          const view = String(key) as IcmViewId;
          if (view === activeView) return;
          if (activeView === "designer" && editorDirty) {
            setPendingView(view);
            return;
          }
          switchView(view);
        }}
      >
        <TabList aria-label="ICM" wrap className="shrink-0 border-b border-separator-border bg-background-primary-default px-3">
          {views.map(({ id, label }) => <Tab key={id} id={id}>{label}</Tab>)}
        </TabList>
        {views.map(({ id, Component }) => (
          <TabPanel
            key={id}
            id={id}
            shouldForceMount={visited.has(id)}
            className={cx("flex min-h-0 flex-1 flex-col overflow-hidden", activeView !== id && "hidden")}
          >
            {id === "designer" ? (
              <WorkflowDesigner
                workspaceId={workspaceId}
                workspaces={workspaces}
                active={activeView === id}
                onDirtyChange={handleDirtyChange}
                discardSignal={discardSignal}
              />
            ) : id === "runs" ? (
              <RunBoardView workspaceId={workspaceId} workspaces={workspaces} />
            ) : <Component key={workspaceId} workspaceId={workspaceId} />}
          </TabPanel>
        ))}
      </Tabs>
      {pendingView && (
        <AlertDialog
          isOpen
          variant="danger"
          title="Discard unsaved changes?"
          description="Your unsaved edits to this workflow draft will be lost."
          confirmLabel="Discard changes"
          cancelLabel="Keep editing"
          onConfirm={() => {
            const next = pendingView;
            setPendingView(null);
            setDiscardSignal((value) => value + 1);
            handleDirtyChange(false);
            switchView(next);
          }}
          onOpenChange={(open) => { if (!open) setPendingView(null); }}
        />
      )}
    </>
  );
}
