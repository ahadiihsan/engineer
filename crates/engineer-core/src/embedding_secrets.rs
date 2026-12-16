use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use rand::TryRngCore;

use crate::error::{EngineerError, Result};

/// Returns the embeddings encryption key path beside the global config file.
pub fn key_path(global_config_path: &Path) -> PathBuf {
    global_config_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("embeddings.key")
}

/// Loads or creates the embeddings-owned 256-bit AES-GCM key.
pub fn load_or_create_key(global_config_path: &Path) -> Result<[u8; 32]> {
    if let Ok(env_key) = std::env::var("ENGINEER_EMBEDDINGS_KEY") {
        let decoded = B64
            .decode(env_key.trim())
            .map_err(|e| EngineerError::CommandFailed {
                cmd: "embeddings_key.env".to_string(),
                reason: format!("Invalid ENGINEER_EMBEDDINGS_KEY base64: {e}"),
            })?;
        if decoded.len() != 32 {
            return Err(EngineerError::CommandFailed {
                cmd: "embeddings_key.env".to_string(),
                reason: "ENGINEER_EMBEDDINGS_KEY must decode to 32 bytes".to_string(),
            });
        }
        let mut key = [0u8; 32];
        key.copy_from_slice(&decoded);
        return Ok(key);
    }

    let path = key_path(global_config_path);
    if path.exists() {
        let raw = std::fs::read_to_string(&path).map_err(|source| EngineerError::Io {
            path: path.clone(),
            source,
        })?;
        let decoded = B64
            .decode(raw.trim())
            .map_err(|e| EngineerError::CommandFailed {
                cmd: "embeddings_key.read".to_string(),
                reason: format!("Corrupt embeddings key at {}: {e}", path.display()),
            })?;
        if decoded.len() != 32 {
            return Err(EngineerError::CommandFailed {
                cmd: "embeddings_key.read".to_string(),
                reason: format!("Embeddings key at {} must be 32 bytes", path.display()),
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
            cmd: "embeddings_key.generate".to_string(),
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
            load_or_create_key(global_config_path)
        }
        Err(source) => Err(EngineerError::Io { path, source }),
    }
}

/// Encrypts an embedding API key with AES-256-GCM and returns `nonce:ciphertext`.
pub fn encrypt_api_key(global_config_path: &Path, plaintext: &str) -> Result<String> {
    let key = load_or_create_key(global_config_path)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| EngineerError::CommandFailed {
        cmd: "embedding_secrets.encrypt".to_string(),
        reason: e.to_string(),
    })?;
    let mut nonce_bytes = [0u8; 12];
    rand::rngs::OsRng
        .try_fill_bytes(&mut nonce_bytes)
        .map_err(|e| EngineerError::CommandFailed {
            cmd: "embedding_secrets.encrypt".to_string(),
            reason: format!("OS RNG failed: {e}"),
        })?;
    let ciphertext = cipher
        .encrypt(&Nonce::from(nonce_bytes), plaintext.as_bytes())
        .map_err(|e| EngineerError::CommandFailed {
            cmd: "embedding_secrets.encrypt".to_string(),
            reason: format!("Encryption failed: {e}"),
        })?;
    Ok(format!(
        "{}:{}",
        B64.encode(nonce_bytes),
        B64.encode(ciphertext)
    ))
}

/// Decrypts a sealed embedding API key produced by `encrypt_api_key`.
pub fn decrypt_api_key(global_config_path: &Path, sealed: &str) -> Result<String> {
    let (nonce_b64, cipher_b64) =
        sealed
            .trim()
            .split_once(':')
            .ok_or_else(|| EngineerError::CommandFailed {
                cmd: "embedding_secrets.decrypt".to_string(),
                reason: "Invalid stored API key format".to_string(),
            })?;
    let nonce_bytes = B64
        .decode(nonce_b64)
        .map_err(|e| EngineerError::CommandFailed {
            cmd: "embedding_secrets.decrypt".to_string(),
            reason: format!("Invalid nonce: {e}"),
        })?;
    let nonce_arr: [u8; 12] = nonce_bytes
        .try_into()
        .map_err(|_| EngineerError::CommandFailed {
            cmd: "embedding_secrets.decrypt".to_string(),
            reason: "Invalid nonce length".to_string(),
        })?;
    let ciphertext = B64
        .decode(cipher_b64)
        .map_err(|e| EngineerError::CommandFailed {
            cmd: "embedding_secrets.decrypt".to_string(),
            reason: format!("Invalid ciphertext: {e}"),
        })?;
    let key = load_or_create_key(global_config_path)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| EngineerError::CommandFailed {
        cmd: "embedding_secrets.decrypt".to_string(),
        reason: e.to_string(),
    })?;
    let plaintext = cipher
        .decrypt(&Nonce::from(nonce_arr), ciphertext.as_ref())
        .map_err(|e| EngineerError::CommandFailed {
            cmd: "embedding_secrets.decrypt".to_string(),
            reason: format!("Decryption failed: {e}"),
        })?;
    String::from_utf8(plaintext).map_err(|e| EngineerError::CommandFailed {
        cmd: "embedding_secrets.decrypt".to_string(),
        reason: format!("Invalid UTF-8 in decrypted secret: {e}"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn encrypt_and_decrypt_roundtrip() {
        let tmp = TempDir::new().unwrap();
        let config_path = tmp.path().join("config.yaml");
        let sealed = encrypt_api_key(&config_path, "sk-test-secret").unwrap();
        assert!(!sealed.contains("sk-test-secret"));
        assert!(key_path(&config_path).exists());
        let plain = decrypt_api_key(&config_path, &sealed).unwrap();
        assert_eq!(plain, "sk-test-secret");
    }

    #[test]
    fn decrypt_fails_for_tampered_ciphertext() {
        let tmp = TempDir::new().unwrap();
        let config_path = tmp.path().join("config.yaml");
        let sealed = encrypt_api_key(&config_path, "sk-test-secret").unwrap();
        let mut parts = sealed.split(':');
        let nonce = parts.next().unwrap();
        let cipher = parts.next().unwrap();
        let mut bytes = B64.decode(cipher).unwrap();
        bytes[0] ^= 0xff;
        let tampered = format!("{}:{}", nonce, B64.encode(bytes));
        assert!(decrypt_api_key(&config_path, &tampered).is_err());
    }

    #[test]
    fn decrypt_fails_with_wrong_key() {
        let tmp = TempDir::new().unwrap();
        let config_path = tmp.path().join("config.yaml");
        let sealed = encrypt_api_key(&config_path, "sk-test-secret").unwrap();
        std::fs::write(key_path(&config_path), B64.encode([9u8; 32])).unwrap();
        assert!(decrypt_api_key(&config_path, &sealed).is_err());
    }
}
