use crate::{error::Result, store::crypto};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize)]
pub(super) struct EncryptedSecret {
    nonce: String,
    ciphertext: String,
}

/// Returns the path to the master encryption key alongside `global_config_path`.
pub(super) fn master_key_path(global_config_path: &Path) -> PathBuf {
    crypto::key_file_path(global_config_path, "master.key")
}

/// Loads or creates the 256-bit AES-GCM master key.
pub(super) fn load_or_create_master_key(global_config_path: &Path) -> Result<[u8; 32]> {
    crypto::load_or_create_key(
        global_config_path,
        "master.key",
        "ENGINEER_MASTER_KEY",
        "master_key",
    )
}

/// Encrypts a secret string with AES-256-GCM.
pub(super) fn encrypt_secret(key: &[u8; 32], plaintext: &str) -> Result<EncryptedSecret> {
    let (nonce, ciphertext) = crypto::seal(key, plaintext, "encrypt_secret")?;
    Ok(EncryptedSecret { nonce, ciphertext })
}

/// Decrypts an `EncryptedSecret` with AES-256-GCM.
pub(super) fn decrypt_secret(key: &[u8; 32], secret: &EncryptedSecret) -> Result<String> {
    crypto::open(key, &secret.nonce, &secret.ciphertext, "decrypt_secret")
}
