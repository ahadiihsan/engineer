import { useState } from "react";
import { RiAttachmentLine, RiBookOpenLine, RiFolderLine, RiFolderOpenLine, RiGitRepositoryLine, RiRefreshLine } from "@remixicon/react";
import { Button as AriaButton } from "react-aria-components";
import { Button, IconButton } from "@/ds/Button";
import { cx } from "@/ds/cx";
import { Notice } from "@/ds/Notice";
import { focusRing } from "@/ds/styles";
import { Tabs } from "@/ds/Tabs";
import type { LocalFileCitation } from "../../components/RichMarkdown";
import type { ContextResourcesResponse, WorkspaceSummary } from "../../types";
import { formatBytes } from "../../utils/attachments";
import { useAction } from "../../utils/useAction";
import { useLoaded } from "../../utils/useLoaded";
import { listContext, listFiles, openFolder } from "../api";
import { ContextPane } from "../context/ContextPane";
import { DirectoryPane } from "../folders/DirectoryPane";
import { FileList } from "./FileList";
import { isAttachment } from "./fileKinds";

export type FilesTab = "directory" | "attachments" | "files" | "context";

interface WorkspaceFilesProps {
  workspace: WorkspaceSummary;
  firstTab?: FilesTab;
  /** A file to open in the directory. */
  file?: LocalFileCitation;
  onBack: () => void;
  onOpenWorkItem: (item: string) => void;
  onOpenEmbeddingSettings: () => void;
  theme: "light" | "dark";
}

function contextCount({ counts }: ContextResourcesResponse): number | string {
  const waiting = counts.unindexed + counts.stale;
  return waiting > 0 ? `${counts.synced} · ${waiting}!` : counts.total;
}

/** Everything a workspace keeps. Give it a `key`, so another workspace or file starts fresh. */
export function WorkspaceFiles({ workspace, firstTab = "files", file, onBack, onOpenWorkItem, onOpenEmbeddingSettings, theme }: WorkspaceFilesProps) {
  const { id, artifacts_dir, targets } = workspace;
  const [tab, setTab] = useState(firstTab);
  const files = useLoaded((signal) => listFiles(id, signal));
  const context = useLoaded((signal) => listContext(id, signal));
  const folder = useAction();

  const all = files.data?.files ?? [];
  const attachments = all.filter(isAttachment);
  const own = all.filter((entry) => !isAttachment(entry));
  const refresh = async () => void (await Promise.all([files.refresh(), context.refresh()]));
  const totals = files.data && [`${all.length} ${all.length === 1 ? "file" : "files"}`, formatBytes(files.data.total_size)];
  // The Context Resources tab shows its own error.
  const error = folder.error || files.error || (tab === "context" ? "" : context.error);
  const list = { workspace: id, context: context.data?.entries, isLoading: files.isLoading && !files.data, onChanged: refresh, onOpenWorkItem, theme };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col gap-2 px-4 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex min-w-0 items-center gap-1.5 text-heading text-ink">
            <AriaButton onPress={onBack} className={cx("shrink-0 cursor-pointer rounded-md text-label text-ink-soft data-hovered:text-ink", focusRing)}>
              Registered Workspaces
            </AriaButton>
            <span aria-hidden className="text-label text-ink-soft">/</span>
            <span className="truncate">{id} files</span>
          </h2>
          <div className="flex shrink-0 items-center gap-2">
            <Button size="small" icon={RiFolderOpenLine} isPending={folder.isPending} onPress={() => void folder.run(() => openFolder(id))}>Workspace folder</Button>
            <IconButton size="small" variant="secondary" icon={RiRefreshLine} label="Refresh files" isPending={files.isLoading} onPress={() => void refresh()} />
          </div>
        </div>
        <p title={artifacts_dir} className="truncate font-mono text-caption font-normal text-ink-soft">
          {[artifacts_dir, ...(totals ?? [])].join(" · ")}
        </p>
        {error && <Notice tone="error">{error}</Notice>}
      </div>
      <Tabs
        label="Workspace file views"
        value={tab}
        onChange={(next) => {
          setTab(next);
          if (next === "context") void context.refresh();
        }}
        tabs={[
          {
            id: "directory",
            label: "Directory",
            icon: RiGitRepositoryLine,
            count: targets.length,
            keepsState: true,
            content: <DirectoryPane workspace={id} file={file} context={context.data?.entries} onContextChanged={context.refresh} theme={theme} />,
          },
          {
            id: "attachments",
            label: "Attachments",
            icon: RiAttachmentLine,
            count: attachments.length,
            content: (
              <FileList {...list} files={attachments} filterLabel="Filter by file or work item…" emptyText="No attachments in this workspace yet." />
            ),
          },
          {
            id: "files",
            label: "Workspace Files",
            icon: RiFolderLine,
            count: own.length,
            content: <FileList {...list} files={own} filterLabel="Filter workspace files…" emptyText="No workspace files yet." />,
          },
          {
            id: "context",
            label: "Context Resources",
            icon: RiBookOpenLine,
            count: context.data ? contextCount(context.data) : 0,
            content: <ContextPane workspace={id} context={context} onOpenEmbeddingSettings={onOpenEmbeddingSettings} />,
          },
        ]}
      />
    </div>
  );
}
