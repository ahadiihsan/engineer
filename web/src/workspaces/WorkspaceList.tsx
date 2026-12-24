import { RiAddLine, RiChat3Line, RiDeleteBinLine, RiFolder3Line, RiFolderOpenLine, RiMore2Line, RiSettings3Line } from "@remixicon/react";
import { Button as AriaButton } from "react-aria-components";
import { Button, IconButton } from "@/ds/Button";
import { cx } from "@/ds/cx";
import { EmptyState } from "@/ds/EmptyState";
import { Menu } from "@/ds/Menu";
import { Status } from "@/ds/Status";
import { focusRing } from "@/ds/styles";
import type { WorkspaceSummary } from "../types";

interface WorkspaceActions {
  onOpen: (id: string) => void;
  onOpenSettings: (id: string) => void;
  onOpenChat: (id: string) => void;
  onOpenFolder: (id: string) => void;
  onRemove: (id: string) => void;
}

/** Where the project is, in one line. */
function summaryOf({ targets }: WorkspaceSummary): string {
  const [first, ...others] = targets;
  if (!first) return "No project folder";
  const branch = first.current_branch ?? first.base_branch;
  return [first.path, branch, others.length > 0 && `${others.length} more ${others.length === 1 ? "folder" : "folders"}`]
    .filter(Boolean)
    .join(" · ");
}

export function WorkspaceMenu({ id, onOpenSettings, onOpenFolder, onRemove }: Omit<WorkspaceActions, "onOpen" | "onOpenChat"> & { id: string }) {
  const actions = { settings: onOpenSettings, folder: onOpenFolder, remove: onRemove };
  return (
    <Menu
      label={`Actions for ${id}`}
      onPick={(action) => actions[action](id)}
      options={[
        { id: "settings", label: "Settings", icon: RiSettings3Line },
        { id: "folder", label: "Open in file manager", icon: RiFolderOpenLine },
        { id: "remove", label: "Remove", icon: RiDeleteBinLine, isDanger: true },
      ]}
    >
      <IconButton icon={RiMore2Line} label={`Actions for ${id}`} />
    </Menu>
  );
}

function WorkspaceRow({ workspace, ...actions }: WorkspaceActions & { workspace: WorkspaceSummary }) {
  const { id, targets } = workspace;
  const missing = targets.filter(({ exists }) => !exists).length;
  return (
    <li className="flex items-center gap-1 pe-3 transition-colors hover:bg-ink/5">
      <AriaButton
        onPress={() => actions.onOpen(id)}
        className={cx("flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-card py-3 ps-4 text-start", focusRing, "data-focus-visible:ring-inset data-focus-visible:ring-offset-0")}
      >
        <RiFolder3Line aria-hidden className="size-5 shrink-0 text-ink-soft" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-label text-ink">{id}</span>
          <span className="truncate text-caption text-ink-soft">{summaryOf(workspace)}</span>
        </span>
        {missing > 0 && <Status state="failed">{missing === 1 ? "Folder missing" : `${missing} folders missing`}</Status>}
      </AriaButton>
      <IconButton icon={RiChat3Line} label={`Chat in ${id}`} onPress={() => actions.onOpenChat(id)} />
      <WorkspaceMenu id={id} {...actions} />
    </li>
  );
}

export function WorkspaceList({ workspaces, onAdd, ...actions }: WorkspaceActions & { workspaces: WorkspaceSummary[]; onAdd: () => void }) {
  if (workspaces.length === 0) {
    return (
      <EmptyState title="No workspaces yet" action={<Button variant="primary" icon={RiAddLine} onPress={onAdd}>Add workspace</Button>}>
        A workspace keeps the work items, files and chats of one project.
      </EmptyState>
    );
  }
  return (
    <ul aria-label="Workspaces" className="divide-y divide-line overflow-hidden rounded-card border border-line">
      {workspaces.map((workspace) => <WorkspaceRow key={workspace.id} workspace={workspace} {...actions} />)}
    </ul>
  );
}
