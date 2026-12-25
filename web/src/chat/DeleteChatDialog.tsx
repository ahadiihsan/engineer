import { ConfirmDialog } from "@/ds/Dialog";
import type { SessionRecord } from "../types";
import { useAction } from "../utils/useAction";
import { sessionTitle } from "./sessionText";

interface DeleteChatDialogProps {
  /** Null while nothing is being deleted. */
  session: SessionRecord | null;
  onClose: () => void;
  onDelete: () => Promise<void>;
}

export function DeleteChatDialog({ session, onClose, onDelete }: DeleteChatDialogProps) {
  const deleting = useAction();
  const close = () => {
    deleting.clearError();
    onClose();
  };
  const remove = async () => {
    if (await deleting.run(onDelete)) close();
  };
  return (
    <ConfirmDialog
      isOpen={session !== null}
      onClose={close}
      onConfirm={() => void remove()}
      title={session ? `Delete “${sessionTitle(session)}”?` : "Delete chat?"}
      description="This permanently deletes the chat and its local history."
      confirmLabel="Delete chat"
      isDanger
      isPending={deleting.isPending}
      error={deleting.error}
    />
  );
}
