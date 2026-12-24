import { ConfirmDialog } from "@/ds/Dialog";
import { useAction } from "../utils/useAction";
import { removeWorkspace } from "./api";

interface RemoveWorkspaceDialogProps {
  /** Null while nothing is being removed. */
  workspace: string | null;
  onClose: () => void;
  onRemoved: (id: string) => Promise<void> | void;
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
      title={`Remove ${workspace ?? "workspace"} from ecplane?`}
      description="It disappears from ecplane. Your project folders and the workspace files stay on disk, and you can add it again."
      confirmLabel="Remove"
      isDanger
      isPending={removing.isPending}
      error={removing.error}
    />
  );
}
