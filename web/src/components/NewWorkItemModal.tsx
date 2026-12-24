import { useEffect, useRef, useState, type DragEvent, type FormEvent, type RefObject } from "react";
import { RiAttachment2, RiCloseLine, RiFileLine, RiUploadCloud2Line } from "@remixicon/react";
import { MarkdownEditor } from "./MarkdownEditor";
import { TagInput } from "./TagInput";
import { ATTACHMENT_MAX_BYTES, formatBytes } from "../utils/attachments";
import type { WorkType, WorkspaceSummary } from "../types";
import { Button, IconButton } from "@/ds/Button";
import { DialogBody, DialogFooter, DialogFrame, DialogHeader } from "@/ds/Dialog";
import { Select } from "@/ds/Select";
import { Switch } from "@/ds/Switch";
import { TextField } from "@/ds/TextField";
import { cx } from "@/ds/cx";

const WORK_TYPE_OPTIONS: readonly { id: WorkType; label: string }[] = [
  { id: "FEATURE", label: "FEATURE" },
  { id: "ISSUE", label: "ISSUE" },
];

const WORK_ITEM_TEMPLATES: Record<WorkType, string> = {
  FEATURE: [
    "## Problem & Motivation",
    "",
    "What problem does this solve and why now?",
    "",
    "## Proposed Behavior",
    "",
    "- ",
    "",
    "## Acceptance Criteria",
    "",
    "- [ ] ",
  ].join("\n"),
  ISSUE: [
    "## Symptoms",
    "",
    "What is happening vs. what is expected?",
    "",
    "## Steps to Reproduce",
    "",
    "1. ",
    "",
    "## Context / Logs",
    "",
    "```",
    "",
    "```",
  ].join("\n"),
};

export interface PendingWorkItemFile {
  localId: string;
  file: File;
  previewUrl?: string;
}

export function NewWorkItemModal({
  isOpen,
  onOpenChange,
  onSubmit,
  creating,
  newKind,
  setNewKind,
  newId,
  setNewId,
  newIdRef,
  newTitle,
  setNewTitle,
  newTitleRef,
  newDescription,
  setNewDescription,
  newDraft,
  setNewDraft,
  newTags,
  setNewTags,
  existingTags = [],
  workspaces = [],
  newWorkspace = "",
  setNewWorkspace,
  pendingFiles,
  setPendingFiles,
  createAttempted,
  createError,
  theme = "light",
}: {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void | Promise<void>;
  creating: boolean;
  newKind: WorkType;
  setNewKind: (kind: WorkType) => void;
  newId: string;
  setNewId: (id: string) => void;
  newIdRef: RefObject<HTMLInputElement | null>;
  newTitle: string;
  setNewTitle: (title: string) => void;
  newTitleRef: RefObject<HTMLInputElement | null>;
  newDescription: string;
  setNewDescription: (desc: string) => void;
  newDraft: boolean;
  setNewDraft: (draft: boolean) => void;
  newTags: string[];
  setNewTags: (tags: string[]) => void;
  existingTags?: string[];
  workspaces?: WorkspaceSummary[];
  newWorkspace?: string;
  setNewWorkspace?: (wsId: string) => void;
  pendingFiles: PendingWorkItemFile[];
  setPendingFiles: (updater: (prev: PendingWorkItemFile[]) => PendingWorkItemFile[]) => void;
  createAttempted: boolean;
  createError: string;
  theme?: "light" | "dark";
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [fileError, setFileError] = useState("");

  useEffect(() => {
    if (!isOpen) setFileError("");
  }, [isOpen]);

  const addFiles = (incoming: File[]) => {
    if (incoming.length === 0) return;
    const errors: string[] = [];
    const accepted: PendingWorkItemFile[] = [];
    for (const file of incoming) {
      if (file.size === 0) {
        errors.push(`${file.name} is empty.`);
        continue;
      }
      if (file.size > ATTACHMENT_MAX_BYTES) {
        errors.push(`${file.name} exceeds 20 MB.`);
        continue;
      }
      const previewUrl = file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined;
      accepted.push({
        localId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        previewUrl,
      });
    }
    setFileError(errors.join(" "));
    if (accepted.length > 0) {
      setPendingFiles((prev) => [...prev, ...accepted]);
    }
  };

  const removeFile = (localId: string) => {
    setPendingFiles((prev) => {
      const target = prev.find((f) => f.localId === localId);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((f) => f.localId !== localId);
    });
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (creating) return;
    addFiles(Array.from(e.dataTransfer?.files ?? []));
  };

  return (
    <DialogFrame isOpen={isOpen} onOpenChange={onOpenChange} size="full" className="h-full">
      <DialogHeader title="New Work Item" description="Creates inquiry.md and README.md in the active workspace." />
      <form noValidate onSubmit={onSubmit} aria-busy={creating} className="flex min-h-0 flex-1 flex-col">
        <DialogBody className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto">
          <div className={cx("grid shrink-0 grid-cols-1 gap-3", workspaces.length > 1 ? "sm:grid-cols-[180px_140px_180px_1fr]" : "sm:grid-cols-[160px_200px_1fr]")}>
            {workspaces.length > 1 && setNewWorkspace && (
              <Select
                label="Workspace"
                options={workspaces.map((ws) => ({ id: ws.id, label: ws.id }))}
                value={newWorkspace || workspaces[0]?.id || null}
                onChange={setNewWorkspace}
              />
            )}
            <Select label="Type" options={WORK_TYPE_OPTIONS} value={newKind} onChange={setNewKind} />
            <TextField
              inputRef={newIdRef}
              label="ID"
              isRequired
              error={createAttempted && !newId.trim() ? "Enter a work item ID." : undefined}
              placeholder="e.g. FEAT-204"
              value={newId}
              onChange={setNewId}
            />
            <TextField
              inputRef={newTitleRef}
              label="Title"
              isRequired
              error={createAttempted && !newTitle.trim() ? "Enter a title." : undefined}
              placeholder="Short descriptive title"
              value={newTitle}
              onChange={setNewTitle}
            />
          </div>
          <MarkdownEditor
            label="Inquiry / Problem Description"
            placeholder="Describe the problem, motivation, or requirements in Markdown..."
            value={newDescription}
            onChange={setNewDescription}
            disabled={creating}
            theme={theme}
            template={WORK_ITEM_TEMPLATES[newKind]}
            templateLabel={`Insert ${newKind === "FEATURE" ? "feature" : "issue"} template`}
            fillHeight
          />
          <div className="flex shrink-0 flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-caption text-ink-soft">
                Support files / attachments
              </span>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                disabled={creating}
                onChange={(e) => {
                  addFiles(Array.from(e.target.files ?? []));
                  e.target.value = "";
                }}
              />
              <Button
                variant="secondary"
                size="small"
                icon={RiAttachment2}
                isDisabled={creating}
                onPress={() => fileInputRef.current?.click()}
              >
                Attach files
              </Button>
            </div>
            <div
              onDragOver={(e) => {
                e.preventDefault();
                if (!creating) setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={handleDrop}
              className={cx(
                "rounded-card border border-dashed p-3 transition-colors duration-150",
                dragging
                  ? "border-ink bg-ink/2"
                  : "border-line-strong bg-ground",
              )}
            >
              {pendingFiles.length === 0 ? (
                <button
                  type="button"
                  disabled={creating}
                  onClick={() => fileInputRef.current?.click()}
                  className="flex w-full cursor-pointer items-center justify-center gap-2 py-1 text-caption font-normal text-ink-soft outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ink"
                >
                  <RiUploadCloud2Line aria-hidden className="size-4 shrink-0 text-ink-soft" />
                  <span>Drop support files here or click Attach files (up to 20 MB each). Files are copied into the workspace.</span>
                </button>
              ) : (
                <ul className="flex flex-wrap gap-2">
                  {pendingFiles.map((item) => (
                    <li
                      key={item.localId}
                      className="flex max-w-xs items-center gap-2 rounded-control border border-line-strong bg-surface px-2.5 py-1.5"
                    >
                      {item.previewUrl ? (
                        <img
                          src={item.previewUrl}
                          alt={item.file.name}
                          className="size-7 shrink-0 rounded object-cover"
                        />
                      ) : (
                        <RiFileLine aria-hidden className="size-4 shrink-0 text-ink-soft" />
                      )}
                      <div className="flex min-w-0 flex-col">
                        <span className="truncate text-caption text-ink">{item.file.name}</span>
                        <span className="text-micro font-normal text-ink-soft">{formatBytes(item.file.size)}</span>
                      </div>
                      <IconButton
                        variant="quiet"
                        size="small"
                        icon={RiCloseLine}
                        label={`Remove ${item.file.name}`}
                        isDisabled={creating}
                        onPress={() => removeFile(item.localId)}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {fileError && <p role="alert" className="text-caption font-normal text-fail">{fileError}</p>}
          </div>
          <TagInput
            label="Tags (optional)"
            tags={newTags}
            onChange={setNewTags}
            suggestions={existingTags}
            placeholder="e.g. pint-075, square, payments"
            disabled={creating}
          />
          <Switch isSelected={newDraft} isDisabled={creating} onChange={setNewDraft}>Mark as draft</Switch>
          {createError && <p role="alert" className="text-body text-fail">{createError}</p>}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" isDisabled={creating} onPress={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" isDisabled={creating || workspaces.length === 0}>
            {creating ? "Creating…" : "Create"}
          </Button>
        </DialogFooter>
      </form>
    </DialogFrame>
  );
}
