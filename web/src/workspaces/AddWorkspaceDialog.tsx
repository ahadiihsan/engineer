import { useState } from "react";
import { RiFolderAddLine } from "@remixicon/react";
import { Button } from "@/ds/Button";
import { Dialog } from "@/ds/Dialog";
import { Notice } from "@/ds/Notice";
import { TextField } from "@/ds/TextField";
import { useAction } from "../utils/useAction";
import { addWorkspace, pickFolder } from "./api";
import { folderName } from "./folderName";

interface Fields {
  /** Null until a name is typed. Until then the workspace takes the name of its folder. */
  name: string | null;
  folder: string;
  branch: string;
  check: string;
}

const EMPTY: Fields = { name: null, folder: "", branch: "main", check: "" };

interface AddWorkspaceDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onAdded: (id: string) => Promise<void> | void;
}

export function AddWorkspaceDialog({ isOpen, onClose, onAdded }: AddWorkspaceDialogProps) {
  const [fields, setFields] = useState(EMPTY);
  const picking = useAction();
  const saving = useAction();
  const folder = fields.folder.trim();
  const shownName = fields.name ?? folderName(folder);
  const name = shownName.trim();
  const error = saving.error || picking.error;

  const set = (change: Partial<Fields>) => setFields((prev) => ({ ...prev, ...change }));

  const close = () => {
    setFields(EMPTY);
    picking.clearError();
    saving.clearError();
    onClose();
  };

  const browse = () =>
    picking.run(async () => {
      const path = await pickFolder();
      if (path) set({ folder: path });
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
      description="Create a workspace for work items, specs, and AI sessions, with or without a repository folder."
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
          label="Workspace name"
          placeholder="e.g. my-project"
          hint="Artifacts live under ~/.engineer/workspaces/<name>"
          value={shownName}
          onChange={(value) => set({ name: value })}
        />
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <TextField label="Project folder (optional)" placeholder="/path/to/project" value={fields.folder} onChange={(value) => set({ folder: value })} />
          </div>
          <Button icon={RiFolderAddLine} isPending={picking.isPending} onPress={() => void browse()}>Browse…</Button>
        </div>
        <p className="-mt-3 text-caption font-normal text-ink-soft">
          Works with git repositories, plain folders, or leave empty for planning-only workspaces. (Git worktree execution in Dev requires a git repository.)
        </p>
        {folder && (
          <div className="grid gap-5 sm:grid-cols-2">
            <TextField label="Default base branch" placeholder="main" value={fields.branch} onChange={(value) => set({ branch: value })} />
            <TextField label="Verification command (optional)" placeholder="e.g. cargo test or npm test" value={fields.check} onChange={(value) => set({ check: value })} />
          </div>
        )}
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </Dialog>
  );
}
