import type { ReactNode } from "react";
import { RiAddLine } from "@remixicon/react";
import { Button } from "@/ds/Button";
import { Notice } from "@/ds/Notice";
import { WorkspaceGroup, type WorkspaceActions } from "./WorkspaceGroup";

interface WorkspaceSidebarProps extends WorkspaceActions {
  workspaces: readonly string[];
  /** The workspace whose chat is on screen. */
  selected: string | null;
  error?: string;
  /** The buttons on top. */
  top: ReactNode;
  /** What is listed below the name of a workspace. */
  renderContent: (workspace: string) => ReactNode;
  onAdd: () => void;
}

/** Every workspace with what is inside. Fills the column it is placed in. */
export function WorkspaceSidebar({ workspaces, selected, error, top, renderContent, onAdd, ...actions }: WorkspaceSidebarProps) {
  return (
    <>
      <div className="flex shrink-0 flex-col gap-1.5 border-b border-line p-3">{top}</div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-2.5">
        {error && <Notice tone="error">{error}</Notice>}
        {workspaces.length === 0 && <p className="px-2 py-4 text-caption font-normal text-pretty text-ink-soft">No workspaces configured yet.</p>}
        {workspaces.map((id) => (
          <WorkspaceGroup key={id} id={id} isSelected={id === selected} {...actions}>{renderContent(id)}</WorkspaceGroup>
        ))}
      </div>
      <div className="shrink-0 border-t border-line p-2.5">
        <Button size="small" variant="quiet" icon={RiAddLine} className="w-full justify-start" onPress={onAdd}>Add workspace</Button>
      </div>
    </>
  );
}
