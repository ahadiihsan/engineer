import { useCallback, useEffect, useRef, useState } from "react";
import { RiAddLine, RiDeleteBinLine, RiDownloadLine, RiEditLine, RiRefreshLine, RiSettings3Line } from "@remixicon/react";
import { Radio, RadioGroup } from "react-aria-components";
import type {
  CloudEmbeddingEndpoint,
  EmbeddingDownloadState,
  EmbeddingPreset,
  EmbeddingSettingsResponse,
} from "../types";
import { formatBytes } from "../utils/attachments";
import { Button } from "@/ds/Button";
import { Notice } from "@/ds/Notice";
import { Segmented, type SegmentOption } from "@/ds/Segmented";
import { Select } from "@/ds/Select";
import { Skeleton } from "@/ds/Skeleton";
import { Spinner } from "@/ds/Spinner";
import { StatusMark } from "@/ds/Status";
import { Tag } from "@/ds/Tag";
import { TextField } from "@/ds/TextField";
import { cx } from "@/ds/cx";

type Provider = "fastembed" | "open_ai_compat";

const SOURCE_OPTIONS: readonly SegmentOption<Provider>[] = [
  { id: "fastembed", label: "Local" },
  { id: "open_ai_compat", label: "Cloud" },
];

const DEFAULT_DIMENSIONS = 768;
const FULL_PERCENT = 100;
const CARD = "flex flex-col overflow-hidden rounded-panel border border-line bg-surface shadow-rest";
const ROW = "px-4 py-3.5";
const QUIET_DANGER = "text-fail data-hovered:bg-fail/5 data-hovered:text-fail";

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
      <section className={CARD}>
        <Skeleton label="Loading embedding settings" rows={4} className="p-4" />
      </section>
    );
  }

  if (!data || !draft) {
    return (
      <section className={CARD}>
        <header className="flex flex-col gap-0.5 border-b border-line px-4 py-3.5">
          <h2 className="text-heading text-ink">Embeddings</h2>
        </header>
        <Notice tone="error" className="m-4">
          {error || "Could not load embedding settings."}
        </Notice>
      </section>
    );
  }

  const recommendedLabel =
    data.presets.find((preset) => preset.id === data.device.recommended_preset_id)?.label ??
    data.device.recommended_preset_id;
  const setupMessage = data.ready ? null : data.setup_message;
  const sortedPresets = [...data.presets].sort((a, b) => a.download_size_bytes - b.download_size_bytes);

  return (
    <div className="flex flex-col gap-6">
      <section className={CARD}>
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3.5">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <h2 className="text-heading text-ink">Embeddings</h2>
            <p className="text-body text-pretty text-ink-soft">
              Used for Context Resources semantic search and vector retrieval across languages.
            </p>
          </div>
          <Tag tone={data.ready ? "soft" : "outline"}>
            {data.config.backend === "open_ai_compat" ? "Cloud" : "Local"} ·{" "}
            {data.ready ? "Ready" : "Not configured"}
          </Tag>
        </header>

        {(setupMessage || error || notice) && (
          <div className="flex flex-col gap-2 border-b border-line p-4">
            {setupMessage && <Notice>{setupMessage}</Notice>}
            {error && <Notice tone="error">{error}</Notice>}
            {notice && <Notice>{notice}</Notice>}
          </div>
        )}

        <div className="divide-y divide-line">
          <div className={cx(ROW, "flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1")}>
            <span className="text-label text-ink">Device</span>
            <span className="text-body text-ink-soft">
              {data.device.summary} → {recommendedLabel}
            </span>
          </div>
          <div className={cx(ROW, "flex flex-wrap items-center justify-end gap-2")}>
            {data.config.enabled && (
              <Button variant="secondary" size="small" isDisabled={busy} onPress={() => void handleDisable()}>
                Disable embeddings
              </Button>
            )}
            {draft.backend === "fastembed" && (
              <>
                <Button
                  variant="secondary"
                  size="small"
                  icon={RiRefreshLine}
                  isDisabled={busy || !selectedPresetDownloaded}
                  tip={selectedPresetDownloaded ? undefined : "Download the selected preset first"}
                  onPress={() => void handleTest()}
                >
                  {testing ? "Testing…" : "Test embedding"}
                </Button>
                <Button
                  variant="primary"
                  size="small"
                  icon={RiSettings3Line}
                  isDisabled={busy || !selectedPresetDownloaded}
                  tip={selectedPresetDownloaded ? undefined : "Download the selected preset first"}
                  onPress={() => void handleSave()}
                >
                  {saving ? "Saving…" : "Save & enable"}
                </Button>
              </>
            )}
          </div>
        </div>
      </section>

      <section className={CARD}>
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3.5">
          <h3 className="text-heading text-ink">Model source</h3>
          <Segmented
            label="Model source"
            options={SOURCE_OPTIONS}
            value={draft.backend}
            onChange={(backend) => updateDraft({ backend })}
            isDisabled={busy}
          />
        </header>

        {draft.backend === "fastembed" ? (
          <div className="divide-y divide-line">
            <RadioGroup
              aria-label="Embedding model"
              value={draft.presetId}
              onChange={(presetId) => {
                const preset = data.presets.find(({ id }) => id === presetId);
                if (preset) selectPreset(preset);
              }}
              isDisabled={busy}
              className="divide-y divide-line"
            >
              {sortedPresets.map((preset) => {
                const selected = draft.presetId === preset.id;
                const recommended = preset.id === data.device.recommended_preset_id;
                const activeDownload = data.download.preset_id === preset.id ? data.download : null;
                const isDownloadingPreset =
                  (data.download.status === "downloading" && activeDownload !== null) ||
                  startingPresetId === preset.id;
                const downloadedBytes = activeDownload?.downloaded_bytes ?? 0;
                const totalBytes =
                  activeDownload && activeDownload.total_bytes > 0
                    ? activeDownload.total_bytes
                    : preset.download_size_bytes;
                const percent =
                  totalBytes > 0 ? Math.min(FULL_PERCENT, Math.round((downloadedBytes / totalBytes) * FULL_PERCENT)) : 0;
                return (
                  <div
                    key={preset.id}
                    className={cx(ROW, "flex flex-col gap-2 transition-[background-color] duration-150", selected && "bg-ink/3")}
                  >
                    <Radio value={preset.id} className="group flex cursor-pointer items-start gap-3 data-disabled:cursor-not-allowed">
                      <span
                        aria-hidden
                        className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border border-line-strong bg-surface transition-[border-color,background-color,box-shadow] duration-150 group-data-hovered:border-ink/35 group-data-selected:border-ink group-data-selected:bg-ink group-data-focus-visible:ring-2 group-data-focus-visible:ring-ink group-data-focus-visible:ring-offset-2 group-data-focus-visible:ring-offset-surface"
                      >
                        <span className="size-1.5 rounded-full bg-surface opacity-0 transition-opacity duration-150 group-data-selected:opacity-100" />
                      </span>
                      <span className="flex min-w-0 flex-col gap-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="text-label text-ink">{preset.label}</span>
                          {recommended && <Tag>Recommended</Tag>}
                        </span>
                        <span className="text-caption font-normal text-ink-soft">{preset.description}</span>
                        <span className="text-caption font-normal text-ink-soft">
                          {preset.dimensions}d · {preset.language_note}
                        </span>
                      </span>
                    </Radio>
                    {/* The radio group moves its selection on arrow keys from anywhere inside it; the buttons here are not choices. */}
                    <div className="flex flex-wrap items-center justify-between gap-2 ps-7" onKeyDown={(event) => event.stopPropagation()}>
                      {isDownloadingPreset ? (
                        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                          <span className="inline-flex items-center gap-1.5 text-caption text-ink-soft">
                            <Spinner size="small" label={`Downloading ${preset.label}`} />
                            Downloading {percent}% · {formatBytes(downloadedBytes)} / {formatBytes(totalBytes)}
                          </span>
                          <div aria-hidden className="h-1.5 w-full overflow-hidden rounded-full bg-ink/8">
                            <div
                              className="h-full rounded-full bg-ink transition-[width] duration-200"
                              style={{ width: `${percent}%` }}
                            />
                          </div>
                        </div>
                      ) : preset.downloaded ? (
                        <>
                          <span className="inline-flex items-center gap-1.5 text-caption text-ink">
                            <StatusMark state="done" />
                            Ready · {formatBytes(preset.cache_bytes || preset.download_size_bytes)}
                          </span>
                          {confirmRemoveId === preset.id ? (
                            <div className="flex items-center gap-1.5">
                              <Button size="small" variant="secondary" isDisabled={busy} onPress={() => setConfirmRemoveId(null)}>
                                Cancel
                              </Button>
                              <Button
                                size="small"
                                variant="danger"
                                isDisabled={busy}
                                aria-label={`Remove ${preset.label}`}
                                onPress={() => void handleRemove(preset)}
                              >
                                {removingId === preset.id ? "Removing…" : "Remove"}
                              </Button>
                            </div>
                          ) : (
                            <Button
                              size="small"
                              variant="quiet"
                              className={QUIET_DANGER}
                              icon={RiDeleteBinLine}
                              isDisabled={busy}
                              aria-label={`Remove ${preset.label}`}
                              onPress={() => setConfirmRemoveId(preset.id)}
                            >
                              Remove
                            </Button>
                          )}
                        </>
                      ) : (
                        <>
                          <span className="inline-flex items-center gap-1.5 text-caption text-ink-soft">
                            <StatusMark state="idle" />
                            Not downloaded · {formatBytes(preset.download_size_bytes)}
                          </span>
                          <Button
                            size="small"
                            variant="secondary"
                            icon={RiDownloadLine}
                            isDisabled={busy || data.download.status === "downloading"}
                            aria-label={`Download ${preset.label}`}
                            onPress={() => void handleDownload(preset)}
                          >
                            Download
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </RadioGroup>

            {selectedPreset && (
              <div className={cx(ROW, "grid grid-cols-1 gap-3 sm:grid-cols-2")}>
                <Select
                  label="Output dimensions"
                  options={dimensionOptions.map((dimensions) => ({
                    id: String(dimensions),
                    label: dimensions === selectedPreset.dimensions ? `${dimensions} (default)` : String(dimensions),
                  }))}
                  value={draft.dimensions}
                  onChange={(dimensions) => updateDraft({ dimensions })}
                  isDisabled={busy}
                />
              </div>
            )}

            <p className={cx(ROW, "text-caption font-normal text-pretty text-ink-soft")}>
              Models download only when you click Download. Files are stored in{" "}
              <code className="font-mono">{data.cache_dir}</code>. EmbeddingGemma ONNX builds come
              from the onnx-community mirror under the Gemma license.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-line">
            <div className={cx(ROW, "flex flex-wrap items-center justify-between gap-3")}>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <p className="text-label text-ink">Cloud endpoints</p>
                <p className="text-body text-pretty text-ink-soft">
                  Add OpenAI-compatible API endpoints and pick which one to use.
                </p>
              </div>
              {!cloudEditor && (
                <Button
                  size="small"
                  variant="secondary"
                  icon={RiAddLine}
                  isDisabled={busy || cloudBusy}
                  onPress={() => {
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
              <p className={cx(ROW, "text-body text-ink-soft")}>No cloud endpoints yet.</p>
            )}
            {data.cloud_endpoints.map((endpoint) => {
              const isActive =
                data.config.backend === "open_ai_compat" && data.active_cloud_endpoint === endpoint.id;
              const endpointName = endpoint.label || endpoint.model;
              return (
                <div
                  key={endpoint.id}
                  className={cx(ROW, "flex flex-wrap items-start justify-between gap-3", isActive && "bg-ink/3")}
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-label text-ink">{endpointName}</span>
                      {isActive && <Tag>Active</Tag>}
                    </div>
                    <p className="truncate font-mono text-caption font-normal text-ink-soft">
                      {endpoint.model} · {endpoint.base_url}
                    </p>
                    <p className="text-caption font-normal text-ink-soft">
                      {endpoint.dimensions ?? DEFAULT_DIMENSIONS}d ·{" "}
                      {endpoint.has_api_key || endpoint.api_key_env ? "API key configured" : "No API key"}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {!isActive && (
                      <Button
                        size="small"
                        variant="secondary"
                        isDisabled={busy || cloudBusy}
                        aria-label={`Use ${endpointName}`}
                        onPress={() => void activateCloudEndpoint(endpoint)}
                      >
                        Use
                      </Button>
                    )}
                    <Button
                      size="small"
                      variant="quiet"
                      icon={RiEditLine}
                      isDisabled={busy || cloudBusy}
                      aria-label={`Edit ${endpointName}`}
                      onPress={() => {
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
                          isDisabled={busy || cloudBusy}
                          onPress={() => setConfirmCloudDeleteId(null)}
                        >
                          Cancel
                        </Button>
                        <Button
                          size="small"
                          variant="danger"
                          isDisabled={busy || cloudBusy}
                          aria-label={`Remove ${endpointName}`}
                          onPress={() => void deleteCloudEndpoint(endpoint)}
                        >
                          Remove
                        </Button>
                      </>
                    ) : (
                      <Button
                        size="small"
                        variant="quiet"
                        className={QUIET_DANGER}
                        icon={RiDeleteBinLine}
                        isDisabled={busy || cloudBusy}
                        aria-label={`Remove ${endpointName}`}
                        onPress={() => setConfirmCloudDeleteId(endpoint.id)}
                      >
                        Remove
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}

            {cloudEditor && (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void saveCloudEndpoint();
                }}
                className={cx(ROW, "flex flex-col gap-3")}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-label text-ink">{cloudEditor.id ? "Edit endpoint" : "Add endpoint"}</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="small"
                      variant="secondary"
                      isDisabled={cloudBusy}
                      onPress={() => {
                        setCloudError("");
                        setCloudEditor(null);
                      }}
                    >
                      Cancel
                    </Button>
                    <Button
                      size="small"
                      variant="secondary"
                      icon={RiRefreshLine}
                      isDisabled={cloudBusy || cloudTesting}
                      onPress={() => void testCloudEndpoint()}
                    >
                      {cloudTesting ? "Testing…" : "Test connection"}
                    </Button>
                    <Button type="submit" size="small" variant="primary" isDisabled={cloudBusy}>
                      {cloudBusy ? "Saving…" : cloudEditor.id ? "Update endpoint" : "Add endpoint"}
                    </Button>
                  </div>
                </div>
                {cloudError && <Notice tone="error">{cloudError}</Notice>}
                <TextField
                  label="Label"
                  placeholder="Ollama local"
                  value={cloudEditor.label}
                  onChange={(value) => updateCloudEditor({ label: value })}
                  isDisabled={cloudBusy}
                  isRequired
                />
                <TextField
                  label="Base URL"
                  placeholder="http://localhost:11434/v1"
                  value={cloudEditor.baseUrl}
                  onChange={(value) => updateCloudEditor({ baseUrl: value })}
                  isDisabled={cloudBusy}
                  isRequired
                />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <TextField
                    label="Model"
                    placeholder="text-embedding-3-small"
                    value={cloudEditor.model}
                    onChange={(value) => updateCloudEditor({ model: value })}
                    isDisabled={cloudBusy}
                    isRequired
                  />
                  <TextField
                    label="Dimensions"
                    placeholder="768"
                    value={cloudEditor.dimensions}
                    onChange={(value) => updateCloudEditor({ dimensions: value })}
                    isDisabled={cloudBusy}
                    isRequired
                  />
                </div>
                <TextField
                  label="Max tokens"
                  placeholder="2048"
                  value={cloudEditor.maxTokens}
                  onChange={(value) => updateCloudEditor({ maxTokens: value })}
                  isDisabled={cloudBusy}
                />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <TextField
                    label="Query prefix (optional)"
                    placeholder="search_query: "
                    value={cloudEditor.queryPrefix}
                    onChange={(value) => updateCloudEditor({ queryPrefix: value })}
                    isDisabled={cloudBusy}
                  />
                  <TextField
                    label="Document prefix (optional)"
                    placeholder="search_document: "
                    value={cloudEditor.documentPrefix}
                    onChange={(value) => updateCloudEditor({ documentPrefix: value })}
                    isDisabled={cloudBusy}
                  />
                </div>
                <div className="flex flex-col gap-3 border-t border-line pt-3">
                  <div className="flex flex-col gap-0.5">
                    <p className="text-label text-ink">API key</p>
                    <p className="text-body text-pretty text-ink-soft">
                      Provide an environment variable name or store a key encrypted in{" "}
                      <code className="font-mono">config.yaml</code>. Never displayed after saving.
                    </p>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <TextField
                      label="API key env var"
                      placeholder="OPENAI_API_KEY"
                      value={cloudEditor.apiKeyEnv}
                      onChange={(value) => updateCloudEditor({ apiKeyEnv: value })}
                      isDisabled={cloudBusy}
                    />
                    <TextField
                      label={cloudEditor.hasApiKey ? "Replace stored API key" : "Or enter API key"}
                      type="password"
                      placeholder={cloudEditor.hasApiKey ? "Saved · enter a new key to replace" : "sk-..."}
                      value={cloudEditor.apiKey}
                      onChange={(value) => updateCloudEditor({ apiKey: value, clearApiKey: false })}
                      isDisabled={cloudBusy}
                    />
                  </div>
                  {cloudEditor.hasApiKey && (
                    <div className="flex flex-wrap items-center gap-2">
                      <Tag>API key saved</Tag>
                      <Button
                        size="tiny"
                        variant="quiet"
                        isDisabled={cloudBusy}
                        onPress={() => updateCloudEditor({ apiKey: "", clearApiKey: !cloudEditor.clearApiKey })}
                      >
                        {cloudEditor.clearApiKey ? "Keep stored key on save" : "Clear stored key on save"}
                      </Button>
                    </div>
                  )}
                </div>
              </form>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
