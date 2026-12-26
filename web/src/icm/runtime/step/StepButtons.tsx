import { RiArrowGoBackLine, RiPlayLine } from "@remixicon/react";
import { Button } from "@/ds/Button";
import type { Step } from "./useStep";

/** Starts the step, then leads to where its work goes on. */
export function StartStepButton({ step, onStarted }: { step: Step; onStarted?: () => void }) {
  async function start() {
    if (await step.start()) onStarted?.();
  }
  return (
    <Button variant="primary" size="small" icon={RiPlayLine} isDisabled={step.action.busy} onPress={() => void start()}>
      Start step
    </Button>
  );
}

/** Shown only when the step may go back to an earlier one. */
export function SendBackButton({ step, onPress }: { step: Step; onPress: () => void }) {
  if (!step.revisionTargets.length) return null;
  return (
    <Button size="small" variant="secondary" icon={RiArrowGoBackLine} isDisabled={step.action.busy} onPress={onPress}>
      Send back
    </Button>
  );
}

/** Leads from a step that has nothing to show yet to the agent that works on it, or answers questions about it. */
export function OpenAgentButton({ step, onOpenAgent }: { step: Step; onOpenAgent?: () => void }) {
  const { kind } = step.node.participant;
  if (step.execution.status !== "running" || kind === "system" || !onOpenAgent) return null;
  return (
    <Button size="small" variant={kind === "agent" ? "primary" : "secondary"} onPress={onOpenAgent}>
      {kind === "human" ? "Ask the agent" : "Open session"}
    </Button>
  );
}
