import { RiArrowGoBackLine, RiPlayLine } from "@remixicon/react";
import { Button } from "@/ds/Button";
import type { Step } from "./useStep";

export function StartStepButton({ step }: { step: Step }) {
  return (
    <Button variant="primary" size="small" icon={RiPlayLine} isDisabled={step.action.busy} onPress={() => void step.start()}>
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

/** What to do next in a step that has nothing to show yet. */
export function EmptyStepActions({ step, onOpenAgent }: { step: Step; onOpenAgent?: () => void }) {
  return (
    <div className="flex flex-wrap justify-center gap-2">
      {step.isStartable && <StartStepButton step={step} />}
      {step.execution.status === "running" && onOpenAgent && (
        <Button size="small" variant="secondary" onPress={onOpenAgent}>
          {step.node.participant.kind === "human" ? "Ask agent (Q&A)" : "Open session"}
        </Button>
      )}
    </div>
  );
}
