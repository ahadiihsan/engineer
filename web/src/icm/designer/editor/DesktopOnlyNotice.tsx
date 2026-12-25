import { RiArrowLeftLine, RiLayoutColumnLine } from "@remixicon/react";
import { Button } from "@/ds/Button";

/** Shows instead of the editor on screens too narrow for it. */
export function DesktopOnlyNotice({ onBack }: { onBack: () => void }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center lg:hidden">
      <div className="grid size-12 place-items-center rounded-panel bg-ground text-ink-soft">
        <RiLayoutColumnLine aria-hidden className="size-6" />
      </div>
      <div className="flex max-w-sm flex-col gap-1">
        <h2 className="text-title text-ink">Workflow Editor requires a desktop screen</h2>
        <p className="text-body text-ink-soft">
          Expand your browser window to at least 1024px wide to edit board columns and vertical workflow connections.
        </p>
      </div>
      <Button variant="secondary" icon={RiArrowLeftLine} onPress={onBack}>
        Back to workflows
      </Button>
    </div>
  );
}
