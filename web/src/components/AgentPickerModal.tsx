import { Button } from "@/components/base/buttons/button";
import { ButtonGroup, ButtonGroupItem } from "@/components/base/buttons/button-group";
import { Modal, ModalBody, ModalHeader } from "@/components/base/modal/modal";
import { AgentIcon } from "./AgentIcon";
import type { AgentSetting, SessionMode } from "../types";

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
    <Modal isOpen={isOpen} size="sm" onOpenChange={(open) => { if (!open) onClose(); }}>
      <ModalHeader title="Choose an agent" />
      <ModalBody className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-caption-1-medium text-text-secondary">Mode</span>
          <ButtonGroup size="small" aria-label="Session mode">
            <ButtonGroupItem
              size="small"
              selected={preferredMode === "chat"}
              onClick={() => setPreferredMode("chat")}
            >
              Chat
            </ButtonGroupItem>
            <ButtonGroupItem
              size="small"
              selected={preferredMode === "terminal"}
              onClick={() => setPreferredMode("terminal")}
            >
              Terminal
            </ButtonGroupItem>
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
                onClick={() => onSelectRunner(option)}
              >
                <AgentIcon runner={option} size={16} />
                <span className="flex min-w-0 flex-col items-start">
                  <span>{agentLabel(option)}</span>
                  {savedModel && (
                    <span className="max-w-28 truncate font-mono text-caption-2-medium text-text-tertiary">
                      {savedModel}
                    </span>
                  )}
                </span>
              </Button>
            );
          })}
        </div>
      </ModalBody>
    </Modal>
  );
}
