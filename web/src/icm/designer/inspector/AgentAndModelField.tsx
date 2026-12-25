import { AgentSelector, DEFAULT_CHAT_RUNNERS } from "../../../components/AgentSelector";
import { useAgentModels } from "../../../components/AgentSettings";
import { ModelSelector } from "../../../components/ModelSelector";
import { TipLabel } from "../../fields";
import type { ParticipantSpec, WorkspaceCatalogDto } from "../../types";

export function AgentAndModelField({
  participant,
  catalog,
  onChange,
}: {
  participant: Extract<ParticipantSpec, { kind: "agent" | "human_agent" }>;
  catalog?: WorkspaceCatalogDto | null;
  onChange: (next: ParticipantSpec) => void;
}) {
  const enabledRunners = (catalog?.agents ?? [])
    .filter((agent) => agent.enabled)
    .map((agent) => agent.id);
  const availableRunners = enabledRunners.length > 0 ? [...enabledRunners] : [...DEFAULT_CHAT_RUNNERS];
  if (catalog?.default_runner && !availableRunners.includes(catalog.default_runner)) {
    availableRunners.unshift(catalog.default_runner);
  }
  const effectiveRunner = participant.runner || catalog?.default_runner || availableRunners[0] || "claude";
  if (participant.runner && !availableRunners.includes(participant.runner)) {
    availableRunners.unshift(participant.runner);
  }
  const { models, loadingModels } = useAgentModels(effectiveRunner, true);
  const isDefaultRunner = !participant.runner;
  const defaultModelLabel = effectiveRunner === catalog?.default_runner && catalog?.default_model
    ? `Default (${catalog.default_model})`
    : "Runner default";

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-compact text-ink">
        <TipLabel
          text="Agent & model"
          tip="Select the coding agent runner and optional model override using the same selector as the chat composer."
        />
      </span>
      <div className="flex flex-wrap items-center gap-2 rounded-card border border-line bg-ground/45 p-2">
        <AgentSelector
          currentRunner={effectiveRunner}
          availableRunners={availableRunners}
          onChangeRunner={(runner) => onChange({ ...participant, runner, model: null, thinking_level: null })}
        />
        <ModelSelector
          currentModel={participant.model ?? null}
          availableModels={models}
          thinkingLevel={participant.thinking_level ?? null}
          loading={loadingModels}
          defaultLabel={defaultModelLabel}
          placement="top start"
          triggerClassName="max-w-full"
          onChangeModel={(model) => onChange({ ...participant, model })}
          onChangeThinkingLevel={(thinking_level) => onChange({ ...participant, thinking_level })}
          onSelectDefault={() => onChange({ ...participant, model: null, thinking_level: null })}
        />
      </div>
      <p className="text-micro font-normal text-ink-soft">
        {isDefaultRunner
          ? `Using workspace default runner (${effectiveRunner}). Pick an agent or model to override.`
          : participant.model
            ? "Overrides this runner’s default model for this step."
            : "Uses this runner’s default model."}
      </p>
    </div>
  );
}
