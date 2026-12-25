import { useState } from "react";
import { BoundaryBadge } from "../../designer/ContextPreviewModal";
import { Choice, ErrorNotice, readable } from "../../fields";
import type { AutomationCapability } from "../../types";
import { ActionError, ActorFields } from "../runActions";
import { Button } from "@/ds/Button";
import { DialogBody, DialogFooter, DialogFrame, DialogHeader } from "@/ds/Dialog";
import { TextField } from "@/ds/TextField";
import type { Step } from "./useStep";

/** The step's recorded result and approvals, and every action with its technical options. */
export function PanelActions({ step }: { step: Step }) {
  const { action, actor, actors, digest, execution, isAwaitingApproval, node } = step;
  const [comment, setComment] = useState("");
  const [isRevising, setRevising] = useState(false);
  const { busy } = action;
  const completion = useCompletion(step);

  return (
    <div className="flex flex-col gap-4">
      <ActorFields actors={actors} actor={actor} showRole roles={node.governance.approver_roles} disabled={busy} />
      <RecordedResult step={step} />
      {digest && <p className="break-all text-compact font-normal">Candidate digest: <code>{digest}</code></p>}
      <Approvals step={step} />
      {execution.status === "running" && <>
        {node.profile === "automation" && node.automation && <AutomationRunner step={step} automation={node.automation} />}
        {completion.fields}
      </>}
      {isAwaitingApproval && <p className="text-compact font-normal text-ink-soft">
        Approve this step from its stage page, where the submitted documents are shown.
      </p>}
      {isAwaitingApproval && <TextField label="Approval comment" size="small" rows={2} value={comment} onChange={setComment} />}
      <div className="flex flex-wrap gap-2">
        {step.isStartable && (
          <Button variant="primary" size="small" isDisabled={busy} onPress={() => void step.start()}>Start Node</Button>
        )}
        {execution.status === "running" && (
          <Button variant="primary" size="small" isDisabled={busy} onPress={() => completion.submit()}>Complete Node</Button>
        )}
        {execution.status === "running" && node.id === "triage" && (
          <Button size="small" variant="secondary" isDisabled={busy} onPress={() => completion.submit("bypass")}>
            Fast-Track (Bypass)
          </Button>
        )}
        {isAwaitingApproval && (
          <Button
            variant="secondary"
            size="small"
            isDisabled={busy || !step.canDecide}
            onPress={() => void step.decide({ decision: "rejected" }, comment)}
          >Reject</Button>
        )}
        {(execution.status === "failed" || execution.status === "blocked") && (
          <Button variant="secondary" size="small" isDisabled={busy} onPress={() => void step.retry()}>Retry</Button>
        )}
        {step.revisionTargets.length > 0 && (
          <Button variant="secondary" size="small" isDisabled={busy} onPress={() => setRevising(true)}>Request Revision</Button>
        )}
      </div>
      <RevisionDialog step={step} comment={comment} isOpen={isRevising} onClose={() => setRevising(false)} />
    </div>
  );
}

function RecordedResult({ step }: { step: Step }) {
  const { result } = step.execution;
  if (!result) return null;
  return (
    <section className="flex flex-col gap-2 rounded-card border border-line p-3">
      <h3 className="text-heading">Recorded Result</h3>
      <p className="text-compact font-normal">Outcome: {result.outcome || "—"}</p>
      {result.summary && <p className="whitespace-pre-wrap text-compact font-normal">{result.summary}</p>}
      <pre className="whitespace-pre-wrap break-all font-mono text-caption font-normal">{JSON.stringify(result.data, null, 2)}</pre>
    </section>
  );
}

function Approvals({ step }: { step: Step }) {
  const { approvals } = step.execution;
  if (!approvals.length) return null;
  return (
    <ul className="flex flex-col gap-2 text-compact font-normal">
      {approvals.map((approval, index) => (
        <li key={index} className="flex flex-wrap items-center gap-2">
          <BoundaryBadge level={approval.authority_enforcement} />
          <span>{readable(approval.decision.decision)} · {approval.actor_id} ({approval.actor_role})</span>
          {approval.comment && <span className="text-ink-soft">{approval.comment}</span>}
        </li>
      ))}
    </ul>
  );
}

function AutomationRunner({ step, automation }: { step: Step; automation: AutomationCapability }) {
  const [output, setOutput] = useState<string | null>(null);
  return <>
    <div className="flex flex-col gap-2 rounded-card border border-line bg-ground p-3">
      <p className="text-compact font-normal text-ink-soft">
        Ready to run configured automation capability ({automation.kind === "verify_target" ? `verify ${automation.repo}` : automation.command_id}).
      </p>
      <Button
        variant="primary"
        size="small"
        className="self-start"
        isDisabled={step.action.busy}
        onPress={() => {
          setOutput(null);
          void step.runAutomation(setOutput);
        }}
      >
        Run Automation
      </Button>
    </div>
    {output && (
      <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-card border border-line bg-ground p-3 font-mono text-caption font-normal">
        {output}
      </pre>
    )}
  </>;
}

function parseResultData(text: string): Record<string, unknown> | null {
  if (!text.trim()) return {};
  try {
    const data: unknown = JSON.parse(text);
    return data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/** The optional summary, outcome and data of a completion, and submitting them. */
function useCompletion(step: Step) {
  const [outcome, setOutcome] = useState("");
  const [data, setData] = useState("");
  const [summary, setSummary] = useState("");
  const [error, setError] = useState("");

  return {
    submit: (presetOutcome?: string) => {
      const parsed = parseResultData(data);
      setError(parsed ? "" : "Result data must be a JSON object.");
      if (!parsed) return;
      void step.complete({
        outcome: (presetOutcome ?? outcome).trim() || "done",
        data: parsed,
        summary: summary.trim(),
        role: step.actor.role.trim(),
      });
    },
    fields: <>
      <TextField label="Completion summary (optional)" size="small" rows={2} placeholder="Brief note on what was completed…" value={summary} onChange={setSummary} />
      <details className="rounded-card border border-line p-2.5">
        <summary className="cursor-pointer text-caption font-semibold text-ink-soft">Advanced outcome &amp; structured data</summary>
        <div className="mt-2 flex flex-col gap-2">
          <TextField label="Outcome key" size="small" placeholder="done (or bypass, pass, fail…)" value={outcome} onChange={setOutcome} />
          <TextField label="Structured result data (JSON object)" size="small" rows={3} placeholder="{}" value={data} onChange={setData} />
        </div>
      </details>
      {error && <ErrorNotice message={error} />}
    </>,
  };
}

/** Stays mounted while closed, so a reason typed before closing is still there when it opens again. */
function RevisionDialog({ step, comment, isOpen, onClose }: {
  step: Step; comment: string; isOpen: boolean; onClose: () => void;
}) {
  const { action, actor, actors, isAwaitingApproval, node, revisionTargets } = step;
  const [targetId, setTargetId] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  if (!isOpen) return null;
  return (
    <DialogFrame isOpen onOpenChange={(open) => { if (!open && !action.busy) onClose(); }} size="small">
      <DialogHeader title="Request Revision" description="Rewinding starts a new epoch and supersedes affected node attempts." />
      <DialogBody className="flex flex-col gap-3">
        <ActionError error={action.error} busy={action.busy} refresh={() => void action.reload()} />
        <Choice label="Rewind target" value={targetId} options={revisionTargets.map(({ id, name }) => [id, name])} onChange={setTargetId} />
        <ActorFields actors={actors} actor={actor} showRole={isAwaitingApproval} roles={node.governance.approver_roles} disabled={action.busy} />
        <TextField label="Revision reason" size="small" rows={3} value={reason} onChange={setReason} />
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" isDisabled={action.busy} onPress={onClose}>Cancel</Button>
        <Button
          variant="primary"
          isDisabled={action.busy || !targetId || !reason.trim() || !step.canSendBack}
          onPress={async () => { if (targetId && await step.sendBack({ targetId, reason, comment })) onClose(); }}
        >Request Revision</Button>
      </DialogFooter>
    </DialogFrame>
  );
}
