import { useCallback, useEffect, useState } from "react";
import type { AgentSetting, GcloudStatus } from "../types";
import { request } from "../utils/request";

interface SavedSettings {
  gcloud?: { enabled?: boolean };
  agents?: AgentSetting[];
}

/** The agents that are set up on this computer, and the Google Cloud sign-in when it is turned on. */
export function useServerSettings() {
  const [agents, setAgents] = useState<AgentSetting[] | null>(null);
  const [status, setStatus] = useState<GcloudStatus | null>(null);
  const [isChecking, setChecking] = useState(false);
  const [isDisabling, setDisabling] = useState(false);
  const [isSignInOpen, setSignInOpen] = useState(false);
  /** Goes up when a setting changed outside the settings page, so that page loads them again. */
  const [version, setVersion] = useState(0);

  const checkGcloud = useCallback(async (opensSignIn: boolean) => {
    setChecking(true);
    try {
      const next = await request<GcloudStatus>("/api/settings/gcloud/status");
      setStatus(next);
      if (next.authenticated) setSignInOpen(false);
      else if (opensSignIn) setSignInOpen(true);
    } catch {
      // The status stays unknown; the settings page offers to check again.
    } finally {
      setChecking(false);
    }
  }, []);

  const disableGcloud = useCallback(async () => {
    setDisabling(true);
    try {
      await request("/api/settings", { method: "PUT", body: { gcloud_enabled: false } });
      setSignInOpen(false);
      setVersion((prev) => prev + 1);
    } catch {
      // The dialog stays open, so it is clear that nothing changed.
    } finally {
      setDisabling(false);
    }
  }, []);

  useEffect(() => {
    let isGone = false;
    request<SavedSettings>("/api/settings")
      .then((saved) => {
        if (isGone) return;
        if (saved.agents) setAgents(saved.agents);
        if (saved.gcloud?.enabled) void checkGcloud(true);
      })
      .catch(() => undefined); // The settings page shows why they cannot be loaded.
    return () => {
      isGone = true;
    };
  }, [checkGcloud]);

  return {
    agents,
    setAgents,
    version,
    gcloud: { status, setStatus, isChecking, isDisabling, isSignInOpen, setSignInOpen, check: checkGcloud, disable: disableGcloud },
  };
}
