import { useCallback, useEffect, useState } from "react";
import type { DashboardSummary } from "../types";
import { request } from "../utils/request";

/** The numbers on the dashboard, loaded each time it is opened. */
export function useDashboard(isVisible: boolean) {
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [isLoading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setSummary(await request<DashboardSummary>("/api/dashboard"));
    } catch {
      // The last numbers stay on screen; they carry their own time.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isVisible) void refresh();
  }, [isVisible, refresh]);

  return { summary, isLoading, refresh };
}
