import { useId } from "react";
import { Select } from "@/ds/Select";
import { TextField } from "@/ds/TextField";
import { useAgentModels } from "../../components/AgentSettings";
import { ModelSelector } from "../../components/ModelSelector";
import type { AgentProfile, DevExecutionConfig, MergeStrategy } from "../../types";
import { SettingsSection } from "./SettingsSection";
import { parallelTasksError, type ChangeDraft, type SettingsDraft } from "./settingsDraft";

const AGENTS = [
  { id: "claude", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "agy", label: "Antigravity" },
  { id: "opencode", label: "OpenCode" },
  { id: "commandcode", label: "Command Code" },
];
const MERGE_STRATEGIES: { id: MergeStrategy; label: string }[] = [
  { id: "squash", label: "Squash into one commit" },
  { id: "rebase_ff", label: "Rebase, no merge commit" },
  { id: "merge", label: "Merge commit" },
];

interface ExecutionSectionProps {
  draft: SettingsDraft;
  onChange: ChangeDraft;
  isDisabled: boolean;
}

/** How agents build the tickets of a work item. */
export function ExecutionSection({ draft, onChange, isDisabled }: ExecutionSectionProps) {
  const { execution, parallelTasks } = draft;
  const agent = execution.default_agent;
  const { models, loadingModels } = useAgentModels(agent.agent);
  const modelLabel = useId();
  const setExecution = (update: (execution: DevExecutionConfig) => Partial<DevExecutionConfig>) =>
    onChange((prev) => ({ execution: { ...prev.execution, ...update(prev.execution) } }));
  const setAgent = (change: Partial<AgentProfile>) =>
    setExecution((prev) => ({ default_agent: { ...prev.default_agent, ...change } }));
  const agents = AGENTS.some(({ id }) => id === agent.agent) ? AGENTS : [...AGENTS, { id: agent.agent, label: agent.agent }];

  return (
    <SettingsSection title="Development" description="Used when agents build the tickets of a work item.">
      <div className="grid gap-5 sm:grid-cols-2">
        <Select
          label="Agent"
          options={agents}
          value={agent.agent}
          isDisabled={isDisabled}
          onChange={(id) => setAgent({ agent: id, model: null, thinking_level: null })}
        />
        <div className="flex min-w-0 flex-col gap-1.5">
          <span id={modelLabel} className="text-label text-ink">Model</span>
          <ModelSelector
            aria-labelledby={modelLabel}
            currentModel={agent.model ?? null}
            availableModels={models}
            thinkingLevel={agent.thinking_level ?? null}
            loading={loadingModels}
            defaultLabel="Agent default"
            placement="bottom start"
            triggerVariant="field"
            triggerClassName="h-10 w-full max-w-none"
            disabled={isDisabled}
            onChangeModel={(model) => setAgent({ model })}
            onChangeThinkingLevel={(level) => setAgent({ thinking_level: level })}
            onSelectDefault={() => setAgent({ model: null, thinking_level: null })}
          />
        </div>
        <TextField
          label="Tasks at the same time"
          inputMode="numeric"
          value={parallelTasks}
          error={parallelTasksError(draft)}
          isDisabled={isDisabled}
          onChange={(value) => onChange(() => ({ parallelTasks: value }))}
        />
        <Select
          label="How finished work is merged"
          options={MERGE_STRATEGIES}
          value={execution.merge_strategy}
          isDisabled={isDisabled}
          onChange={(merge_strategy) => setExecution(() => ({ merge_strategy }))}
        />
      </div>
    </SettingsSection>
  );
}
