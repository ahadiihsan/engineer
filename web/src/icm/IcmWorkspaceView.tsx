import { useCallback, useState } from "react";
import { AlertDialog } from "@/components/base/modal/modal";
import type { WorkspaceSummary } from "../types";
import { WorkspaceEmptyState } from "../components/WorkspaceEmptyState";
import { WorkflowDesigner } from "./designer/WorkflowDesigner";
import { RunBoardView } from "./runtime/RunBoardView";

type IcmMode = "runs" | "designer";

const ICM_MODE_KEY = "engineer.icm.activeView";

function readIcmMode(): IcmMode {
  try {
    const saved = window.sessionStorage.getItem(ICM_MODE_KEY);
    return saved === "designer" ? "designer" : "runs";
  } catch {
    return "runs";
  }
}

export default function IcmWorkspaceView({
  workspaceId,
  workspaces,
  theme = "light",
  onDirtyChange,
  onAddWorkspace,
  onOpenSettings,
}: {
  workspaceId: string;
  workspaces: WorkspaceSummary[];
  theme?: "light" | "dark";
  onDirtyChange?: (dirty: boolean) => void;
  onAddWorkspace?: () => void;
  onOpenSettings?: () => void;
}) {
  const [mode, setMode] = useState<IcmMode>(readIcmMode);
  const [editorDirty, setEditorDirty] = useState(false);
  const [pendingBack, setPendingBack] = useState(false);
  const [discardSignal, setDiscardSignal] = useState(0);

  const handleDirtyChange = useCallback((dirty: boolean) => {
    setEditorDirty(dirty);
    onDirtyChange?.(dirty);
  }, [onDirtyChange]);

  const switchMode = useCallback((next: IcmMode) => {
    setMode(next);
    try {
      window.sessionStorage.setItem(ICM_MODE_KEY, next);
    } catch {
      // ignore storage errors
    }
  }, []);

  const handleBackToRuns = useCallback(() => {
    if (editorDirty) {
      setPendingBack(true);
      return;
    }
    switchMode("runs");
  }, [editorDirty, switchMode]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className={mode === "runs" ? "flex min-h-0 flex-1 flex-col overflow-hidden" : "hidden"}>
        {!workspaceId && onAddWorkspace && onOpenSettings ? (
          <WorkspaceEmptyState
            section="icm"
            theme={theme}
            onAddWorkspace={onAddWorkspace}
            onOpenSettings={onOpenSettings}
            onOpenDesigner={() => switchMode("designer")}
          />
        ) : (
          <RunBoardView
            workspaceId={workspaceId}
            workspaces={workspaces}
            onOpenDesigner={() => switchMode("designer")}
          />
        )}
      </div>

      {mode === "designer" && (
        <WorkflowDesigner
          workspaceId={workspaceId}
          workspaces={workspaces}
          active
          onDirtyChange={handleDirtyChange}
          discardSignal={discardSignal}
          onBack={handleBackToRuns}
        />
      )}

      {pendingBack && (
        <AlertDialog
          isOpen
          variant="danger"
          title="Discard unsaved changes?"
          description="Your unsaved edits to this workflow draft will be lost."
          confirmLabel="Discard changes"
          cancelLabel="Keep editing"
          onConfirm={() => {
            setPendingBack(false);
            setDiscardSignal((value) => value + 1);
            handleDirtyChange(false);
            switchMode("runs");
          }}
          onOpenChange={(open) => { if (!open) setPendingBack(false); }}
        />
      )}
    </div>
  );
}
