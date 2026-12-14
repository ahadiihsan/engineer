import { useEffect, useRef, useState, type DragEvent, type FormEvent, type RefObject } from "react";
import { RiAttachment2, RiCloseLine, RiFileLine, RiUploadCloud2Line } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Select, SelectItem } from "@/components/base/select/select";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { Switch } from "@/components/base/switch/switch";
import { cx } from "@/utils/cx";
import { MarkdownEditor } from "./MarkdownEditor";
import { TagInput } from "./TagInput";
import { ATTACHMENT_MAX_BYTES, formatBytes } from "../utils/attachments";
import type { WorkType, WorkspaceSummary } from "../types";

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
    <Modal isOpen={isOpen} onOpenChange={onOpenChange} size="full" className="h-full">
      <ModalHeader title="New Work Item" description="Creates inquiry.md and README.md in the active workspace." />
      <form noValidate onSubmit={onSubmit} aria-busy={creating} className="flex min-h-0 flex-1 flex-col">
        <ModalBody className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto">
          <div className={cx("grid shrink-0 grid-cols-1 gap-3", workspaces.length > 1 ? "sm:grid-cols-[180px_140px_180px_1fr]" : "sm:grid-cols-[160px_200px_1fr]")}>
            {workspaces.length > 1 && setNewWorkspace && (
              <Select
                label="Workspace"
                selectedKey={newWorkspace || workspaces[0]?.id || null}
                onSelectionChange={(k) => {
                  if (k) setNewWorkspace(String(k));
                }}
              >
                {workspaces.map((ws) => (
                  <SelectItem key={ws.id} id={ws.id} textValue={ws.id}>
                    {ws.id}
                  </SelectItem>
                ))}
              </Select>
            )}
            <Select
              label="Type"
              selectedKey={newKind}
              onSelectionChange={(k) => {
                if (k) setNewKind(String(k) as WorkType);
              }}
            >
              <SelectItem id="FEATURE" textValue="FEATURE">FEATURE</SelectItem>
              <SelectItem id="ISSUE" textValue="ISSUE">ISSUE</SelectItem>
            </Select>
            <Input
              ref={newIdRef}
              label="ID"
              isRequired
              isInvalid={createAttempted && !newId.trim()}
              errorMessage="Enter a work item ID."
              placeholder="e.g. FEAT-204"
              value={newId}
              onChange={setNewId}
            />
            <Input
              ref={newTitleRef}
              label="Title"
              isRequired
              isInvalid={createAttempted && !newTitle.trim()}
              errorMessage="Enter a title."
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
              <span className="text-caption-1-medium text-text-secondary">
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
                leadingIcon={RiAttachment2}
                disabled={creating}
                onClick={() => fileInputRef.current?.click()}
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
                "rounded-xl border border-dashed p-3 transition-colors duration-150",
                dragging
                  ? "border-accent-500 bg-accent-50/40"
                  : "border-border-button-default bg-background-secondary-default",
              )}
            >
              {pendingFiles.length === 0 ? (
                <button
                  type="button"
                  disabled={creating}
                  onClick={() => fileInputRef.current?.click()}
                  className="flex w-full cursor-pointer items-center justify-center gap-2 py-1 text-caption-1-regular text-text-secondary outline-none hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                >
                  <RiUploadCloud2Line aria-hidden className="size-4 shrink-0 text-foreground-icon-tertiary" />
                  <span>Drop support files here or click Attach files (up to 20 MB each). Files are copied into the workspace.</span>
                </button>
              ) : (
                <ul className="flex flex-wrap gap-2">
                  {pendingFiles.map((item) => (
                    <li
                      key={item.localId}
                      className="flex max-w-xs items-center gap-2 rounded-lg border border-border-button-default bg-background-primary-default px-2.5 py-1.5"
                    >
                      {item.previewUrl ? (
                        <img
                          src={item.previewUrl}
                          alt={item.file.name}
                          className="size-7 shrink-0 rounded object-cover"
                        />
                      ) : (
                        <RiFileLine aria-hidden className="size-4 shrink-0 text-foreground-icon-secondary" />
                      )}
                      <div className="flex min-w-0 flex-col">
                        <span className="truncate text-caption-1-medium text-text-primary">{item.file.name}</span>
                        <span className="text-caption-2-regular text-text-tertiary">{formatBytes(item.file.size)}</span>
                      </div>
                      <Button
                        variant="ghost"
                        size="small"
                        iconOnly
                        leadingIcon={RiCloseLine}
                        aria-label={`Remove ${item.file.name}`}
                        disabled={creating}
                        onClick={() => removeFile(item.localId)}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {fileError && <p role="alert" className="text-caption-1-regular text-text-error-primary">{fileError}</p>}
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
          {createError && <p role="alert" className="text-body-regular text-text-error-primary">{createError}</p>}
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" disabled={creating} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={creating || workspaces.length === 0}>
            {creating ? "Creating…" : "Create"}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}
