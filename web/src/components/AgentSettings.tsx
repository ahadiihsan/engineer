import { useEffect, useState } from "react";
import { RiRefreshLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Switch } from "@/components/base/switch/switch";
import { cx } from "@/utils/cx";
import { AgentIcon } from "./AgentIcon";
import { ModelSelector } from "./ModelSelector";
import type { AgentSetting, ChatModelOption } from "../types";

function getCachedModels(id: string): ChatModelOption[] {
  try {
    const raw = window.localStorage.getItem(`engineer.models.${id}`);
    return raw ? (JSON.parse(raw) as ChatModelOption[]) : [];
  } catch {
    return [];
  }
}

export function useAgentModels(agentId: string, enabled = true, refreshToken = 0) {
  const [models, setModels] = useState<ChatModelOption[]>(() => getCachedModels(agentId));
  const [loadingModels, setLoadingModels] = useState(false);

  useEffect(() => {
    setModels(getCachedModels(agentId));
    if (!enabled || !agentId || agentId === "deepseek") {
      setLoadingModels(false);
      return;
    }
    let cancelled = false;
    setLoadingModels(true);
    const refreshParam = refreshToken > 0 ? "?refresh=true" : "";
    fetch(`/api/settings/agents/${encodeURIComponent(agentId)}/models${refreshParam}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data || !Array.isArray(data.models)) return;
        if (data.models.length > 0) {
          setModels(data.models);
          try {
            window.localStorage.setItem(`engineer.models.${agentId}`, JSON.stringify(data.models));
          } catch {
            // ignore storage errors
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingModels(false);
      });
    return () => {
      cancelled = true;
    };
  }, [agentId, enabled, refreshToken]);

  return { models, loadingModels };
}

function AgentRow({
  agent,
  saving,
  refreshToken,
  onToggle,
  onChangeDefaultModel,
  onChangeDefaultThinkingLevel,
}: {
  agent: AgentSetting;
  saving: boolean;
  refreshToken: number;
  onToggle: (id: string, enabled: boolean) => Promise<void>;
  onChangeDefaultModel: (id: string, model: string | null) => Promise<void>;
  onChangeDefaultThinkingLevel: (id: string, level: string | null) => Promise<void>;
}) {
  const { models, loadingModels } = useAgentModels(agent.id, agent.available, refreshToken);

  return (
    <li className="flex flex-col gap-2.5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className={cx("shrink-0", !agent.available && "opacity-45")}>
          <AgentIcon runner={agent.id} size={20} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span
            className={cx(
              "text-body-medium",
              agent.available ? "text-text-primary" : "text-text-tertiary"
            )}
          >
            {agent.label}
          </span>
          <p
            className={cx(
              "truncate text-caption-1-regular",
              agent.available ? "text-text-secondary" : "text-text-tertiary"
            )}
            title={agent.path ?? undefined}
          >
            {agent.available ? (agent.path ?? agent.binary) : `${agent.binary} not found on PATH`}
          </p>
        </div>
      </div>

      <div className="flex shrink-0 items-center justify-end gap-3 ps-8 sm:ps-0">
        {agent.available && agent.id !== "deepseek" && (
          <ModelSelector
            currentModel={agent.default_model ?? null}
            availableModels={models}
            thinkingLevel={agent.default_thinking_level ?? null}
            loading={loadingModels}
            defaultLabel="Runner default"
            placement="bottom end"
            triggerVariant="field"
            disabled={saving}
            onChangeModel={(modelId) => void onChangeDefaultModel(agent.id, modelId)}
            onChangeThinkingLevel={(level) => void onChangeDefaultThinkingLevel(agent.id, level)}
            onSelectDefault={() => {
              void onChangeDefaultModel(agent.id, null);
              if (agent.default_thinking_level) {
                void onChangeDefaultThinkingLevel(agent.id, null);
              }
            }}
          />
        )}
        <Switch
          aria-label={`Enable ${agent.label}`}
          isSelected={agent.available && agent.enabled}
          isDisabled={!agent.available || saving}
          onChange={(enabled) => void onToggle(agent.id, enabled)}
        />
      </div>
    </li>
  );
}

export function AgentSettings({
  agents,
  serverLoaded,
  saving,
  refreshing,
  onToggle,
  onChangeDefaultModel,
  onChangeDefaultThinkingLevel,
  onRefresh,
}: {
  agents: AgentSetting[] | undefined;
  serverLoaded: boolean;
  saving: boolean;
  refreshing: boolean;
  onToggle: (id: string, enabled: boolean) => Promise<void>;
  onChangeDefaultModel: (id: string, model: string | null) => Promise<void>;
  onChangeDefaultThinkingLevel: (id: string, level: string | null) => Promise<void>;
  onRefresh: () => Promise<void>;
}) {
  const [refreshToken, setRefreshToken] = useState(0);

  return (
    <section className="flex flex-col gap-4">
      <div className="flex max-w-2xl items-center justify-between gap-3">
        <h2 className="text-title-2-semibold text-text-primary">Agents</h2>
        <Button
          variant="secondary"
          size="small"
          leadingIcon={RiRefreshLine}
          disabled={!agents || saving || refreshing}
          onClick={() => {
            setRefreshToken((n) => n + 1);
            void onRefresh();
          }}
        >
          {refreshing ? "Checking…" : "Recheck"}
        </Button>
      </div>

      <div className="flex max-w-2xl flex-col overflow-hidden rounded-3xl border border-border-button-default bg-background-primary-default">
        {serverLoaded && !agents && (
          <p
            role="alert"
            className="m-4 rounded-xl border border-border-error-default bg-background-secondary-default px-3.5 py-2.5 text-body-regular text-text-error-primary"
          >
            This page is connected to an older Engineer server that does not support agent binary settings yet. Restart{" "}
            <code>engineer ui</code> and reload the page.
          </p>
        )}

        <p className="border-b border-separator-border px-4 py-3 text-body-regular text-text-secondary">
          Only installed and enabled CLI binaries on the server <code>PATH</code> appear in agent selectors.
        </p>

        {agents && (
          <ul className="divide-y divide-separator-border">
            {agents.map((agent) => (
              <AgentRow
                key={agent.id}
                agent={agent}
                saving={saving}
                refreshToken={refreshToken}
                onToggle={onToggle}
                onChangeDefaultModel={onChangeDefaultModel}
                onChangeDefaultThinkingLevel={onChangeDefaultThinkingLevel}
              />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
