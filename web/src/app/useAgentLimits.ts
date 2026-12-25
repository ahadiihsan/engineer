import { useCallback, useEffect, useState } from "react";
import type { AgentLimit, AgentLimitsResponse } from "../types";
import { request } from "../utils/request";

const REFRESH_MS = 60_000;

/** How much of each agent's limit is used, checked every minute. */
export function useAgentLimits() {
  const [limits, setLimits] = useState<AgentLimit[]>([]);
  const [isLoading, setLoading] = useState(false);

  const refresh = useCallback(async (isForced = false) => {
    setLoading(true);
    try {
      const { agents } = await request<AgentLimitsResponse>(isForced ? "/api/agents/limits?refresh=1" : "/api/agents/limits");
      setLimits(agents ?? []);
    } catch {
      // The last known limits stay; the next check is a minute away.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  return { limits, isLoading, refresh };
}
