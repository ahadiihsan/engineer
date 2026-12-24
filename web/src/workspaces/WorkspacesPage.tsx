import { useEffect, useRef, useState } from "react";
import { RiAddLine } from "@remixicon/react";
import { Button } from "@/ds/Button";
import { Notice } from "@/ds/Notice";
import { PAGE_TITLE_ID, PageHeader } from "../app/PageHeader";
import type { WorkspaceSelection } from "../app/useWorkspaces";
import { useAction } from "../utils/useAction";
import { openFolder } from "./api";
import type { WorkspacePlace } from "./places";
import { RemoveWorkspaceDialog } from "./RemoveWorkspaceDialog";
import { WorkspaceDetail } from "./WorkspaceDetail";
import { WorkspaceList } from "./WorkspaceList";

interface WorkspacesPageProps {
  selection: WorkspaceSelection;
  /** The open workspace. Null shows the list. */
  place: WorkspacePlace | null;
  onMove: (place: WorkspacePlace | null) => void;
  /** Runs what leaves the open workspace, after asking about unsaved changes. */
  onLeave: (action: () => void) => void;
  onDirtyChange: (isDirty: boolean) => void;
  onAdd: () => void;
  onOpenChat: (workspace: string) => void;
  onOpenWorkItem: (item: string, workspace: string) => void;
  onOpenEmbeddingSettings: () => void;
  theme: "light" | "dark";
}

/** All workspaces, or one of them with its files and settings. */
export function WorkspacesPage({ selection, place, onMove, onLeave, onAdd, onOpenChat, ...detail }: WorkspacesPageProps) {
  const { workspaces, isLoaded, error, refresh } = selection;
  const [removing, setRemoving] = useState<string | null>(null);
  const folder = useAction();
  const open = place && workspaces.find(({ id }) => id === place.id);

  // What was pressed is gone after moving, so the focus goes to the new title.
  const openId = open?.id;
  const shown = useRef(openId);
  useEffect(() => {
    if (shown.current === openId) return;
    shown.current = openId;
    document.getElementById(PAGE_TITLE_ID)?.focus({ preventScroll: true });
  }, [openId]);

  const actions = {
    onOpenChat: (id: string) => onLeave(() => onOpenChat(id)),
    onOpenFolder: (id: string) => void folder.run(() => openFolder(id)),
    onOpenSettings: (id: string) => onMove({ id, tab: "settings" }),
    onRemove: setRemoving,
  };

  return (
    <>
      {open ? (
        <WorkspaceDetail
          key={open.id}
          workspace={open}
          place={place}
          onMove={onMove}
          onBack={() => onLeave(() => onMove(null))}
          onChanged={refresh}
          folderError={folder.error}
          {...actions}
          {...detail}
        />
      ) : (
        <>
          <PageHeader title="Workspaces">
            {workspaces.length > 0 && <Button variant="primary" icon={RiAddLine} onPress={onAdd}>Add workspace</Button>}
          </PageHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
            {(error || folder.error) && (
              <Notice tone="error" action={error && <Button size="small" onPress={() => void refresh()}>Try again</Button>}>
                {error || folder.error}
              </Notice>
            )}
            {isLoaded ? (
              <WorkspaceList workspaces={workspaces} onAdd={onAdd} onOpen={(id) => onMove({ id, tab: "folders" })} {...actions} />
            ) : (
              !error && <p role="status" className="text-body text-ink-soft">Loading workspaces…</p>
            )}
          </div>
        </>
      )}
      <RemoveWorkspaceDialog workspace={removing} onClose={() => setRemoving(null)} onRemoved={refresh} />
    </>
  );
}
