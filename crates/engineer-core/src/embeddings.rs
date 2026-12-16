use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::config::{EmbeddingBackend, EmbeddingConfig};
use crate::embedding_secrets::decrypt_api_key;
use crate::error::{EngineerError, Result};
use crate::rag::{
    embedding_presets, find_embedding_preset, resolve_model_preset, Embedder, EmbedderSpec,
    EmbeddingPreset, ResolvedModelPreset,
};

const TOKENIZER_FILES: &[&str] = &[
    "tokenizer.json",
    "config.json",
    "special_tokens_map.json",
    "tokenizer_config.json",
];
const OPENAI_BATCH_SIZE: usize = 32;
const OPENAI_TIMEOUT_SECS: u64 = 30;

const NOT_CONFIGURED_MESSAGE: &str =
    "Embedding model is not configured. Open Settings > Embeddings to choose a local preset or an OpenAI-compatible endpoint.";

/// Readiness of the configured embedding model without loading it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EmbeddingSetupState {
    pub ready: bool,
    pub message: Option<String>,
}

impl EmbeddingSetupState {
    fn ready() -> Self {
        Self {
            ready: true,
            message: None,
        }
    }

    fn not_ready(message: impl Into<String>) -> Self {
        Self {
            ready: false,
            message: Some(message.into()),
        }
    }
}

/// Checks whether the configured embedding backend is ready to be used.
pub fn embedding_setup_state(cfg: &EmbeddingConfig) -> EmbeddingSetupState {
    if !cfg.enabled {
        return EmbeddingSetupState::not_ready(NOT_CONFIGURED_MESSAGE);
    }
    match cfg.backend {
        EmbeddingBackend::Fastembed => {
            let model = cfg.model_name();
            if model.is_empty() {
                return EmbeddingSetupState::not_ready(NOT_CONFIGURED_MESSAGE);
            }
            let Some(preset) = find_embedding_preset(model) else {
                return EmbeddingSetupState::not_ready(format!(
                    "Unknown embedding preset '{model}'. Open Settings > Embeddings and select a model."
                ));
            };
            if !preset_downloaded(cfg) {
                return EmbeddingSetupState::not_ready(format!(
                    "Embedding model '{}' is not downloaded. Open Settings > Embeddings and click Download.",
                    preset.id
                ));
            }
            EmbeddingSetupState::ready()
        }
        EmbeddingBackend::OpenAiCompat => {
            if cfg.model_name().is_empty() {
                return EmbeddingSetupState::not_ready(
                    "OpenAI-compatible endpoint needs a model name. Open Settings > Embeddings to configure it.",
                );
            }
            match cfg.base_url.as_deref() {
                Some(url) if valid_http_url(url) => EmbeddingSetupState::ready(),
                _ => EmbeddingSetupState::not_ready(
                    "OpenAI-compatible endpoint needs an http(s) base_url. Open Settings > Embeddings to configure it.",
                ),
            }
        }
        EmbeddingBackend::Qwen3 => EmbeddingSetupState::not_ready(
            "This embedding backend is no longer supported. Open Settings > Embeddings and select an EmbeddingGemma or E5 preset, or configure an OpenAI-compatible endpoint.",
        ),
    }
}

/// Validates an http(s) base URL without whitespace and with a non-empty host.
pub fn valid_http_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed != raw || trimmed.chars().any(char::is_whitespace) {
        return false;
    }
    let Some(rest) = trimmed
        .strip_prefix("http://")
        .or_else(|| trimmed.strip_prefix("https://"))
    else {
        return false;
    };
    if rest.is_empty() {
        return false;
    }
    let host = rest.split('/').next().unwrap_or("");
    !host.is_empty()
}

fn cache_dir_for(cfg: &EmbeddingConfig) -> Result<PathBuf> {
    if let Ok(hf_home) = std::env::var("HF_HOME") {
        if !hf_home.trim().is_empty() {
            return Ok(PathBuf::from(hf_home));
        }
    }
    cfg.resolved_cache_dir()
}

/// Returns the effective model cache directory, honoring HF_HOME when set.
pub fn effective_cache_dir(cfg: &EmbeddingConfig) -> Result<PathBuf> {
    cache_dir_for(cfg)
}

fn repo_cache_dir(cache_root: &Path, preset: &EmbeddingPreset) -> PathBuf {
    let folder = format!("models--{}", preset.repo.replace('/', "--"));
    cache_root.join(folder)
}

fn preset_snapshot_dir(cfg: &EmbeddingConfig, preset: &EmbeddingPreset) -> Option<PathBuf> {
    let root = cache_dir_for(cfg).ok()?;
    let repo_dir = repo_cache_dir(&root, preset);
    let revision = std::fs::read_to_string(repo_dir.join("refs").join("main")).ok()?;
    let snapshot = repo_dir.join("snapshots").join(revision.trim());
    snapshot.is_dir().then_some(snapshot)
}

/// Removes the cached model files for a local preset.
pub fn remove_local_preset(cfg: &EmbeddingConfig, preset_id: &str) -> Result<()> {
    let preset = find_embedding_preset(preset_id).ok_or_else(|| EngineerError::CommandFailed {
        cmd: "embeddings.remove".to_string(),
        reason: format!("Unknown embedding preset '{preset_id}'"),
    })?;
    let root = cache_dir_for(cfg)?;
    let repo_dir = repo_cache_dir(&root, preset);
    let Some(snapshot) = preset_snapshot_dir(cfg, preset) else {
        if repo_dir.exists() {
            std::fs::remove_dir_all(&repo_dir).map_err(|source| EngineerError::Io {
                path: repo_dir,
                source,
            })?;
        }
        return Ok(());
    };

    let other_downloaded = embedding_presets()
        .iter()
        .filter(|other| other.repo == preset.repo && other.id != preset.id)
        .any(|other| {
            std::iter::once(other.model_file)
                .chain(other.extra_files.iter().copied())
                .all(|file| snapshot.join(file).exists())
        });
    if !other_downloaded {
        if repo_dir.exists() {
            std::fs::remove_dir_all(&repo_dir).map_err(|source| EngineerError::Io {
                path: repo_dir,
                source,
            })?;
        }
        return Ok(());
    }

    let mut blob_targets: Vec<PathBuf> = Vec::new();
    for file in std::iter::once(preset.model_file).chain(preset.extra_files.iter().copied()) {
        let path = snapshot.join(file);
        if let Ok(target) = std::fs::canonicalize(&path) {
            if !blob_targets.contains(&target) {
                blob_targets.push(target);
            }
        }
        if path.symlink_metadata().is_ok() {
            std::fs::remove_file(&path).map_err(|source| EngineerError::Io { path, source })?;
        }
    }
    for target in blob_targets {
        if target.exists() {
            let _ = std::fs::remove_file(&target);
        }
    }
    Ok(())
}

fn required_files(preset: &EmbeddingPreset) -> impl Iterator<Item = &'static str> {
    std::iter::once(preset.model_file)
        .chain(preset.extra_files.iter().copied())
        .chain(TOKENIZER_FILES.iter().copied())
}

/// Returns true when all local files for the configured preset exist in the Hugging Face cache.
pub fn preset_downloaded(cfg: &EmbeddingConfig) -> bool {
    let Some(preset) = find_embedding_preset(cfg.model_name()) else {
        return false;
    };
    preset_downloaded_for(cfg, preset)
}

/// Returns true when all local files for a specific preset exist in the Hugging Face cache.
pub fn preset_downloaded_for(cfg: &EmbeddingConfig, preset: &EmbeddingPreset) -> bool {
    let Some(snapshot) = preset_snapshot_dir(cfg, preset) else {
        return false;
    };
    required_files(preset).all(|file| snapshot.join(file).exists())
}

/// Returns the on-disk size of the cached files for one preset, or 0 when absent.
pub fn preset_cache_bytes(cfg: &EmbeddingConfig, preset: &EmbeddingPreset) -> u64 {
    let Some(snapshot) = preset_snapshot_dir(cfg, preset) else {
        return 0;
    };
    required_files(preset)
        .filter_map(|file| {
            std::fs::metadata(snapshot.join(file))
                .ok()
                .map(|meta| meta.len())
        })
        .sum()
}

fn resolve_api_key(cfg: &EmbeddingConfig, config_path: &Path) -> Result<Option<String>> {
    let env_name = cfg
        .api_key_env
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty());
    if let Some(name) = env_name {
        if let Ok(value) = std::env::var(name) {
            let value = value.trim();
            if !value.is_empty() {
                return Ok(Some(value.to_string()));
            }
        }
    }
    if let Some(sealed) = cfg
        .api_key_encrypted
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        return Ok(Some(decrypt_api_key(config_path, sealed)?));
    }
    if let Some(name) = env_name {
        return Err(EngineerError::CommandFailed {
            cmd: "embeddings.api_key".to_string(),
            reason: format!(
                "Environment variable {name} is not set and no stored API key is available. Set {name} or enter an API key in Settings > Embeddings."
            ),
        });
    }
    Ok(None)
}

fn truncate_text(text: &str, max_chars: usize) -> String {
    let mut out: String = text.chars().take(max_chars).collect();
    if text.chars().count() > max_chars {
        out.push_str("...");
    }
    out
}

struct OpenAiCompatEmbedder {
    spec: EmbedderSpec,
    base_url: String,
    api_key: Option<String>,
    query_prefix: String,
    document_prefix: String,
    agent: ureq::Agent,
}

impl OpenAiCompatEmbedder {
    fn embed_inputs(&self, inputs: &[String]) -> Result<Vec<Vec<f32>>> {
        if inputs.is_empty() {
            return Ok(Vec::new());
        }
        let url = format!("{}/embeddings", self.base_url.trim_end_matches('/'));
        let mut vectors = Vec::with_capacity(inputs.len());
        for batch in inputs.chunks(OPENAI_BATCH_SIZE) {
            let body = serde_json::json!({
                "model": self.spec.model,
                "input": batch,
            });
            let body_str =
                serde_json::to_string(&body).map_err(|err| EngineerError::CommandFailed {
                    cmd: "embeddings.openai".to_string(),
                    reason: format!("Failed to serialize embedding request: {err}"),
                })?;
            let mut request = self
                .agent
                .post(&url)
                .set("Content-Type", "application/json");
            if let Some(key) = &self.api_key {
                request = request.set("Authorization", &format!("Bearer {key}"));
            }
            let response = match request.send_string(&body_str) {
                Ok(response) => response,
                Err(ureq::Error::Status(code, response)) => {
                    let text = response.into_string().unwrap_or_default();
                    return Err(EngineerError::CommandFailed {
                        cmd: "embeddings.openai".to_string(),
                        reason: format!(
                            "Embedding endpoint returned HTTP {code}: {}",
                            truncate_text(text.trim(), 200)
                        ),
                    });
                }
                Err(err) => {
                    return Err(EngineerError::CommandFailed {
                        cmd: "embeddings.openai".to_string(),
                        reason: format!("Embedding request failed: {err}"),
                    });
                }
            };
            let text = response
                .into_string()
                .map_err(|err| EngineerError::CommandFailed {
                    cmd: "embeddings.openai".to_string(),
                    reason: format!("Failed to read embedding response: {err}"),
                })?;
            let value: serde_json::Value =
                serde_json::from_str(&text).map_err(|err| EngineerError::CommandFailed {
                    cmd: "embeddings.openai".to_string(),
                    reason: format!("Invalid embedding response JSON: {err}"),
                })?;
            let data = value
                .get("data")
                .and_then(|data| data.as_array())
                .ok_or_else(|| EngineerError::CommandFailed {
                    cmd: "embeddings.openai".to_string(),
                    reason: "Embedding response is missing data[]".to_string(),
                })?;
            let mut items: Vec<(usize, Vec<f32>)> = Vec::with_capacity(data.len());
            for item in data {
                let index = item
                    .get("index")
                    .and_then(|value| value.as_u64())
                    .unwrap_or(items.len() as u64) as usize;
                let embedding = item
                    .get("embedding")
                    .and_then(|value| value.as_array())
                    .and_then(|values| {
                        values
                            .iter()
                            .map(|entry| entry.as_f64().map(|number| number as f32))
                            .collect::<Option<Vec<f32>>>()
                    })
                    .ok_or_else(|| EngineerError::CommandFailed {
                        cmd: "embeddings.openai".to_string(),
                        reason: "Embedding response has an invalid embedding vector".to_string(),
                    })?;
                if embedding.is_empty() {
                    return Err(EngineerError::CommandFailed {
                        cmd: "embeddings.openai".to_string(),
                        reason: "Embedding endpoint returned an empty vector".to_string(),
                    });
                }
                items.push((index, embedding));
            }
            if items.len() != batch.len() {
                return Err(EngineerError::CommandFailed {
                    cmd: "embeddings.openai".to_string(),
                    reason: format!(
                        "Embedding endpoint returned {} vectors for {} inputs",
                        items.len(),
                        batch.len()
                    ),
                });
            }
            items.sort_by_key(|(index, _)| *index);
            vectors.extend(items.into_iter().map(|(_, vector)| vector));
        }
        Ok(vectors)
    }
}

impl Embedder for OpenAiCompatEmbedder {
    fn spec(&self) -> &EmbedderSpec {
        &self.spec
    }

    fn embed_documents(&self, texts: &[&str]) -> Result<Vec<Vec<f32>>> {
        let inputs: Vec<String> = texts
            .iter()
            .map(|text| format!("{}{}", self.document_prefix, text))
            .collect();
        self.embed_inputs(&inputs)
    }

    fn embed_query(&self, query: &str) -> Result<Vec<f32>> {
        let input = format!("{}{}", self.query_prefix, query);
        let mut vectors = self.embed_inputs(&[input])?;
        vectors.pop().ok_or_else(|| EngineerError::CommandFailed {
            cmd: "embeddings.openai".to_string(),
            reason: "Embedding endpoint returned no query vector".to_string(),
        })
    }
}

#[cfg(feature = "rag-fastembed")]
struct FastembedEmbedder {
    spec: EmbedderSpec,
    model: Mutex<fastembed::TextEmbedding>,
    query_prefix: String,
    document_prefix: String,
}

#[cfg(feature = "rag-fastembed")]
impl FastembedEmbedder {
    fn embed_inputs(&self, inputs: &[String]) -> Result<Vec<Vec<f32>>> {
        if inputs.is_empty() {
            return Ok(Vec::new());
        }
        let mut model = self
            .model
            .lock()
            .map_err(|_| EngineerError::CommandFailed {
                cmd: "embeddings.fastembed".to_string(),
                reason: "Embedding model lock poisoned".to_string(),
            })?;
        let refs: Vec<&str> = inputs.iter().map(String::as_str).collect();
        model
            .embed(refs, Some(8))
            .map_err(|err| EngineerError::CommandFailed {
                cmd: "embeddings.fastembed".to_string(),
                reason: format!("Local embedding failed: {err}"),
            })
    }
}

#[cfg(feature = "rag-fastembed")]
impl Embedder for FastembedEmbedder {
    fn spec(&self) -> &EmbedderSpec {
        &self.spec
    }

    fn embed_documents(&self, texts: &[&str]) -> Result<Vec<Vec<f32>>> {
        let inputs: Vec<String> = texts
            .iter()
            .map(|text| format!("{}{}", self.document_prefix, text))
            .collect();
        self.embed_inputs(&inputs)
    }

    fn embed_query(&self, query: &str) -> Result<Vec<f32>> {
        let input = format!("{}{}", self.query_prefix, query);
        let mut vectors = self.embed_inputs(&[input])?;
        vectors.pop().ok_or_else(|| EngineerError::CommandFailed {
            cmd: "embeddings.fastembed".to_string(),
            reason: "Local embedding returned no query vector".to_string(),
        })
    }
}

#[cfg(feature = "rag-fastembed")]
fn embedding_threads() -> usize {
    let cores = std::thread::available_parallelism()
        .ok()
        .map(|cores| cores.get())
        .unwrap_or(4);
    (cores / 2).clamp(1, 4)
}

#[cfg(feature = "rag-fastembed")]
fn fastembed_model_for(preset: &EmbeddingPreset) -> Result<fastembed::EmbeddingModel> {
    let model = match preset.fastembed_model {
        "EmbeddingGemma300MQ" => fastembed::EmbeddingModel::EmbeddingGemma300MQ,
        "EmbeddingGemma300MQ4" => fastembed::EmbeddingModel::EmbeddingGemma300MQ4,
        "EmbeddingGemma300M" => fastembed::EmbeddingModel::EmbeddingGemma300M,
        "MultilingualE5Small" => fastembed::EmbeddingModel::MultilingualE5Small,
        other => {
            return Err(EngineerError::CommandFailed {
                cmd: "embeddings.fastembed".to_string(),
                reason: format!("Unsupported local model preset mapping '{other}'"),
            });
        }
    };
    Ok(model)
}

fn build_fastembed_embedder(
    cfg: &EmbeddingConfig,
    resolved: &ResolvedModelPreset,
) -> Result<Arc<dyn Embedder>> {
    let model = cfg.model_name();
    if model.is_empty() {
        return Err(EngineerError::CommandFailed {
            cmd: "embeddings.not_configured".to_string(),
            reason: NOT_CONFIGURED_MESSAGE.to_string(),
        });
    }
    let preset = find_embedding_preset(model).ok_or_else(|| EngineerError::CommandFailed {
        cmd: "embeddings.not_configured".to_string(),
        reason: format!(
            "Unknown embedding preset '{model}'. Open Settings > Embeddings and select a model."
        ),
    })?;
    if !preset_downloaded(cfg) {
        return Err(EngineerError::CommandFailed {
            cmd: "embeddings.not_downloaded".to_string(),
            reason: format!(
                "Embedding model '{}' is not downloaded. Open Settings > Embeddings and click Download.",
                preset.id
            ),
        });
    }

    #[cfg(feature = "rag-fastembed")]
    {
        let model_enum = fastembed_model_for(preset)?;
        let options = fastembed::TextInitOptions::new(model_enum)
            .with_cache_dir(cache_dir_for(cfg)?)
            .with_show_download_progress(false)
            .with_max_length(resolved.max_tokens)
            .with_intra_threads(embedding_threads())
            .with_auto_device(fastembed::AutoDevicePolicy::PreferCPU);
        let model = fastembed::TextEmbedding::try_new(options).map_err(|err| {
            EngineerError::CommandFailed {
                cmd: "embeddings.fastembed".to_string(),
                reason: format!("Failed to load embedding model '{}': {err}", preset.id),
            }
        })?;
        let spec = EmbedderSpec {
            backend: EmbeddingBackend::Fastembed,
            model: preset.id.to_string(),
            dimensions: resolved.dimensions,
            max_tokens: resolved.max_tokens,
        };
        Ok(Arc::new(FastembedEmbedder {
            spec,
            model: Mutex::new(model),
            query_prefix: resolved.query_prefix.clone(),
            document_prefix: resolved.document_prefix.clone(),
        }))
    }

    #[cfg(not(feature = "rag-fastembed"))]
    {
        let _ = (cfg, resolved, preset);
        Err(EngineerError::CommandFailed {
            cmd: "embeddings.fastembed".to_string(),
            reason: "Local embedding runtime is not compiled in. Rebuild with the rag-fastembed feature or use an OpenAI-compatible endpoint.".to_string(),
        })
    }
}

#[cfg(feature = "rag-fastembed")]
struct ByteProgress {
    base: Arc<std::sync::atomic::AtomicU64>,
    total: u64,
    file_size: u64,
    file_bytes: u64,
    callback: Arc<dyn Fn(u64, u64) + Send + Sync>,
    last_reported: u64,
}

#[cfg(feature = "rag-fastembed")]
impl ByteProgress {
    fn current(&self) -> u64 {
        self.base
            .load(std::sync::atomic::Ordering::SeqCst)
            .saturating_add(self.file_bytes)
            .min(self.total)
    }

    fn emit(&mut self, force: bool) {
        let current = self.current();
        if force || current.saturating_sub(self.last_reported) >= 131_072 {
            self.last_reported = current;
            (self.callback)(current, self.total);
        }
    }
}

#[cfg(feature = "rag-fastembed")]
impl hf_hub::api::Progress for ByteProgress {
    fn init(&mut self, size: usize, _filename: &str) {
        self.file_size = size as u64;
        self.file_bytes = 0;
        self.emit(true);
    }

    fn update(&mut self, size: usize) {
        self.file_bytes = self
            .file_bytes
            .saturating_add(size as u64)
            .min(self.file_size.max(self.file_bytes));
        self.emit(false);
    }

    fn finish(&mut self) {
        self.base
            .fetch_add(self.file_size, std::sync::atomic::Ordering::SeqCst);
        self.file_bytes = 0;
        self.emit(true);
    }
}

/// Downloads and validates a local preset. Only called from the explicit download action.
pub fn download_local_preset<F>(preset_id: &str, cache_dir: PathBuf, on_progress: F) -> Result<()>
where
    F: Fn(u64, u64) + Send + Sync + 'static,
{
    let preset = find_embedding_preset(preset_id).ok_or_else(|| EngineerError::CommandFailed {
        cmd: "embeddings.download".to_string(),
        reason: format!("Unknown embedding preset '{preset_id}'"),
    })?;
    #[cfg(feature = "rag-fastembed")]
    {
        let effective_cache_dir = if let Ok(hf_home) = std::env::var("HF_HOME") {
            if !hf_home.trim().is_empty() {
                PathBuf::from(hf_home)
            } else {
                cache_dir.clone()
            }
        } else {
            cache_dir.clone()
        };
        let cache = hf_hub::Cache::new(effective_cache_dir.clone());
        let cache_repo = cache.model(preset.repo.to_string());
        let mut builder = hf_hub::api::sync::ApiBuilder::from_cache(cache).with_progress(false);
        if let Ok(token) = std::env::var("HF_TOKEN") {
            let token = token.trim();
            if !token.is_empty() {
                builder = builder.with_token(Some(token.to_string()));
            }
        }
        if let Ok(endpoint) = std::env::var("HF_ENDPOINT") {
            if !endpoint.trim().is_empty() {
                builder = builder.with_endpoint(endpoint);
            }
        }
        let api = builder
            .build()
            .map_err(|err| EngineerError::CommandFailed {
                cmd: "embeddings.download".to_string(),
                reason: format!("Failed to initialize Hugging Face download: {err}"),
            })?;
        let repo = api.model(preset.repo.to_string());
        let total = preset.download_size_bytes;
        let callback: Arc<dyn Fn(u64, u64) + Send + Sync> = Arc::new(on_progress);
        let base = Arc::new(std::sync::atomic::AtomicU64::new(0));
        callback(0, total);
        for file in required_files(preset) {
            if let Some(path) = cache_repo.get(file) {
                let size = std::fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0);
                base.fetch_add(size, std::sync::atomic::Ordering::SeqCst);
                callback(
                    base.load(std::sync::atomic::Ordering::SeqCst).min(total),
                    total,
                );
                continue;
            }
            let progress = ByteProgress {
                base: Arc::clone(&base),
                total,
                file_size: 0,
                file_bytes: 0,
                callback: Arc::clone(&callback),
                last_reported: 0,
            };
            repo.download_with_progress(file, progress).map_err(|err| {
                EngineerError::CommandFailed {
                    cmd: "embeddings.download".to_string(),
                    reason: format!("Failed to download {file} for '{}': {err}", preset.id),
                }
            })?;
        }
        if !required_files(preset).all(|file| cache_repo.get(file).is_some()) {
            return Err(EngineerError::CommandFailed {
                cmd: "embeddings.download".to_string(),
                reason: format!(
                    "Downloaded embedding model '{}' is incomplete. Try downloading again.",
                    preset.id
                ),
            });
        }
        callback(total, total);
        Ok(())
    }
    #[cfg(not(feature = "rag-fastembed"))]
    {
        let _ = (cache_dir, preset, on_progress);
        Err(EngineerError::CommandFailed {
            cmd: "embeddings.download".to_string(),
            reason: "Local embedding runtime is not compiled in.".to_string(),
        })
    }
}

/// Builds the configured embedder from global settings.
pub fn build_embedder(cfg: &EmbeddingConfig, config_path: &Path) -> Result<Arc<dyn Embedder>> {
    if !cfg.enabled {
        return Err(EngineerError::CommandFailed {
            cmd: "embeddings.not_configured".to_string(),
            reason: NOT_CONFIGURED_MESSAGE.to_string(),
        });
    }
    let resolved = resolve_model_preset(cfg);
    match cfg.backend {
        EmbeddingBackend::Fastembed => build_fastembed_embedder(cfg, &resolved),
        EmbeddingBackend::OpenAiCompat => {
            let model = cfg.model_name();
            if model.is_empty() {
                return Err(EngineerError::CommandFailed {
                    cmd: "embeddings.not_configured".to_string(),
                    reason: "OpenAI-compatible endpoint needs a model name. Open Settings > Embeddings to configure it.".to_string(),
                });
            }
            let base_url = cfg
                .base_url
                .as_deref()
                .map(str::trim)
                .filter(|url| valid_http_url(url))
                .ok_or_else(|| EngineerError::CommandFailed {
                    cmd: "embeddings.not_configured".to_string(),
                    reason: "OpenAI-compatible endpoint needs an http(s) base_url. Open Settings > Embeddings to configure it.".to_string(),
                })?;
            let api_key = resolve_api_key(cfg, config_path)?;
            let agent = ureq::AgentBuilder::new()
                .timeout(Duration::from_secs(OPENAI_TIMEOUT_SECS))
                .build();
            let spec = EmbedderSpec {
                backend: EmbeddingBackend::OpenAiCompat,
                model: model.to_string(),
                dimensions: resolved.dimensions,
                max_tokens: resolved.max_tokens,
            };
            Ok(Arc::new(OpenAiCompatEmbedder {
                spec,
                base_url: base_url.trim_end_matches('/').to_string(),
                api_key,
                query_prefix: resolved.query_prefix,
                document_prefix: resolved.document_prefix,
                agent,
            }))
        }
        EmbeddingBackend::Qwen3 => Err(EngineerError::CommandFailed {
            cmd: "embeddings.unsupported".to_string(),
            reason: "This embedding backend is no longer supported. Open Settings > Embeddings and select a model preset or an OpenAI-compatible endpoint.".to_string(),
        }),
    }
}

/// Caches the loaded embedder for reuse across requests.
#[derive(Default)]
pub struct EmbedderCache {
    inner: Mutex<Option<(EmbeddingConfig, Arc<dyn Embedder>)>>,
}

impl EmbedderCache {
    /// Reuses the cached embedder when the config matches, otherwise builds a new one.
    pub fn get_or_build(
        &self,
        cfg: &EmbeddingConfig,
        config_path: &Path,
    ) -> Result<Arc<dyn Embedder>> {
        {
            let guard = self
                .inner
                .lock()
                .map_err(|_| EngineerError::CommandFailed {
                    cmd: "embeddings.cache".to_string(),
                    reason: "Embedder cache lock poisoned".to_string(),
                })?;
            if let Some((cached_cfg, embedder)) = guard.as_ref() {
                if cached_cfg == cfg {
                    return Ok(Arc::clone(embedder));
                }
            }
        }
        let embedder = build_embedder(cfg, config_path)?;
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| EngineerError::CommandFailed {
                cmd: "embeddings.cache".to_string(),
                reason: "Embedder cache lock poisoned".to_string(),
            })?;
        *guard = Some((cfg.clone(), Arc::clone(&embedder)));
        Ok(embedder)
    }

    /// Drops the cached embedder so the next request reloads it.
    pub fn invalidate(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            *guard = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::embedding_secrets::encrypt_api_key;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::sync::Mutex;
    use std::thread;
    use tempfile::TempDir;

    #[derive(Debug, Clone)]
    struct CapturedRequest {
        path: String,
        authorization: Option<String>,
        body: serde_json::Value,
    }

    fn spawn_mock_server(
        expected: usize,
        status: u16,
    ) -> (
        String,
        Arc<Mutex<Vec<CapturedRequest>>>,
        thread::JoinHandle<()>,
    ) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock server");
        let addr = listener.local_addr().unwrap();
        let captured = Arc::new(Mutex::new(Vec::new()));
        let captured_clone = Arc::clone(&captured);
        let handle = thread::spawn(move || {
            for _ in 0..expected {
                let (mut stream, _) = listener.accept().expect("accept");
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut request_line = String::new();
                reader.read_line(&mut request_line).unwrap();
                let path = request_line
                    .split_whitespace()
                    .nth(1)
                    .unwrap_or("")
                    .to_string();
                let mut content_length = 0usize;
                let mut authorization = None;
                loop {
                    let mut header = String::new();
                    reader.read_line(&mut header).unwrap();
                    if header.trim().is_empty() {
                        break;
                    }
                    if let Some((name, value)) = header.split_once(':') {
                        if name.eq_ignore_ascii_case("content-length") {
                            content_length = value.trim().parse().unwrap_or(0);
                        }
                        if name.eq_ignore_ascii_case("authorization") {
                            authorization = Some(value.trim().to_string());
                        }
                    }
                }
                let mut body_bytes = vec![0u8; content_length];
                reader.read_exact(&mut body_bytes).unwrap();
                let body: serde_json::Value =
                    serde_json::from_slice(&body_bytes).expect("request JSON");
                captured_clone.lock().unwrap().push(CapturedRequest {
                    path,
                    authorization,
                    body: body.clone(),
                });

                let inputs = body
                    .get("input")
                    .and_then(|value| value.as_array())
                    .cloned()
                    .unwrap_or_default();
                let mut data = Vec::new();
                for (index, _) in inputs.iter().enumerate() {
                    data.push((index, vec![index as f32, 0.5, 0.25, 0.125]));
                }
                data.reverse();
                let response_body = serde_json::json!({
                    "data": data
                        .into_iter()
                        .map(|(index, embedding)| serde_json::json!({ "index": index, "embedding": embedding }))
                        .collect::<Vec<_>>(),
                })
                .to_string();
                let status_line = if status == 200 {
                    "HTTP/1.1 200 OK".to_string()
                } else {
                    format!("HTTP/1.1 {status} Mock Error")
                };
                write!(
                    stream,
                    "{}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    status_line,
                    response_body.len(),
                    response_body
                )
                .unwrap();
            }
        });
        (format!("http://{}", addr), captured, handle)
    }

    fn openai_config(base_url: String, config_path: &Path) -> EmbeddingConfig {
        let sealed = encrypt_api_key(config_path, "secret-key").unwrap();
        EmbeddingConfig {
            enabled: true,
            backend: EmbeddingBackend::OpenAiCompat,
            model: Some("mock-model".to_string()),
            dimensions: Some(4),
            max_tokens: Some(128),
            query_prefix: Some("Q: ".to_string()),
            document_prefix: Some("D: ".to_string()),
            base_url: Some(base_url),
            api_key_encrypted: Some(sealed),
            ..Default::default()
        }
    }

    #[test]
    fn setup_state_reports_disabled_unset_and_missing_local_model() {
        let cfg = EmbeddingConfig::default();
        let state = embedding_setup_state(&cfg);
        assert!(!state.ready);
        assert!(state.message.unwrap().contains("Settings > Embeddings"));

        let enabled_unset = EmbeddingConfig {
            enabled: true,
            ..Default::default()
        };
        let state = embedding_setup_state(&enabled_unset);
        assert!(!state.ready);
        assert!(state.message.unwrap().contains("not configured"));

        let tmp = TempDir::new().unwrap();
        let cfg = EmbeddingConfig {
            enabled: true,
            model: Some("embeddinggemma-300m-q8".to_string()),
            cache_dir: Some(tmp.path().join("models")),
            ..Default::default()
        };
        let state = embedding_setup_state(&cfg);
        assert!(!state.ready);
        assert!(state.message.unwrap().contains("not downloaded"));
    }

    #[test]
    fn build_embedder_rejects_missing_local_preset_without_downloading() {
        let tmp = TempDir::new().unwrap();
        let config_path = tmp.path().join("config.yaml");
        let cfg = EmbeddingConfig {
            enabled: true,
            model: Some("embeddinggemma-300m-q8".to_string()),
            cache_dir: Some(tmp.path().join("models")),
            ..Default::default()
        };
        let err = match build_embedder(&cfg, &config_path) {
            Ok(_) => panic!("expected missing-preset error"),
            Err(err) => err,
        };
        let text = err.to_string();
        assert!(text.contains("not downloaded"), "{text}");
        assert!(!tmp.path().join("models").exists());
    }

    #[test]
    fn openai_embedder_sends_prefixes_auth_and_sorts_by_index() {
        let tmp = TempDir::new().unwrap();
        let config_path = tmp.path().join("config.yaml");
        let (url, captured, handle) = spawn_mock_server(2, 200);
        let cfg = openai_config(url, &config_path);
        let embedder = build_embedder(&cfg, &config_path).unwrap();

        let docs = embedder.embed_documents(&["alpha", "beta"]).unwrap();
        assert_eq!(docs.len(), 2);
        assert_eq!(docs[0][0], 0.0);
        assert_eq!(docs[1][0], 1.0);
        let query = embedder.embed_query("question").unwrap();
        assert_eq!(query[0], 0.0);
        handle.join().unwrap();

        let captured = captured.lock().unwrap().clone();
        assert_eq!(captured.len(), 2);
        assert_eq!(captured[0].path, "/embeddings");
        assert_eq!(
            captured[0].authorization.as_deref(),
            Some("Bearer secret-key")
        );
        assert_eq!(
            captured[0].body["input"],
            serde_json::json!(["D: alpha", "D: beta"])
        );
        assert_eq!(captured[0].body["model"], "mock-model");
        assert_eq!(
            captured[1].body["input"],
            serde_json::json!(["Q: question"])
        );
    }

    #[test]
    fn openai_embedder_batches_over_32_inputs() {
        let tmp = TempDir::new().unwrap();
        let config_path = tmp.path().join("config.yaml");
        let (url, captured, handle) = spawn_mock_server(2, 200);
        let cfg = openai_config(url, &config_path);
        let embedder = build_embedder(&cfg, &config_path).unwrap();
        let docs: Vec<String> = (0..33).map(|i| format!("doc-{i}")).collect();
        let refs: Vec<&str> = docs.iter().map(String::as_str).collect();
        let vectors = embedder.embed_documents(&refs).unwrap();
        assert_eq!(vectors.len(), 33);
        assert_eq!(vectors[0][0], 0.0);
        assert_eq!(vectors[31][0], 31.0);
        assert_eq!(vectors[32][0], 0.0);
        handle.join().unwrap();

        let captured = captured.lock().unwrap().clone();
        assert_eq!(captured.len(), 2);
        assert_eq!(captured[0].body["input"].as_array().unwrap().len(), 32);
        assert_eq!(captured[1].body["input"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn openai_embedder_surfaces_http_errors() {
        let tmp = TempDir::new().unwrap();
        let config_path = tmp.path().join("config.yaml");
        let (url, _captured, handle) = spawn_mock_server(1, 500);
        let cfg = openai_config(url, &config_path);
        let embedder = build_embedder(&cfg, &config_path).unwrap();
        let err = embedder.embed_documents(&["alpha"]).unwrap_err();
        handle.join().unwrap();
        let text = err.to_string();
        assert!(text.contains("HTTP 500"), "{text}");
    }

    #[test]
    fn embedder_cache_reuses_and_invalidates() {
        let tmp = TempDir::new().unwrap();
        let config_path = tmp.path().join("config.yaml");
        let cfg = EmbeddingConfig {
            enabled: true,
            backend: EmbeddingBackend::OpenAiCompat,
            model: Some("mock-model".to_string()),
            base_url: Some("http://127.0.0.1:1/v1".to_string()),
            ..Default::default()
        };
        let cache = EmbedderCache::default();
        let first = cache.get_or_build(&cfg, &config_path).unwrap();
        let second = cache.get_or_build(&cfg, &config_path).unwrap();
        assert!(Arc::ptr_eq(&first, &second));
        cache.invalidate();
        let third = cache.get_or_build(&cfg, &config_path).unwrap();
        assert!(!Arc::ptr_eq(&first, &third));
    }

    #[test]
    fn remove_local_preset_deletes_repo_cache() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path().join("models");
        let repo_dir = root.join("models--onnx-community--embeddinggemma-300m-ONNX");
        std::fs::create_dir_all(repo_dir.join("refs")).unwrap();
        let cfg = EmbeddingConfig {
            cache_dir: Some(root.clone()),
            ..Default::default()
        };
        remove_local_preset(&cfg, "embeddinggemma-300m-q8").unwrap();
        assert!(!repo_dir.exists());
        assert!(remove_local_preset(&cfg, "missing-preset").is_err());
    }
}
