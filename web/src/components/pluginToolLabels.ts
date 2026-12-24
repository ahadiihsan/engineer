import { createContext, useContext } from "react";

type Plugin = {
  manifest: { id: string; name: string };
  enabled: boolean;
  tools?: string[] | null;
};

export const PluginToolLabels = createContext<ReadonlyMap<string, string>>(new Map());

export function pluginToolLabels(plugins: (Plugin | { error: string })[] = []) {
  const labels = new Map<string, string>();
  for (const plugin of plugins) {
    if (!("manifest" in plugin) || !plugin.enabled) continue;
    const prefix = plugin.manifest.id + "_";
    for (const tool of plugin.tools ?? []) {
      if (!tool.startsWith(prefix)) continue;
      const words = tool
        .slice(prefix.length)
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replace(/[_.-]+/g, " ")
        .trim();
      if (!words) continue;
      const action =
        words[0].toUpperCase() + words.slice(1).replace(/\b[A-Z](?=[a-z])/g, (c) => c.toLowerCase());
      labels.set(tool, plugin.manifest.name + " · " + action);
    }
  }
  return labels;
}

export function usePluginToolLabel(name: string, server?: string) {
  const labels = useContext(PluginToolLabels);
  // Claude qualifies tool names. Codex reports the server separately.
  if (server !== undefined) return server === "engineer" ? labels.get(name) : undefined;
  const prefix = "mcp__engineer__";
  return name.startsWith(prefix) ? labels.get(name.slice(prefix.length)) : undefined;
}
