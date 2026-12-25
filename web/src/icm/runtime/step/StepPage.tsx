import { useMemo, useState } from "react";
import { RiFileTextLine } from "@remixicon/react";
import type { NodeDef } from "../../types";
import { ActionError, latestExecutions } from "../runActions";
import { NodeStatus } from "../RunGraphCanvas";
import { participantLabel, stepAccess } from "./access";
import { DocumentCard } from "./DocumentCard";
import type { DraftStore } from "./drafts";
import type { RewindPrompt } from "./parityPrompt";
import { findDownstreamActiveNode } from "./routes";
import { SendBackDialog } from "./SendBackDialog";
import { EmptyStepActions } from "./StepButtons";
import { ReviewFooter, StepFooter } from "./StepFooter";
import { ShieldNotice, SkippedNotice } from "./StepNotices";
import { ReviewHistory, StepChecklist, StepConversation } from "./StepSections";
import { TrunkIntegration } from "./TrunkIntegration";
import type { Step } from "./useStep";
import { useStepDocuments } from "./useStepDocuments";

export interface StepPageProps extends DraftStore {
  onOpenAgent?: () => void;
  /** Opens the session of the step that holds the work, with a question about changing this one. */
  onRequestRewindPrompt?: (holder: NodeDef, target: NodeDef, prompt?: RewindPrompt) => void;
}

/** A step as the place to work: its documents, checklist, conversation and the next action. */
export function StepPage({ step, onOpenDetails, onOpenAgent, onRequestRewindPrompt, draft, onDraftChange }: StepPageProps & {
  step: Step;
  onOpenDetails: () => void;
}) {
  const { run, node, execution, action, context } = step;
  const [comment, setComment] = useState("");
  const [reply, setReply] = useState("");
  const [chosenOutcome, setChosenOutcome] = useState<string | null>(null);
  const [asksActor, setAsksActor] = useState(!step.actorId);
  const [isSendingBack, setSendingBack] = useState(false);

  const isCompleted = execution.status === "completed";
  const isSkipped = execution.status === "skipped";
  const downstream = useMemo(
    () => (isCompleted ? findDownstreamActiveNode(run, node.id, latestExecutions(run)) : null),
    [isCompleted, run, node.id],
  );
  const access = stepAccess({ node, status: execution.status, downstream, canPropose: Boolean(onRequestRewindPrompt) });
  const documents = useStepDocuments(step, {
    draft,
    onDraftChange,
    editRoute: access.editRoute,
    proposeEdit: (prompt) => { if (downstream) onRequestRewindPrompt?.(downstream, node, prompt(downstream)); },
  });
  const label = participantLabel(node);
  const isDelivery = node.id === "delivery" || node.board_group?.trim().toLowerCase() === "delivery";
  const hasConversation = execution.status === "waiting_human" || Boolean(context?.decisions?.trim());
  const footer = { step, onSendBack: () => setSendingBack(true), onOpenDetails };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface">
      <div className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-line bg-surface px-4 sm:px-5">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="truncate text-label font-semibold text-ink">{node.name}</h3>
          <NodeStatus execution={execution} />
          {label && <span className="hidden truncate text-micro font-normal text-ink-soft sm:inline">{label}</span>}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
        <div className="flex w-full flex-col gap-5">
          <ActionError error={action.error ?? step.contextError} busy={action.busy} refresh={() => void action.reload()} />
          {execution.blocked_reason && (
            <div className="rounded-card bg-fail/8 px-4 py-3 text-compact font-normal text-fail">
              {execution.blocked_reason}
            </div>
          )}
          {isSkipped && <SkippedNotice />}
          {access.isShielded && (
            <ShieldNotice
              step={step}
              downstream={downstream}
              onAskRewind={downstream && onRequestRewindPrompt ? () => onRequestRewindPrompt(downstream, node) : undefined}
            />
          )}
          {!isSkipped && (documents.documents.length > 0 ? (
            <div className="flex flex-col gap-3">
              {documents.documents.map((document) => (
                <DocumentCard key={document.path} step={step} documents={documents} document={document} onOpenAgent={onOpenAgent} />
              ))}
            </div>
          ) : <NoDocuments step={step} onOpenAgent={onOpenAgent} />)}
          {!isSkipped && execution.internal_tasks.length > 0 && <StepChecklist step={step} canTick={access.canTickChecklist} />}
          {!isSkipped && hasConversation && (
            <StepConversation step={step} asksActor={asksActor} reply={reply} onReplyChange={setReply} />
          )}
          {!isSkipped && isDelivery && Object.keys(run.execution_state.trunks).length > 0 && <TrunkIntegration step={step} />}
          {execution.approvals.length > 0 && <ReviewHistory approvals={execution.approvals} />}
        </div>
      </div>

      {!isSkipped && (step.isAwaitingApproval ? (
        <ReviewFooter
          {...footer}
          documents={documents}
          asksActor={asksActor}
          onAskActor={() => setAsksActor(true)}
          comment={comment}
          onCommentChange={setComment}
        />
      ) : <StepFooter {...footer} chosenOutcome={chosenOutcome} onChooseOutcome={setChosenOutcome} />)}

      {isSendingBack && (
        <SendBackDialog step={step} comment={comment} asksActor={asksActor} onClose={() => setSendingBack(false)} />
      )}
    </div>
  );
}

function NoDocuments({ step, onOpenAgent }: { step: Step; onOpenAgent?: () => void }) {
  return (
    <section className="flex flex-col items-center gap-3 rounded-card border border-dashed border-line-strong bg-ground/40 px-6 py-10 text-center">
      <RiFileTextLine aria-hidden className="size-6 text-ink-soft" />
      <div className="flex flex-col gap-1">
        <p className="text-label text-ink">{step.isStartable ? "Ready to start" : "No deliverables declared"}</p>
        <p className="max-w-sm text-compact font-normal text-ink-soft">
          {step.node.description || (step.isStartable
            ? "Start this step to begin or open the session."
            : "This step has no declared output artifacts.")}
        </p>
      </div>
      <EmptyStepActions step={step} onOpenAgent={onOpenAgent} />
    </section>
  );
}
