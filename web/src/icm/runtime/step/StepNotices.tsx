import { RiArrowGoBackLine, RiLockLine, RiRefreshLine } from "@remixicon/react";
import type { NodeDef } from "../../types";
import { Button } from "@/ds/Button";
import type { Step } from "./useStep";

export function SkippedNotice() {
  return (
    <div className="rounded-card border border-dashed border-line-strong bg-ground/60 px-5 py-8 text-center">
      <p className="text-label text-ink">This step was skipped</p>
      <p className="mt-1 text-compact font-normal text-ink-soft">
        The workflow took another path for this work item.
      </p>
    </div>
  );
}

function shieldReason({ node, execution, revisionTargets }: Step, downstream: NodeDef | null, isOver: boolean): string {
  if (execution.status === "awaiting_approval") {
    return `Nobody can change this while it waits for approval. ${revisionTargets.length ? "Send it back or reject it" : "Reject it"} to have it changed.`;
  }
  if (execution.status === "failed") {
    return "This attempt failed, so its documents are kept as they are. Retry the step to work on them again.";
  }
  if (downstream) {
    return `${downstream.name} already builds on this. To change ${node.name}, ask the agent of ${downstream.name} to go back to it.`;
  }
  if (isOver) {
    return `The workflow has ended, so this step stays as it is.${revisionTargets.length ? " To change something, send it back to an earlier step." : ""}`;
  }
  return "This step is completed. Reopen it to make changes.";
}

/** Says why the documents cannot be changed right now, and offers the way to change them. */
export function ShieldNotice({ step, downstream, isOver, onAskRewind }: {
  step: Step;
  downstream: NodeDef | null;
  /** Whether the work went from here to the end of the workflow. */
  isOver: boolean;
  onAskRewind?: () => void;
}) {
  const { status } = step.execution;
  const { busy } = step.action;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-line bg-ground/70 px-4 py-3 text-compact font-normal text-ink-soft">
      <div className="flex min-w-0 flex-1 basis-48 items-start gap-2">
        <RiLockLine aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-soft" />
        <p className="min-w-0">{shieldReason(step, downstream, isOver)}</p>
      </div>
      {status === "failed" && (
        <Button size="small" variant="secondary" icon={RiRefreshLine} isDisabled={busy} onPress={() => void step.retry()}>
          Retry step
        </Button>
      )}
      {status === "completed" && !downstream && !isOver && (
        <Button size="small" variant="secondary" icon={RiRefreshLine} isDisabled={busy} onPress={() => void step.reopen()}>
          Reopen step
        </Button>
      )}
      {status === "completed" && downstream && onAskRewind && (
        <Button size="small" variant="secondary" icon={RiArrowGoBackLine} onPress={onAskRewind}>
          Ask {downstream.name} to rewind
        </Button>
      )}
    </div>
  );
}
