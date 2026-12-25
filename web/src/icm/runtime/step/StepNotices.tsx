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

function shieldReason({ node, execution }: Step, downstream: NodeDef | null): string {
  if (execution.status === "awaiting_approval") {
    return "Artifact is shielded while awaiting approval. Send back or reject to make changes.";
  }
  if (execution.status === "failed") {
    return "Artifact is shielded because this attempt failed. Retry to start a new editable attempt.";
  }
  if (downstream) {
    return `Passed by ${downstream.name}. To change ${node.name}, ask ${downstream.name}'s session to propose a rewind.`;
  }
  return "Artifact is shielded because this step is completed. Reopen to make changes.";
}

/** Says why the documents cannot be changed right now, and offers the way to change them. */
export function ShieldNotice({ step, downstream, onAskRewind }: {
  step: Step;
  downstream: NodeDef | null;
  onAskRewind?: () => void;
}) {
  const { status } = step.execution;
  const { busy } = step.action;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-line bg-ground/70 px-4 py-3 text-compact font-normal text-ink-soft">
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <RiLockLine aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-soft" />
        <p className="min-w-0">{shieldReason(step, downstream)}</p>
      </div>
      {status === "failed" && (
        <Button size="small" variant="secondary" icon={RiRefreshLine} isDisabled={busy} onPress={() => void step.retry()}>
          Retry step
        </Button>
      )}
      {status === "completed" && !downstream && (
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
