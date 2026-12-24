import { useState } from "react";
import { RiFolderOpenLine, RiRefreshLine, RiUploadLine } from "@remixicon/react";
import { FileTrigger } from "react-aria-components";
import { Button } from "@/ds/Button";
import { ConfirmDialog } from "@/ds/Dialog";
import { EmptyState } from "@/ds/EmptyState";
import { Notice } from "@/ds/Notice";
import type { ContextResourcesResponse, ResourceEntry } from "../../types";
import { useAction } from "../../utils/useAction";
import type { Loaded } from "../../utils/useLoaded";
import { dropMissingFromContext, indexContext, openContextFolder, removeFromContext, uploadToContext } from "../api";
import { IndexHistory } from "./IndexHistory";
import { ResourceRow } from "./ResourceRow";
import { modelText } from "./resourceText";

interface ContextTabProps {
  workspace: string;
  context: Loaded<ContextResourcesResponse>;
  onOpenEmbeddingSettings: () => void;
}

function useContextActions(workspace: string, refresh: () => Promise<void>) {
  const uploading = useAction();
  const indexing = useAction();
  const other = useAction();
  /** Shows the new state also when only a part of it worked. */
  const andRefresh = (work: () => Promise<unknown>) => () => work().finally(refresh);

  return {
    isUploading: uploading.isPending,
    isIndexing: indexing.isPending,
    error: uploading.error || indexing.error || other.error,
    upload: (files: File[]) =>
      void uploading.run(andRefresh(async () => {
        for (const file of files) await uploadToContext(workspace, file);
      })),
    index: (options?: Parameters<typeof indexContext>[1]) => void indexing.run(andRefresh(() => indexContext(workspace, options))),
    dropMissing: () => void other.run(andRefresh(() => dropMissingFromContext(workspace))),
    openFolder: () => void other.run(() => openContextFolder(workspace)),
  };
}

/** Tells what stands between the files and a good search, if anything. */
function IndexNotice({ context, onOpenSettings, onRebuild, isBusy }: { context: ContextResourcesResponse; onOpenSettings: () => void; onRebuild: () => void; isBusy: boolean }) {
  if (!context.embedding_ready) {
    return (
      <Notice action={<Button size="small" onPress={onOpenSettings}>Set up</Button>}>
        {"Agents only find exact words. Set up an embedding model and they also find text with the same meaning."}
        {context.embedding_setup_message && `\n${context.embedding_setup_message}`}
      </Notice>
    );
  }
  if (!context.model_mismatch) return null;
  return (
    <Notice action={<Button size="small" isPending={isBusy} onPress={onRebuild}>Index again</Button>}>
      The files were indexed with {context.active_model.model}, but the settings now use {context.configured_model.model}.
    </Notice>
  );
}

/** The files agents can search in this workspace. */
export function ContextTab({ workspace, context: { data, error, refresh }, onOpenEmbeddingSettings }: ContextTabProps) {
  const actions = useContextActions(workspace, refresh);
  const removing = useAction();
  const [doomed, setDoomed] = useState<ResourceEntry | null>(null);
  const isUpload = doomed?.source_kind === "uploaded";

  const closeRemove = () => {
    removing.clearError();
    setDoomed(null);
  };
  const remove = (resource: ResourceEntry) =>
    removing.run(async () => {
      await removeFromContext(workspace, resource);
      closeRemove();
      await refresh();
    });

  if (!data) {
    return error
      ? <Notice tone="error" className="m-4" action={<Button size="small" onPress={() => void refresh()}>Try again</Button>}>{error}</Notice>
      : <p role="status" className="p-4 text-body text-ink-soft">Loading context…</p>;
  }
  const { entries, counts } = data;
  const waiting = counts.unindexed + counts.stale;
  const isBusy = actions.isIndexing || data.sync_in_progress;
  const problem = actions.error || error;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
      <div className="flex flex-wrap items-center gap-2">
        <FileTrigger allowsMultiple onSelect={(files) => files && actions.upload([...files])}>
          <Button icon={RiUploadLine} isPending={actions.isUploading}>Upload files</Button>
        </FileTrigger>
        <Button icon={RiRefreshLine} isPending={isBusy} isDisabled={!data.embedding_ready || entries.length === 0} onPress={() => actions.index()}>
          {waiting > 0 ? `Index ${waiting} new` : "Index files"}
        </Button>
        {counts.missing > 0 && <Button onPress={actions.dropMissing}>Remove {counts.missing} missing</Button>}
        <Button variant="quiet" icon={RiFolderOpenLine} onPress={actions.openFolder}>Open folder</Button>
        {data.embedding_ready && <span className="ms-auto text-caption font-normal text-ink-soft">{modelText(data.configured_model)}</span>}
      </div>
      {problem && <Notice tone="error">{problem}</Notice>}
      <IndexNotice context={data} isBusy={isBusy} onOpenSettings={onOpenEmbeddingSettings} onRebuild={() => actions.index({ force_rebuild: true })} />

      {entries.length > 0 ? (
        <ul aria-label="Files in the context" className="divide-y divide-line rounded-card border border-line">
          {entries.map((resource) => (
            <ResourceRow
              key={resource.id}
              resource={resource}
              canIndexNow={data.embedding_ready && !isBusy}
              onIndex={() => actions.index({ resource_ids: [resource.id] })}
              onRemove={() => setDoomed(resource)}
            />
          ))}
        </ul>
      ) : (
        <EmptyState title="Nothing in the context yet">
          Upload files here, or add them from Folders, Files and Attachments. Agents can then search them.
        </EmptyState>
      )}
      {(entries.length > 0 || data.recent_runs.length > 0) && <IndexHistory runs={data.recent_runs} lastRun={data.last_sync_at} />}

      <ConfirmDialog
        isOpen={doomed !== null}
        onClose={closeRemove}
        onConfirm={() => doomed && void remove(doomed)}
        title={isUpload ? `Delete ${doomed?.display_name}?` : `Take ${doomed?.display_name ?? "file"} out of the context?`}
        description={isUpload ? "The uploaded file is deleted from disk. This can't be undone." : "Agents can no longer search it. The file itself stays where it is."}
        confirmLabel={isUpload ? "Delete" : "Take out"}
        isDanger={isUpload}
        isPending={removing.isPending}
        error={removing.error}
      />
    </div>
  );
}
