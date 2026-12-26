import { AgentIcon } from "./AgentIcon";
import type { AgentSetting } from "../types";
import { Button } from "@/ds/Button";
import { DialogBody, DialogFrame, DialogHeader } from "@/ds/Dialog";

export function AgentPickerModal({
  isOpen,
  onClose,
  visibleRunners,
  agentSettings,
  getSavedRunnerModel,
  agentLabel,
  onSelectRunner,
}: {
  isOpen: boolean;
  onClose: () => void;
  visibleRunners: string[];
  agentSettings: AgentSetting[] | null;
  getSavedRunnerModel: (runner: string) => string | null;
  agentLabel: (runner: string) => string;
  onSelectRunner: (runner: string) => void;
}) {
  return (
    <DialogFrame isOpen={isOpen} size="small" onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogHeader title="Choose an agent" />
      <DialogBody>
        {visibleRunners.length === 0 && (
          <p className="text-body text-ink-soft">No agent is ready to use. Install one or turn it on in the settings.</p>
        )}
        <div className="grid grid-cols-2 gap-2">
          {visibleRunners.map((option) => {
            const configuredDefault = agentSettings?.find((a) => a.id === option)?.default_model ?? null;
            const savedModel = configuredDefault || getSavedRunnerModel(option);
            return (
              <Button
                key={option}
                variant="secondary"
                size="medium"
                className="min-h-11 justify-start"
                onPress={() => onSelectRunner(option)}
              >
                <AgentIcon runner={option} size={16} />
                <span className="flex min-w-0 flex-col items-start">
                  <span>{agentLabel(option)}</span>
                  {savedModel && (
                    <span className="max-w-28 truncate font-mono text-micro text-ink-soft">
                      {savedModel}
                    </span>
                  )}
                </span>
              </Button>
            );
          })}
        </div>
      </DialogBody>
    </DialogFrame>
  );
}
