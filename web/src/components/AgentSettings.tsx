import { useEffect, useState } from "react";
import { RiRefreshLine } from "@remixicon/react";
import { AgentIcon } from "./AgentIcon";
import { ModelSelector } from "./ModelSelector";
import type { AgentSetting, ChatModelOption } from "../types";
import { Button } from "@/ds/Button";
import { Notice } from "@/ds/Notice";
import { Switch } from "@/ds/Switch";
import { cx } from "@/ds/cx";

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
    <li className="flex flex-col gap-2.5 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className={cx("shrink-0", !agent.available && "opacity-45")}>
          <AgentIcon runner={agent.id} size={20} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span
            className={cx(
              "text-label",
              agent.available ? "text-ink" : "text-ink-soft"
            )}
          >
            {agent.label}
          </span>
          <p className="truncate text-caption font-normal text-ink-soft" title={agent.path ?? undefined}>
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
    <section className="flex flex-col overflow-hidden rounded-panel border border-line bg-surface shadow-rest">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3.5">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 className="text-heading text-ink">Agents</h2>
          <p className="text-body text-pretty text-ink-soft">
            Only installed and enabled CLI binaries on the server <code>PATH</code> appear in agent selectors.
          </p>
        </div>
        <Button
          variant="secondary"
          size="small"
          icon={RiRefreshLine}
          isDisabled={!agents || saving || refreshing}
          onPress={() => {
            setRefreshToken((n) => n + 1);
            void onRefresh();
          }}
        >
          {refreshing ? "Checking…" : "Recheck"}
        </Button>
      </header>

      {serverLoaded && !agents && (
        <Notice tone="error" className="m-4">
          This page is connected to an older Engineer server that does not support agent binary settings yet. Restart{" "}
          <code>engineer ui</code> and reload the page.
        </Notice>
      )}

      {agents && (
        <ul className="divide-y divide-line">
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
    </section>
  );
}
