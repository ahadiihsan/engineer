import { useState } from "react";
import { RiFolderAddLine } from "@remixicon/react";
import { Button } from "@/ds/Button";
import { Dialog } from "@/ds/Dialog";
import { Notice } from "@/ds/Notice";
import { TextField } from "@/ds/TextField";
import { useAction } from "../utils/useAction";
import { addWorkspace, pickFolder } from "./api";
import { folderName } from "./folderName";

const EMPTY = { name: "", folder: "", branch: "main", check: "" };

interface AddWorkspaceDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onAdded: (id: string) => Promise<void> | void;
}

export function AddWorkspaceDialog({ isOpen, onClose, onAdded }: AddWorkspaceDialogProps) {
  const [fields, setFields] = useState(EMPTY);
  const picking = useAction();
  const saving = useAction();
  const name = fields.name.trim();
  const folder = fields.folder.trim();
  const error = saving.error || picking.error;

  const set = (change: Partial<typeof EMPTY>) => setFields((prev) => ({ ...prev, ...change }));
  /** A workspace without a name takes the name of its folder. */
  const setFolder = (path: string) => set({ folder: path, ...(!name && { name: folderName(path) }) });

  const close = () => {
    setFields(EMPTY);
    picking.clearError();
    saving.clearError();
    onClose();
  };

  const browse = () =>
    picking.run(async () => {
      const path = await pickFolder();
      if (path) setFolder(path);
    });

  const add = () =>
    saving.run(async () => {
      const { id } = await addWorkspace({
        id: name || undefined,
        ...(folder && {
          target_path: folder,
          base_branch: fields.branch.trim() || "main",
          verify_cmd: fields.check.trim() || undefined,
        }),
      });
      close();
      await onAdded(id);
    });

  return (
    <Dialog
      isOpen={isOpen}
      onClose={close}
      title="Add workspace"
      description="A workspace keeps the work items, files and chats of one project."
      isBusy={saving.isPending}
      onSubmit={() => void add()}
      footer={
        <>
          <Button isDisabled={saving.isPending} onPress={close}>Cancel</Button>
          <Button type="submit" variant="primary" isDisabled={!name && !folder} isPending={saving.isPending}>Add workspace</Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <TextField
          autoFocus
          label="Name"
          placeholder="payments"
          value={fields.name}
          onChange={(value) => set({ name: value })}
        />
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <TextField label="Project folder (optional)" placeholder="/path/to/project" value={fields.folder} onChange={setFolder} />
          </div>
          <Button icon={RiFolderAddLine} isPending={picking.isPending} onPress={() => void browse()}>Browse</Button>
        </div>
        {folder ? (
          <div className="grid gap-5 sm:grid-cols-2">
            <TextField label="Main branch" placeholder="main" value={fields.branch} onChange={(value) => set({ branch: value })} />
            <TextField label="Check command (optional)" placeholder="npm test" value={fields.check} onChange={(value) => set({ check: value })} />
          </div>
        ) : (
          <p className="text-caption text-ink-soft">
            Without a folder you can plan and chat. Agents need a git repository to change code.
          </p>
        )}
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </Dialog>
  );
}
