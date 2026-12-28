import { createContext } from "react";
import type { AgentSetting } from "../types";

const COMMAND_RUNNERS = ["codex", "claude", "agy", "opencode", "commandcode"];

/** The agents that can be started. All of them until the settings have loaded. */
export function enabledRunners(settings: AgentSetting[] | null): string[] {
  if (!settings) return COMMAND_RUNNERS;
  return settings.filter(({ available, enabled }) => available && enabled).map(({ id }) => id);
}

/** The agents offered wherever one can be chosen. */
export const RunnersContext = createContext<readonly string[]>(COMMAND_RUNNERS);
