import { useEffect, useState } from "react";
import { RiCloudLine, RiDatabase2Line, RiFileTextLine, RiGithubLine, RiLayoutLine, RiSparklingLine } from "@remixicon/react";
import { AgentSettings } from "../components/AgentSettings";
import { AppearanceSettings } from "../components/AppearanceSettings";
import { EmbeddingSettings } from "../components/EmbeddingSettings";
import { GcloudSettings } from "../components/GcloudSettings";
import { SqlMcpSettings } from "../components/SqlMcpSettings";
import type { AgentSetting, GcloudSettings as GcloudSettingsData, GcloudStatus, NavigationLayout, SqlMcpSettings as SqlMcpSettingsData, WorkspaceSummary } from "../types";
import { messageOf, request } from "../utils/request";
import { Notice } from "@/ds/Notice";
import { Switch } from "@/ds/Switch";
import { cx } from "@/ds/cx";

type ListenerSettings = {
  github_issue_listener: boolean;
  github_error: string | null;
  sql_mcp: SqlMcpSettingsData;
  gcloud: GcloudSettingsData;
  agents?: AgentSetting[];
};

export type SettingsTab = "agents" | "appearance" | "github" | "sql" | "gcloud" | "embeddings";

export function EngineerSettings({
  workspaces,
  gcloudStatus,
  checkingGcloud,
  settingsVersion,
  onCheckGcloud,
  onOpenGcloudModal,
  onAgentsChanged,
  navigationLayout,
  onNavigationLayoutChange,
  initialTab,
}: {
  workspaces: WorkspaceSummary[];
  gcloudStatus: GcloudStatus | null;
  checkingGcloud: boolean;
  settingsVersion: number;
  onCheckGcloud: (openModalIfUnauthenticated: boolean) => Promise<void>;
  onOpenGcloudModal: () => void;
  onAgentsChanged?: (agents: AgentSetting[]) => void;
  navigationLayout: NavigationLayout;
  onNavigationLayoutChange: (layout: NavigationLayout) => void;
  initialTab?: SettingsTab;
}) {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab ?? "agents");
  const [settings, setSettings] = useState<ListenerSettings>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [refreshingAgents, setRefreshingAgents] = useState(false);

  useEffect(() => {
    if (saving) return;
    let disposed = false;
    const refresh = async () => {
      try {
        const data: ListenerSettings = await request("/api/settings");
        if (!disposed) {
          setSettings(data);
          if (data.agents) onAgentsChanged?.(data.agents);
        }
      } catch (error) {
        if (!disposed) setError(messageOf(error));
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 5000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [saving, settingsVersion, onAgentsChanged]);

  const refreshAgentsNow = async () => {
    setRefreshingAgents(true);
    setError("");
    try {
      const data: ListenerSettings = await request("/api/settings");
      setSettings(data);
      if (data.agents) onAgentsChanged?.(data.agents);
    } catch (error) {
      setError(messageOf(error));
    } finally {
      setRefreshingAgents(false);
    }
  };

  const updateSettings = async (patch: {
    github_issue_listener?: boolean;
    sql_mcp_enabled?: boolean;
    sql_mcp_internal?: boolean;
    sql_mcp_enable_write_operations?: boolean;
    gcloud_enabled?: boolean;
    gcloud_read_only?: boolean;
    agents_enabled?: Record<string, boolean>;
    agents_default_models?: Record<string, string | null>;
    agents_default_thinking_levels?: Record<string, string | null>;
  }) => {
    setSaving(true);
    setError("");
    try {
      const next: ListenerSettings = await request("/api/settings", { method: "PUT", body: patch });
      setSettings(next);
      if (next.agents) onAgentsChanged?.(next.agents);
    } catch (error) {
      setError(messageOf(error));
    } finally {
      setSaving(false);
    }
  };

  const githubError = error || settings?.github_error;

  const navCategories: { id: SettingsTab; label: string; description: string; icon: typeof RiSparklingLine }[] = [
    { id: "agents", label: "AI Agents", description: "Runners & default models", icon: RiSparklingLine },
    { id: "appearance", label: "Appearance", description: "Navigation layout", icon: RiLayoutLine },
    { id: "github", label: "GitHub", description: "Issue listener & sync", icon: RiGithubLine },
    { id: "sql", label: "SQL Databases", description: "MCP database access", icon: RiDatabase2Line },
    { id: "gcloud", label: "Google Cloud", description: "CLI auth & read-only mode", icon: RiCloudLine },
    { id: "embeddings", label: "Embeddings", description: "Context Resources vector search", icon: RiFileTextLine },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface @min-[44rem]/shell:flex-row">
      <nav
        aria-label="Settings categories"
        className="flex shrink-0 gap-1 overflow-x-auto border-b border-line bg-ground/60 p-2 @min-[44rem]/shell:w-64 @min-[44rem]/shell:flex-col @min-[44rem]/shell:overflow-x-hidden @min-[44rem]/shell:overflow-y-auto @min-[44rem]/shell:border-e @min-[44rem]/shell:border-b-0 @min-[44rem]/shell:p-4"
      >
        <span className="hidden px-2 pb-2 text-caption tracking-wide text-ink-soft uppercase @min-[44rem]/shell:block">
          Engineer settings
        </span>
        {navCategories.map((cat) => {
          const Icon = cat.icon;
          const active = activeTab === cat.id;
          return (
            <button
              key={cat.id}
              type="button"
              onClick={() => setActiveTab(cat.id)}
              aria-current={active ? "page" : undefined}
              className={cx(
                "group flex shrink-0 cursor-pointer items-center gap-2.5 rounded-card p-1.5 pe-3 text-start outline-none transition-[background-color,box-shadow,color] duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ink @min-[44rem]/shell:w-full",
                active
                  ? "bg-surface text-ink shadow-rest inset-ring inset-ring-line"
                  : "text-ink-soft hover:bg-ink/5 hover:text-ink",
              )}
            >
              {/* The icon sits in a tile; the open category fills it with ink. */}
              <span
                className={cx(
                  "inline-flex size-8 shrink-0 items-center justify-center rounded-control transition-[background-color,color,box-shadow] duration-200 ease-out",
                  active ? "bg-ink bg-(image:--sheen-ink) text-surface shadow-ink" : "bg-ink/5 text-ink-soft group-hover:text-ink",
                )}
              >
                <Icon aria-hidden className="size-4 shrink-0" />
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-compact">{cat.label}</span>
                <span className="hidden truncate text-micro font-normal text-ink-soft @min-[44rem]/shell:block">
                  {cat.description}
                </span>
              </span>
            </button>
          );
        })}
      </nav>

      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-5 sm:p-8">
        <div key={activeTab} className="mx-auto flex w-full max-w-2xl flex-col gap-6 motion-safe:animate-rise-in">
          {activeTab === "agents" && (
            <AgentSettings
              agents={settings?.agents}
              serverLoaded={Boolean(settings)}
              saving={saving}
              refreshing={refreshingAgents}
              onToggle={(id, enabled) => updateSettings({ agents_enabled: { [id]: enabled } })}
              onChangeDefaultModel={(id, model) => updateSettings({ agents_default_models: { [id]: model } })}
              onChangeDefaultThinkingLevel={(id, level) => updateSettings({ agents_default_thinking_levels: { [id]: level } })}
              onRefresh={refreshAgentsNow}
            />
          )}

          {activeTab === "appearance" && (
            <AppearanceSettings
              navigationLayout={navigationLayout}
              onNavigationLayoutChange={onNavigationLayoutChange}
            />
          )}

          {activeTab === "github" && (
            <section className="flex flex-col overflow-hidden rounded-panel border border-line bg-surface shadow-rest">
              <header className="flex flex-col gap-0.5 border-b border-line px-4 py-3.5">
                <h2 className="text-heading text-ink">GitHub</h2>
              </header>
              {githubError && (
                <Notice tone="error" className="m-4">
                  {githubError}
                </Notice>
              )}
              <div className="divide-y divide-line">
                <div className="flex items-start justify-between gap-4 px-4 py-3.5">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span id="github-listener-label" className="text-label text-ink">GitHub issue listener</span>
                    <p id="github-listener-help" className="text-body text-pretty text-ink-soft">
                      While Engineer is running, new issues in connected repositories, issues added to organization Projects, and matching issue references go to Draft. Sign in on the Engineer machine with <code>gh auth login</code>. For Project access, run <code>gh auth refresh -h github.com -s read:project</code>.
                    </p>
                  </div>
                  <Switch
                    aria-labelledby="github-listener-label"
                    aria-describedby="github-listener-help"
                    isSelected={settings?.github_issue_listener ?? false}
                    isDisabled={!settings || saving}
                    onChange={(enabled) => void updateSettings({ github_issue_listener: enabled })}
                  />
                </div>
              </div>
            </section>
          )}

          {activeTab === "sql" && (
            <SqlMcpSettings
              settings={settings?.sql_mcp}
              serverLoaded={Boolean(settings)}
              workspaces={workspaces}
              saving={saving}
              onToggle={updateSettings}
              onCredentialsChanged={(nextSqlMcp) =>
                setSettings((prev) => (prev ? { ...prev, sql_mcp: nextSqlMcp } : prev))
              }
            />
          )}

          {activeTab === "gcloud" && (
            <GcloudSettings
              settings={settings?.gcloud}
              serverLoaded={Boolean(settings)}
              saving={saving}
              status={gcloudStatus}
              checking={checkingGcloud}
              onToggle={updateSettings}
              onCheckStatus={onCheckGcloud}
              onOpenAuthModal={onOpenGcloudModal}
            />
          )}

          {activeTab === "embeddings" && <EmbeddingSettings />}
        </div>
      </div>
    </div>
  );
}
