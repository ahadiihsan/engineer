import { useCallback, useEffect, useRef, useState } from "react";
import {
  RiAddLine,
  RiAlertLine,
  RiDeleteBinLine,
  RiDownloadLine,
  RiEditLine,
  RiRefreshLine,
  RiSettings3Line,
} from "@remixicon/react";
import { Chip } from "@/components/base/badges/chip";
import { StatusDot } from "@/components/base/badges/status-dot";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Select, SelectItem } from "@/components/base/select/select";
import { Spinner } from "@/components/base/spinner/spinner";
import { cx } from "@/utils/cx";
import type {
  CloudEmbeddingEndpoint,
  EmbeddingDownloadState,
  EmbeddingPreset,
  EmbeddingSettingsResponse,
} from "../types";
import { formatBytes } from "../utils/attachments";

type Provider = "fastembed" | "open_ai_compat";

type Draft = {
  backend: Provider;
  presetId: string;
  model: string;
  dimensions: string;
  maxTokens: string;
  queryPrefix: string;
  documentPrefix: string;
  baseUrl: string;
  apiKeyEnv: string;
  apiKey: string;
  clearApiKey: boolean;
};

type CloudDraft = {
  id: string | null;
  label: string;
  baseUrl: string;
  model: string;
  dimensions: string;
  maxTokens: string;
  queryPrefix: string;
  documentPrefix: string;
  apiKeyEnv: string;
  apiKey: string;
  clearApiKey: boolean;
  hasApiKey: boolean;
};

function emptyCloudDraft(): CloudDraft {
  return {
    id: null,
    label: "",
    baseUrl: "",
    model: "",
    dimensions: "768",
    maxTokens: "2048",
    queryPrefix: "",
    documentPrefix: "",
    apiKeyEnv: "",
    apiKey: "",
    clearApiKey: false,
    hasApiKey: false,
  };
}

function cloudDraftFromEndpoint(endpoint: CloudEmbeddingEndpoint): CloudDraft {
  return {
    id: endpoint.id,
    label: endpoint.label,
    baseUrl: endpoint.base_url,
    model: endpoint.model,
    dimensions: String(endpoint.dimensions ?? 768),
    maxTokens: String(endpoint.max_tokens ?? 2048),
    queryPrefix: endpoint.query_prefix ?? "",
    documentPrefix: endpoint.document_prefix ?? "",
    apiKeyEnv: endpoint.api_key_env ?? "",
    apiKey: "",
    clearApiKey: false,
    hasApiKey: endpoint.has_api_key,
  };
}

async function api<T>(url: string, method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    ...(body !== undefined && {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  if (!res.ok) {
    const payload = await res.json().catch(() => null);
    throw new Error(payload?.error || "Engineer could not update embedding settings.");
  }
  return res.json() as Promise<T>;
}

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : "Could not reach Engineer.";

function draftFromResponse(data: EmbeddingSettingsResponse): Draft {
  const cfg = data.config;
  const backend: Provider = cfg.backend === "open_ai_compat" ? "open_ai_compat" : "fastembed";
  const preset =
    data.presets.find((p) => p.id === cfg.model) ??
    data.presets.find((p) => p.id === data.device.recommended_preset_id) ??
    data.presets[0];
  return {
    backend,
    presetId: preset?.id ?? "",
    model: backend === "open_ai_compat" ? (cfg.model ?? "") : "",
    dimensions: String(cfg.dimensions ?? preset?.dimensions ?? data.presets[0]?.dimensions ?? 768),
    maxTokens: String(cfg.max_tokens ?? preset?.max_tokens ?? 2048),
    queryPrefix: cfg.query_prefix ?? "",
    documentPrefix: cfg.document_prefix ?? "",
    baseUrl: cfg.base_url ?? "",
    apiKeyEnv: cfg.api_key_env ?? "",
    apiKey: "",
    clearApiKey: false,
  };
}

function buildPayload(draft: Draft, presets: EmbeddingPreset[]) {
  const preset = presets.find((p) => p.id === draft.presetId);
  const dimensions = Number(draft.dimensions);
  const maxTokens = Number(draft.maxTokens);
  if (draft.backend === "fastembed") {
    return {
      backend: "fastembed" as const,
      model: draft.presetId,
      dimensions: Number.isFinite(dimensions) && dimensions > 0 ? dimensions : (preset?.dimensions ?? 768),
      query_prefix: "",
      document_prefix: "",
      base_url: "",
      api_key_env: "",
    };
  }
  return {
    backend: "open_ai_compat" as const,
    model: draft.model.trim(),
    dimensions: Number.isFinite(dimensions) && dimensions > 0 ? dimensions : 768,
    max_tokens: Number.isFinite(maxTokens) && maxTokens > 0 ? maxTokens : 2048,
    query_prefix: draft.queryPrefix,
    document_prefix: draft.documentPrefix,
    base_url: draft.baseUrl.trim(),
    api_key_env: draft.apiKeyEnv.trim(),
    ...(draft.apiKey.trim() ? { api_key: draft.apiKey.trim() } : {}),
    ...(draft.clearApiKey ? { clear_api_key: true } : {}),
  };
}

export function EmbeddingSettings() {
  const [data, setData] = useState<EmbeddingSettingsResponse | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [startingPresetId, setStartingPresetId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [cloudEditor, setCloudEditor] = useState<CloudDraft | null>(null);
  const [cloudError, setCloudError] = useState("");
  const [cloudBusy, setCloudBusy] = useState(false);
  const [cloudTesting, setCloudTesting] = useState(false);
  const [confirmCloudDeleteId, setConfirmCloudDeleteId] = useState<string | null>(null);
  const previousDownloadStatus = useRef<string | undefined>(undefined);

  const load = useCallback(async (initializeDraft = false, silent = false) => {
    try {
      const next = await api<EmbeddingSettingsResponse>("/api/settings/embeddings");
      setData(next);
      setDraft((prev) => (initializeDraft || prev === null ? draftFromResponse(next) : prev));
    } catch (err) {
      if (!silent) setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(true);
  }, [load]);

  useEffect(() => {
    if (data?.download.status !== "downloading") return;
    const timer = window.setInterval(() => void load(false, true), 500);
    return () => window.clearInterval(timer);
  }, [data?.download.status, load]);

  useEffect(() => {
    const status = data?.download.status;
    const previous = previousDownloadStatus.current;
    previousDownloadStatus.current = status;
    if (previous === "downloading" && status === "ready") {
      setNotice("Model download finished.");
    }
    if (previous === "downloading" && status === "error") {
      setError(data?.download.error || "Embedding model download failed.");
    }
  }, [data?.download.status, data?.download.error]);

  const downloadingNow =
    startingPresetId !== null || data?.download.status === "downloading";
  const busy = saving || downloadingNow || testing || removingId !== null || !draft || !data;
  const selectedPreset = draft && data ? data.presets.find((p) => p.id === draft.presetId) : undefined;
  const selectedPresetDownloaded = selectedPreset?.downloaded ?? false;
  const dimensionOptions = selectedPreset
    ? Array.from(
        new Set([
          ...selectedPreset.dimension_options,
          ...(draft ? [Number(draft.dimensions)].filter((value) => Number.isFinite(value) && value > 0) : []),
        ]),
      ).sort((a, b) => b - a)
    : [];

  const updateDraft = (patch: Partial<Draft>) => {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
  };

  const selectPreset = (preset: EmbeddingPreset) => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            presetId: preset.id,
            dimensions: String(preset.dimensions),
            maxTokens: String(preset.max_tokens),
            queryPrefix: "",
            documentPrefix: "",
          }
        : prev,
    );
  };

  const handleDownload = async (preset: EmbeddingPreset) => {
    if (downloadingNow) return;
    setStartingPresetId(preset.id);
    setConfirmRemoveId(null);
    setError("");
    setNotice("");
    try {
      const state = await api<EmbeddingDownloadState>(
        "/api/settings/embeddings/download",
        "POST",
        { preset_id: preset.id },
      );
      setData((prev) => (prev ? { ...prev, download: state } : prev));
      if (state.status === "error") {
        setError(state.error || "Embedding model download failed.");
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setStartingPresetId(null);
    }
  };

  const handleRemove = async (preset: EmbeddingPreset) => {
    if (busy) return;
    setRemovingId(preset.id);
    setError("");
    setNotice("");
    try {
      const next = await api<EmbeddingSettingsResponse>(
        "/api/settings/embeddings/remove",
        "POST",
        { preset_id: preset.id },
      );
      setData(next);
      setConfirmRemoveId(null);
      setNotice(`${preset.label} removed.`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setRemovingId(null);
    }
  };

  const handleSave = async () => {
    if (!draft || !data) return;
    if (draft.backend === "fastembed" && !selectedPresetDownloaded) {
      setError("Download the selected preset before enabling embeddings.");
      return;
    }
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const payload = { ...buildPayload(draft, data.presets), enabled: true };
      const next = await api<EmbeddingSettingsResponse>(
        "/api/settings/embeddings",
        "PUT",
        payload,
      );
      setData(next);
      setDraft(draftFromResponse(next));
      setNotice("Embedding settings saved. Rebuild vectors in Context Resources to re-index existing files.");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDisable = async () => {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const next = await api<EmbeddingSettingsResponse>(
        "/api/settings/embeddings",
        "PUT",
        { enabled: false },
      );
      setData(next);
      setDraft(draftFromResponse(next));
      setNotice("Embeddings disabled. Context Resources will fall back to configured-only behavior.");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    if (!draft || !data) return;
    if (draft.backend === "fastembed" && !selectedPresetDownloaded) {
      setError("Download the selected preset before testing embeddings.");
      return;
    }
    setTesting(true);
    setError("");
    setNotice("");
    try {
      const result = await api<{ dimensions: number; elapsed_ms: number }>(
        "/api/settings/embeddings/test",
        "POST",
        buildPayload(draft, data.presets),
      );
      setNotice(
        `Connection works: model returned ${result.dimensions} dimensions in ${result.elapsed_ms} ms.`,
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setTesting(false);
    }
  };

  const updateCloudEditor = (patch: Partial<CloudDraft>) => {
    setCloudEditor((prev) => (prev ? { ...prev, ...patch } : prev));
  };

  const cloudPayload = (editor: CloudDraft) => ({
    ...(editor.id ? { id: editor.id } : {}),
    label: editor.label.trim(),
    base_url: editor.baseUrl.trim(),
    model: editor.model.trim(),
    dimensions: Number(editor.dimensions) || 768,
    max_tokens: Number(editor.maxTokens) || 2048,
    query_prefix: editor.queryPrefix,
    document_prefix: editor.documentPrefix,
    api_key_env: editor.apiKeyEnv.trim(),
    ...(editor.apiKey.trim() ? { api_key: editor.apiKey.trim() } : {}),
    ...(editor.clearApiKey ? { clear_api_key: true } : {}),
  });

  const saveCloudEndpoint = async () => {
    if (!cloudEditor) return;
    setCloudBusy(true);
    setCloudError("");
    setError("");
    setNotice("");
    try {
      const next = await api<EmbeddingSettingsResponse>(
        "/api/settings/embeddings/cloud-endpoints",
        "POST",
        cloudPayload(cloudEditor),
      );
      setData(next);
      setCloudEditor(null);
      setNotice(cloudEditor.id ? "Cloud endpoint updated." : "Cloud endpoint added.");
    } catch (err) {
      setCloudError(errorMessage(err));
    } finally {
      setCloudBusy(false);
    }
  };

  const testCloudEndpoint = async () => {
    if (!cloudEditor) return;
    setCloudTesting(true);
    setCloudError("");
    setError("");
    setNotice("");
    try {
      const result = await api<{ dimensions: number; elapsed_ms: number }>(
        "/api/settings/embeddings/test",
        "POST",
        {
          backend: "open_ai_compat",
          model: cloudEditor.model.trim(),
          dimensions: Number(cloudEditor.dimensions) || undefined,
          max_tokens: Number(cloudEditor.maxTokens) || undefined,
          query_prefix: cloudEditor.queryPrefix,
          document_prefix: cloudEditor.documentPrefix,
          base_url: cloudEditor.baseUrl.trim(),
          api_key_env: cloudEditor.apiKeyEnv.trim(),
          ...(cloudEditor.id ? { cloud_endpoint_id: cloudEditor.id } : {}),
          ...((!cloudEditor.id || cloudEditor.clearApiKey) && !cloudEditor.apiKey.trim()
            ? { clear_api_key: true }
            : {}),
          ...(cloudEditor.apiKey.trim() ? { api_key: cloudEditor.apiKey.trim() } : {}),
        },
      );
      setNotice(
        `Connection works: model returned ${result.dimensions} dimensions in ${result.elapsed_ms} ms.`,
      );
    } catch (err) {
      setCloudError(errorMessage(err));
    } finally {
      setCloudTesting(false);
    }
  };

  const activateCloudEndpoint = async (endpoint: CloudEmbeddingEndpoint) => {
    setCloudBusy(true);
    setError("");
    setNotice("");
    try {
      const next = await api<EmbeddingSettingsResponse>(
        `/api/settings/embeddings/cloud-endpoints/${encodeURIComponent(endpoint.id)}/activate`,
        "POST",
      );
      setData(next);
      setDraft((prev) =>
        prev ? { ...prev, backend: "open_ai_compat" } : draftFromResponse(next),
      );
      setNotice(`${endpoint.label} is now active.`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setCloudBusy(false);
    }
  };

  const deleteCloudEndpoint = async (endpoint: CloudEmbeddingEndpoint) => {
    setCloudBusy(true);
    setError("");
    setNotice("");
    try {
      const next = await api<EmbeddingSettingsResponse>(
        `/api/settings/embeddings/cloud-endpoints/${encodeURIComponent(endpoint.id)}`,
        "DELETE",
      );
      setData(next);
      setConfirmCloudDeleteId(null);
      if (cloudEditor?.id === endpoint.id) setCloudEditor(null);
      setNotice(`${endpoint.label} removed.`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setCloudBusy(false);
    }
  };

  if (loading && !data) {
    return (
      <section className="flex max-w-2xl flex-col gap-4">
        <div className="flex items-center gap-2 text-body-regular text-text-tertiary">
          <Spinner size="sm" />
          Loading embedding settings…
        </div>
      </section>
    );
  }

  if (!data || !draft) {
    return (
      <section className="flex max-w-2xl flex-col gap-4">
        <h2 className="text-title-2-semibold tracking-tight text-text-primary">Embeddings</h2>
        <p
          role="alert"
          className="rounded-xl border border-border-error-default bg-background-secondary-default px-3.5 py-2.5 text-body-regular text-text-error-primary"
        >
          {error || "Could not load embedding settings."}
        </p>
      </section>
    );
  }

  return (
    <section className="flex max-w-2xl flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-title-2-semibold tracking-tight text-text-primary">Embeddings</h2>
        <Chip variant="caption" color={data.ready ? "lime" : "neutral"}>
          {data.config.backend === "open_ai_compat" ? "Cloud" : "Local"} ·{" "}
          {data.ready ? "Ready" : "Not configured"}
        </Chip>
      </div>
      <p className="text-body-regular text-text-secondary">
        Used for Context Resources semantic search and vector retrieval across languages.
      </p>
      <p className="text-caption-1-regular text-text-tertiary">
        Device: {data.device.summary} →{" "}
        {data.presets.find((preset) => preset.id === data.device.recommended_preset_id)?.label ??
          data.device.recommended_preset_id}
      </p>

      {!data.ready && data.setup_message && (
        <div className="flex items-start gap-2 rounded-xl border border-border-button-default bg-background-secondary-default px-4 py-3 text-body-2-regular text-text-secondary">
          <RiAlertLine className="mt-0.5 size-4 shrink-0 text-foreground-icon-secondary" aria-hidden />
          <span>{data.setup_message}</span>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-border-error-default bg-background-secondary-default px-4 py-2.5 text-body-2-regular text-text-error-primary"
        >
          {error}
        </div>
      )}
      {notice && (
        <div
          role="status"
          className="rounded-xl border border-border-button-default bg-background-secondary-default px-4 py-2.5 text-body-2-regular text-text-secondary"
        >
          {notice}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {data.config.enabled && (
          <Button
            variant="secondary"
            size="small"
            disabled={busy}
            onClick={() => void handleDisable()}
          >
            Disable embeddings
          </Button>
        )}
        {draft.backend === "fastembed" && (
          <>
            <Button
              variant="secondary"
              size="small"
              leadingIcon={RiRefreshLine}
              disabled={busy || !selectedPresetDownloaded}
              title={selectedPresetDownloaded ? undefined : "Download the selected preset first"}
              onClick={() => void handleTest()}
            >
              {testing ? "Testing…" : "Test embedding"}
            </Button>
            <Button
              variant="primary"
              size="small"
              leadingIcon={RiSettings3Line}
              disabled={busy || !selectedPresetDownloaded}
              title={selectedPresetDownloaded ? undefined : "Download the selected preset first"}
              onClick={() => void handleSave()}
            >
              {saving ? "Saving…" : "Save & enable"}
            </Button>
          </>
        )}
      </div>

      <div className="flex flex-col gap-3 rounded-panel border border-line bg-surface shadow-rest p-4">
        <div>
          <p className="text-body-medium text-text-primary">Model source</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              size="small"
              variant={draft.backend === "fastembed" ? "primary" : "secondary"}
              disabled={busy}
              onClick={() => updateDraft({ backend: "fastembed" })}
            >
              Local
            </Button>
            <Button
              size="small"
              variant={draft.backend === "open_ai_compat" ? "primary" : "secondary"}
              disabled={busy}
              onClick={() => updateDraft({ backend: "open_ai_compat" })}
            >
              Cloud
            </Button>
          </div>
        </div>

        {draft.backend === "fastembed" ? (
          <div className="flex flex-col gap-3 border-t border-separator-border pt-3">
            <div className="flex flex-col gap-1 rounded-2xl border border-border-button-default p-1.5">
              {[...data.presets]
                .sort((a, b) => a.download_size_bytes - b.download_size_bytes)
                .map((preset) => {
                const selected = draft.presetId === preset.id;
                const recommended = preset.id === data.device.recommended_preset_id;
                const activeDownload =
                  data.download.preset_id === preset.id ? data.download : null;
                const isDownloadingPreset =
                  (data.download.status === "downloading" && activeDownload !== null) ||
                  startingPresetId === preset.id;
                const downloadedBytes = activeDownload?.downloaded_bytes ?? 0;
                const totalBytes =
                  activeDownload && activeDownload.total_bytes > 0
                    ? activeDownload.total_bytes
                    : preset.download_size_bytes;
                const percent =
                  totalBytes > 0
                    ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
                    : 0;
                return (
                  <div
                    key={preset.id}
                    className={cx(
                      "flex flex-col gap-2 rounded-xl p-3 transition-colors",
                      selected && "bg-background-secondary-default",
                    )}
                  >
                    <label className="flex cursor-pointer items-start gap-3">
                      <input
                        type="radio"
                        name="embedding-preset"
                        className="mt-1 accent-accent-600"
                        style={{ accentColor: "var(--color-accent-600)" }}
                        checked={selected}
                        disabled={Boolean(busy)}
                        onChange={() => selectPreset(preset)}
                      />
                      <span className="flex min-w-0 flex-col gap-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="text-body-medium text-text-primary">{preset.label}</span>
                          {recommended && (
                            <Chip variant="caption" color="lime">
                              Recommended
                            </Chip>
                          )}
                        </span>
                        <span className="text-caption-1-regular text-text-secondary">
                          {preset.description}
                        </span>
                        <span className="text-caption-1-regular text-text-secondary">
                          {preset.dimensions}d · {preset.language_note}
                        </span>
                      </span>
                    </label>
                    <div className="flex flex-wrap items-center justify-between gap-2 ps-6">
                      {isDownloadingPreset ? (
                        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                          <span className="inline-flex items-center gap-1.5 text-caption-1-medium text-text-secondary">
                            <Spinner size="sm" />
                            Downloading {percent}% · {formatBytes(downloadedBytes)} /{" "}
                            {formatBytes(totalBytes)}
                          </span>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-background-tertiary-default">
                            <div
                              className="h-full rounded-full bg-accent-600 transition-[width] duration-200"
                              style={{ width: `${percent}%` }}
                            />
                          </div>
                        </div>
                      ) : preset.downloaded ? (
                        <>
                          <span className="inline-flex items-center gap-1.5 text-caption-1-medium text-text-primary">
                            <StatusDot color="green" halo={false} />
                            Ready · {formatBytes(preset.cache_bytes || preset.download_size_bytes)}
                          </span>
                          {confirmRemoveId === preset.id ? (
                            <div className="flex items-center gap-1.5">
                              <Button
                                size="small"
                                variant="secondary"
                                disabled={Boolean(busy)}
                                onClick={() => setConfirmRemoveId(null)}
                              >
                                Cancel
                              </Button>
                              <Button
                                size="small"
                                variant="danger"
                                disabled={Boolean(busy)}
                                aria-label={`Remove ${preset.label}`}
                                onClick={() => void handleRemove(preset)}
                              >
                                {removingId === preset.id ? "Removing…" : "Remove"}
                              </Button>
                            </div>
                          ) : (
                            <Button
                              size="small"
                              variant="ghost"
                              className="text-text-destructive dark:text-text-error-primary"
                              leadingIcon={RiDeleteBinLine}
                              disabled={Boolean(busy)}
                              aria-label={`Remove ${preset.label}`}
                              onClick={() => setConfirmRemoveId(preset.id)}
                            >
                              Remove
                            </Button>
                          )}
                        </>
                      ) : (
                        <>
                          <span className="inline-flex items-center gap-1.5 text-caption-1-medium text-text-secondary">
                            <StatusDot color="yellow" halo={false} />
                            Not downloaded · {formatBytes(preset.download_size_bytes)}
                          </span>
                          <Button
                            size="small"
                            variant="secondary"
                            leadingIcon={RiDownloadLine}
                            disabled={Boolean(busy) || data.download.status === "downloading"}
                            aria-label={`Download ${preset.label}`}
                            onClick={() => void handleDownload(preset)}
                          >
                            Download
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {selectedPreset && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Select
                  label="Output dimensions"
                  selectedKey={draft.dimensions}
                  onSelectionChange={(key) => {
                    if (key) updateDraft({ dimensions: String(key) });
                  }}
                  isDisabled={busy}
                >
                  {dimensionOptions.map((dimensions) => (
                    <SelectItem key={dimensions} id={String(dimensions)} textValue={`${dimensions} dimensions`}>
                      {dimensions}
                      {dimensions === selectedPreset.dimensions ? " (default)" : ""}
                    </SelectItem>
                  ))}
                </Select>
              </div>
            )}

            <p className="text-caption-1-regular text-text-tertiary">
              Models download only when you click Download. Files are stored in{" "}
              <code className="font-mono">{data.cache_dir}</code>. EmbeddingGemma ONNX builds come
              from the onnx-community mirror under the Gemma license.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-3 border-t border-separator-border pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-body-medium text-text-primary">Cloud endpoints</p>
                <p className="text-caption-1-regular text-text-tertiary">
                  Add OpenAI-compatible API endpoints and pick which one to use.
                </p>
              </div>
              {!cloudEditor && (
                <Button
                  size="small"
                  variant="secondary"
                  leadingIcon={RiAddLine}
                  disabled={busy || cloudBusy}
                  onClick={() => {
                    setConfirmCloudDeleteId(null);
                    setCloudError("");
                    setCloudEditor(emptyCloudDraft());
                  }}
                >
                  Add endpoint
                </Button>
              )}
            </div>

            {data.cloud_endpoints.length === 0 && !cloudEditor && (
              <p className="rounded-xl border border-separator-border bg-background-secondary-default px-4 py-3 text-body-2-regular text-text-secondary">
                No cloud endpoints yet.
              </p>
            )}
            {data.cloud_endpoints.length > 0 && (
              <div className="flex flex-col gap-1 rounded-2xl border border-border-button-default p-1.5">
                {data.cloud_endpoints.map((endpoint) => {
                  const isActive =
                    data.config.backend === "open_ai_compat" &&
                    data.active_cloud_endpoint === endpoint.id;
                  return (
                    <div
                      key={endpoint.id}
                      className={cx(
                        "flex flex-col gap-2 rounded-xl p-3 transition-colors",
                        isActive && "bg-background-secondary-default",
                      )}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-body-medium text-text-primary">
                              {endpoint.label || endpoint.model}
                            </span>
                            {isActive && (
                              <Chip variant="caption" color="lime">
                                Active
                              </Chip>
                            )}
                          </div>
                          <p className="truncate font-mono text-caption-1-regular text-text-secondary">
                            {endpoint.model} · {endpoint.base_url}
                          </p>
                          <p className="text-caption-1-regular text-text-secondary">
                            {endpoint.dimensions ?? 768}d ·{" "}
                            {endpoint.has_api_key || endpoint.api_key_env
                              ? "API key configured"
                              : "No API key"}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {!isActive && (
                            <Button
                              size="small"
                              variant="secondary"
                              disabled={busy || cloudBusy}
                              aria-label={`Use ${endpoint.label || endpoint.model}`}
                              onClick={() => void activateCloudEndpoint(endpoint)}
                            >
                              Use
                            </Button>
                          )}
                          <Button
                            size="small"
                            variant="ghost"
                            leadingIcon={RiEditLine}
                            disabled={busy || cloudBusy}
                            aria-label={`Edit ${endpoint.label || endpoint.model}`}
                            onClick={() => {
                              setConfirmCloudDeleteId(null);
                              setCloudError("");
                              setCloudEditor(cloudDraftFromEndpoint(endpoint));
                            }}
                          >
                            Edit
                          </Button>
                          {confirmCloudDeleteId === endpoint.id ? (
                            <>
                              <Button
                                size="small"
                                variant="secondary"
                                disabled={busy || cloudBusy}
                                onClick={() => setConfirmCloudDeleteId(null)}
                              >
                                Cancel
                              </Button>
                              <Button
                                size="small"
                                variant="danger"
                                disabled={busy || cloudBusy}
                                aria-label={`Remove ${endpoint.label || endpoint.model}`}
                                onClick={() => void deleteCloudEndpoint(endpoint)}
                              >
                                Remove
                              </Button>
                            </>
                          ) : (
                            <Button
                              size="small"
                              variant="ghost"
                              className="text-text-destructive dark:text-text-error-primary"
                              leadingIcon={RiDeleteBinLine}
                              disabled={busy || cloudBusy}
                              aria-label={`Remove ${endpoint.label || endpoint.model}`}
                              onClick={() => setConfirmCloudDeleteId(endpoint.id)}
                            >
                              Remove
                            </Button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {cloudEditor && (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void saveCloudEndpoint();
                }}
                className="flex flex-col gap-3 border-t border-separator-border pt-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-body-medium text-text-primary">
                    {cloudEditor.id ? "Edit endpoint" : "Add endpoint"}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="small"
                      variant="secondary"
                      disabled={cloudBusy}
                      onClick={() => {
                        setCloudError("");
                        setCloudEditor(null);
                      }}
                    >
                      Cancel
                    </Button>
                    <Button
                      size="small"
                      variant="secondary"
                      leadingIcon={RiRefreshLine}
                      disabled={cloudBusy || cloudTesting}
                      onClick={() => void testCloudEndpoint()}
                    >
                      {cloudTesting ? "Testing…" : "Test connection"}
                    </Button>
                    <Button type="submit" size="small" variant="primary" disabled={cloudBusy}>
                      {cloudBusy ? "Saving…" : cloudEditor.id ? "Update endpoint" : "Add endpoint"}
                    </Button>
                  </div>
                </div>
                {cloudError && (
                  <p
                    role="alert"
                    className="rounded-xl border border-border-error-default bg-background-primary-default px-3.5 py-2.5 text-body-2-regular text-text-error-primary"
                  >
                    {cloudError}
                  </p>
                )}
                <Input
                  label="Label"
                  placeholder="Ollama local"
                  value={cloudEditor.label}
                  onChange={(value) => updateCloudEditor({ label: value })}
                  isDisabled={cloudBusy}
                  isRequired
                />
                <Input
                  label="Base URL"
                  placeholder="http://localhost:11434/v1"
                  value={cloudEditor.baseUrl}
                  onChange={(value) => updateCloudEditor({ baseUrl: value })}
                  isDisabled={cloudBusy}
                  isRequired
                />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Input
                    label="Model"
                    placeholder="text-embedding-3-small"
                    value={cloudEditor.model}
                    onChange={(value) => updateCloudEditor({ model: value })}
                    isDisabled={cloudBusy}
                    isRequired
                  />
                  <Input
                    label="Dimensions"
                    placeholder="768"
                    value={cloudEditor.dimensions}
                    onChange={(value) => updateCloudEditor({ dimensions: value })}
                    isDisabled={cloudBusy}
                    isRequired
                  />
                </div>
                <Input
                  label="Max tokens"
                  placeholder="2048"
                  value={cloudEditor.maxTokens}
                  onChange={(value) => updateCloudEditor({ maxTokens: value })}
                  isDisabled={cloudBusy}
                />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Input
                    label="Query prefix (optional)"
                    placeholder="search_query: "
                    value={cloudEditor.queryPrefix}
                    onChange={(value) => updateCloudEditor({ queryPrefix: value })}
                    isDisabled={cloudBusy}
                  />
                  <Input
                    label="Document prefix (optional)"
                    placeholder="search_document: "
                    value={cloudEditor.documentPrefix}
                    onChange={(value) => updateCloudEditor({ documentPrefix: value })}
                    isDisabled={cloudBusy}
                  />
                </div>
                <div className="border-t border-separator-border pt-3">
                  <p className="text-body-medium text-text-primary">API key</p>
                  <p className="mt-1 text-caption-1-regular text-text-tertiary">
                    Provide an environment variable name or store a key encrypted in{" "}
                    <code className="font-mono">config.yaml</code>. Never displayed after saving.
                  </p>
                  <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Input
                      label="API key env var"
                      placeholder="OPENAI_API_KEY"
                      value={cloudEditor.apiKeyEnv}
                      onChange={(value) => updateCloudEditor({ apiKeyEnv: value })}
                      isDisabled={cloudBusy}
                    />
                    <Input
                      label={cloudEditor.hasApiKey ? "Replace stored API key" : "Or enter API key"}
                      type="password"
                      placeholder={
                        cloudEditor.hasApiKey ? "Saved · enter a new key to replace" : "sk-..."
                      }
                      value={cloudEditor.apiKey}
                      onChange={(value) =>
                        updateCloudEditor({ apiKey: value, clearApiKey: false })
                      }
                      isDisabled={cloudBusy}
                    />
                  </div>
                  {cloudEditor.hasApiKey && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <Chip variant="caption" color="lime">
                        API key saved
                      </Chip>
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={cloudBusy}
                        onClick={() =>
                          updateCloudEditor({
                            apiKey: "",
                            clearApiKey: !cloudEditor.clearApiKey,
                          })
                        }
                      >
                        {cloudEditor.clearApiKey
                          ? "Keep stored key on save"
                          : "Clear stored key on save"}
                      </Button>
                    </div>
                  )}
                </div>
              </form>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
