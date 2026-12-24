import { useAgentModels } from "../../components/AgentSettings";
import { ModelSelector } from "../../components/ModelSelector";
import type { AgentProfile } from "../../types";
import type { ChangeDraft } from "./settingsDraft";

interface DefaultModelProps {
  agent: AgentProfile;
  labelId: string;
  onChange: ChangeDraft;
  isDisabled: boolean;
}

/** The model and thinking level of the default agent. */
export function DefaultModel({ agent, labelId, onChange, isDisabled }: DefaultModelProps) {
  const { models, loadingModels } = useAgentModels(agent.agent);
  const set = (change: Partial<AgentProfile>) =>
    onChange(({ execution }) => ({ execution: { ...execution, default_agent: { ...execution.default_agent, ...change } } }));
  return (
    <ModelSelector
      aria-labelledby={labelId}
      currentModel={agent.model ?? null}
      availableModels={models}
      thinkingLevel={agent.thinking_level ?? null}
      loading={loadingModels}
      defaultLabel="Agent default"
      placement="bottom start"
      triggerVariant="field"
      triggerClassName="h-10 w-full max-w-none"
      disabled={isDisabled}
      onChangeModel={(model) => set({ model })}
      onChangeThinkingLevel={(level) => set({ thinking_level: level })}
      onSelectDefault={() => set({ model: null, thinking_level: null })}
    />
  );
}
