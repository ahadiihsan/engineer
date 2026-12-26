import { useState } from "react";
import { Choice } from "../../fields";
import { ActionError, ActorFields } from "../runActions";
import { Button } from "@/ds/Button";
import { DialogBody, DialogFooter, DialogFrame, DialogHeader } from "@/ds/Dialog";
import { TextField } from "@/ds/TextField";
import type { Step } from "./useStep";

export function SendBackDialog({ step, comment, asksActor, onClose }: {
  step: Step;
  /** The review comment, recorded with the decision when a submission is sent back. */
  comment: string;
  asksActor: boolean;
  onClose: () => void;
}) {
  const { action, node, revisionTargets, isAwaitingApproval, isApproverKnown } = step;
  const [targetId, setTargetId] = useState(revisionTargets[0]?.id ?? null);
  const [reason, setReason] = useState("");
  return (
    <DialogFrame isOpen onOpenChange={(open) => { if (!open && !action.busy) onClose(); }} size="small">
      <DialogHeader
        title={`Send back from ${node.name}`}
        description="Choose an earlier step to revise. Downstream steps will rerun once updated."
      />
      <DialogBody className="flex flex-col gap-3">
        <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
        <Choice
          label="Send back to"
          value={targetId}
          options={revisionTargets.map(({ id, name }) => [id, name])}
          onChange={setTargetId}
          disabled={action.busy}
        />
        <TextField
          label="What needs to change?"
          size="small"
          rows={3}
          value={reason}
          onChange={setReason}
          isDisabled={action.busy}
        />
        {(asksActor || (isAwaitingApproval && !isApproverKnown)) && (
          <ActorFields
            actors={step.actors}
            actor={step.actor}
            showRole={isAwaitingApproval}
            roles={isAwaitingApproval ? node.governance.approver_roles : undefined}
            disabled={action.busy}
          />
        )}
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" isDisabled={action.busy} onPress={onClose}>Cancel</Button>
        <Button
          variant="primary"
          isDisabled={action.busy || !targetId || !reason.trim() || !step.canSendBack}
          onPress={async () => { if (targetId && await step.sendBack({ targetId, reason, comment })) onClose(); }}
        >
          Send back
        </Button>
      </DialogFooter>
    </DialogFrame>
  );
}
