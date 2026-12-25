import { Button } from "@/ds/Button";
import { Notice } from "@/ds/Notice";
import type { ContextResourcesResponse, ResourceEntry } from "../../types";

interface IndexNoticeProps {
  context: Pick<ContextResourcesResponse, "embedding_ready" | "embedding_setup_message" | "model_mismatch" | "active_model" | "configured_model">;
  isSyncing: boolean;
  onOpenSettings: () => void;
  onRebuild: () => void;
}

/** Tells what stands between the files and a good search, if anything. */
export function IndexNotice({ context, isSyncing, onOpenSettings, onRebuild }: IndexNoticeProps) {
  const { embedding_ready, embedding_setup_message, model_mismatch, active_model, configured_model } = context;
  if (!embedding_ready) {
    return (
      <Notice action={<Button size="small" variant="primary" onPress={onOpenSettings}>Open embedding settings</Button>}>
        <strong className="font-medium">Set up an embedding model</strong>
        {"\nSemantic search is off. Keyword-only search can miss relevant matches. We recommend EmbeddingGemma 300M (Q8)."}
        {embedding_setup_message && `\n${embedding_setup_message}`}
      </Notice>
    );
  }
  if (!model_mismatch) return null;
  return (
    <Notice action={<Button size="small" variant="primary" isPending={isSyncing} onPress={onRebuild}>Rebuild vectors</Button>}>
      Index was built with <strong className="font-medium">{active_model.model}</strong>, but config now uses{" "}
      <strong className="font-medium">{configured_model.model}</strong>. Rebuild vectors to avoid mixing models.
    </Notice>
  );
}

interface UploadedNoticeProps {
  count: number;
  canSync: boolean;
  onSync: () => void;
  onLater: () => void;
}

/** Uploaded files can only be found by meaning after a sync. */
export function UploadedNotice({ count, canSync, onSync, onLater }: UploadedNoticeProps) {
  return (
    <Notice
      action={
        <>
          <Button size="small" onPress={onLater}>Not now</Button>
          <Button size="small" variant="primary" isDisabled={!canSync} onPress={onSync}>Start sync</Button>
        </>
      }
    >
      Uploaded {count} {count === 1 ? "file" : "files"} to Context Resources. Start vector sync now?
    </Notice>
  );
}

interface RemoveNoticeProps {
  resource: ResourceEntry;
  isPending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/** Asks before a file leaves the context. Only an uploaded file is deleted with it. */
export function RemoveNotice({ resource, isPending, onCancel, onConfirm }: RemoveNoticeProps) {
  const isUpload = resource.source_kind === "uploaded";
  return (
    <Notice
      action={
        <>
          <Button size="small" autoFocus isDisabled={isPending} onPress={onCancel}>Cancel</Button>
          <Button size="small" variant="danger" isPending={isPending} onPress={onConfirm}>{isUpload ? "Delete file" : "Unlink file"}</Button>
        </>
      }
    >
      <strong className="font-medium">{isUpload ? "Delete" : "Unlink"} {resource.display_name}?</strong>
      {isUpload
        ? "\nPermanently deletes this uploaded file and its vectors from disk."
        : "\nRemoves this file from Context Resources and deletes its vectors. The original file stays intact."}
    </Notice>
  );
}
