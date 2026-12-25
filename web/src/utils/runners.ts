import type { AgentSetting } from "../types";

const COMMAND_RUNNERS = ["codex", "claude", "agy", "opencode", "deepseek", "commandcode"];

/** The agents that can be started. All of them until the settings have loaded. */
export function enabledRunners(settings: AgentSetting[] | null): string[] {
  if (!settings) return COMMAND_RUNNERS;
  return settings.filter(({ available, enabled }) => available && enabled).map(({ id }) => id);
}
