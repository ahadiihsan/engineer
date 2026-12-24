import { ConfirmDialog } from "@/ds/Dialog";
import { useAction } from "../utils/useAction";
import { removeWorkspace } from "./api";

interface RemoveWorkspaceDialogProps {
  /** Null while nothing is being removed. */
  workspace: string | null;
  onClose: () => void;
  onRemoved: (id: string) => unknown;
}

export function RemoveWorkspaceDialog({ workspace, onClose, onRemoved }: RemoveWorkspaceDialogProps) {
  const removing = useAction();
  const close = () => {
    removing.clearError();
    onClose();
  };
  const remove = (id: string) =>
    removing.run(async () => {
      await removeWorkspace(id);
      close();
      await onRemoved(id);
    });

  return (
    <ConfirmDialog
      isOpen={workspace !== null}
      onClose={close}
      onConfirm={() => workspace && void remove(workspace)}
      title={`Remove "${workspace ?? "workspace"}" from ecplane?`}
      description="Your repositories and files on disk will not be deleted. This only unregisters the workspace from the configuration. You can re-add it anytime."
      confirmLabel="Remove from ecplane"
      isDanger
      isPending={removing.isPending}
      error={removing.error}
    />
  );
}
