import { useState, type FormEvent } from "react";
import {
  RiAddLine,
  RiCheckboxCircleLine,
  RiDatabase2Line,
  RiDeleteBinLine,
  RiEditLine,
  RiErrorWarningLine,
  RiLock2Line,
  RiPlugLine,
} from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { Select, SelectItem } from "@/components/base/select/select";
import { Switch } from "@/components/base/switch/switch";
import { cx } from "@/utils/cx";
import type {
  DbCredentialView,
  DbEnvironment,
  DbType,
  SqlMcpSettings as SqlMcpSettingsData,
  SslMode,
  WorkspaceSummary,
} from "../types";

async function apiRequest(url: string, method = "GET", body?: object) {
  const response = await fetch(url, {
    method,
    ...(body && {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || "Engineer could not save SQL MCP settings.");
  }
  return response;
}

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : "Could not reach Engineer.";

const DEFAULT_PORTS: Record<DbType, string> = {
  postgres: "5432",
  mysql: "3306",
  sqlite: "",
};

const PRESET_ENVIRONMENTS = ["development", "staging", "production"] as const;

const ENV_LABELS: Record<string, string> = {
  development: "Development",
  staging: "Staging",
  production: "Production",
};

function formatEnvironment(env: string): string {
  return ENV_LABELS[env] ?? env;
}

const SSL_LABELS: Record<SslMode, string> = {
  disable: "Disable",
  prefer: "Prefer",
  require: "Require",
  "verify-ca": "Verify CA",
  "verify-full": "Verify Full",
};

type TestResult = { ok: boolean; message: string; latency_ms: number };

export function SqlMcpSettings({
  settings,
  serverLoaded,
  workspaces,
  saving,
  onToggle,
  onCredentialsChanged,
}: {
  settings: SqlMcpSettingsData | undefined;
  serverLoaded: boolean;
  workspaces: WorkspaceSummary[];
  saving: boolean;
  onToggle: (patch: {
    sql_mcp_enabled?: boolean;
    sql_mcp_internal?: boolean;
    sql_mcp_enable_write_operations?: boolean;
  }) => Promise<void>;
  onCredentialsChanged: (next: SqlMcpSettingsData) => void;
}) {
  const [modalMode, setModalMode] = useState<{ kind: "create" } | { kind: "edit"; cred: DbCredentialView } | null>(null);
  const [credError, setCredError] = useState("");
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, TestResult>>({});

  const testConnection = async (cred: DbCredentialView) => {
    if (testingId) return;
    setTestingId(cred.id);
    setCredError("");
    try {
      const res = await apiRequest(`/api/settings/sql-mcp/credentials/${encodeURIComponent(cred.id)}/test`, "POST", {});
      const result: TestResult = await res.json();
      setTestResults((prev) => ({ ...prev, [cred.id]: result }));
    } catch (error) {
      setTestResults((prev) => ({
        ...prev,
        [cred.id]: { ok: false, message: errorMessage(error), latency_ms: 0 },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const deleteCredential = async (cred: DbCredentialView) => {
    if (deletingId) return;
    setDeletingId(cred.id);
    setCredError("");
    try {
      const res = await apiRequest(`/api/settings/sql-mcp/credentials/${encodeURIComponent(cred.id)}`, "DELETE");
      const next: SqlMcpSettingsData = await res.json();
      setTestResults((prev) => {
        const copy = { ...prev };
        delete copy[cred.id];
        return copy;
      });
      onCredentialsChanged(next);
    } catch (error) {
      setCredError(errorMessage(error));
    } finally {
      setDeletingId(null);
    }
  };

  const credentials = settings?.credentials ?? [];

  return (
    <section className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3 max-w-2xl">
        <h2 className="text-title-2-semibold text-text-primary">SQL MCP</h2>
      </div>

      <div className="flex max-w-2xl flex-col gap-4 rounded-3xl border border-border-button-default bg-background-primary-default p-4">
        {serverLoaded && !settings && (
          <p role="alert" className="rounded-xl border border-border-error-default bg-background-secondary-default px-3.5 py-2.5 text-body-regular text-text-error-primary">
            This page is connected to an older Engineer server that does not support SQL MCP settings yet. Restart <code>engineer ui</code> and reload the page.
          </p>
        )}
        <div className="flex flex-col gap-3">
          <Switch
            isSelected={settings?.enabled ?? false}
            isDisabled={!settings || saving}
            onChange={(enabled) => void onToggle({ sql_mcp_enabled: enabled })}
            aria-describedby="sql-mcp-enable-help"
          >
            Enable SQL MCP
          </Switch>
          <p id="sql-mcp-enable-help" className="text-body-regular text-text-secondary">
            Integrates <code>@adetxt/sql-mcp</code> so coding agents can inspect schemas and query project databases.
          </p>
        </div>

        <div className="border-t border-separator-border pt-3 flex flex-col gap-3">
          <Switch
            isSelected={!(settings?.enable_write_operations ?? false)}
            isDisabled={!settings || saving}
            onChange={(readOnly) => void onToggle({ sql_mcp_enable_write_operations: !readOnly })}
            aria-describedby="sql-mcp-readonly-help"
          >
            Read-only mode
          </Switch>
          <p id="sql-mcp-readonly-help" className="text-body-regular text-text-secondary">
            Blocks write operations (<code>INSERT</code>, <code>UPDATE</code>, <code>DELETE</code>, <code>CREATE</code>, <code>ALTER</code>, <code>DROP</code>, <code>TRUNCATE</code>). Turn off to pass <code>--enable-write-operations</code> to <code>sql-mcp</code>.
          </p>
        </div>

        <div className="border-t border-separator-border pt-4 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-body-medium text-text-primary">Database Credentials</h3>
              <p className="text-caption-1-regular text-text-secondary">
                Passwords are encrypted at rest with AES-256-GCM and can only be replaced, never viewed.
              </p>
            </div>
            <Button
              variant="secondary"
              size="small"
              leadingIcon={RiAddLine}
              disabled={!settings || saving}
              onClick={() => {
                setCredError("");
                setModalMode({ kind: "create" });
              }}
            >
              Add Credential
            </Button>
          </div>

          {credError && (
            <p role="alert" className="whitespace-pre-line wrap-anywhere text-body-regular text-text-error-primary">
              {credError}
            </p>
          )}

          {credentials.length === 0 ? (
            <div className="rounded-xl border border-separator-border bg-background-secondary-default px-4 py-3 text-body-regular text-text-secondary">
              No database credentials configured yet.
            </div>
          ) : (
            <ul className="divide-y divide-separator-border rounded-xl border border-separator-border bg-background-secondary-default">
              {credentials.map((cred) => (
                <li key={cred.id} className="flex flex-wrap items-start justify-between gap-3 px-3.5 py-3">
                  <div className="flex min-w-0 flex-1 items-start gap-2.5">
                    <RiDatabase2Line aria-hidden className="mt-0.5 size-4 shrink-0 text-foreground-icon-secondary" />
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-body-medium text-text-primary">{cred.name}</span>
                        <span className="rounded-full bg-background-primary-default px-2 py-0.5 text-caption-1-medium text-text-secondary border border-separator-border">
                          {cred.db_type}
                        </span>
                        <span className="rounded-full bg-background-primary-default px-2 py-0.5 text-caption-1-medium text-text-secondary border border-separator-border">
                          {formatEnvironment(cred.environment)}
                        </span>
                        {cred.has_password && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-background-primary-default px-2 py-0.5 text-caption-1-medium text-text-secondary border border-separator-border">
                            <RiLock2Line aria-hidden className="size-3" />
                            Encrypted
                          </span>
                        )}
                      </div>
                      <p className="truncate text-caption-1-regular text-text-secondary" dir="ltr">
                        {cred.db_type === "sqlite"
                          ? cred.database
                          : `${cred.username ? `${cred.username}@` : ""}${cred.host}${cred.port ? `:${cred.port}` : ""}/${cred.database} · SSL: ${SSL_LABELS[cred.ssl_mode]}`}
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        <span className="text-caption-1-regular text-text-tertiary">Projects:</span>
                        {(() => {
                          const activeProjects = cred.projects.filter((proj) =>
                            workspaces.some((ws) => ws.id === proj),
                          );
                          if (activeProjects.length === 0) {
                            return <span className="text-caption-1-regular text-text-tertiary">All workspaces</span>;
                          }
                          return activeProjects.map((proj) => (
                            <span
                              key={proj}
                              className="rounded-full border border-separator-border bg-background-primary-default px-2 py-0.5 text-caption-1-medium text-text-primary"
                            >
                              {proj}
                            </span>
                          ));
                        })()}
                      </div>
                      {testResults[cred.id] && (
                        <p
                          role={testResults[cred.id].ok ? "status" : "alert"}
                          className={cx(
                            "mt-1 inline-flex items-center gap-1.5 text-caption-1-regular wrap-anywhere",
                            testResults[cred.id].ok ? "text-text-secondary" : "text-text-error-primary",
                          )}
                        >
                          {testResults[cred.id].ok ? (
                            <RiCheckboxCircleLine aria-hidden className="size-3.5 shrink-0 text-foreground-icon-secondary" />
                          ) : (
                            <RiErrorWarningLine aria-hidden className="size-3.5 shrink-0 text-text-error-primary" />
                          )}
                          <span>
                            {testResults[cred.id].ok
                              ? `${testResults[cred.id].message} (${testResults[cred.id].latency_ms} ms)`
                              : testResults[cred.id].message}
                          </span>
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      variant="ghost"
                      size="small"
                      leadingIcon={RiPlugLine}
                      disabled={testingId === cred.id || deletingId === cred.id}
                      onClick={() => void testConnection(cred)}
                    >
                      {testingId === cred.id ? "Testing…" : "Test"}
                    </Button>
                    <Button
                      variant="ghost"
                      size="small"
                      leadingIcon={RiEditLine}
                      disabled={deletingId === cred.id}
                      onClick={() => {
                        setCredError("");
                        setModalMode({ kind: "edit", cred });
                      }}
                    >
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      size="small"
                      leadingIcon={RiDeleteBinLine}
                      disabled={deletingId === cred.id}
                      onClick={() => void deleteCredential(cred)}
                      aria-label={`Delete ${cred.name}`}
                    >
                      Delete
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {modalMode && (
        <DbCredentialModal
          key={modalMode.kind === "edit" ? modalMode.cred.id : "new-cred"}
          mode={modalMode}
          workspaces={workspaces}
          onSaved={(next) => {
            if (modalMode.kind === "edit") {
              const editedId = modalMode.cred.id;
              setTestResults((prev) => {
                const copy = { ...prev };
                delete copy[editedId];
                return copy;
              });
            }
            onCredentialsChanged(next);
            setModalMode(null);
          }}
          onClose={() => setModalMode(null)}
        />
      )}
    </section>
  );
}

function DbCredentialModal({
  mode,
  workspaces,
  onSaved,
  onClose,
}: {
  mode: { kind: "create" } | { kind: "edit"; cred: DbCredentialView };
  workspaces: WorkspaceSummary[];
  onSaved: (next: SqlMcpSettingsData) => void;
  onClose: () => void;
}) {
  const editing = mode.kind === "edit" ? mode.cred : null;
  const initialEnv = editing?.environment ?? "development";
  const isPresetEnv = (PRESET_ENVIRONMENTS as readonly string[]).includes(initialEnv);
  const [name, setName] = useState(editing?.name ?? "");
  const [dbType, setDbType] = useState<DbType>(editing?.db_type ?? "postgres");
  const [envPreset, setEnvPreset] = useState<string>(isPresetEnv ? initialEnv : "__custom__");
  const [customEnv, setCustomEnv] = useState<string>(isPresetEnv ? "" : initialEnv);
  const environment = envPreset === "__custom__" ? customEnv.trim() : envPreset;
  const [host, setHost] = useState(editing?.host ?? "localhost");
  const [port, setPort] = useState(
    editing?.port !== null && editing?.port !== undefined
      ? String(editing.port)
      : DEFAULT_PORTS[editing?.db_type ?? "postgres"],
  );
  const [database, setDatabase] = useState(editing?.database ?? "");
  const [username, setUsername] = useState(editing?.username ?? "");
  const [sslMode, setSslMode] = useState<SslMode>(editing?.ssl_mode ?? "prefer");
  const [extraParams, setExtraParams] = useState(editing?.extra_params ?? "");
  const [projects, setProjects] = useState<string[]>(editing?.projects ?? []);

  // Password is only provided on create, or explicitly replaced on edit.
  const [password, setPassword] = useState("");
  const [replacingPassword, setReplacingPassword] = useState(!editing);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const toggleProject = (id: string) => {
    setProjects((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleDbTypeChange = (next: DbType) => {
    setDbType(next);
    if (!editing || !port) {
      setPort(DEFAULT_PORTS[next]);
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;

    if (!environment) {
      setError("Environment name is required.");
      return;
    }

    const parsedPort = port.trim() ? Number.parseInt(port.trim(), 10) : null;
    if (port.trim() && (Number.isNaN(parsedPort) || (parsedPort ?? 0) <= 0 || (parsedPort ?? 0) > 65535)) {
      setError("Port must be a number between 1 and 65535.");
      return;
    }

    setBusy(true);
    setError("");
    try {
      const basePayload = {
        name: name.trim(),
        db_type: dbType,
        host: dbType === "sqlite" ? "" : host.trim(),
        port: dbType === "sqlite" ? null : parsedPort,
        database: database.trim(),
        username: dbType === "sqlite" ? "" : username.trim(),
        ssl_mode: sslMode,
        environment,
        projects,
        extra_params: extraParams.trim() || null,
      };

      const res = editing
        ? await apiRequest(
            `/api/settings/sql-mcp/credentials/${encodeURIComponent(editing.id)}`,
            "PUT",
            {
              ...basePayload,
              replace_password: replacingPassword && password ? password : null,
            },
          )
        : await apiRequest("/api/settings/sql-mcp/credentials", "POST", {
            ...basePayload,
            password: password || null,
          });

      const next: SqlMcpSettingsData = await res.json();
      onSaved(next);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal isOpen onOpenChange={(open) => !open && !busy && onClose()} size="lg">
      <ModalHeader
        title={editing ? `Edit ${editing.name}` : "Add Database Credential"}
        description="Credentials are encrypted at rest. Passwords can only be replaced, never viewed."
      />
      <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
        <ModalBody className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              label="Name"
              placeholder="Primary Postgres"
              value={name}
              onChange={setName}
              isRequired
              isDisabled={busy}
            />
            <Select
              label="Environment"
              selectedKey={envPreset}
              onSelectionChange={(key) => key && setEnvPreset(String(key))}
              isDisabled={busy}
            >
              <SelectItem id="development" textValue="Development">Development</SelectItem>
              <SelectItem id="staging" textValue="Staging">Staging</SelectItem>
              <SelectItem id="production" textValue="Production">Production</SelectItem>
              <SelectItem id="__custom__" textValue="Custom">Custom…</SelectItem>
            </Select>
          </div>

          {envPreset === "__custom__" && (
            <Input
              label="Custom Environment Name"
              placeholder="e.g. qa, uat, sandbox"
              value={customEnv}
              onChange={setCustomEnv}
              isRequired
              isDisabled={busy}
            />
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Select
              label="Database Type"
              selectedKey={dbType}
              onSelectionChange={(key) => key && handleDbTypeChange(String(key) as DbType)}
              isDisabled={busy}
            >
              <SelectItem id="postgres" textValue="PostgreSQL">PostgreSQL</SelectItem>
              <SelectItem id="mysql" textValue="MySQL">MySQL</SelectItem>
              <SelectItem id="sqlite" textValue="SQLite">SQLite</SelectItem>
            </Select>

            {dbType !== "sqlite" && (
              <Select
                label="SSL Mode"
                selectedKey={sslMode}
                onSelectionChange={(key) => key && setSslMode(String(key) as SslMode)}
                isDisabled={busy}
              >
                <SelectItem id="disable" textValue="Disable">Disable</SelectItem>
                <SelectItem id="prefer" textValue="Prefer">Prefer</SelectItem>
                <SelectItem id="require" textValue="Require">Require</SelectItem>
                <SelectItem id="verify-ca" textValue="Verify CA">Verify CA</SelectItem>
                <SelectItem id="verify-full" textValue="Verify Full">Verify Full</SelectItem>
              </Select>
            )}
          </div>

          {dbType !== "sqlite" ? (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <Input
                    label="Host"
                    placeholder="localhost"
                    value={host}
                    onChange={setHost}
                    isRequired
                    isDisabled={busy}
                  />
                </div>
                <Input
                  label="Port"
                  placeholder={DEFAULT_PORTS[dbType]}
                  value={port}
                  onChange={setPort}
                  isDisabled={busy}
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Input
                  label="Database"
                  placeholder="app_db"
                  value={database}
                  onChange={setDatabase}
                  isRequired
                  isDisabled={busy}
                />
                <Input
                  label="Username"
                  placeholder="postgres"
                  value={username}
                  onChange={setUsername}
                  isDisabled={busy}
                />
              </div>
            </>
          ) : (
            <Input
              label="Database File Path"
              placeholder="/path/to/database.sqlite"
              value={database}
              onChange={setDatabase}
              isRequired
              isDisabled={busy}
            />
          )}

          {dbType !== "sqlite" && (
            <div className="flex flex-col gap-2">
              {editing && !replacingPassword ? (
                <div className="flex items-center justify-between gap-3 rounded-xl border border-separator-border bg-background-secondary-default px-3.5 py-2.5">
                  <div className="flex items-center gap-2 text-body-regular text-text-secondary">
                    <RiLock2Line aria-hidden className="size-4 text-foreground-icon-secondary" />
                    <span>
                      {editing.has_password
                        ? "Password is encrypted. It cannot be viewed or edited."
                        : "No password saved."}
                    </span>
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="small"
                    disabled={busy}
                    onClick={() => setReplacingPassword(true)}
                  >
                    Replace Password
                  </Button>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  <Input
                    label={editing ? "New Password (Replace Only)" : "Password"}
                    type="password"
                    placeholder={editing ? "Enter new password to replace existing" : "Optional"}
                    value={password}
                    onChange={setPassword}
                    hint={
                      editing
                        ? "Leave blank to keep the existing encrypted password."
                        : "Encrypted at rest using AES-256-GCM."
                    }
                    isDisabled={busy}
                  />
                  {editing && (
                    <div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="small"
                        disabled={busy}
                        onClick={() => {
                          setPassword("");
                          setReplacingPassword(false);
                        }}
                      >
                        Cancel password replacement
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <Input
            label="Additional Options"
            placeholder="connect_timeout=10&application_name=engineer"
            value={extraParams}
            onChange={setExtraParams}
            hint="Optional query parameters appended to the connection string."
            isDisabled={busy}
          />

          <div className="flex flex-col gap-2">
            <span className="text-body-medium text-text-primary">Bind to Projects</span>
            <p className="text-caption-1-regular text-text-secondary">
              Select which registered workspaces can access this database. Leave all unselected to allow any workspace.
            </p>
            {workspaces.length === 0 ? (
              <p className="text-caption-1-regular text-text-tertiary">No registered workspaces found. Leaving all unselected allows any workspace.</p>
            ) : (
              <div className="flex flex-wrap gap-2 pt-1">
                {workspaces.map((ws) => {
                  const selected = projects.includes(ws.id);
                  return (
                    <button
                      key={ws.id}
                      type="button"
                      disabled={busy}
                      onClick={() => toggleProject(ws.id)}
                      aria-pressed={selected}
                      className={cx(
                        "cursor-pointer rounded-full border px-3 py-1 text-caption-1-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                        selected
                          ? "border-border-focus-ring bg-background-secondary-hover text-text-primary"
                          : "border-border-button-default bg-background-primary-default text-text-secondary hover:bg-background-secondary-hover",
                      )}
                    >
                      {ws.id}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {error && (
            <p role="alert" className="whitespace-pre-line wrap-anywhere text-body-regular text-text-error-primary">
              {error}
            </p>
          )}
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={busy}>
            {busy ? "Saving…" : editing ? "Save Changes" : "Add Credential"}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}
