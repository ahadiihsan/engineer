import { AgentIcon } from "./AgentIcon";
import type { AgentSetting, SessionMode } from "../types";
import { Button } from "@/ds/Button";
import { ButtonGroup, GroupButton } from "@/ds/ButtonGroup";
import { DialogBody, DialogFrame, DialogHeader } from "@/ds/Dialog";

export function AgentPickerModal({
  isOpen,
  onClose,
  preferredMode,
  setPreferredMode,
  visibleRunners,
  agentSettings,
  supportsChatMode,
  getSavedRunnerModel,
  agentLabel,
  onSelectRunner,
}: {
  isOpen: boolean;
  onClose: () => void;
  preferredMode: SessionMode;
  setPreferredMode: (mode: SessionMode) => void;
  visibleRunners: string[];
  agentSettings: AgentSetting[] | null;
  supportsChatMode: (runner: string) => boolean;
  getSavedRunnerModel: (runner: string) => string | null;
  agentLabel: (runner: string) => string;
  onSelectRunner: (runner: string) => void;
}) {
  return (
    <DialogFrame isOpen={isOpen} size="small" onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogHeader title="Choose an agent" />
      <DialogBody className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-caption text-ink-soft">Mode</span>
          <ButtonGroup label="Session mode">
            <GroupButton
              isSelected={preferredMode === "chat"}
              onPress={() => setPreferredMode("chat")}
            >
              Chat
            </GroupButton>
            <GroupButton
              isSelected={preferredMode === "terminal"}
              onPress={() => setPreferredMode("terminal")}
            >
              Terminal
            </GroupButton>
          </ButtonGroup>
        </div>
        <div className="grid grid-cols-2 gap-2">
          {visibleRunners.map((option) => {
            const configuredDefault = agentSettings?.find((a) => a.id === option)?.default_model ?? null;
            const savedModel = preferredMode === "chat" && supportsChatMode(option)
              ? (configuredDefault || getSavedRunnerModel(option))
              : null;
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
