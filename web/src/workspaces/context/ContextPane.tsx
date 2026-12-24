import { Skeleton } from "@/ds/Skeleton";
import { useRef, useState } from "react";
import { RiFolderOpenLine, RiRefreshLine, RiUploadCloud2Line } from "@remixicon/react";
import { FileTrigger } from "react-aria-components";
import { Button } from "@/ds/Button";
import { Notice } from "@/ds/Notice";
import { Tag } from "@/ds/Tag";
import type { ContextResourcesResponse, ResourceEntry } from "../../types";
import { useAction } from "../../utils/useAction";
import type { Loaded } from "../../utils/useLoaded";
import { dropMissingFromContext, indexContext, openContextFolder, removeFromContext, uploadToContext } from "../api";
import { IndexNotice, RemoveNotice, UploadedNotice } from "./ContextNotices";
import { ResourceTable } from "./ResourceTable";
import { modelText } from "./resourceText";
import { VectorLog } from "./VectorLog";

interface ContextPaneProps {
  workspace: string;
  context: Loaded<ContextResourcesResponse>;
  onOpenEmbeddingSettings: () => void;
}

function useContextActions(workspace: string, refresh: () => Promise<void>) {
  const uploading = useAction();
  const syncing = useAction();
  const removing = useAction();
  const other = useAction();
  const [uploaded, setUploaded] = useState(0);
  const all = [uploading, syncing, removing, other];
  const clearErrors = () => all.forEach(({ clearError }) => clearError());
  /** Forgets older errors, and shows the new state also when only a part of it worked. */
  const start = (action: ReturnType<typeof useAction>, work: () => Promise<unknown>) => {
    clearErrors();
    return action.run(() => work().finally(refresh));
  };

  return {
    uploaded, clearErrors,
    forgetUploaded: () => setUploaded(0),
    isUploading: uploading.isPending,
    isSyncing: syncing.isPending,
    isRemoving: removing.isPending,
    error: all.map(({ error }) => error).find(Boolean),
    upload: (files: File[]) =>
      void start(uploading, async () => {
        for (const file of files) {
          await uploadToContext(workspace, file);
          setUploaded((count) => count + 1);
        }
      }),
    sync: (options?: Parameters<typeof indexContext>[1]) =>
      void start(syncing, async () => {
        await indexContext(workspace, options);
        setUploaded(0);
      }),
    remove: (resource: ResourceEntry) => start(removing, () => removeFromContext(workspace, resource)),
    dropMissing: () => void start(other, () => dropMissingFromContext(workspace)),
    openFolder: () => void start(other, () => openContextFolder(workspace)),
  };
}

/** The files agents can search in this workspace. */
export function ContextPane({ workspace, context: { data, error, refresh }, onOpenEmbeddingSettings }: ContextPaneProps) {
  const actions = useContextActions(workspace, refresh);
  const [doomed, setDoomed] = useState<ResourceEntry | null>(null);
  const opener = useRef<Element | null>(null);
  const askToRemove = (resource: ResourceEntry) => {
    opener.current = document.activeElement;
    setDoomed(resource);
  };
  const keep = () => {
    actions.clearErrors();
    setDoomed(null);
    if (opener.current instanceof HTMLElement) opener.current.focus();
  };

  if (!data) {
    return error
      ? <Notice tone="error" className="m-4" action={<Button size="small" onPress={() => void refresh()}>Try again</Button>}>{error}</Notice>
      : <Skeleton label="Loading resources" rows={4} className="p-4" />;
  }
  const { entries, counts } = data;
  const pending = counts.unindexed + counts.stale;
  const isSyncing = actions.isSyncing || data.sync_in_progress;
  const canSync = data.embedding_ready && !isSyncing;
  const problem = actions.error || error;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <FileTrigger allowsMultiple onSelect={(files) => files && actions.upload([...files])}>
          <Button size="small" variant="primary" icon={RiUploadCloud2Line} isPending={actions.isUploading}>Upload files</Button>
        </FileTrigger>
        <Button size="small" icon={RiFolderOpenLine} onPress={actions.openFolder}>Resources folder</Button>
        <Button size="small" variant={pending > 0 ? "primary" : "secondary"} icon={RiRefreshLine} isPending={isSyncing} isDisabled={!data.embedding_ready} onPress={() => actions.sync()}>
          {pending > 0 ? `Sync vectors (${pending})` : "Sync vectors"}
        </Button>
        {counts.missing > 0 && <Button size="small" onPress={actions.dropMissing}>Prune missing ({counts.missing})</Button>}
        <span className="ms-auto"><Tag>{data.embedding_ready ? modelText(data.configured_model) : "No embedding model · keyword only"}</Tag></span>
      </div>
      <IndexNotice context={data} isSyncing={isSyncing} onOpenSettings={onOpenEmbeddingSettings} onRebuild={() => actions.sync({ force_rebuild: true })} />
      {problem && <Notice tone="error">{problem}</Notice>}
      {actions.uploaded > 0 && (
        <UploadedNotice count={actions.uploaded} canSync={canSync} onSync={() => actions.sync()} onLater={actions.forgetUploaded} />
      )}
      {doomed && (
        <RemoveNotice
          key={doomed.id}
          resource={doomed}
          isPending={actions.isRemoving}
          onCancel={keep}
          onConfirm={() => void actions.remove(doomed).then((worked) => worked && setDoomed(null))}
        />
      )}
      <div className="grid flex-1 gap-4 @min-[70rem]/shell:min-h-0 @min-[70rem]/shell:grid-cols-[minmax(0,1fr)_20rem]">
        <ResourceTable
          resources={entries}
          canSyncNow={canSync}
          onSync={({ id }) => actions.sync({ resource_ids: [id] })}
          onRemove={askToRemove}
        />
        <VectorLog {...data} />
      </div>
    </div>
  );
}
