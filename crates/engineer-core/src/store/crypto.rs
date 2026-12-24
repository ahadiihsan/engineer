//! Shared AES-256-GCM key storage and secret sealing utilities.
//!
//! Used by SQL MCP credentials (`master.key`), embedding API keys (`embeddings.key`),
//! and designed as the shared encryption seam for future plugin secrets.

use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use rand::TryRngCore;

use crate::error::{EngineerError, Result};

/// Resolves a key file path alongside `global_config_path`.
pub fn key_file_path(global_config_path: &Path, filename: &str) -> PathBuf {
    global_config_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(filename)
}

/// Loads a 256-bit key from `env_var` if set, otherwise loads or atomically creates
/// a `0o600` key file named `filename` beside `global_config_path`.
pub fn load_or_create_key(
    global_config_path: &Path,
    filename: &str,
    env_var: &str,
    op_prefix: &str,
) -> Result<[u8; 32]> {
    if let Ok(env_key) = std::env::var(env_var) {
        let decoded = B64
            .decode(env_key.trim())
            .map_err(|e| EngineerError::CommandFailed {
                cmd: format!("{op_prefix}.env"),
                reason: format!("Invalid {env_var} base64: {e}"),
            })?;
        if decoded.len() != 32 {
            return Err(EngineerError::CommandFailed {
                cmd: format!("{op_prefix}.env"),
                reason: format!("{env_var} must decode to 32 bytes"),
            });
        }
        let mut key = [0u8; 32];
        key.copy_from_slice(&decoded);
        return Ok(key);
    }
    load_or_create_key_file(global_config_path, filename, op_prefix)
}

/// Loads or atomically creates a `0o600` key file named `filename` beside
/// `global_config_path`.
pub fn load_or_create_key_file(
    global_config_path: &Path,
    filename: &str,
    op_prefix: &str,
) -> Result<[u8; 32]> {
    let path = key_file_path(global_config_path, filename);
    if path.exists() {
        let raw = std::fs::read_to_string(&path).map_err(|source| EngineerError::Io {
            path: path.clone(),
            source,
        })?;
        let decoded = B64
            .decode(raw.trim())
            .map_err(|e| EngineerError::CommandFailed {
                cmd: format!("{op_prefix}.read"),
                reason: format!("Corrupt key at {}: {e}", path.display()),
            })?;
        if decoded.len() != 32 {
            return Err(EngineerError::CommandFailed {
                cmd: format!("{op_prefix}.read"),
                reason: format!("Key at {} must be 32 bytes", path.display()),
            });
        }
        let mut key = [0u8; 32];
        key.copy_from_slice(&decoded);
        return Ok(key);
    }

    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|source| EngineerError::Io {
            path: parent.to_path_buf(),
            source,
        })?;
    }

    let mut key = [0u8; 32];
    rand::rngs::OsRng
        .try_fill_bytes(&mut key)
        .map_err(|e| EngineerError::CommandFailed {
            cmd: format!("{op_prefix}.generate"),
            reason: format!("OS RNG failed: {e}"),
        })?;
    let encoded = B64.encode(key);

    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }

    match opts.open(&path) {
        Ok(mut file) => {
            file.write_all(encoded.as_bytes())
                .map_err(|source| EngineerError::Io {
                    path: path.clone(),
                    source,
                })?;
            Ok(key)
        }
        Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
            load_or_create_key_file(global_config_path, filename, op_prefix)
        }
        Err(source) => Err(EngineerError::Io { path, source }),
    }
}

/// Encrypts `plaintext` with AES-256-GCM, returning `(nonce_b64, ciphertext_b64)`.
pub fn seal(key: &[u8; 32], plaintext: &str, op: &str) -> Result<(String, String)> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|e| EngineerError::CommandFailed {
        cmd: op.to_string(),
        reason: e.to_string(),
    })?;
    let mut nonce_bytes = [0u8; 12];
    rand::rngs::OsRng
        .try_fill_bytes(&mut nonce_bytes)
        .map_err(|e| EngineerError::CommandFailed {
            cmd: op.to_string(),
            reason: format!("OS RNG failed: {e}"),
        })?;
    let ciphertext = cipher
        .encrypt(&Nonce::from(nonce_bytes), plaintext.as_bytes())
        .map_err(|e| EngineerError::CommandFailed {
            cmd: op.to_string(),
            reason: format!("Encryption failed: {e}"),
        })?;
    Ok((B64.encode(nonce_bytes), B64.encode(ciphertext)))
}

/// Decrypts a `(nonce_b64, ciphertext_b64)` pair sealed with AES-256-GCM.
pub fn open(key: &[u8; 32], nonce_b64: &str, ciphertext_b64: &str, op: &str) -> Result<String> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|e| EngineerError::CommandFailed {
        cmd: op.to_string(),
        reason: e.to_string(),
    })?;
    let nonce_bytes = B64
        .decode(nonce_b64)
        .map_err(|e| EngineerError::CommandFailed {
            cmd: op.to_string(),
            reason: format!("Invalid nonce: {e}"),
        })?;
    let nonce_arr: [u8; 12] = nonce_bytes
        .try_into()
        .map_err(|_| EngineerError::CommandFailed {
            cmd: op.to_string(),
            reason: "Invalid nonce length".to_string(),
        })?;
    let ciphertext = B64
        .decode(ciphertext_b64)
        .map_err(|e| EngineerError::CommandFailed {
            cmd: op.to_string(),
            reason: format!("Invalid ciphertext: {e}"),
        })?;
    let plaintext = cipher
        .decrypt(&Nonce::from(nonce_arr), ciphertext.as_ref())
        .map_err(|e| EngineerError::CommandFailed {
            cmd: op.to_string(),
            reason: format!("Decryption failed: {e}"),
        })?;
    String::from_utf8(plaintext).map_err(|e| EngineerError::CommandFailed {
        cmd: op.to_string(),
        reason: format!("Invalid UTF-8 in decrypted secret: {e}"),
    })
}
