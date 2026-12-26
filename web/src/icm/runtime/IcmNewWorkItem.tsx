import { useRef, useState, type FormEvent } from "react";
import { RiCheckLine, RiChat3Line, RiFileList3Line, RiStackLine } from "@remixicon/react";
import { Select } from "@/ds/Select";
import { useThemeMode } from "@/src/utils/theme";
import { MarkdownEditor } from "../../components/MarkdownEditor";
import { isTool } from "../../chat/toolName";
import { TagInput, normalizeTags } from "../../components/TagInput";
import * as icmApi from "../api";
import { ErrorNotice } from "../fields";
import type { IcmWorkItem, WorkflowRefInfo } from "../types";
import { IcmLiveChatPanel } from "./IcmLiveChatPanel";
import { Button } from "@/ds/Button";
import { DialogBody, DialogFooter, DialogFrame, DialogHeader } from "@/ds/Dialog";
import { Tag } from "@/ds/Tag";
import { TextField } from "@/ds/TextField";
import { cx } from "@/ds/cx";

type IcmWorkType = "feature" | "issue" | "product";

const WORK_TYPES: readonly { id: IcmWorkType; label: string }[] = [
  { id: "feature", label: "Feature" },
  { id: "issue", label: "Issue" },
  { id: "product", label: "Product" },
];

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
    <DialogFrame isOpen={isOpen} onOpenChange={(open) => { if (!open && !creating) onClose(); }} size="full" className="h-full">
      <DialogHeader
        title="New Work Item"
        description={
          appliedWorkflow
            ? `Bound to ${appliedWorkflow.name} (v${appliedWorkflow.latest_version}) on ${wsId}.`
            : `No workflow is currently assigned to ${wsId}.`
        }
      />
      <form noValidate onSubmit={(e) => void handleSubmit(e)} aria-busy={creating} className="flex min-h-0 flex-1 flex-col">
        <DialogBody className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto">
          {error && <ErrorNotice message={error} />}
          <div className={cx(
            "grid shrink-0 grid-cols-1 gap-3",
            workspaces.length > 1 ? "sm:grid-cols-[180px_140px_180px_1fr]" : "sm:grid-cols-[160px_200px_1fr]",
          )}>
            {workspaces.length > 1 && (
              <Select
                label="Workspace"
                value={wsId}
                onChange={setWsId}
                options={workspaces.map((id) => ({ id, label: id }))}
              />
            )}
            <Select
              label="Type"
              value={workType}
              onChange={setWorkType}
              options={WORK_TYPES}
            />
            <TextField
              label="ID (optional)"
              placeholder="e.g. wi-sso-login"
              value={id}
              onChange={setId}
              isDisabled={creating}
            />
            <TextField
              inputRef={titleRef}
              label="Title"
              isRequired
              error={attempted && !title.trim() ? "Enter a title." : undefined}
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
        </DialogBody>
        <DialogFooter className="items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2 text-caption font-normal text-ink-soft">
            <RiStackLine aria-hidden className="size-3.5 shrink-0 text-ink-soft" />
            <span className="truncate">
              {appliedWorkflow
                ? `Starts automatically in ${appliedWorkflow.name}`
                : "Assign a workflow in Runs toolbar first"}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button variant="secondary" isDisabled={creating} onPress={onClose}>Cancel</Button>
            <Button variant="primary" type="submit" isDisabled={creating || !appliedWorkflow}>
              {creating ? "Creating…" : "Create work item"}
            </Button>
          </div>
        </DialogFooter>
      </form>
    </DialogFrame>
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
    <div className="flex flex-col gap-3 rounded-card border border-line bg-surface p-4 shadow-rest">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <RiFileList3Line aria-hidden className="size-4 text-ink" />
          <span className="text-compact font-semibold text-ink">
            Proposed work items ({initialItems.length})
          </span>
        </div>
        {appliedWorkflow && (
          <Tag tone="outline">{appliedWorkflow.name}</Tag>
        )}
      </div>
      {sourceSummary && (
        <p className="text-caption font-normal text-ink-soft">{sourceSummary}</p>
      )}
      {error && <ErrorNotice message={error} />}

      {createdCount !== null ? (
        <div className="flex items-center gap-2 rounded-control bg-ink/6 px-3 py-2 text-compact text-ink">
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
                  "flex items-start gap-2.5 rounded-control border p-3 transition-colors",
                  selected[idx]
                    ? "border-ink/35 bg-ground/50"
                    : "border-line opacity-60",
                )}
              >
                <input
                  type="checkbox"
                  checked={selected[idx]}
                  onChange={() => setSelected((prev) => prev.map((v, i) => (i === idx ? !v : v)))}
                  aria-label={`Select ${item.title}`}
                  className="mt-1 size-4 cursor-pointer accent-ink"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Tag tone={item.work_type === "issue" ? "fail" : item.work_type === "product" ? "outline" : "outline"}>
                      {item.work_type}
                    </Tag>
                    {item.id && <span className="font-mono text-micro text-ink-soft">{item.id}</span>}
                    <span className="text-compact font-semibold text-ink">{item.title}</span>
                  </div>
                  <p className="mt-1 line-clamp-2 text-caption font-normal text-ink-soft">{item.objective}</p>
                </div>
              </li>
            ))}
          </ul>
          <div className="flex justify-end">
            <Button variant="primary" size="small" isDisabled={submitting || !chosen.length || !appliedWorkflow} onPress={() => void confirm()}>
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
  const [sessionId] = useState(() => `icm-intake-${Date.now()}`);
  return (
    <DialogFrame isOpen={isOpen} onOpenChange={(open) => { if (!open) onClose(); }} size="full" className="h-full gap-0 p-0">
      <DialogHeader
        title="Assisted intake"
        description={
          appliedWorkflow
            ? `Break down a PRD or request into atomic work items for ${workspaceId} (${appliedWorkflow.name}).`
            : `Workspace ${workspaceId} has no workflow assigned yet.`
        }
        className="border-b border-line px-5 py-3"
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
              if (!isTool(call.name, "icm_propose_work_items")) return null;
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
      <DialogFooter className="border-t border-line px-5 py-2.5">
        <div className="me-auto flex items-center gap-1.5 text-caption font-normal text-ink-soft">
          <RiChat3Line aria-hidden className="size-3.5 text-ink-soft" />
          <span>Agent proposals appear inline for review before anything is created.</span>
        </div>
        <Button variant="secondary" size="small" onPress={onClose}>Close</Button>
      </DialogFooter>
    </DialogFrame>
  );
}
