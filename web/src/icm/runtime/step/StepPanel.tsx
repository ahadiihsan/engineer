import { useState } from "react";
import { readable } from "../../fields";
import type { NodeExecStatus } from "../../types";
import { ActionError } from "../runActions";
import { NodeStatus } from "../RunGraphCanvas";
import { Button } from "@/ds/Button";
import { DialogFrame, DialogHeader } from "@/ds/Dialog";
import { Spinner } from "@/ds/Spinner";
import { Tabs, type TabItem } from "@/ds/Tabs";
import { Tag } from "@/ds/Tag";
import { PanelActions } from "./PanelActions";
import { PanelChat } from "./PanelChat";
import { DriftWarning, PanelContext } from "./PanelContext";
import { PanelWork } from "./PanelWork";
import type { Step } from "./useStep";

type PanelTab = "chat" | "work" | "actions" | "context";

const CHAT_STATUSES: ReadonlySet<NodeExecStatus> = new Set([
  "running", "waiting_human", "awaiting_approval", "completed", "failed",
]);

/** The versions of the step's policies that this run was pinned to. */
function pinnedPolicies({ run, node }: Step) {
  return node.context.policy_refs.flatMap((policy) => {
    const pins = Object.values(run.pinned_policies)
      .filter((pin) => pin.scope === policy.scope && pin.id === policy.id)
      .sort((a, b) => b.version - a.version);
    const pin = policy.version == null ? pins[0] : pins.find(({ version }) => version === policy.version);
    return pin ? [pin] : [];
  });
}

/** A step's technical side, over the page: its session, raw work, actions and resolved context. */
export function StepPanel({ step, onClose }: { step: Step; onClose: () => void }) {
  const { node, execution, action, context, contextError } = step;
  const hasAgent = node.participant.kind !== "system";
  const canChat = hasAgent && CHAT_STATUSES.has(execution.status);
  const [openTab, setOpenTab] = useState<PanelTab>(canChat ? "chat" : step.isAwaitingApproval ? "actions" : "work");

  const chatTab: TabItem<PanelTab> = { id: "chat", label: "Agent chat", keepsState: true, content: (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-3">
      <PanelChat step={step} canChat={canChat} />
    </div>
  ) };
  const tabs: TabItem<PanelTab>[] = [
    ...(hasAgent ? [chatTab] : []),
    { id: "work", label: "Work and artifacts", keepsState: true, content: (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-4">
        <PanelWork key={execution.attempt} step={step} />
      </div>
    ) },
    { id: "actions", label: "Actions and approval", keepsState: true, content: (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-4">
        <PanelActions key={execution.attempt} step={step} />
      </div>
    ) },
    { id: "context", label: "Context and inputs", content: (
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4">
        {context
          ? <PanelContext key={execution.attempt} step={step} context={context} />
          : <UnresolvedContext step={step} />}
      </div>
    ) },
  ];

  return (
    <DialogFrame
      isOpen
      onOpenChange={(open) => { if (!open && !action.busy) onClose(); }}
      size="large"
      placement="end"
    >
      <DialogHeader title={node.name} className="max-h-[40%] overflow-y-auto border-b border-line py-3" description={node.description || undefined}>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <NodeStatus execution={execution} />
          <Tag>{readable(node.profile)}</Tag>
          {step.isStartable && (
            <Button variant="primary" size="tiny" isDisabled={action.busy} onPress={() => void step.start()}>Start Node</Button>
          )}
        </div>
        <Provenance step={step} />
        <Reasons step={step} />
        <ActionError error={action.error ?? contextError} busy={action.busy} refresh={() => void action.reload()} />
      </DialogHeader>
      <Tabs label="Node details" tabs={tabs} value={openTab} onChange={setOpenTab} />
    </DialogFrame>
  );
}

function Provenance({ step }: { step: Step }) {
  const { run, execution } = step;
  const pinned = pinnedPolicies(step);
  return (
    <details className="mt-2 text-caption font-normal text-ink-soft">
      <summary className="cursor-pointer select-none">Audit &amp; Provenance (Attempt {execution.attempt} · Epoch {execution.epoch})</summary>
      <div className="mt-1.5 flex flex-col gap-1">
        <p className="break-all">{run.workflow.name} · {readable(run.workflow_scope)} v{run.workflow_version}</p>
        {!!pinned.length && <ul className="flex flex-wrap gap-1">
          {pinned.map((policy) => <li key={`${policy.scope}:${policy.id}:${policy.version}`}>
            <Tag tone="outline">{readable(policy.scope)} · {policy.id} v{policy.version}</Tag>
          </li>)}
        </ul>}
      </div>
    </details>
  );
}

function Reasons({ step }: { step: Step }) {
  const { blocked_reason, revision_reason, cancel_reason } = step.execution;
  if (!blocked_reason && !revision_reason && !cancel_reason) return null;
  return (
    <div className="mt-2 flex flex-col gap-1 rounded-card bg-ink/6 p-2 text-compact font-normal text-ink">
      {blocked_reason && <p>Blocked: {blocked_reason}</p>}
      {revision_reason && <p>Revision: {revision_reason}</p>}
      {cancel_reason && <p>{readable(cancel_reason)}</p>}
    </div>
  );
}

function UnresolvedContext({ step }: { step: Step }) {
  const { run, node, action, contextError } = step;
  const reload = () => void action.reload();
  return <>
    <DriftWarning
      drift={run.context_drift[node.id] ?? []}
      blocked={node.context.drift_policy === "block_until_refreshed"}
      onRefresh={reload}
      busy={action.busy}
    />
    {contextError
      ? <Button variant="secondary" size="small" onPress={reload}>Refresh Context</Button>
      : <Spinner size="small" label="Loading node context" />}
  </>;
}
