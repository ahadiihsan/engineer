import type { ReactNode } from "react";
import { RiAddLine, RiDeleteBinLine, RiFileList3Line, RiFolder3Line, RiFolderOpenLine, RiMore2Line, RiSettings3Line } from "@remixicon/react";
import { Button as AriaButton } from "react-aria-components";
import { IconButton } from "@/ds/Button";
import { cx } from "@/ds/cx";
import { Menu } from "@/ds/Menu";
import { focusRing } from "@/ds/styles";

export interface WorkspaceActions {
  onSelect: (id: string) => void;
  onNewChat: (id: string) => void;
  onOpenSettings: (id: string) => void;
  onManageFiles: (id: string) => void;
  /** Shows the folder in Finder or its counterpart. */
  onOpenFolder: (id: string) => void;
  onRemove: (id: string) => void;
}

interface WorkspaceGroupProps extends WorkspaceActions {
  id: string;
  isSelected: boolean;
  /** What belongs to the workspace, such as its chats. */
  children: ReactNode;
}

/** One workspace in the list: its name, what can be done with it, and what is inside. */
export function WorkspaceGroup({ id, isSelected, onSelect, onNewChat, onOpenSettings, onManageFiles, onOpenFolder, onRemove, children }: WorkspaceGroupProps) {
  const actions = { settings: onOpenSettings, files: onManageFiles, folder: onOpenFolder, remove: onRemove };
  return (
    <section aria-label={`Workspace ${id}`} className="flex flex-col gap-0.5">
      <div className={cx("group flex items-center rounded-control transition-colors duration-150", isSelected ? "text-ink" : "text-ink-soft hover:bg-ink/6 hover:text-ink")}>
        <AriaButton
          onPress={() => onSelect(id)}
          aria-current={isSelected || undefined}
          className={cx("flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-control px-2 text-start", focusRing, "data-focus-visible:ring-inset data-focus-visible:ring-offset-0")}
        >
          <RiFolder3Line aria-hidden className={cx("size-4 shrink-0 transition-colors duration-150", isSelected ? "text-ink" : "text-ink-soft")} />
          <span className="truncate text-label">{id}</span>
        </AriaButton>
        {/* On a wide page with a mouse, the buttons show up when the row is pointed at. */}
        <div className="flex shrink-0 items-center transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100 has-aria-expanded:opacity-100 pointer-fine:@min-[42rem]/shell:not-group-hover:not-group-focus-within:not-has-aria-expanded:opacity-0">
          <Menu
            label={`Actions for ${id}`}
            placement="bottom start"
            onPick={(action) => actions[action](id)}
            options={[
              { id: "settings", label: "Settings", icon: RiSettings3Line },
              { id: "files", label: "Manage files", icon: RiFileList3Line },
              { id: "folder", label: "Open in file manager", icon: RiFolderOpenLine },
              { id: "remove", label: "Delete from ecplane", icon: RiDeleteBinLine, isDanger: true },
            ]}
          >
            <IconButton size="small" icon={RiMore2Line} label={`Actions for ${id}`} />
          </Menu>
          <IconButton size="small" icon={RiAddLine} label={`New chat in ${id}`} onPress={() => onNewChat(id)} />
        </div>
      </div>
      {/* A hairline ties the chats to their workspace. */}
      <div className="ms-4 flex flex-col gap-0.5 border-s border-line ps-2">{children}</div>
    </section>
  );
}
