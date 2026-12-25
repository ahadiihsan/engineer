import { useId, type ReactNode } from "react";
import { Select } from "@/ds/Select";
import { Switch } from "@/ds/Switch";
import { TextField } from "@/ds/TextField";
import type { DevExecutionConfig, MergeStrategy } from "../../types";
import { SettingsCard, SettingsSection } from "./SettingsSection";
import { parallelTasksError, type ChangeDraft, type SettingsDraft } from "./settingsDraft";

const AGENTS = [
  { id: "claude", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "agy", label: "Antigravity (agy)" },
  { id: "opencode", label: "OpenCode" },
  { id: "commandcode", label: "Command Code" },
];
const MERGE_STRATEGIES: { id: MergeStrategy; label: string }[] = [
  { id: "squash", label: "Squash (default)" },
  { id: "rebase_ff", label: "Rebase fast-forward" },
  { id: "merge", label: "Merge commit" },
];
const CHECK_TITLE = "Require a passing check before integrating";

interface ExecutionSectionProps {
  draft: SettingsDraft;
  onChange: ChangeDraft;
  /** Picks the model of the default agent. Gets the id of its label. */
  renderModelControl: (labelId: string) => ReactNode;
  isDisabled?: boolean;
}

/** How agents build the tickets of a work item. */
export function ExecutionSection({ draft, onChange, renderModelControl, isDisabled }: ExecutionSectionProps) {
  const { execution, parallelTasks } = draft;
  const { agent } = execution.default_agent;
  const modelLabel = useId();
  const checkHelp = useId();
  const set = (change: Partial<DevExecutionConfig>) => onChange((prev) => ({ execution: { ...prev.execution, ...change } }));
  const agents = AGENTS.some(({ id }) => id === agent) ? AGENTS : [...AGENTS, { id: agent, label: agent }];

  return (
    <SettingsSection title="Dev Execution">
      <div className="grid gap-3 rounded-card border border-line bg-surface shadow-rest p-3 sm:grid-cols-2">
        <Select
          label="Default agent"
          options={agents}
          value={agent}
          isDisabled={isDisabled}
          onChange={(id) => set({ default_agent: { agent: id, model: null, thinking_level: null } })}
        />
        <div className="flex min-w-0 flex-col gap-1.5">
          <span id={modelLabel} className="text-label text-ink">Default model</span>
          {renderModelControl(modelLabel)}
        </div>
        <TextField
          label="Max parallel tasks"
          inputMode="numeric"
          value={parallelTasks}
          error={parallelTasksError(draft)}
          isDisabled={isDisabled}
          onChange={(value) => onChange(() => ({ parallelTasks: value }))}
        />
        <Select
          label="Merge strategy"
          options={MERGE_STRATEGIES}
          value={execution.merge_strategy}
          isDisabled={isDisabled}
          onChange={(merge_strategy) => set({ merge_strategy })}
        />
      </div>
      <SettingsCard
        title={CHECK_TITLE}
        details={
          <span id={checkHelp} className="text-caption font-normal text-ink-soft">
            An ICM run is only integrated when its current code passed the repository&apos;s <code>verify_cmd</code>.
          </span>
        }
      >
        <Switch
          aria-label={CHECK_TITLE}
          aria-describedby={checkHelp}
          isSelected={execution.require_passing_check}
          isDisabled={isDisabled}
          onChange={(require_passing_check) => set({ require_passing_check })}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
