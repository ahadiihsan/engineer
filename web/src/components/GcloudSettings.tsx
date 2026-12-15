import { useId, useState } from "react";
import {
  RiArrowDownSLine,
  RiArrowUpSLine,
  RiCheckboxCircleLine,
  RiCloudLine,
  RiErrorWarningLine,
  RiKey2Line,
  RiLoginBoxLine,
  RiRefreshLine,
} from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { SpinnerGlyph } from "@/components/base/spinner/spinner";
import { Switch } from "@/components/base/switch/switch";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import type { GcloudSettings as GcloudSettingsData, GcloudStatus } from "../types";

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
    <div
      role="alert"
      className="rounded-xl border border-notification-error-background bg-notification-error-background/15 px-3.5 py-3"
    >
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-notification-error-background text-notification-error-foreground">
          <RiErrorWarningLine aria-hidden className="size-3.5" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <span className="text-body-medium text-text-error-primary">{title}</span>
            {hasDetails && (
              <Button
                variant="ghost"
                size="xs"
                trailingIcon={expanded ? RiArrowUpSLine : RiArrowDownSLine}
                aria-expanded={expanded}
                aria-controls={detailsId}
                onClick={() => setExpanded((value) => !value)}
              >
                {expanded ? "Hide details" : "Show details"}
              </Button>
            )}
          </div>
          <div id={detailsId}>
            {hasDetails ? (
              expanded ? (
                <div className="relative overflow-hidden rounded-lg border border-separator-border bg-background-primary-default">
                  <pre
                    onScroll={fade.onScroll}
                    className="max-h-48 overflow-auto p-2.5 font-mono text-caption-1-regular text-text-secondary whitespace-pre-wrap wrap-anywhere"
                  >
                    {normalized}
                  </pre>
                  <ScrollFade progress={fade.progress} surfaceClassName="from-background-primary-default" />
                </div>
              ) : (
                <p className="line-clamp-2 text-body-regular text-text-secondary wrap-anywhere">{summary}</p>
              )
            ) : (
              <p className="text-body-regular text-text-secondary wrap-anywhere">{summary}</p>
            )}
          </div>
        </div>
      </div>
    </div>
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
    <section className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3 max-w-2xl">
        <h2 className="text-title-2-semibold text-text-primary">GCloud CLI</h2>
      </div>

      <div className="flex max-w-2xl flex-col gap-4 rounded-3xl border border-border-button-default bg-background-primary-default p-4">
        {serverLoaded && !settings && (
          <p
            role="alert"
            className="rounded-xl border border-border-error-default bg-background-secondary-default px-3.5 py-2.5 text-body-regular text-text-error-primary"
          >
            This page is connected to an older Engineer server that does not support GCloud CLI settings yet. Restart{" "}
            <code>engineer ui</code> and reload the page.
          </p>
        )}

        <div className="flex flex-col gap-3">
          <Switch
            isSelected={enabled}
            isDisabled={!settings || saving}
            onChange={(next) => void handleToggleEnabled(next)}
            aria-describedby="gcloud-enable-help"
          >
            Enable GCloud CLI
          </Switch>
          <p id="gcloud-enable-help" className="text-body-regular text-text-secondary">
            Checks for an active <code>gcloud</code> account on startup and when enabled, prompting to re-authenticate if
            credentials are missing or expired.
          </p>
        </div>

        <div className="border-t border-separator-border pt-3 flex flex-col gap-3">
          <Switch
            isSelected={readOnly}
            isDisabled={!settings || saving}
            onChange={(next) => void onToggle({ gcloud_read_only: next })}
            aria-describedby="gcloud-readonly-help"
          >
            Read-only mode
          </Switch>
          <p id="gcloud-readonly-help" className="text-body-regular text-text-secondary">
            Always appends a read-only prompt rule to agent sessions so they only run non-mutating{" "}
            <code>gcloud</code> commands (such as <code>describe</code>, <code>list</code>, <code>get</code>,{" "}
            <code>logs read</code>).
          </p>
        </div>

        {enabled && (
          <div className="border-t border-separator-border pt-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-body-regular">
              {checking ? (
                <>
                  <SpinnerGlyph className="size-4 text-foreground-icon-secondary" />
                  <span className="text-text-secondary">Checking active gcloud account…</span>
                </>
              ) : status?.authenticated ? (
                <>
                  <RiCheckboxCircleLine aria-hidden className="size-4 shrink-0 text-text-success-primary" />
                  <span className="text-text-primary">
                    Active account: <code>{status.active_account}</code>
                  </span>
                </>
              ) : status ? (
                <>
                  <RiErrorWarningLine aria-hidden className="size-4 shrink-0 text-text-error-primary" />
                  <span className="text-text-error-primary">
                    {status.needs_reauth
                      ? `Re-authentication required (${status.active_account ?? "active account"})`
                      : status.error || "No active gcloud account found"}
                  </span>
                </>
              ) : (
                <>
                  <RiCloudLine aria-hidden className="size-4 shrink-0 text-foreground-icon-secondary" />
                  <span className="text-text-secondary">Account status not checked yet</span>
                </>
              )}
            </div>

            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="small"
                leadingIcon={RiRefreshLine}
                disabled={checking || saving}
                onClick={() => void onCheckStatus(true)}
              >
                Recheck
              </Button>
              {status && !status.authenticated && (
                <Button
                  variant="primary"
                  size="small"
                  leadingIcon={RiLoginBoxLine}
                  disabled={checking || saving}
                  onClick={onOpenAuthModal}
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
    <Modal isOpen={isOpen} onOpenChange={(open) => { if (!open && !busy) onProceed(); }} size="md">
      <ModalHeader title={title} description={description} icon={RiCloudLine} />
      <ModalBody className="flex flex-col gap-3">
        {status?.active_account && (
          <div className="rounded-xl border border-separator-border bg-background-secondary-default px-3.5 py-2.5 text-body-regular text-text-primary">
            Active account: <code>{status.active_account}</code>
          </div>
        )}

        <div className="rounded-xl border border-separator-border bg-background-secondary-default px-3.5 py-2.5 text-caption-1-regular text-text-secondary">
          Application Default Credentials:{" "}
          <span className="text-text-primary">{status?.has_adc ? "Configured" : "Not configured"}</span>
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
            leadingIcon={RiLoginBoxLine}
            disabled={busy || status?.installed === false}
            onClick={() => void runLogin("login")}
          >
            {loginMode === "login" ? "Waiting for gcloud auth login…" : "Sign in (gcloud auth login)"}
          </Button>
          <Button
            variant="secondary"
            leadingIcon={RiKey2Line}
            disabled={busy || status?.installed === false}
            onClick={() => void runLogin("application_default")}
          >
            {loginMode === "application_default"
              ? "Waiting for application-default login…"
              : "Default Cred Login (application-default login)"}
          </Button>
          <Button
            variant="secondary"
            leadingIcon={RiRefreshLine}
            disabled={busy}
            onClick={() => {
              setActionError("");
              void onRecheck();
            }}
          >
            {checking ? "Checking…" : "Recheck account"}
          </Button>
        </div>

        <p className="text-caption-1-regular text-text-secondary">
          You can also authenticate in your terminal with <code>gcloud auth login</code> or{" "}
          <code>gcloud auth application-default login</code> and click <strong>Recheck account</strong>.
        </p>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" disabled={busy} onClick={() => void onDisableGcloud()}>
          {disabling ? "Disabling…" : "Disable GCloud"}
        </Button>
        <Button variant="primary" disabled={busy} onClick={onProceed}>
          Proceed
        </Button>
      </ModalFooter>
    </Modal>
  );
}
