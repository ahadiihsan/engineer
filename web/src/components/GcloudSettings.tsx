import { useId, useState } from "react";
import { RiArrowDownSLine, RiArrowUpSLine, RiKey2Line, RiLoginBoxLine, RiRefreshLine } from "@remixicon/react";
import type { GcloudSettings as GcloudSettingsData, GcloudStatus } from "../types";
import { Button } from "@/ds/Button";
import { DialogBody, DialogFooter, DialogFrame, DialogHeader } from "@/ds/Dialog";
import { Notice } from "@/ds/Notice";
import { ScrollFade, useScrollFade } from "@/ds/ScrollFade";
import { Spinner } from "@/ds/Spinner";
import { StatusMark } from "@/ds/Status";
import { Switch } from "@/ds/Switch";

function GcloudErrorDetails({ title, message }: { title: string; message: string }) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const fade = useScrollFade();
  const normalized = message.trim();
  const lines = normalized.split(/\r?\n/).filter((line) => line.trim().length > 0);
  const summary =
    (lines[0] ?? normalized).replace(/^ERROR:\s*(?:\([^)]*\)\s*)?/i, "") || normalized;
  const hasDetails = lines.length > 1;

  return (
    <div className="flex flex-col gap-2">
      <Notice
        tone="error"
        action={
          hasDetails && (
            <Button
              variant="quiet"
              size="tiny"
              trailingIcon={expanded ? RiArrowUpSLine : RiArrowDownSLine}
              aria-expanded={expanded}
              aria-controls={detailsId}
              onPress={() => setExpanded((value) => !value)}
            >
              {expanded ? "Hide details" : "Show details"}
            </Button>
          )
        }
      >
        <span className="block font-medium">{title}</span>
        <span className={expanded ? "sr-only" : "line-clamp-2 text-ink-soft"}>{summary}</span>
      </Notice>
      <div id={detailsId}>
        {hasDetails && expanded && (
          <div className="relative overflow-hidden rounded-control border border-line bg-surface">
            <pre
              onScroll={fade.onScroll}
              className="max-h-48 overflow-auto p-2.5 font-mono text-caption font-normal text-ink-soft whitespace-pre-wrap wrap-anywhere"
            >
              {normalized}
            </pre>
            <ScrollFade progress={fade.progress} />
          </div>
        )}
      </div>
    </div>
  );
}

function AccountStatus({ status, checking }: { status: GcloudStatus | null; checking: boolean }) {
  if (checking) {
    return (
      <span className="flex min-w-0 items-center gap-2 text-body text-ink-soft">
        <Spinner size="small" label="Checking the gcloud account" />
        Checking active gcloud account…
      </span>
    );
  }
  if (!status) {
    return (
      <span className="flex min-w-0 items-center gap-2 text-body text-ink-soft">
        <StatusMark state="idle" />
        Account status not checked yet
      </span>
    );
  }
  if (status.authenticated) {
    return (
      <span className="flex min-w-0 items-center gap-2 text-body text-ink">
        <StatusMark state="done" />
        <span className="min-w-0 wrap-anywhere">
          Active account: <code>{status.active_account}</code>
        </span>
      </span>
    );
  }
  return (
    <span className="flex min-w-0 items-center gap-2 text-body text-fail">
      <StatusMark state="failed" />
      <span className="min-w-0 wrap-anywhere">
        {status.needs_reauth
          ? `Re-authentication required (${status.active_account ?? "active account"})`
          : status.error || "No active gcloud account found"}
      </span>
    </span>
  );
}

export function GcloudSettings({
  settings,
  serverLoaded,
  saving,
  status,
  checking,
  onToggle,
  onCheckStatus,
  onOpenAuthModal,
}: {
  settings: GcloudSettingsData | undefined;
  serverLoaded: boolean;
  saving: boolean;
  status: GcloudStatus | null;
  checking: boolean;
  onToggle: (patch: { gcloud_enabled?: boolean; gcloud_read_only?: boolean }) => Promise<void>;
  onCheckStatus: (openModalIfUnauthenticated: boolean) => Promise<void>;
  onOpenAuthModal: () => void;
}) {
  const enabled = settings?.enabled ?? false;
  const readOnly = settings?.read_only ?? true;

  const handleToggleEnabled = async (nextEnabled: boolean) => {
    await onToggle({ gcloud_enabled: nextEnabled });
    if (nextEnabled) {
      await onCheckStatus(true);
    }
  };

  return (
    <section className="flex flex-col overflow-hidden rounded-panel border border-line bg-surface shadow-rest">
      <header className="flex flex-col gap-0.5 border-b border-line px-4 py-3.5">
        <h2 className="text-heading text-ink">GCloud CLI</h2>
      </header>

      {serverLoaded && !settings && (
        <Notice tone="error" className="m-4">
          This page is connected to an older Engineer server that does not support GCloud CLI settings yet. Restart{" "}
          <code>engineer ui</code> and reload the page.
        </Notice>
      )}

      <div className="divide-y divide-line">
        <div className="flex items-start justify-between gap-4 px-4 py-3.5">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span id="gcloud-enable-label" className="text-label text-ink">Enable GCloud CLI</span>
            <p id="gcloud-enable-help" className="text-body text-pretty text-ink-soft">
              Checks for an active <code>gcloud</code> account on startup and when enabled, prompting to re-authenticate if
              credentials are missing or expired.
            </p>
          </div>
          <Switch
            aria-labelledby="gcloud-enable-label"
            aria-describedby="gcloud-enable-help"
            isSelected={enabled}
            isDisabled={!settings || saving}
            onChange={(next) => void handleToggleEnabled(next)}
          />
        </div>

        <div className="flex items-start justify-between gap-4 px-4 py-3.5">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span id="gcloud-readonly-label" className="text-label text-ink">Read-only mode</span>
            <p id="gcloud-readonly-help" className="text-body text-pretty text-ink-soft">
              Always appends a read-only prompt rule to agent sessions so they only run non-mutating{" "}
              <code>gcloud</code> commands (such as <code>describe</code>, <code>list</code>, <code>get</code>,{" "}
              <code>logs read</code>).
            </p>
          </div>
          <Switch
            aria-labelledby="gcloud-readonly-label"
            aria-describedby="gcloud-readonly-help"
            isSelected={readOnly}
            isDisabled={!settings || saving}
            onChange={(next) => void onToggle({ gcloud_read_only: next })}
          />
        </div>

        {enabled && (
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
            <AccountStatus status={status} checking={checking} />
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="small"
                icon={RiRefreshLine}
                isDisabled={checking || saving}
                onPress={() => void onCheckStatus(true)}
              >
                Recheck
              </Button>
              {status && !status.authenticated && (
                <Button
                  variant="primary"
                  size="small"
                  icon={RiLoginBoxLine}
                  isDisabled={checking || saving}
                  onPress={onOpenAuthModal}
                >
                  Authenticate
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

export function GcloudAuthModal({
  isOpen,
  status,
  checking,
  disabling,
  onRecheck,
  onStatusUpdated,
  onProceed,
  onDisableGcloud,
}: {
  isOpen: boolean;
  status: GcloudStatus | null;
  checking: boolean;
  disabling: boolean;
  onRecheck: () => Promise<void>;
  onStatusUpdated: (next: GcloudStatus) => void;
  onProceed: () => void;
  onDisableGcloud: () => Promise<void>;
}) {
  const [loginMode, setLoginMode] = useState<"login" | "application_default" | null>(null);
  const [actionError, setActionError] = useState("");

  const busy = checking || disabling || loginMode !== null;
  const errorMessage = actionError || status?.error;

  const runLogin = async (mode: "login" | "application_default") => {
    if (busy) return;
    setLoginMode(mode);
    setActionError("");
    try {
      const response = await fetch("/api/settings/gcloud/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode }),
      });
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new Error(text || `GCloud login failed (HTTP ${response.status}).`);
      }
      const data: { ok: boolean; message: string | null; status: GcloudStatus } = await response.json();
      onStatusUpdated(data.status);
      if (data.status.authenticated) {
        onProceed();
      } else if (!data.ok || data.message) {
        setActionError(data.message || data.status.error || "Authentication did not complete.");
      }
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Could not run gcloud login.");
    } finally {
      setLoginMode(null);
    }
  };

  const title = status?.needs_reauth
    ? "GCloud Re-authentication Required"
    : !status?.installed
      ? "GCloud CLI Not Found"
      : "GCloud Account Required";

  const description = status?.needs_reauth
    ? "Your active gcloud session has expired or needs re-authentication."
    : !status?.installed
      ? "Engineer could not find the gcloud CLI in PATH."
      : "No active gcloud account was found on this machine.";

  return (
    <DialogFrame isOpen={isOpen} onOpenChange={(open) => { if (!open && !busy) onProceed(); }} size="small">
      <DialogHeader title={title} description={description} />
      <DialogBody className="flex flex-col gap-3">
        {status?.active_account && (
          <div className="rounded-card border border-line bg-ground px-3.5 py-2.5 text-body text-ink">
            Active account: <code>{status.active_account}</code>
          </div>
        )}

        <div className="rounded-card border border-line bg-ground px-3.5 py-2.5 text-caption font-normal text-ink-soft">
          Application Default Credentials:{" "}
          <span className="text-ink">{status?.has_adc ? "Configured" : "Not configured"}</span>
        </div>

        {errorMessage && (
          <GcloudErrorDetails
            title={actionError ? "Sign-in failed" : status?.needs_reauth ? "Could not refresh credentials" : "GCloud error"}
            message={errorMessage}
          />
        )}

        <div className="flex flex-col gap-2 pt-1">
          <Button
            variant="primary"
            icon={RiLoginBoxLine}
            isDisabled={busy || status?.installed === false}
            onPress={() => void runLogin("login")}
          >
            {loginMode === "login" ? "Waiting for gcloud auth login…" : "Sign in (gcloud auth login)"}
          </Button>
          <Button
            variant="secondary"
            icon={RiKey2Line}
            isDisabled={busy || status?.installed === false}
            onPress={() => void runLogin("application_default")}
          >
            {loginMode === "application_default"
              ? "Waiting for application-default login…"
              : "Default Cred Login (application-default login)"}
          </Button>
          <Button
            variant="secondary"
            icon={RiRefreshLine}
            isDisabled={busy}
            onPress={() => {
              setActionError("");
              void onRecheck();
            }}
          >
            {checking ? "Checking…" : "Recheck account"}
          </Button>
        </div>

        <p className="text-caption font-normal text-ink-soft">
          You can also authenticate in your terminal with <code>gcloud auth login</code> or{" "}
          <code>gcloud auth application-default login</code> and click <strong>Recheck account</strong>.
        </p>
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" isDisabled={busy} onPress={() => void onDisableGcloud()}>
          {disabling ? "Disabling…" : "Disable GCloud"}
        </Button>
        <Button variant="secondary" isDisabled={busy} onPress={onProceed}>
          Proceed
        </Button>
      </DialogFooter>
    </DialogFrame>
  );
}
