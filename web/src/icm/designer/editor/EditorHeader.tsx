import {
  RiArrowLeftLine,
  RiCheckLine,
  RiEditLine,
  RiErrorWarningLine,
} from "@remixicon/react";
import { Button } from "@/ds/Button";
import { Tag } from "@/ds/Tag";
import { cx } from "@/ds/cx";
import type { WorkflowDraft } from "./useWorkflowDraft";

/** The status of the draft and the buttons to validate, save and publish it. */
function DraftActions({ workflow }: { workflow: WorkflowDraft }) {
  const { dirty, latestVersion, busy, error, notice, validation, issues, errorCount, issuesVisible } = workflow;
  const nextVersion = latestVersion + 1;

  return (
    <div className="ms-auto flex shrink-0 items-center gap-2">
      {notice && !error && (
        <span role="status" className="inline-flex items-center gap-1 text-caption text-ink">
          <RiCheckLine aria-hidden className="size-3.5" />
          {notice}
        </span>
      )}
      {validation && !issuesVisible && issues.length > 0 && (
        <button
          type="button"
          onClick={() => workflow.setIssuesVisible(true)}
          className={cx(
            "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-control border px-2.5 text-caption font-semibold transition-colors duration-150",
            "outline-none focus-visible:ring-2 focus-visible:ring-ink",
            errorCount > 0
              ? "border-fail bg-fail/8 text-fail"
              : "border-line bg-ink/6 text-ink",
          )}
        >
          <RiErrorWarningLine aria-hidden className="size-3.5" />
          {issues.length}
        </button>
      )}
      <Button
        variant="secondary"
        size="small"
        isDisabled={busy}
          onPress={workflow.validateDraft}
      >
        Validate
      </Button>
      <Button
        variant="secondary"
        size="small"
        isDisabled={busy || !dirty}
          onPress={workflow.saveDraft}
      >
        Save draft
      </Button>
      <Button
        variant="primary"
        size="small"
        isDisabled={busy || validation?.valid === false}
          onPress={workflow.publishDraft}
      >
        Publish v{nextVersion}
      </Button>
    </div>
  );
}

export function EditorHeader({ workspaceId, workflow, onBack, onEditDetails }: {
  workspaceId: string;
  workflow: WorkflowDraft;
  onBack: () => void;
  onEditDetails: () => void;
}) {
  const { draft, dirty, latestVersion, busy } = workflow;
  const isGlobal = draft.scope === "global";
  const scopeMeta = `${isGlobal ? "Global" : workspaceId} · ${latestVersion > 0 ? `v${latestVersion}` : "Draft only"}`;

  return (
    <header className="flex min-h-14 shrink-0 items-center gap-3 border-b border-line bg-surface px-4 py-2">
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <button
          type="button"
          disabled={busy}
          onClick={onBack}
          aria-label="Back to workflows"
          className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-control px-2 text-compact text-ink-soft transition-colors duration-150 hover:bg-ground hover:text-ink outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:cursor-not-allowed disabled:opacity-50"
        >
          <RiArrowLeftLine aria-hidden className="size-4 rtl:rotate-180" />
          <span>Workflows</span>
        </button>

        <span aria-hidden className="h-5 w-px shrink-0 bg-line" />

        <div className="flex min-w-0 flex-1 items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onEditDetails}
            aria-label={`Edit details for ${draft.name}`}
            title={draft.description ? `${draft.name} — ${draft.description}` : "Edit workflow details"}
            className="group inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-control px-1.5 py-1 text-start transition-colors duration-150 hover:bg-ground outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:cursor-not-allowed disabled:opacity-60"
          >
            <h2 className="truncate text-heading text-ink">{draft.name}</h2>
            <RiEditLine aria-hidden className="size-3.5 shrink-0 text-ink-soft transition-colors duration-150 group-hover:text-ink" />
          </button>

          <span className="inline-flex shrink-0 items-center rounded-full bg-ground px-2.5 py-0.5 text-caption text-ink-soft">
            {scopeMeta}
          </span>

          {dirty && (
            <Tag tone="strong" className="rounded-full px-2.5 py-0.5">
              Unsaved
            </Tag>
          )}
        </div>
      </div>

      <DraftActions workflow={workflow} />
    </header>
  );
}
