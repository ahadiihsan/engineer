use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;

use axum::extract::{Path as AxumPath, State};
use axum::Json;
use chrono::{DateTime, Utc};
use engineer_core::config::{
    CloudEmbeddingEndpoint, EmbeddingBackend, EmbeddingConfig, GlobalConfig,
};
use engineer_core::embedding_secrets::encrypt_api_key;
use engineer_core::embeddings::{
    build_embedder, download_local_preset, effective_cache_dir, embedding_setup_state,
    preset_cache_bytes, preset_downloaded_for, remove_local_preset, valid_http_url, EmbedderCache,
};
use engineer_core::rag::{embedding_presets, find_embedding_preset};
use serde::{Deserialize, Serialize};

use crate::{ApiError, AppState};

const MAX_DIMENSIONS: usize = 8192;
const MAX_TOKENS_LIMIT: usize = 32768;

#[derive(Default)]
pub(crate) struct EmbeddingRuntime {
    pub(crate) cache: EmbedderCache,
    download: Mutex<Option<DownloadState>>,
}

#[derive(Clone)]
enum DownloadStatus {
    Downloading,
    Ready,
    Error(String),
}

#[derive(Clone)]
struct DownloadState {
    preset_id: String,
    status: DownloadStatus,
    started_at: DateTime<Utc>,
    finished_at: Option<DateTime<Utc>>,
    downloaded_bytes: u64,
    total_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct DeviceInfoDto {
    pub cpu_cores: Option<usize>,
    pub memory_bytes: Option<u64>,
    pub summary: String,
    pub recommended_preset_id: &'static str,
}

static DEVICE_INFO: OnceLock<DeviceInfoDto> = OnceLock::new();

#[derive(Debug, Serialize)]
pub(crate) struct EmbeddingConfigDto {
    pub enabled: bool,
    pub backend: EmbeddingBackend,
    pub model: Option<String>,
    pub dimensions: Option<usize>,
    pub max_tokens: Option<usize>,
    pub query_prefix: Option<String>,
    pub document_prefix: Option<String>,
    pub cache_dir: Option<String>,
    pub base_url: Option<String>,
    pub api_key_env: Option<String>,
    pub has_api_key: bool,
}

#[derive(Debug, Serialize)]
pub(crate) struct EmbeddingPresetDto {
    pub id: &'static str,
    pub label: &'static str,
    pub backend: EmbeddingBackend,
    pub dimensions: usize,
    pub max_tokens: usize,
    pub download_size_bytes: u64,
    pub description: &'static str,
    pub language_note: &'static str,
    pub dimension_options: Vec<usize>,
    pub downloaded: bool,
    pub cache_bytes: u64,
}

#[derive(Debug, Serialize)]
pub(crate) struct EmbeddingDownloadDto {
    pub status: String,
    pub preset_id: Option<String>,
    pub error: Option<String>,
    pub started_at: Option<DateTime<Utc>>,
    pub finished_at: Option<DateTime<Utc>>,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
}

#[derive(Debug, Serialize)]
pub(crate) struct CloudEndpointDto {
    pub id: String,
    pub label: String,
    pub base_url: String,
    pub model: String,
    pub dimensions: Option<usize>,
    pub max_tokens: Option<usize>,
    pub query_prefix: Option<String>,
    pub document_prefix: Option<String>,
    pub api_key_env: Option<String>,
    pub has_api_key: bool,
}

#[derive(Debug, Serialize)]
pub(crate) struct EmbeddingSettingsResponse {
    pub config: EmbeddingConfigDto,
    pub presets: Vec<EmbeddingPresetDto>,
    pub download: EmbeddingDownloadDto,
    pub cache_dir: String,
    pub ready: bool,
    pub setup_message: Option<String>,
    pub device: DeviceInfoDto,
    pub cloud_endpoints: Vec<CloudEndpointDto>,
    pub active_cloud_endpoint: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct CloudEndpointInput {
    id: Option<String>,
    label: String,
    base_url: String,
    model: String,
    dimensions: Option<usize>,
    max_tokens: Option<usize>,
    query_prefix: Option<String>,
    document_prefix: Option<String>,
    api_key_env: Option<String>,
    api_key: Option<String>,
    clear_api_key: Option<bool>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct EmbeddingSettingsPatch {
    enabled: Option<bool>,
    backend: Option<EmbeddingBackend>,
    model: Option<String>,
    dimensions: Option<usize>,
    max_tokens: Option<usize>,
    query_prefix: Option<String>,
    document_prefix: Option<String>,
    base_url: Option<String>,
    api_key_env: Option<String>,
    api_key: Option<String>,
    clear_api_key: Option<bool>,
    #[serde(default)]
    cloud_endpoint_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct DownloadPresetBody {
    preset_id: String,
}

fn clean_optional(value: Option<String>) -> Option<String> {
    value
        .map(|raw| raw.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn detect_memory_bytes() -> Option<u64> {
    #[cfg(target_os = "macos")]
    {
        let output = std::process::Command::new("sysctl")
            .args(["-n", "hw.memsize"])
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        return String::from_utf8_lossy(&output.stdout).trim().parse().ok();
    }
    #[cfg(target_os = "linux")]
    {
        let text = std::fs::read_to_string("/proc/meminfo").ok()?;
        let line = text.lines().find(|line| line.starts_with("MemTotal:"))?;
        let kb: u64 = line.split_whitespace().nth(1)?.parse().ok()?;
        return Some(kb * 1024);
    }
    #[allow(unreachable_code)]
    None
}

fn recommend_preset_id(memory_bytes: Option<u64>, cpu_cores: Option<usize>) -> &'static str {
    let memory_gb = memory_bytes.map(|bytes| bytes / (1024 * 1024 * 1024));
    let high_end = memory_gb.map(|gb| gb >= 32).unwrap_or(false)
        && cpu_cores.map(|cores| cores >= 8).unwrap_or(true);
    let low_end = memory_gb.map(|gb| gb <= 16).unwrap_or(false)
        || cpu_cores.map(|cores| cores <= 4).unwrap_or(false);
    if high_end {
        "embeddinggemma-300m-fp32"
    } else if low_end {
        "embeddinggemma-300m-q4"
    } else {
        "embeddinggemma-300m-q8"
    }
}

fn detect_device() -> DeviceInfoDto {
    let cpu_cores = std::thread::available_parallelism()
        .ok()
        .map(|cores| cores.get());
    let memory_bytes = detect_memory_bytes();
    let recommended_preset_id = recommend_preset_id(memory_bytes, cpu_cores);
    let summary = match (memory_bytes, cpu_cores) {
        (Some(bytes), Some(cores)) => format!(
            "{} GB RAM · {} cores",
            (bytes as f64 / (1024.0 * 1024.0 * 1024.0)).round() as u64,
            cores
        ),
        (Some(bytes), None) => format!(
            "{} GB RAM",
            (bytes as f64 / (1024.0 * 1024.0 * 1024.0)).round() as u64
        ),
        (None, Some(cores)) => format!("{cores} cores"),
        (None, None) => "Device specs unavailable".to_string(),
    };
    DeviceInfoDto {
        cpu_cores,
        memory_bytes,
        summary,
        recommended_preset_id,
    }
}

fn config_dto(cfg: &EmbeddingConfig) -> EmbeddingConfigDto {
    EmbeddingConfigDto {
        enabled: cfg.enabled,
        backend: cfg.backend,
        model: cfg.model.clone(),
        dimensions: cfg.dimensions,
        max_tokens: cfg.max_tokens,
        query_prefix: cfg.query_prefix.clone(),
        document_prefix: cfg.document_prefix.clone(),
        cache_dir: cfg
            .cache_dir
            .as_ref()
            .map(|path| path.to_string_lossy().into_owned()),
        base_url: cfg.base_url.clone(),
        api_key_env: cfg.api_key_env.clone(),
        has_api_key: cfg
            .api_key_encrypted
            .as_deref()
            .map(|value| !value.trim().is_empty())
            .unwrap_or(false),
    }
}

fn download_dto(state: Option<&DownloadState>) -> EmbeddingDownloadDto {
    match state {
        None => EmbeddingDownloadDto {
            status: "idle".to_string(),
            preset_id: None,
            error: None,
            started_at: None,
            finished_at: None,
            downloaded_bytes: 0,
            total_bytes: 0,
        },
        Some(state) => {
            let (status, error) = match &state.status {
                DownloadStatus::Downloading => ("downloading", None),
                DownloadStatus::Ready => ("ready", None),
                DownloadStatus::Error(message) => ("error", Some(message.clone())),
            };
            EmbeddingDownloadDto {
                status: status.to_string(),
                preset_id: Some(state.preset_id.clone()),
                error,
                started_at: Some(state.started_at),
                finished_at: state.finished_at,
                downloaded_bytes: state.downloaded_bytes,
                total_bytes: state.total_bytes,
            }
        }
    }
}

fn skip_checks(cfg: &EmbeddingConfig) -> Result<(), ApiError> {
    if let Some(dimensions) = cfg.dimensions {
        if dimensions == 0 || dimensions > MAX_DIMENSIONS {
            return Err(ApiError::bad_request(format!(
                "Embedding dimensions must be between 1 and {MAX_DIMENSIONS}."
            )));
        }
    }
    if let Some(max_tokens) = cfg.max_tokens {
        if max_tokens == 0 || max_tokens > MAX_TOKENS_LIMIT {
            return Err(ApiError::bad_request(format!(
                "Max tokens must be between 1 and {MAX_TOKENS_LIMIT}."
            )));
        }
    }
    Ok(())
}

fn validate_embedding_config(cfg: &EmbeddingConfig) -> Result<(), ApiError> {
    skip_checks(cfg)?;
    if !cfg.enabled {
        return Ok(());
    }
    match cfg.backend {
        EmbeddingBackend::Fastembed => {
            let model = cfg.model_name();
            if model.is_empty() {
                return Err(ApiError::bad_request(
                    "Choose a local embedding preset or configure an OpenAI-compatible endpoint."
                        .to_string(),
                ));
            }
            if find_embedding_preset(model).is_none() {
                return Err(ApiError::bad_request(
                    format!(
                        "Unknown embedding preset '{model}'. Choose a local preset or configure an OpenAI-compatible endpoint."
                    ),
                ));
            }
        }
        EmbeddingBackend::OpenAiCompat => {
            if cfg.model_name().is_empty() {
                return Err(ApiError::bad_request(
                    "OpenAI-compatible endpoint requires a model name.".to_string(),
                ));
            }
            match cfg.base_url.as_deref() {
                Some(base_url) if valid_http_url(base_url) => {}
                _ => {
                    return Err(ApiError::bad_request(
                        "OpenAI-compatible endpoint requires an http:// or https:// base_url with a host and no whitespace.".to_string(),
                    ));
                }
            }
        }
        EmbeddingBackend::Qwen3 => {
            return Err(ApiError::bad_request(
                "This embedding backend is no longer supported. Choose an EmbeddingGemma/E5 preset or an OpenAI-compatible endpoint.".to_string(),
            ));
        }
    }
    Ok(())
}

fn apply_patch(
    cfg: &mut EmbeddingConfig,
    patch: &EmbeddingSettingsPatch,
    config_path: &std::path::Path,
) -> Result<(), ApiError> {
    if let Some(enabled) = patch.enabled {
        cfg.enabled = enabled;
    }
    if let Some(backend) = patch.backend {
        cfg.backend = backend;
    }
    if let Some(model) = &patch.model {
        cfg.model = clean_optional(Some(model.clone()));
    }
    if let Some(dimensions) = patch.dimensions {
        cfg.dimensions = Some(dimensions);
    }
    if let Some(max_tokens) = patch.max_tokens {
        cfg.max_tokens = Some(max_tokens);
    }
    if let Some(prefix) = &patch.query_prefix {
        cfg.query_prefix = clean_optional(Some(prefix.clone()));
    }
    if let Some(prefix) = &patch.document_prefix {
        cfg.document_prefix = clean_optional(Some(prefix.clone()));
    }
    if let Some(base_url) = &patch.base_url {
        cfg.base_url = clean_optional(Some(base_url.clone()));
    }
    if let Some(api_key_env) = &patch.api_key_env {
        cfg.api_key_env = clean_optional(Some(api_key_env.clone()));
    }
    if patch.clear_api_key == Some(true) {
        cfg.api_key_encrypted = None;
    }
    if let Some(raw_key) = &patch.api_key {
        let key = raw_key.trim();
        if !key.is_empty() {
            cfg.api_key_encrypted = Some(
                encrypt_api_key(config_path, key)
                    .map_err(|err| ApiError::bad_request(err.to_string()))?,
            );
        }
    }
    if cfg.backend == EmbeddingBackend::Fastembed {
        if let Some(preset) = find_embedding_preset(cfg.model_name()) {
            cfg.model = Some(preset.id.to_string());
        }
    }
    Ok(())
}

fn build_settings_response(state: &AppState) -> Result<EmbeddingSettingsResponse, ApiError> {
    let global = GlobalConfig::load(&state.global_config_path)?;
    let cfg = &global.embeddings;
    let cache_dir = effective_cache_dir(cfg)
        .map(|path| path.to_string_lossy().into_owned())
        .map_err(|err| ApiError::internal(err.to_string()))?;
    let presets = embedding_presets()
        .iter()
        .map(|preset| {
            let downloaded = preset_downloaded_for(cfg, preset);
            let cache_bytes = if downloaded {
                preset_cache_bytes(cfg, preset)
            } else {
                0
            };
            EmbeddingPresetDto {
                id: preset.id,
                label: preset.label,
                backend: preset.backend,
                dimensions: preset.dimensions,
                max_tokens: preset.max_tokens,
                download_size_bytes: preset.download_size_bytes,
                description: preset.description,
                language_note: preset.language_note,
                dimension_options: preset.dimension_options.to_vec(),
                downloaded,
                cache_bytes,
            }
        })
        .collect();
    let download = state
        .embedding_runtime
        .download
        .lock()
        .map_err(|_| ApiError::internal("Embedding download lock poisoned".to_string()))?;
    let download = download_dto(download.as_ref());
    let setup = embedding_setup_state(cfg);
    let device = DEVICE_INFO.get_or_init(detect_device).clone();
    let cloud_endpoints = cfg
        .cloud_endpoints
        .iter()
        .map(|endpoint| CloudEndpointDto {
            id: endpoint.id.clone(),
            label: endpoint.label.clone(),
            base_url: endpoint.base_url.clone(),
            model: endpoint.model.clone(),
            dimensions: endpoint.dimensions,
            max_tokens: endpoint.max_tokens,
            query_prefix: endpoint.query_prefix.clone(),
            document_prefix: endpoint.document_prefix.clone(),
            api_key_env: endpoint.api_key_env.clone(),
            has_api_key: endpoint
                .api_key_encrypted
                .as_deref()
                .map(|value| !value.trim().is_empty())
                .unwrap_or(false),
        })
        .collect();
    Ok(EmbeddingSettingsResponse {
        config: config_dto(cfg),
        presets,
        download,
        cache_dir,
        ready: setup.ready,
        setup_message: setup.message,
        device,
        cloud_endpoints,
        active_cloud_endpoint: cfg.active_cloud_endpoint.clone(),
    })
}

pub(crate) async fn get_embedding_settings(
    State(state): State<Arc<AppState>>,
) -> Result<Json<EmbeddingSettingsResponse>, ApiError> {
    Ok(Json(build_settings_response(&state)?))
}

pub(crate) async fn put_embedding_settings(
    State(state): State<Arc<AppState>>,
    Json(body): Json<EmbeddingSettingsPatch>,
) -> Result<Json<EmbeddingSettingsResponse>, ApiError> {
    {
        let _guard = crate::http::lock_unpoisoned(&state.mutations);
        let mut global = GlobalConfig::load(&state.global_config_path)?;
        let mut next = global.embeddings.clone();
        apply_patch(&mut next, &body, &state.global_config_path)?;
        validate_embedding_config(&next)?;
        global.embeddings = next;
        global.save(&state.global_config_path)?;
        state.embedding_runtime.cache.invalidate();
    }
    Ok(Json(build_settings_response(&state)?))
}

fn next_cloud_endpoint_id(endpoints: &[CloudEmbeddingEndpoint], timestamp_ms: i64) -> String {
    let base = format!("cloud-{timestamp_ms}");
    let mut id = base.clone();
    let mut suffix = 1;
    while endpoints.iter().any(|endpoint| endpoint.id == id) {
        id = format!("{base}-{suffix}");
        suffix += 1;
    }
    id
}

pub(crate) async fn post_cloud_endpoint(
    State(state): State<Arc<AppState>>,
    Json(body): Json<CloudEndpointInput>,
) -> Result<Json<EmbeddingSettingsResponse>, ApiError> {
    let label = body.label.trim().to_string();
    if label.is_empty() {
        return Err(ApiError::bad_request(
            "Cloud endpoint label is required.".to_string(),
        ));
    }
    let base_url = body.base_url.trim().to_string();
    let model = body.model.trim().to_string();
    let check = EmbeddingConfig {
        enabled: true,
        backend: EmbeddingBackend::OpenAiCompat,
        model: Some(model.clone()),
        base_url: Some(base_url.clone()),
        dimensions: body.dimensions,
        max_tokens: body.max_tokens,
        ..Default::default()
    };
    validate_embedding_config(&check)?;

    let _guard = crate::http::lock_unpoisoned(&state.mutations);
    let mut global = GlobalConfig::load(&state.global_config_path)?;
    let explicit_id = body
        .id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(ToOwned::to_owned);
    let id = match &explicit_id {
        Some(id) => id.clone(),
        None => next_cloud_endpoint_id(
            &global.embeddings.cloud_endpoints,
            Utc::now().timestamp_millis(),
        ),
    };
    let existing = global
        .embeddings
        .cloud_endpoints
        .iter()
        .find(|endpoint| endpoint.id == id)
        .cloned();
    if explicit_id.is_some() && existing.is_none() {
        return Err(ApiError::not_found(format!(
            "Cloud endpoint '{id}' not found."
        )));
    }
    let encrypted = if body.clear_api_key == Some(true) {
        None
    } else if let Some(raw) = body
        .api_key
        .as_deref()
        .map(str::trim)
        .filter(|key| !key.is_empty())
    {
        Some(
            encrypt_api_key(&state.global_config_path, raw)
                .map_err(|err| ApiError::bad_request(err.to_string()))?,
        )
    } else {
        existing
            .as_ref()
            .and_then(|endpoint| endpoint.api_key_encrypted.clone())
    };
    let endpoint = CloudEmbeddingEndpoint {
        id: id.clone(),
        label,
        base_url,
        model,
        dimensions: body.dimensions,
        max_tokens: body.max_tokens,
        query_prefix: clean_optional(body.query_prefix),
        document_prefix: clean_optional(body.document_prefix),
        api_key_env: clean_optional(body.api_key_env),
        api_key_encrypted: encrypted,
    };
    if let Some(position) = global
        .embeddings
        .cloud_endpoints
        .iter()
        .position(|existing| existing.id == id)
    {
        global.embeddings.cloud_endpoints[position] = endpoint.clone();
    } else {
        global.embeddings.cloud_endpoints.push(endpoint.clone());
    }
    if global.embeddings.backend == EmbeddingBackend::OpenAiCompat
        && global.embeddings.active_cloud_endpoint.as_deref() == Some(id.as_str())
    {
        global.embeddings.apply_cloud_endpoint_values(&endpoint);
    }
    global.save(&state.global_config_path)?;
    state.embedding_runtime.cache.invalidate();
    drop(_guard);
    Ok(Json(build_settings_response(&state)?))
}

pub(crate) async fn post_activate_cloud_endpoint(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
) -> Result<Json<EmbeddingSettingsResponse>, ApiError> {
    let _guard = crate::http::lock_unpoisoned(&state.mutations);
    let mut global = GlobalConfig::load(&state.global_config_path)?;
    if !global.embeddings.activate_cloud_endpoint(id.trim()) {
        return Err(ApiError::not_found(format!(
            "Cloud endpoint '{}' not found.",
            id.trim()
        )));
    }
    global.save(&state.global_config_path)?;
    state.embedding_runtime.cache.invalidate();
    drop(_guard);
    Ok(Json(build_settings_response(&state)?))
}

pub(crate) async fn delete_cloud_endpoint(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
) -> Result<Json<EmbeddingSettingsResponse>, ApiError> {
    let _guard = crate::http::lock_unpoisoned(&state.mutations);
    let mut global = GlobalConfig::load(&state.global_config_path)?;
    let trimmed = id.trim();
    let Some(position) = global
        .embeddings
        .cloud_endpoints
        .iter()
        .position(|endpoint| endpoint.id == trimmed)
    else {
        return Err(ApiError::not_found(format!(
            "Cloud endpoint '{trimmed}' not found."
        )));
    };
    let was_active = global.embeddings.active_cloud_endpoint.as_deref() == Some(trimmed)
        && global.embeddings.backend == EmbeddingBackend::OpenAiCompat;
    global.embeddings.cloud_endpoints.remove(position);
    if global.embeddings.active_cloud_endpoint.as_deref() == Some(trimmed) {
        global.embeddings.active_cloud_endpoint = None;
        if was_active {
            if let Some(next_id) = global
                .embeddings
                .cloud_endpoints
                .first()
                .map(|endpoint| endpoint.id.clone())
            {
                let _ = global.embeddings.activate_cloud_endpoint(&next_id);
            } else {
                global.embeddings.enabled = false;
                global.embeddings.backend = EmbeddingBackend::Fastembed;
                global.embeddings.model = None;
                global.embeddings.base_url = None;
                global.embeddings.dimensions = None;
                global.embeddings.max_tokens = None;
                global.embeddings.query_prefix = None;
                global.embeddings.document_prefix = None;
                global.embeddings.api_key_env = None;
                global.embeddings.api_key_encrypted = None;
            }
        }
    }
    global.save(&state.global_config_path)?;
    state.embedding_runtime.cache.invalidate();
    drop(_guard);
    Ok(Json(build_settings_response(&state)?))
}

pub(crate) async fn post_download_embedding_model(
    State(state): State<Arc<AppState>>,
    Json(body): Json<DownloadPresetBody>,
) -> Result<Json<EmbeddingDownloadDto>, ApiError> {
    let Some(preset) = find_embedding_preset(body.preset_id.trim()) else {
        return Err(ApiError::bad_request(format!(
            "Unknown embedding preset '{}'.",
            body.preset_id.trim()
        )));
    };
    if preset.backend != EmbeddingBackend::Fastembed {
        return Err(ApiError::bad_request(
            "Only local model presets can be downloaded.".to_string(),
        ));
    }
    {
        let mut guard = state
            .embedding_runtime
            .download
            .lock()
            .map_err(|_| ApiError::internal("Embedding download lock poisoned".to_string()))?;
        if let Some(existing) = guard.as_ref() {
            if matches!(existing.status, DownloadStatus::Downloading) {
                return Err(ApiError::conflict(
                    "An embedding model download is already running.".to_string(),
                ));
            }
        }
        *guard = Some(DownloadState {
            preset_id: preset.id.to_string(),
            status: DownloadStatus::Downloading,
            started_at: Utc::now(),
            finished_at: None,
            downloaded_bytes: 0,
            total_bytes: preset.download_size_bytes,
        });
    }

    let global = GlobalConfig::load(&state.global_config_path)?;
    let cache_dir = global
        .embeddings
        .resolved_cache_dir()
        .map_err(|err| ApiError::internal(err.to_string()))?;
    let runtime = Arc::clone(&state.embedding_runtime);
    let preset_id = preset.id.to_string();
    tokio::spawn(async move {
        let progress_runtime = Arc::clone(&runtime);
        let result = tokio::task::spawn_blocking(move || {
            download_local_preset(&preset_id, cache_dir, move |downloaded, total| {
                if let Ok(mut guard) = progress_runtime.download.lock() {
                    if let Some(existing) = guard.as_mut() {
                        existing.downloaded_bytes = downloaded;
                        existing.total_bytes = total;
                    }
                }
            })
        })
        .await;
        {
            let mut guard = match runtime.download.lock() {
                Ok(guard) => guard,
                Err(_) => return,
            };
            if let Some(existing) = guard.as_mut() {
                existing.finished_at = Some(Utc::now());
                existing.status = match result {
                    Ok(Ok(())) => {
                        existing.downloaded_bytes = existing.total_bytes;
                        DownloadStatus::Ready
                    }
                    Ok(Err(err)) => DownloadStatus::Error(err.to_string()),
                    Err(join_err) => {
                        DownloadStatus::Error(format!("Download worker failed: {join_err}"))
                    }
                };
            }
        }
        runtime.cache.invalidate();
    });

    let current = {
        let guard = state
            .embedding_runtime
            .download
            .lock()
            .map_err(|_| ApiError::internal("Embedding download lock poisoned".to_string()))?;
        download_dto(guard.as_ref())
    };
    Ok(Json(current))
}

pub(crate) async fn post_remove_embedding_model(
    State(state): State<Arc<AppState>>,
    Json(body): Json<DownloadPresetBody>,
) -> Result<Json<EmbeddingSettingsResponse>, ApiError> {
    let Some(preset) = find_embedding_preset(body.preset_id.trim()) else {
        return Err(ApiError::bad_request(format!(
            "Unknown embedding preset '{}'.",
            body.preset_id.trim()
        )));
    };
    if preset.backend != EmbeddingBackend::Fastembed {
        return Err(ApiError::bad_request(
            "Only local model presets can be removed.".to_string(),
        ));
    }
    {
        let guard = state
            .embedding_runtime
            .download
            .lock()
            .map_err(|_| ApiError::internal("Embedding download lock poisoned".to_string()))?;
        if let Some(existing) = guard.as_ref() {
            if matches!(existing.status, DownloadStatus::Downloading) {
                return Err(ApiError::conflict(
                    "An embedding model download is running.".to_string(),
                ));
            }
        }
    }
    let global = GlobalConfig::load(&state.global_config_path)?;
    remove_local_preset(&global.embeddings, preset.id)
        .map_err(|err| ApiError::internal(err.to_string()))?;
    state.embedding_runtime.cache.invalidate();
    {
        let mut guard = state
            .embedding_runtime
            .download
            .lock()
            .map_err(|_| ApiError::internal("Embedding download lock poisoned".to_string()))?;
        if guard
            .as_ref()
            .map(|existing| existing.preset_id == preset.id)
            .unwrap_or(false)
        {
            *guard = None;
        }
    }
    Ok(Json(build_settings_response(&state)?))
}

pub(crate) async fn post_test_embedding(
    State(state): State<Arc<AppState>>,
    Json(body): Json<EmbeddingSettingsPatch>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let global = GlobalConfig::load(&state.global_config_path)?;
    let mut draft = global.embeddings.clone();
    if let Some(endpoint_id) = body.cloud_endpoint_id.as_deref() {
        if let Some(endpoint) = global
            .embeddings
            .cloud_endpoints
            .iter()
            .find(|endpoint| endpoint.id == endpoint_id)
            .cloned()
        {
            draft.backend = EmbeddingBackend::OpenAiCompat;
            draft.apply_cloud_endpoint_values(&endpoint);
        }
    }
    apply_patch(&mut draft, &body, &state.global_config_path)?;
    draft.enabled = true;
    validate_embedding_config(&draft)?;
    let setup = embedding_setup_state(&draft);
    if !setup.ready {
        return Err(ApiError::bad_request(
            setup
                .message
                .unwrap_or_else(|| "Embedding model is not ready.".to_string()),
        ));
    }
    let config_path = state.global_config_path.clone();
    let result =
        tokio::task::spawn_blocking(move || -> engineer_core::error::Result<(usize, u64)> {
            let started = Instant::now();
            let embedder = build_embedder(&draft, &config_path)?;
            let vectors = embedder.embed_documents(&["test"])?;
            let dimensions = vectors.first().map(|vector| vector.len()).unwrap_or(0);
            Ok((dimensions, started.elapsed().as_millis() as u64))
        })
        .await;
    match result {
        Ok(Ok((dimensions, elapsed_ms))) => Ok(Json(serde_json::json!({
            "dimensions": dimensions,
            "elapsed_ms": elapsed_ms,
        }))),
        Ok(Err(err)) => Err(ApiError::bad_request(err.to_string())),
        Err(join_err) => Err(ApiError::internal(format!(
            "Embedding test failed: {join_err}"
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::context_resources::{
        post_search_context_resources, post_sync_context_resources, SearchResourcesBody,
        SyncResourcesBody,
    };
    use axum::http::StatusCode;
    use engineer_core::config::init_workspace;
    use engineer_core::embedding_secrets::decrypt_api_key;
    use tempfile::TempDir;

    #[tokio::test]
    async fn embedding_settings_validate_and_protect_secrets() {
        let tmp = TempDir::new().unwrap();
        let cfg_path = tmp.path().join("config.yaml");
        let mut initial_global = GlobalConfig::default();
        initial_global.embeddings.cache_dir = Some(tmp.path().join("models"));
        initial_global.save(&cfg_path).unwrap();
        let state = crate::app_state(cfg_path.clone());

        let initial = get_embedding_settings(State(Arc::clone(&state)))
            .await
            .unwrap()
            .0;
        assert_eq!(initial.config.model, None);
        assert_eq!(initial.presets.len(), 4);
        assert!(initial
            .presets
            .iter()
            .any(|preset| preset.id == "embeddinggemma-300m-q8" && !preset.downloaded));
        assert!(!initial.ready);
        assert!(initial
            .setup_message
            .as_deref()
            .unwrap_or_default()
            .contains("Settings > Embeddings"));

        let bad_url = put_embedding_settings(
            State(Arc::clone(&state)),
            Json(EmbeddingSettingsPatch {
                enabled: Some(true),
                backend: Some(EmbeddingBackend::OpenAiCompat),
                model: Some("embed-model".to_string()),
                base_url: Some("ftp://bad".to_string()),
                ..Default::default()
            }),
        )
        .await;
        assert!(matches!(bad_url, Err(err) if err.status() == StatusCode::BAD_REQUEST));

        let bad_dims = put_embedding_settings(
            State(Arc::clone(&state)),
            Json(EmbeddingSettingsPatch {
                dimensions: Some(0),
                ..Default::default()
            }),
        )
        .await;
        assert!(matches!(bad_dims, Err(err) if err.status() == StatusCode::BAD_REQUEST));

        let bad_preset = put_embedding_settings(
            State(Arc::clone(&state)),
            Json(EmbeddingSettingsPatch {
                enabled: Some(true),
                backend: Some(EmbeddingBackend::Fastembed),
                model: Some("nomic-embed-text-v1.5-q".to_string()),
                ..Default::default()
            }),
        )
        .await;
        assert!(matches!(bad_preset, Err(err) if err.status() == StatusCode::BAD_REQUEST));

        let saved = put_embedding_settings(
            State(Arc::clone(&state)),
            Json(EmbeddingSettingsPatch {
                enabled: Some(true),
                backend: Some(EmbeddingBackend::OpenAiCompat),
                model: Some("embed-model".to_string()),
                dimensions: Some(8),
                max_tokens: Some(256),
                base_url: Some("http://127.0.0.1:11434/v1".to_string()),
                api_key_env: Some("TEST_EMBED_KEY".to_string()),
                api_key: Some("secret-embed-key".to_string()),
                ..Default::default()
            }),
        )
        .await
        .unwrap()
        .0;
        assert!(saved.config.has_api_key);
        assert!(saved.ready);
        let serialized = serde_json::to_string(&saved).unwrap();
        assert!(!serialized.contains("secret-embed-key"));
        assert!(!serialized.contains("api_key_encrypted"));

        let global = GlobalConfig::load(&cfg_path).unwrap();
        let sealed = global.embeddings.api_key_encrypted.clone().unwrap();
        assert!(!sealed.contains("secret-embed-key"));
        assert_eq!(
            decrypt_api_key(&cfg_path, &sealed).unwrap(),
            "secret-embed-key"
        );

        let before_change = global.embeddings.clone();
        let first = state
            .embedding_runtime
            .cache
            .get_or_build(&before_change, &cfg_path)
            .unwrap();
        let second = state
            .embedding_runtime
            .cache
            .get_or_build(&before_change, &cfg_path)
            .unwrap();
        assert!(Arc::ptr_eq(&first, &second));

        let replaced = put_embedding_settings(
            State(Arc::clone(&state)),
            Json(EmbeddingSettingsPatch {
                api_key: Some("second-embed-key".to_string()),
                model: Some("embed-model-2".to_string()),
                ..Default::default()
            }),
        )
        .await
        .unwrap()
        .0;
        assert!(replaced.config.has_api_key);
        let global = GlobalConfig::load(&cfg_path).unwrap();
        let sealed = global.embeddings.api_key_encrypted.clone().unwrap();
        assert_eq!(
            decrypt_api_key(&cfg_path, &sealed).unwrap(),
            "second-embed-key"
        );
        let third = state
            .embedding_runtime
            .cache
            .get_or_build(&global.embeddings, &cfg_path)
            .unwrap();
        assert!(!Arc::ptr_eq(&first, &third));

        let cleared = put_embedding_settings(
            State(Arc::clone(&state)),
            Json(EmbeddingSettingsPatch {
                clear_api_key: Some(true),
                api_key_env: Some(String::new()),
                ..Default::default()
            }),
        )
        .await
        .unwrap()
        .0;
        assert!(!cleared.config.has_api_key);
        assert_eq!(
            GlobalConfig::load(&cfg_path)
                .unwrap()
                .embeddings
                .api_key_encrypted,
            None
        );
    }

    #[tokio::test]
    async fn download_route_rejects_unknown_and_busy() {
        let tmp = TempDir::new().unwrap();
        let cfg_path = tmp.path().join("config.yaml");
        let state = crate::app_state(cfg_path);

        let unknown = post_download_embedding_model(
            State(Arc::clone(&state)),
            Json(DownloadPresetBody {
                preset_id: "missing-preset".to_string(),
            }),
        )
        .await;
        assert!(matches!(unknown, Err(err) if err.status() == StatusCode::BAD_REQUEST));

        *state.embedding_runtime.download.lock().unwrap() = Some(DownloadState {
            preset_id: "embeddinggemma-300m-q8".to_string(),
            status: DownloadStatus::Downloading,
            started_at: Utc::now(),
            finished_at: None,
            downloaded_bytes: 0,
            total_bytes: 330_941_067,
        });
        let busy = post_download_embedding_model(
            State(Arc::clone(&state)),
            Json(DownloadPresetBody {
                preset_id: "embeddinggemma-300m-q8".to_string(),
            }),
        )
        .await;
        assert!(matches!(busy, Err(err) if err.status() == StatusCode::CONFLICT));
    }

    #[tokio::test]
    async fn context_resources_require_embedding_model() {
        let tmp = TempDir::new().unwrap();
        let cfg_path = tmp.path().join("config.yaml");
        let artifacts = tmp.path().join("artifacts");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        init_workspace("demo", &artifacts, "app", &repo, "main", None, &cfg_path).unwrap();
        let state = crate::app_state(cfg_path);

        let sync_err = post_sync_context_resources(
            State(Arc::clone(&state)),
            AxumPath("demo".to_string()),
            Json(SyncResourcesBody {
                resource_ids: None,
                force_rebuild: false,
            }),
        )
        .await;
        let sync_msg = match sync_err {
            Err(err) => {
                let code = err.status();
                let message = err.to_string();
                assert_eq!(code, StatusCode::PRECONDITION_FAILED);
                message
            }
            Ok(_) => panic!("expected sync guidance error"),
        };
        assert!(sync_msg.contains("Settings > Embeddings"));

        let search_err = post_search_context_resources(
            State(Arc::clone(&state)),
            AxumPath("demo".to_string()),
            Json(SearchResourcesBody {
                query: "hello".to_string(),
                limit: None,
            }),
        )
        .await;
        let search_msg = match search_err {
            Err(err) => {
                let code = err.status();
                let message = err.to_string();
                assert_eq!(code, StatusCode::PRECONDITION_FAILED);
                message
            }
            Ok(_) => panic!("expected search guidance error"),
        };
        assert!(search_msg.contains("Settings > Embeddings"));
    }

    #[tokio::test]
    async fn test_endpoint_reports_missing_local_model() {
        let tmp = TempDir::new().unwrap();
        let cfg_path = tmp.path().join("config.yaml");
        let mut global = GlobalConfig::default();
        global.embeddings.cache_dir = Some(tmp.path().join("models"));
        global.save(&cfg_path).unwrap();
        let state = crate::app_state(cfg_path);
        let err = post_test_embedding(
            State(Arc::clone(&state)),
            Json(EmbeddingSettingsPatch {
                enabled: Some(true),
                backend: Some(EmbeddingBackend::Fastembed),
                model: Some("embeddinggemma-300m-q8".to_string()),
                ..Default::default()
            }),
        )
        .await;
        let message = match err {
            Err(err) => {
                let code = err.status();
                let message = err.to_string();
                assert_eq!(code, StatusCode::BAD_REQUEST);
                message
            }
            Ok(_) => panic!("expected not-downloaded error"),
        };
        assert!(
            message.contains("not downloaded") || message.contains("Settings > Embeddings"),
            "{message}"
        );
    }

    #[tokio::test]
    async fn cloud_endpoints_crud_and_activation() {
        let tmp = TempDir::new().unwrap();
        let cfg_path = tmp.path().join("config.yaml");
        let state = crate::app_state(cfg_path);

        let first = post_cloud_endpoint(
            State(Arc::clone(&state)),
            Json(CloudEndpointInput {
                id: None,
                label: "Ollama".to_string(),
                base_url: "http://localhost:11434/v1".to_string(),
                model: "bge-m3".to_string(),
                dimensions: Some(1024),
                max_tokens: Some(512),
                query_prefix: Some("query: ".to_string()),
                document_prefix: Some("passage: ".to_string()),
                api_key_env: Some("OLLAMA_KEY".to_string()),
                api_key: None,
                clear_api_key: None,
            }),
        )
        .await
        .unwrap()
        .0;
        assert_eq!(first.cloud_endpoints.len(), 1);
        let first_id = first.cloud_endpoints[0].id.clone();
        let timestamp_ms = first_id.strip_prefix("cloud-").unwrap().parse().unwrap();
        let saved = GlobalConfig::load(&state.global_config_path).unwrap();
        assert_eq!(
            next_cloud_endpoint_id(&saved.embeddings.cloud_endpoints, timestamp_ms),
            format!("{first_id}-1")
        );

        let second = post_cloud_endpoint(
            State(Arc::clone(&state)),
            Json(CloudEndpointInput {
                id: None,
                label: "OpenAI".to_string(),
                base_url: "https://api.openai.com/v1".to_string(),
                model: "text-embedding-3-small".to_string(),
                dimensions: Some(1536),
                max_tokens: Some(2048),
                query_prefix: None,
                document_prefix: None,
                api_key_env: None,
                api_key: Some("secret-cloud-key".to_string()),
                clear_api_key: None,
            }),
        )
        .await
        .unwrap()
        .0;
        assert_eq!(second.cloud_endpoints.len(), 2);
        let second_id = second
            .cloud_endpoints
            .iter()
            .find(|endpoint| endpoint.label == "OpenAI")
            .unwrap()
            .id
            .clone();
        assert!(
            second
                .cloud_endpoints
                .iter()
                .find(|endpoint| endpoint.id == second_id)
                .unwrap()
                .has_api_key
        );
        assert!(!serde_json::to_string(&second)
            .unwrap()
            .contains("secret-cloud-key"));

        let activated =
            post_activate_cloud_endpoint(State(Arc::clone(&state)), AxumPath(second_id.clone()))
                .await
                .unwrap()
                .0;
        assert_eq!(activated.config.backend, EmbeddingBackend::OpenAiCompat);
        assert_eq!(
            activated.config.model.as_deref(),
            Some("text-embedding-3-small")
        );
        assert_eq!(
            activated.active_cloud_endpoint.as_deref(),
            Some(second_id.as_str())
        );
        assert!(activated.ready);

        let updated = post_cloud_endpoint(
            State(Arc::clone(&state)),
            Json(CloudEndpointInput {
                id: Some(second_id.clone()),
                label: "OpenAI Updated".to_string(),
                base_url: "https://api.openai.com/v1".to_string(),
                model: "text-embedding-3-large".to_string(),
                dimensions: Some(3072),
                max_tokens: None,
                query_prefix: None,
                document_prefix: None,
                api_key_env: None,
                api_key: None,
                clear_api_key: None,
            }),
        )
        .await
        .unwrap()
        .0;
        assert_eq!(
            updated.config.model.as_deref(),
            Some("text-embedding-3-large")
        );
        assert!(
            updated
                .cloud_endpoints
                .iter()
                .find(|endpoint| endpoint.id == second_id)
                .unwrap()
                .has_api_key
        );

        let after_delete = delete_cloud_endpoint(State(Arc::clone(&state)), AxumPath(second_id))
            .await
            .unwrap()
            .0;
        assert_eq!(after_delete.cloud_endpoints.len(), 1);
        assert_eq!(
            after_delete.active_cloud_endpoint.as_deref(),
            Some(first_id.as_str())
        );
        assert_eq!(after_delete.config.backend, EmbeddingBackend::OpenAiCompat);
        assert_eq!(after_delete.config.model.as_deref(), Some("bge-m3"));

        let last = delete_cloud_endpoint(State(Arc::clone(&state)), AxumPath(first_id))
            .await
            .unwrap()
            .0;
        assert!(last.cloud_endpoints.is_empty());
        assert!(!last.config.enabled);
        assert_eq!(last.config.model, None);
        assert!(last.active_cloud_endpoint.is_none());
    }

    #[test]
    fn recommends_preset_by_device_specs() {
        let gb = 1024u64 * 1024 * 1024;
        assert_eq!(
            recommend_preset_id(Some(64 * gb), Some(12)),
            "embeddinggemma-300m-fp32"
        );
        assert_eq!(
            recommend_preset_id(Some(8 * gb), Some(4)),
            "embeddinggemma-300m-q4"
        );
        assert_eq!(
            recommend_preset_id(Some(16 * gb), Some(8)),
            "embeddinggemma-300m-q4"
        );
        assert_eq!(
            recommend_preset_id(Some(24 * gb), Some(8)),
            "embeddinggemma-300m-q8"
        );
        assert_eq!(recommend_preset_id(None, Some(2)), "embeddinggemma-300m-q4");
        assert_eq!(recommend_preset_id(None, None), "embeddinggemma-300m-q8");
    }

    #[tokio::test]
    async fn remove_route_removes_downloaded_preset() {
        let tmp = TempDir::new().unwrap();
        let cfg_path = tmp.path().join("config.yaml");
        let cache_root = tmp.path().join("models");
        let repo_dir = cache_root.join("models--onnx-community--embeddinggemma-300m-ONNX");
        std::fs::create_dir_all(repo_dir.join("refs")).unwrap();
        let mut global = GlobalConfig::default();
        global.embeddings.cache_dir = Some(cache_root.clone());
        global.save(&cfg_path).unwrap();
        let state = crate::app_state(cfg_path);

        let response = post_remove_embedding_model(
            State(Arc::clone(&state)),
            Json(DownloadPresetBody {
                preset_id: "embeddinggemma-300m-q8".to_string(),
            }),
        )
        .await
        .unwrap()
        .0;
        assert!(!repo_dir.exists());
        assert!(
            !response
                .presets
                .iter()
                .find(|preset| preset.id == "embeddinggemma-300m-q8")
                .unwrap()
                .downloaded
        );

        let unknown = post_remove_embedding_model(
            State(Arc::clone(&state)),
            Json(DownloadPresetBody {
                preset_id: "missing-preset".to_string(),
            }),
        )
        .await;
        assert!(matches!(unknown, Err(err) if err.status() == StatusCode::BAD_REQUEST));
    }
}
