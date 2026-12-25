import { useMemo } from "react";
import { agentLabel } from "../../../components/AgentIcon";
import { AgentSelector, DEFAULT_CHAT_RUNNERS } from "../../../components/AgentSelector";
import { useAgentModels } from "../../../components/AgentSettings";
import { ModelSelector } from "../../../components/ModelSelector";
import type { ManagedTaskAgentConfig, WorkspaceCatalogDto } from "../../types";
import { ButtonGroup, GroupButton } from "@/ds/ButtonGroup";

export function TaskAgentConfigField({
  value,
  catalog,
  disabled,
  onChange,
}: {
  value: ManagedTaskAgentConfig;
  catalog: WorkspaceCatalogDto | null;
  disabled?: boolean;
  onChange: (next: ManagedTaskAgentConfig) => void;
}) {
  const enabledRunners = useMemo(() => {
    const enabled = (catalog?.agents ?? []).filter((a) => a.enabled).map((a) => a.id);
    const list = enabled.length > 0 ? [...enabled] : [...DEFAULT_CHAT_RUNNERS];
    if (catalog?.default_runner && !list.includes(catalog.default_runner)) {
      list.unshift(catalog.default_runner);
    }
    if (value.agent && !list.includes(value.agent)) {
      list.unshift(value.agent);
    }
    return list;
  }, [catalog, value.agent]);

  const effectiveRunner = value.agent || catalog?.default_runner || enabledRunners[0] || "claude";
  const isCustom = value.mode === "custom";
  const { models, loadingModels } = useAgentModels(effectiveRunner, isCustom);
  const defaultModelLabel = effectiveRunner === catalog?.default_runner && catalog?.default_model
    ? `Default (${catalog.default_model})`
    : "Runner default";

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <span className="text-caption text-ink-soft">Agent</span>
        <ButtonGroup>
          <GroupButton
            isSelected={!isCustom}
            isDisabled={disabled}
            onPress={() => {
              if (isCustom) onChange({ mode: "default", agent: null, model: null, thinking_level: null });
            }}
          >
            Default
          </GroupButton>
          <GroupButton
            isSelected={isCustom}
            isDisabled={disabled}
            onPress={() => {
              if (!isCustom) {
                onChange({
                  mode: "custom",
                  agent: effectiveRunner,
                  model: null,
                  thinking_level: null,
                });
              }
            }}
          >
            Custom
          </GroupButton>
        </ButtonGroup>
        {isCustom ? (
          <div className="flex flex-wrap items-center gap-2">
            <AgentSelector
              currentRunner={effectiveRunner}
              availableRunners={enabledRunners}
              disabled={disabled}
              onChangeRunner={(agent) =>
                onChange({ mode: "custom", agent, model: null, thinking_level: null })
              }
            />
            <ModelSelector
              currentModel={value.model ?? null}
              availableModels={models}
              thinkingLevel={value.thinking_level ?? null}
              loading={loadingModels}
              disabled={disabled}
              defaultLabel={defaultModelLabel}
              placement="bottom start"
              triggerClassName="max-w-full"
              onChangeModel={(model) => onChange({ ...value, mode: "custom", agent: effectiveRunner, model })}
              onChangeThinkingLevel={(thinking_level) =>
                onChange({ ...value, mode: "custom", agent: effectiveRunner, thinking_level })
              }
              onSelectDefault={() =>
                onChange({ mode: "custom", agent: effectiveRunner, model: null, thinking_level: null })
              }
            />
          </div>
        ) : (
          <span className="text-caption font-normal text-ink-soft">
            Inherits workspace default ({agentLabel(catalog?.default_runner || "claude")})
          </span>
        )}
      </div>
    </div>
  );
}
