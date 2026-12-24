import { RiChat3Line } from "@remixicon/react";
import { Button } from "@/ds/Button";
import { Notice } from "@/ds/Notice";
import { Tabs } from "@/ds/Tabs";
import { PageHeader } from "../app/PageHeader";
import type { WorkspaceSummary } from "../types";
import { useLoaded } from "../utils/useLoaded";
import { listContext, listFiles } from "./api";
import { ContextTab } from "./context/ContextTab";
import { FilesTab } from "./files/FilesTab";
import { isAttachment, isInternal } from "./files/fileKinds";
import { FoldersTab } from "./folders/FoldersTab";
import type { WorkspacePlace } from "./places";
import { SettingsTab } from "./settings/SettingsTab";
import { WorkspaceMenu } from "./WorkspaceList";

interface WorkspaceDetailProps {
  workspace: WorkspaceSummary;
  place: WorkspacePlace;
  onMove: (place: WorkspacePlace) => void;
  onBack: () => void;
  onChanged: () => Promise<boolean>;
  onDirtyChange: (isDirty: boolean) => void;
  onOpenChat: (id: string) => void;
  onOpenSettings: (id: string) => void;
  onOpenFolder: (id: string) => void;
  onRemove: (id: string) => void;
  onOpenWorkItem: (item: string, workspace: string) => void;
  onOpenEmbeddingSettings: () => void;
  folderError: string;
  theme: "light" | "dark";
}

/** One workspace: its project folders, files, context and settings. */
export function WorkspaceDetail({
  workspace,
  place,
  onMove,
  onBack,
  onChanged,
  onDirtyChange,
  onOpenChat,
  onOpenWorkItem,
  onOpenEmbeddingSettings,
  folderError,
  theme,
  ...menu
}: WorkspaceDetailProps) {
  const { id } = workspace;
  const files = useLoaded((signal) => listFiles(id, signal));
  const context = useLoaded((signal) => listContext(id, signal));
  const all = files.data?.files.filter((file) => !isInternal(file)) ?? [];
  const attachments = all.filter(isAttachment);
  const own = all.filter((file) => !isAttachment(file));

  const fileList = {
    workspace: id,
    context: context.data?.entries ?? [],
    isLoading: files.isLoading && !files.data,
    error: files.error,
    onChanged: async () => void (await Promise.all([files.refresh(), context.refresh()])),
    onOpenWorkItem: (item: string) => onOpenWorkItem(item, id),
    theme,
  };

  return (
    <>
      <PageHeader title={id} back={{ label: "All workspaces", onPress: onBack }}>
        <Button icon={RiChat3Line} onPress={() => onOpenChat(id)}>Open chat</Button>
        <WorkspaceMenu id={id} {...menu} />
      </PageHeader>
      {folderError && <Notice tone="error" className="mx-4 mt-3">{folderError}</Notice>}
      <Tabs
        label={`Parts of ${id}`}
        value={place.tab}
        onChange={(tab) => {
          if (tab === "context") void context.refresh();
          onMove({ id, tab });
        }}
        tabs={[
          {
            id: "folders",
            label: "Folders",
            keepsState: true,
            content: <FoldersTab workspace={id} file={place.file} context={context.data?.entries} onContextChanged={context.refresh} theme={theme} />,
          },
          {
            id: "files",
            label: "Files",
            count: files.data ? own.length : undefined,
            content: <FilesTab {...fileList} files={own} emptyText="Notes and documents that belong to the workspace itself show up here." />,
          },
          {
            id: "attachments",
            label: "Attachments",
            count: files.data ? attachments.length : undefined,
            content: <FilesTab {...fileList} files={attachments} emptyText="Files you attach to a chat or a work item show up here." />,
          },
          {
            id: "context",
            label: "Context",
            count: context.data?.counts.total,
            content: <ContextTab workspace={id} context={context} onOpenEmbeddingSettings={onOpenEmbeddingSettings} />,
          },
          {
            id: "settings",
            label: "Settings",
            keepsState: true,
            content: <SettingsTab workspace={workspace} onChanged={onChanged} onDirtyChange={onDirtyChange} />,
          },
        ]}
      />
    </>
  );
}
