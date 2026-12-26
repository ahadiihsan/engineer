import { useMemo } from "react";
import { RiArrowRightLine, RiCheckLine, RiCloseLine, RiInformationLine, RiRefreshLine } from "@remixicon/react";
import { Choice, readable } from "../../fields";
import { ActorFields } from "../runActions";
import { Button } from "@/ds/Button";
import { Tag } from "@/ds/Tag";
import { decisionOutcomes } from "./routes";
import { SendBackButton, StartStepButton } from "./StepButtons";
import type { Step } from "./useStep";
import type { StepDocuments } from "./useStepDocuments";

interface FooterProps {
  step: Step;
  onSendBack: () => void;
  onOpenDetails: () => void;
}

function DetailsButton({ onPress }: { onPress: () => void }) {
  return (
    <button
      type="button"
      onClick={onPress}
      className="inline-flex cursor-pointer items-center gap-1.5 rounded-control px-2 py-1 text-caption text-ink-soft transition-colors hover:bg-ground hover:text-ink"
    >
      <RiInformationLine aria-hidden className="size-3.5" />
      <span>Technical details</span>
    </button>
  );
}

interface OutcomeProps {
  /** The outcome chosen for this step, or null while the first one stands. */
  chosenOutcome: string | null;
  onChooseOutcome: (outcome: string) => void;
}

export function StepFooter({ step, onSendBack, onOpenDetails, onStarted, isWorkOpen, next, ...outcome }: FooterProps & OutcomeProps & {
  /** Leads to where the work of the started step goes on. */
  onStarted?: () => void;
  /** There is work left that finishes the step, so completing it by hand is not the next thing to do. */
  isWorkOpen: boolean;
  /** What to go on with once this step is done. */
  next?: { label: string; onOpen: () => void } | null;
}) {
  const { status } = step.execution;
  return (
    <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-line bg-surface px-5 py-3">
      <DetailsButton onPress={onOpenDetails} />
      <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
        {status === "running" && <CompleteActions step={step} onSendBack={onSendBack} isWorkOpen={isWorkOpen} {...outcome} />}
        {step.isStartable && <StartStepButton step={step} onStarted={onStarted} />}
        {status === "completed" && (
          <>
            <span className="inline-flex items-center gap-1.5 text-compact text-ink">
              <RiCheckLine aria-hidden className="size-4" />
              Completed
            </span>
            <SendBackButton step={step} onPress={onSendBack} />
            {next && (
              <Button variant="primary" size="small" trailingIcon={RiArrowRightLine} onPress={next.onOpen}>{next.label}</Button>
            )}
          </>
        )}
      </div>
    </footer>
  );
}

function CompleteActions({ step, onSendBack, isWorkOpen, chosenOutcome, onChooseOutcome }: OutcomeProps & {
  step: Step;
  isWorkOpen: boolean;
  onSendBack: () => void;
}) {
  const outcomes = useMemo(() => decisionOutcomes(step.run, step.node), [step.run, step.node]);
  const outcome = chosenOutcome ?? outcomes[0];
  const { busy } = step.action;
  return (
    <>
      {outcomes.length > 0 && (
        <div className="w-40">
          <Choice
            label="Outcome"
            isLabelHidden
            value={outcome}
            options={outcomes.map((option) => [option, readable(option)])}
            onChange={onChooseOutcome}
            disabled={busy}
          />
        </div>
      )}
      <SendBackButton step={step} onPress={onSendBack} />
      <Button
        variant={isWorkOpen ? "secondary" : "primary"}
        size="small"
        icon={RiCheckLine}
        isDisabled={busy}
        onPress={() => void step.complete({ outcome: outcome ?? "done" })}
      >
        Mark complete
      </Button>
    </>
  );
}

function reviewHint(step: Step, { review, editingPath }: StepDocuments): string {
  if (review.hasChanged) return "A deliverable changed after it was submitted. Submit it again to review the new version.";
  if (editingPath !== null) return "Switch the open editor to Preview to see the submitted version.";
  if (review.hasFailed) return "A deliverable could not be loaded, so it cannot be approved yet.";
  if (step.digest && !review.isReady) return "Loading the submitted version…";
  return "Review the deliverable above and approve to advance the workflow.";
}

/** The decision on a submission. It can be approved only while exactly that version is on screen. */
export function ReviewFooter({ step, documents, asksActor, onAskActor, comment, onCommentChange, onSendBack, onOpenDetails }: FooterProps & {
  documents: StepDocuments;
  asksActor: boolean;
  onAskActor: () => void;
  comment: string;
  onCommentChange: (comment: string) => void;
}) {
  const { action, actorId, actorRole, isApproverKnown, execution, canDecide } = step;
  const { review } = documents;

  async function decide(decision: "approved" | "rejected") {
    if (decision === "approved" && !review.isReady) return;
    if (await step.decide({ decision }, comment)) onCommentChange("");
  }

  return (
    <footer className="flex shrink-0 flex-col gap-3 border-t border-line bg-surface px-5 py-3.5">
      <div className="flex flex-col gap-0.5">
        <div className="flex items-center gap-2">
          <h3 className="text-compact font-semibold text-ink">Review &amp; Approval</h3>
          <Tag tone="strong">Action required</Tag>
        </div>
        <p className="text-caption font-normal text-ink-soft">
          {reviewHint(step, documents)}
          {isApproverKnown && !asksActor && (
            <>
              {` Recorded as ${actorId}${actorRole ? ` (${actorRole})` : ""}. `}
              <button type="button" className="cursor-pointer underline" onClick={onAskActor}>Change</button>
            </>
          )}
        </p>
      </div>
      {(asksActor || !isApproverKnown) && (
        <ActorFields actors={step.actors} actor={step.actor} showRole roles={step.node.governance.approver_roles} disabled={action.busy} />
      )}
      <textarea
        rows={2}
        placeholder="Add optional review comment or reason…"
        aria-label="Approval comment"
        value={comment}
        onChange={(event) => onCommentChange(event.target.value)}
        disabled={action.busy}
        className="w-full resize-none rounded-control border border-line-strong bg-surface px-3 py-2 text-compact font-normal text-ink placeholder:text-ink-soft outline-none focus:border-ink/50 focus:ring-2 focus:ring-ink"
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <DetailsButton onPress={onOpenDetails} />
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            size="small"
            variant="secondary"
            icon={RiCloseLine}
            isDisabled={action.busy || !canDecide}
            onPress={() => void decide("rejected")}
          >
            Reject
          </Button>
          <SendBackButton step={step} onPress={onSendBack} />
          {review.hasChanged && (
            <Button
              size="small"
              variant="secondary"
              icon={RiRefreshLine}
              isDisabled={action.busy}
              onPress={() => void step.complete({
                outcome: execution.result?.outcome ?? "done",
                data: execution.result?.data,
                summary: execution.result?.summary,
              })}
            >
              Submit again
            </Button>
          )}
          <Button
            variant="primary"
            size="small"
            icon={RiCheckLine}
            isDisabled={action.busy || !review.isReady || !isApproverKnown}
            onPress={() => void decide("approved")}
          >
            Approve
          </Button>
        </div>
      </div>
    </footer>
  );
}
