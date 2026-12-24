import { useRef, useState, type FormEvent } from "react";
import { RiCheckLine, RiChat3Line, RiFileList3Line, RiStackLine } from "@remixicon/react";
import { Chip } from "@/components/base/badges/chip";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { Select, SelectItem } from "@/components/base/select/select";
import { useThemeMode } from "@/components/application/theme/theme-toggle";
import { cx } from "@/utils/cx";
import { MarkdownEditor } from "../../components/MarkdownEditor";
import { TagInput, normalizeTags } from "../../components/TagInput";
import * as icmApi from "../api";
import { ErrorNotice } from "../fields";
import type { IcmWorkItem, WorkflowRefInfo } from "../types";
import { IcmLiveChatPanel } from "./IcmLiveChatPanel";

type IcmWorkType = "feature" | "issue" | "product";

const TEMPLATES: Record<IcmWorkType, string> = {
  feature: [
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
  issue: [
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
  product: [
    "## Goal & User Impact",
    "",
    "Who benefits and what outcome are we targeting?",
    "",
    "## Scope (In / Out)",
    "",
    "- In: ",
    "- Out: ",
    "",
    "## Open Questions",
    "",
    "- ",
  ].join("\n"),
};

export function CreateIcmWorkItemModal({
  isOpen,
  workspaces,
  defaultWorkspaceId,
  appliedWorkflow,
  existingTags = [],
  onCreated,
  onClose,
}: {
  isOpen: boolean;
  workspaces: string[];
  defaultWorkspaceId: string;
  appliedWorkflow?: WorkflowRefInfo | null;
  existingTags?: string[];
  onCreated: (workspaceId: string, item: IcmWorkItem) => void;
  onClose: () => void;
}) {
  const theme = useThemeMode();
  const titleRef = useRef<HTMLInputElement>(null);
  const [wsId, setWsId] = useState(defaultWorkspaceId);
  const [workType, setWorkType] = useState<IcmWorkType>("feature");
  const [id, setId] = useState("");
  const [title, setTitle] = useState("");
  const [objective, setObjective] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setAttempted(true);
    if (!title.trim()) {
      titleRef.current?.focus();
      return;
    }
    if (!appliedWorkflow) {
      setError("Assign a workflow to this workspace before creating a work item.");
      return;
    }
    setCreating(true);
    setError("");
    try {
      const res = await icmApi.batchCreateWorkItems(wsId, [
        {
          id: id.trim() || undefined,
          title: title.trim(),
          objective: objective.trim(),
          work_type: workType,
          tags: normalizeTags(tags),
          start_run: true,
        },
      ]);
      const created = res.items[0]?.work_item;
      if (created) onCreated(wsId, created);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  }

  return (
    <Modal isOpen={isOpen} onOpenChange={(open) => { if (!open && !creating) onClose(); }} size="full" className="h-full">
      <ModalHeader
        title="New Work Item"
        description={
          appliedWorkflow
            ? `Bound to ${appliedWorkflow.name} (v${appliedWorkflow.latest_version}) on ${wsId}.`
            : `No workflow is currently assigned to ${wsId}.`
        }
      />
      <form noValidate onSubmit={(e) => void handleSubmit(e)} aria-busy={creating} className="flex min-h-0 flex-1 flex-col">
        <ModalBody className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto">
          {error && <ErrorNotice message={error} />}
          <div className={cx(
            "grid shrink-0 grid-cols-1 gap-3",
            workspaces.length > 1 ? "sm:grid-cols-[180px_140px_180px_1fr]" : "sm:grid-cols-[160px_200px_1fr]",
          )}>
            {workspaces.length > 1 && (
              <Select
                label="Workspace"
                selectedKey={wsId}
                onSelectionChange={(k) => { if (k) setWsId(String(k)); }}
              >
                {workspaces.map((w) => (
                  <SelectItem key={w} id={w} textValue={w}>{w}</SelectItem>
                ))}
              </Select>
            )}
            <Select
              label="Type"
              selectedKey={workType}
              onSelectionChange={(k) => { if (k) setWorkType(String(k) as IcmWorkType); }}
            >
              <SelectItem id="feature" textValue="Feature">Feature</SelectItem>
              <SelectItem id="issue" textValue="Issue">Issue</SelectItem>
              <SelectItem id="product" textValue="Product">Product</SelectItem>
            </Select>
            <Input
              label="ID (optional)"
              placeholder="e.g. wi-sso-login"
              value={id}
              onChange={setId}
              isDisabled={creating}
            />
            <Input
              ref={titleRef}
              label="Title"
              isRequired
              isInvalid={attempted && !title.trim()}
              errorMessage="Enter a title."
              placeholder="Short descriptive title"
              value={title}
              onChange={setTitle}
              isDisabled={creating}
            />
          </div>

          <MarkdownEditor
            label="Problem / Objective"
            placeholder="Describe the problem, motivation, or requirements in Markdown..."
            value={objective}
            onChange={setObjective}
            disabled={creating}
            theme={theme}
            template={TEMPLATES[workType]}
            templateLabel={`Insert ${workType} template`}
            fillHeight
          />

          <div className="shrink-0">
            <TagInput
              tags={tags}
              onChange={setTags}
              suggestions={existingTags}
              placeholder="Add tag…"
              compact
            />
          </div>
        </ModalBody>
        <ModalFooter className="items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2 text-caption-1-regular text-text-secondary">
            <RiStackLine aria-hidden className="size-3.5 shrink-0 text-foreground-icon-tertiary" />
            <span className="truncate">
              {appliedWorkflow
                ? `Starts automatically in ${appliedWorkflow.name}`
                : "Assign a workflow in Runs toolbar first"}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button variant="secondary" disabled={creating} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={creating || !appliedWorkflow}>
              {creating ? "Creating…" : "Create work item"}
            </Button>
          </div>
        </ModalFooter>
      </form>
    </Modal>
  );
}

interface ProposedIcmItem {
  id?: string;
  title: string;
  objective: string;
  work_type: IcmWorkType;
  tags: string[];
  start_run: boolean;
}

function parseIcmProposal(input: unknown): { sourceSummary?: string; items: ProposedIcmItem[] } | null {
  if (!input || typeof input !== "object") return null;
  const obj = input as Record<string, unknown>;
  if (!Array.isArray(obj.items) || obj.items.length === 0) return null;
  const items: ProposedIcmItem[] = [];
  for (const raw of obj.items) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const title = typeof r.title === "string" ? r.title.trim() : "";
    const objective = typeof r.objective === "string" ? r.objective.trim() : "";
    if (!title || !objective) continue;
    const wt = typeof r.work_type === "string" ? r.work_type.toLowerCase() : "feature";
    items.push({
      id: typeof r.id === "string" && r.id.trim() ? r.id.trim() : undefined,
      title,
      objective,
      work_type: wt === "issue" || wt === "product" ? wt : "feature",
      tags: Array.isArray(r.tags) ? r.tags.filter((t): t is string => typeof t === "string") : [],
      start_run: r.start_run !== false,
    });
  }
  if (!items.length) return null;
  return {
    sourceSummary: typeof obj.source_summary === "string" ? obj.source_summary : undefined,
    items,
  };
}

function ProposedIcmWorkItemsCard({
  workspaceId,
  appliedWorkflow,
  sourceSummary,
  initialItems,
  onCreated,
}: {
  workspaceId: string;
  appliedWorkflow?: WorkflowRefInfo | null;
  sourceSummary?: string;
  initialItems: ProposedIcmItem[];
  onCreated: () => void;
}) {
  const [selected, setSelected] = useState<boolean[]>(() => initialItems.map(() => true));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [createdCount, setCreatedCount] = useState<number | null>(null);

  const chosen = initialItems.filter((_, idx) => selected[idx]);

  async function confirm() {
    if (!chosen.length || submitting) return;
    setSubmitting(true);
    setError("");
    try {
      await icmApi.batchCreateWorkItems(
        workspaceId,
        chosen.map((item) => ({
          id: item.id,
          title: item.title,
          objective: item.objective,
          work_type: item.work_type,
          tags: normalizeTags(item.tags),
          start_run: item.start_run,
        })),
      );
      setCreatedCount(chosen.length);
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-separator-border bg-background-primary-default p-4 shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <RiFileList3Line aria-hidden className="size-4 text-accent-600" />
          <span className="text-body-2-semibold text-text-primary">
            Proposed work items ({initialItems.length})
          </span>
        </div>
        {appliedWorkflow && (
          <Chip variant="caption" color="neutral">{appliedWorkflow.name}</Chip>
        )}
      </div>
      {sourceSummary && (
        <p className="text-caption-1-regular text-text-secondary">{sourceSummary}</p>
      )}
      {error && <ErrorNotice message={error} />}

      {createdCount !== null ? (
        <div className="flex items-center gap-2 rounded-lg bg-status-lime-background px-3 py-2 text-body-2-medium text-status-lime-text">
          <RiCheckLine aria-hidden className="size-4 shrink-0" />
          <span>Created {createdCount} work {createdCount === 1 ? "item" : "items"} in {workspaceId}.</span>
        </div>
      ) : (
        <>
          <ul className="flex flex-col gap-2">
            {initialItems.map((item, idx) => (
              <li
                key={idx}
                className={cx(
                  "flex items-start gap-2.5 rounded-lg border p-3 transition-colors",
                  selected[idx]
                    ? "border-border-button-hover bg-background-secondary-default/50"
                    : "border-separator-border opacity-60",
                )}
              >
                <input
                  type="checkbox"
                  checked={selected[idx]}
                  onChange={() => setSelected((prev) => prev.map((v, i) => (i === idx ? !v : v)))}
                  aria-label={`Select ${item.title}`}
                  className="mt-1 size-4 cursor-pointer accent-accent-600"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Chip variant="caption" color={item.work_type === "issue" ? "rose" : item.work_type === "product" ? "purple" : "blue"}>
                      {item.work_type}
                    </Chip>
                    {item.id && <span className="font-mono text-caption-2-medium text-text-tertiary">{item.id}</span>}
                    <span className="text-body-2-semibold text-text-primary">{item.title}</span>
                  </div>
                  <p className="mt-1 line-clamp-2 text-caption-1-regular text-text-secondary">{item.objective}</p>
                </div>
              </li>
            ))}
          </ul>
          <div className="flex justify-end">
            <Button size="small" disabled={submitting || !chosen.length || !appliedWorkflow} onClick={() => void confirm()}>
              {submitting ? "Creating…" : `Create ${chosen.length} work ${chosen.length === 1 ? "item" : "items"}`}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

export function IcmIntakeChatModal({
  isOpen,
  workspaceId,
  appliedWorkflow,
  onCreated,
  onClose,
}: {
  isOpen: boolean;
  workspaceId: string;
  appliedWorkflow?: WorkflowRefInfo | null;
  onCreated: () => void;
  onClose: () => void;
}) {
  const [sessionId] = useState(() => `icm-intake-${workspaceId}-${Date.now()}`);
  return (
    <Modal isOpen={isOpen} onOpenChange={(open) => { if (!open) onClose(); }} size="full" className="h-full gap-0 p-0">
      <ModalHeader
        title="Assisted intake"
        description={
          appliedWorkflow
            ? `Break down a PRD or request into atomic work items for ${workspaceId} (${appliedWorkflow.name}).`
            : `Workspace ${workspaceId} has no workflow assigned yet.`
        }
        className="border-b border-separator-border px-5 py-3"
      />
      <div className="flex min-h-0 flex-1 flex-col p-3">
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <IcmLiveChatPanel
            workspace={workspaceId}
            itemId="__icm_intake__"
            sessionId={sessionId}
            wsUrl={icmApi.intakeChatWsUrl(workspaceId, { session_id: sessionId })}
            suggestions={[
              {
                label: "Break down a feature request",
                prompt: "Help me break down this feature request into small, atomic work items with clear objectives.",
              },
              {
                label: "Turn a PRD into work items",
                prompt: "I'll paste a PRD next. Ask clarifying questions if needed, then propose atomic work items via icm_propose_work_items.",
              },
            ]}
            renderToolCall={(call) => {
              if (call.name !== "icm_propose_work_items") return null;
              const parsed = parseIcmProposal(call.input);
              if (!parsed) return null;
              return (
                <ProposedIcmWorkItemsCard
                  workspaceId={workspaceId}
                  appliedWorkflow={appliedWorkflow}
                  sourceSummary={parsed.sourceSummary}
                  initialItems={parsed.items}
                  onCreated={onCreated}
                />
              );
            }}
          />
        </div>
      </div>
      <ModalFooter className="border-t border-separator-border px-5 py-2.5">
        <div className="me-auto flex items-center gap-1.5 text-caption-1-regular text-text-secondary">
          <RiChat3Line aria-hidden className="size-3.5 text-foreground-icon-tertiary" />
          <span>Agent proposals appear inline for review before anything is created.</span>
        </div>
        <Button variant="secondary" size="small" onClick={onClose}>Close</Button>
      </ModalFooter>
    </Modal>
  );
}
