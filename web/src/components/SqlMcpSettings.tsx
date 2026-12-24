import { useState, type FormEvent } from "react";
import { RiAddLine, RiDatabase2Line, RiDeleteBinLine, RiEditLine, RiLock2Line, RiPlugLine } from "@remixicon/react";
import type {
  DbCredentialView,
  DbType,
  SqlMcpSettings as SqlMcpSettingsData,
  SslMode,
  WorkspaceSummary,
} from "../types";
import { Button } from "@/ds/Button";
import { DialogBody, DialogFooter, DialogFrame, DialogHeader } from "@/ds/Dialog";
import { Notice } from "@/ds/Notice";
import { Select, type SelectOption } from "@/ds/Select";
import { StatusMark } from "@/ds/Status";
import { Switch } from "@/ds/Switch";
import { Tag } from "@/ds/Tag";
import { TextField } from "@/ds/TextField";
import { cx } from "@/ds/cx";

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
const CUSTOM_ENVIRONMENT = "__custom__";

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

const ENVIRONMENT_OPTIONS: readonly SelectOption<string>[] = [
  ...PRESET_ENVIRONMENTS.map((id) => ({ id, label: ENV_LABELS[id] })),
  { id: CUSTOM_ENVIRONMENT, label: "Custom…" },
];

const DB_TYPE_OPTIONS: readonly SelectOption<DbType>[] = [
  { id: "postgres", label: "PostgreSQL" },
  { id: "mysql", label: "MySQL" },
  { id: "sqlite", label: "SQLite" },
];

const SSL_OPTIONS: readonly SelectOption<SslMode>[] = (Object.keys(SSL_LABELS) as SslMode[]).map((id) => ({
  id,
  label: SSL_LABELS[id],
}));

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
    <div className="flex flex-col gap-6">
      <section className="flex flex-col overflow-hidden rounded-panel border border-line bg-surface shadow-rest">
        <header className="flex flex-col gap-0.5 border-b border-line px-4 py-3.5">
          <h2 className="text-heading text-ink">SQL MCP</h2>
        </header>

        {serverLoaded && !settings && (
          <Notice tone="error" className="m-4">
            This page is connected to an older Engineer server that does not support SQL MCP settings yet. Restart{" "}
            <code>engineer ui</code> and reload the page.
          </Notice>
        )}

        <div className="divide-y divide-line">
          <div className="flex items-start justify-between gap-4 px-4 py-3.5">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span id="sql-mcp-enable-label" className="text-label text-ink">Enable SQL MCP</span>
              <p id="sql-mcp-enable-help" className="text-body text-pretty text-ink-soft">
                Integrates <code>@adetxt/sql-mcp</code> so coding agents can inspect schemas and query project databases.
              </p>
            </div>
            <Switch
              aria-labelledby="sql-mcp-enable-label"
              aria-describedby="sql-mcp-enable-help"
              isSelected={settings?.enabled ?? false}
              isDisabled={!settings || saving}
              onChange={(enabled) => void onToggle({ sql_mcp_enabled: enabled })}
            />
          </div>

          <div className="flex items-start justify-between gap-4 px-4 py-3.5">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span id="sql-mcp-readonly-label" className="text-label text-ink">Read-only mode</span>
              <p id="sql-mcp-readonly-help" className="text-body text-pretty text-ink-soft">
                Blocks write operations (<code>INSERT</code>, <code>UPDATE</code>, <code>DELETE</code>, <code>CREATE</code>, <code>ALTER</code>, <code>DROP</code>, <code>TRUNCATE</code>). Turn off to pass <code>--enable-write-operations</code> to <code>sql-mcp</code>.
              </p>
            </div>
            <Switch
              aria-labelledby="sql-mcp-readonly-label"
              aria-describedby="sql-mcp-readonly-help"
              isSelected={!(settings?.enable_write_operations ?? false)}
              isDisabled={!settings || saving}
              onChange={(readOnly) => void onToggle({ sql_mcp_enable_write_operations: !readOnly })}
            />
          </div>
        </div>
      </section>

      <section className="flex flex-col overflow-hidden rounded-panel border border-line bg-surface shadow-rest">
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3.5">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <h3 className="text-heading text-ink">Database Credentials</h3>
            <p className="text-body text-pretty text-ink-soft">
              Passwords are encrypted at rest with AES-256-GCM and can only be replaced, never viewed.
            </p>
          </div>
          <Button
            variant="secondary"
            size="small"
            icon={RiAddLine}
            isDisabled={!settings || saving}
            onPress={() => {
              setCredError("");
              setModalMode({ kind: "create" });
            }}
          >
            Add Credential
          </Button>
        </header>

        {credError && (
          <Notice tone="error" className="m-4">
            {credError}
          </Notice>
        )}

        {credentials.length === 0 ? (
          <p className="px-4 py-3.5 text-body text-ink-soft">No database credentials configured yet.</p>
        ) : (
          <ul className="divide-y divide-line">
            {credentials.map((cred) => {
              const boundProjects = cred.projects.filter((proj) => workspaces.some((ws) => ws.id === proj));
              const testResult = testResults[cred.id];
              return (
                <li key={cred.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3.5">
                  <div className="flex min-w-0 flex-1 items-start gap-2.5">
                    <RiDatabase2Line aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-soft" />
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-label text-ink">{cred.name}</span>
                        <Tag tone="outline">{cred.db_type}</Tag>
                        <Tag>{formatEnvironment(cred.environment)}</Tag>
                        {cred.has_password && (
                          <Tag>
                            <RiLock2Line aria-hidden className="size-3" />
                            Encrypted
                          </Tag>
                        )}
                      </div>
                      <p className="truncate text-caption font-normal text-ink-soft" dir="ltr">
                        {cred.db_type === "sqlite"
                          ? cred.database
                          : `${cred.username ? `${cred.username}@` : ""}${cred.host}${cred.port ? `:${cred.port}` : ""}/${cred.database} · SSL: ${SSL_LABELS[cred.ssl_mode]}`}
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        <span className="text-caption font-normal text-ink-soft">Projects:</span>
                        {boundProjects.length === 0 ? (
                          <span className="text-caption font-normal text-ink-soft">All workspaces</span>
                        ) : (
                          boundProjects.map((proj) => (
                            <Tag key={proj} tone="outline">
                              {proj}
                            </Tag>
                          ))
                        )}
                      </div>
                      {testResult && (
                        <p
                          role={testResult.ok ? "status" : "alert"}
                          className={cx(
                            "mt-1 inline-flex items-center gap-1.5 text-caption font-normal wrap-anywhere",
                            testResult.ok ? "text-ink-soft" : "text-fail",
                          )}
                        >
                          <StatusMark state={testResult.ok ? "done" : "failed"} />
                          <span>
                            {testResult.ok ? `${testResult.message} (${testResult.latency_ms} ms)` : testResult.message}
                          </span>
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      variant="quiet"
                      size="small"
                      icon={RiPlugLine}
                      isDisabled={testingId === cred.id || deletingId === cred.id}
                      onPress={() => void testConnection(cred)}
                    >
                      {testingId === cred.id ? "Testing…" : "Test"}
                    </Button>
                    <Button
                      variant="quiet"
                      size="small"
                      icon={RiEditLine}
                      isDisabled={deletingId === cred.id}
                      onPress={() => {
                        setCredError("");
                        setModalMode({ kind: "edit", cred });
                      }}
                    >
                      Edit
                    </Button>
                    <Button
                      variant="quiet"
                      size="small"
                      icon={RiDeleteBinLine}
                      isDisabled={deletingId === cred.id}
                      onPress={() => void deleteCredential(cred)}
                      aria-label={`Delete ${cred.name}`}
                    >
                      Delete
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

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
    </div>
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
  const [envPreset, setEnvPreset] = useState<string>(isPresetEnv ? initialEnv : CUSTOM_ENVIRONMENT);
  const [customEnv, setCustomEnv] = useState<string>(isPresetEnv ? "" : initialEnv);
  const environment = envPreset === CUSTOM_ENVIRONMENT ? customEnv.trim() : envPreset;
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
    <DialogFrame isOpen onOpenChange={(open) => !open && !busy && onClose()} size="medium">
      <DialogHeader
        title={editing ? `Edit ${editing.name}` : "Add Database Credential"}
        description="Credentials are encrypted at rest. Passwords can only be replaced, never viewed."
      />
      <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
        <DialogBody className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <TextField
              label="Name"
              placeholder="Primary Postgres"
              value={name}
              onChange={setName}
              isRequired
              isDisabled={busy}
            />
            <Select
              label="Environment"
              options={ENVIRONMENT_OPTIONS}
              value={envPreset}
              onChange={setEnvPreset}
              isDisabled={busy}
            />
          </div>

          {envPreset === CUSTOM_ENVIRONMENT && (
            <TextField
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
              options={DB_TYPE_OPTIONS}
              value={dbType}
              onChange={handleDbTypeChange}
              isDisabled={busy}
            />

            {dbType !== "sqlite" && (
              <Select
                label="SSL Mode"
                options={SSL_OPTIONS}
                value={sslMode}
                onChange={setSslMode}
                isDisabled={busy}
              />
            )}
          </div>

          {dbType !== "sqlite" ? (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <TextField
                    label="Host"
                    placeholder="localhost"
                    value={host}
                    onChange={setHost}
                    isRequired
                    isDisabled={busy}
                  />
                </div>
                <TextField
                  label="Port"
                  placeholder={DEFAULT_PORTS[dbType]}
                  value={port}
                  onChange={setPort}
                  isDisabled={busy}
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <TextField
                  label="Database"
                  placeholder="app_db"
                  value={database}
                  onChange={setDatabase}
                  isRequired
                  isDisabled={busy}
                />
                <TextField
                  label="Username"
                  placeholder="postgres"
                  value={username}
                  onChange={setUsername}
                  isDisabled={busy}
                />
              </div>
            </>
          ) : (
            <TextField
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
                <div className="flex items-center justify-between gap-3 rounded-card border border-line bg-ground px-3.5 py-2.5">
                  <div className="flex items-center gap-2 text-body text-ink-soft">
                    <RiLock2Line aria-hidden className="size-4 text-ink-soft" />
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
                    isDisabled={busy}
                    onPress={() => setReplacingPassword(true)}
                  >
                    Replace Password
                  </Button>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  <TextField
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
                        variant="quiet"
                        size="small"
                        isDisabled={busy}
                        onPress={() => {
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

          <TextField
            label="Additional Options"
            placeholder="connect_timeout=10&application_name=engineer"
            value={extraParams}
            onChange={setExtraParams}
            hint="Optional query parameters appended to the connection string."
            isDisabled={busy}
          />

          <div className="flex flex-col gap-2">
            <span className="text-label text-ink">Bind to Projects</span>
            <p className="text-caption font-normal text-ink-soft">
              Select which registered workspaces can access this database. Leave all unselected to allow any workspace.
            </p>
            {workspaces.length === 0 ? (
              <p className="text-caption font-normal text-ink-soft">No registered workspaces found. Leaving all unselected allows any workspace.</p>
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
                        "cursor-pointer rounded-full border px-3 py-1 text-caption transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink",
                        selected
                          ? "border-ink bg-ink/6 text-ink"
                          : "border-line-strong bg-surface text-ink-soft hover:bg-ink/6",
                      )}
                    >
                      {ws.id}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {error && <Notice tone="error">{error}</Notice>}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" isDisabled={busy} onPress={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" isDisabled={busy}>
            {busy ? "Saving…" : editing ? "Save Changes" : "Add Credential"}
          </Button>
        </DialogFooter>
      </form>
    </DialogFrame>
  );
}
