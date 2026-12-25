import * as icmApi from "../../api";
import { IcmLiveChatPanel } from "../IcmLiveChatPanel";
import { Button } from "@/ds/Button";
import type { Step } from "./useStep";

export function PanelChat({ step, canChat }: { step: Step; canChat: boolean }) {
  const { workspaceId, run, node, execution, query, action } = step;
  if (!canChat) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-compact font-normal text-ink-soft">
          Start this node to launch a fresh, context-bounded agent session.
        </p>
        {step.isStartable && (
          <Button variant="primary" size="small" isDisabled={action.busy} onPress={() => void step.start()}>
            Start Node &amp; Open Chat
          </Button>
        )}
      </div>
    );
  }
  return (
    <IcmLiveChatPanel
      key={`${run.id}:${node.id}:${execution.attempt}`}
      workspace={workspaceId}
      itemId={run.work_item_id}
      sessionId={`${run.id}:${node.id}:attempt-${execution.attempt}`}
      wsUrl={icmApi.nodeChatWsUrl(workspaceId, run.id, node.id, query)}
      suggestions={[
        { label: "Start work on this node", prompt: `Inspect the mounted context and begin work on "${node.name}". Produce the required output artifacts and let me know when ready.` },
        { label: "Summarize mounted context", prompt: "Summarize what context and upstream artifacts are mounted for this node, and flag any gaps or open questions." },
      ]}
      onTurnFinished={() => void action.reload()}
    />
  );
}
