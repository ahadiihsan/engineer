//! AES-256-GCM sealing for cloud embedding API keys (backed by `store::crypto`).

use std::path::{Path, PathBuf};

use crate::error::{EngineerError, Result};
use crate::store::crypto;

const KEY_FILENAME: &str = "embeddings.key";
const KEY_ENV_VAR: &str = "ENGINEER_EMBEDDINGS_KEY";

/// Returns the embeddings encryption key path beside the global config file.
pub fn key_path(global_config_path: &Path) -> PathBuf {
    crypto::key_file_path(global_config_path, KEY_FILENAME)
}

/// Loads or creates the embeddings-owned 256-bit AES-GCM key.
pub fn load_or_create_key(global_config_path: &Path) -> Result<[u8; 32]> {
    crypto::load_or_create_key(
        global_config_path,
        KEY_FILENAME,
        KEY_ENV_VAR,
        "embeddings_key",
    )
}

/// Encrypts an embedding API key with AES-256-GCM and returns `nonce:ciphertext`.
pub fn encrypt_api_key(global_config_path: &Path, plaintext: &str) -> Result<String> {
    let key = load_or_create_key(global_config_path)?;
    let (nonce, ciphertext) = crypto::seal(&key, plaintext, "embedding_secrets.encrypt")?;
    Ok(format!("{nonce}:{ciphertext}"))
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
    let key = load_or_create_key(global_config_path)?;
    crypto::open(&key, nonce_b64, cipher_b64, "embedding_secrets.decrypt")
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::engine::general_purpose::STANDARD as B64;
    use base64::Engine;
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
