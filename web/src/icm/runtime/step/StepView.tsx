import { useState } from "react";
import { StepPage, type StepPageProps } from "./StepPage";
import { StepPanel } from "./StepPanel";
import { useStep, type StepInput } from "./useStep";

type StepViewProps = StepInput & (
  | ({ layout: "page" } & StepPageProps)
  | { layout: "panel"; onClose: () => void }
);

/**
 * One step of a run. The page is where it is worked on; the panel shows its technical details, over
 * the page or on its own for steps opened from the graph. Both act through the same [useStep].
 */
export function StepView(props: StepViewProps) {
  const step = useStep(props);
  const [isPanelOpen, setPanelOpen] = useState(false);
  if (props.layout === "panel") return <StepPanel step={step} onClose={props.onClose} />;
  return <>
    <StepPage
      step={step}
      onOpenDetails={() => {
        step.reloadContext();
        setPanelOpen(true);
      }}
      onOpenAgent={props.onOpenAgent}
      onRequestRewindPrompt={props.onRequestRewindPrompt}
      draft={props.draft}
      onDraftChange={props.onDraftChange}
    />
    {isPanelOpen && <StepPanel step={step} onClose={() => setPanelOpen(false)} />}
  </>;
}
