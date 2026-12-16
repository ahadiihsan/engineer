use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use chrono::{DateTime, Utc};
use rand::{RngCore, TryRngCore};
use serde::{Deserialize, Serialize};

use crate::error::{EngineerError, Result};

fn default_true() -> bool {
    true
}

/// Global SQL MCP configuration stored in `~/.engineer/config.yaml`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SqlMcpConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_true")]
    pub mcp_internal: bool,
    #[serde(default)]
    pub enable_write_operations: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub credentials: Vec<DbCredentialRecord>,
}

impl Default for SqlMcpConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            mcp_internal: true,
            enable_write_operations: false,
            credentials: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DbType {
    Postgres,
    Mysql,
    Sqlite,
}

impl DbType {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Postgres => "postgres",
            Self::Mysql => "mysql",
            Self::Sqlite => "sqlite",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "kebab-case")]
pub enum SslMode {
    Disable,
    #[default]
    Prefer,
    Require,
    VerifyCa,
    VerifyFull,
}

impl SslMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Disable => "disable",
            Self::Prefer => "prefer",
            Self::Require => "require",
            Self::VerifyCa => "verify-ca",
            Self::VerifyFull => "verify-full",
        }
    }
}

fn default_environment() -> String {
    "development".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct EncryptedSecret {
    pub nonce: String,
    pub ciphertext: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DbCredentialRecord {
    pub id: String,
    pub name: String,
    pub db_type: DbType,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub database: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub ssl_mode: SslMode,
    #[serde(default = "default_environment")]
    pub environment: String,
    #[serde(default)]
    pub projects: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extra_params: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub encrypted_password: Option<EncryptedSecret>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// Safe public projection of `DbCredentialRecord` that never exposes encrypted secrets or plaintext passwords.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DbCredentialView {
    pub id: String,
    pub name: String,
    pub db_type: DbType,
    pub host: String,
    pub port: Option<u16>,
    pub database: String,
    pub username: String,
    pub ssl_mode: SslMode,
    pub environment: String,
    pub projects: Vec<String>,
    pub extra_params: Option<String>,
    pub has_password: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl From<&DbCredentialRecord> for DbCredentialView {
    fn from(rec: &DbCredentialRecord) -> Self {
        Self {
            id: rec.id.clone(),
            name: rec.name.clone(),
            db_type: rec.db_type,
            host: rec.host.clone(),
            port: rec.port,
            database: rec.database.clone(),
            username: rec.username.clone(),
            ssl_mode: rec.ssl_mode,
            environment: rec.environment.clone(),
            projects: rec.projects.clone(),
            extra_params: rec.extra_params.clone(),
            has_password: rec.encrypted_password.is_some(),
            created_at: rec.created_at,
            updated_at: rec.updated_at,
        }
    }
}

impl DbCredentialRecord {
    /// Builds a database connection string using an optional decrypted password.
    pub fn build_connection_string(&self, password: Option<&str>) -> String {
        if self.db_type == DbType::Sqlite {
            if self.database.starts_with("sqlite:") {
                return self.database.clone();
            }
            return format!("sqlite://{}", self.database);
        }

        let scheme = match self.db_type {
            DbType::Postgres => "postgres",
            DbType::Mysql => "mysql",
            DbType::Sqlite => unreachable!(),
        };

        let mut auth = String::new();
        if !self.username.is_empty() {
            auth.push_str(&url_encode_component(&self.username));
            if let Some(pw) = password {
                if !pw.is_empty() {
                    auth.push(':');
                    auth.push_str(&url_encode_component(pw));
                }
            }
            auth.push('@');
        }

        let host = if self.host.is_empty() {
            "localhost"
        } else {
            self.host.as_str()
        };
        let port_part = self.port.map(|p| format!(":{p}")).unwrap_or_default();
        let db = url_encode_component(&self.database);

        let mut params = Vec::new();
        match self.db_type {
            DbType::Postgres => {
                params.push(format!("sslmode={}", self.ssl_mode.as_str()));
            }
            DbType::Mysql => {
                if self.ssl_mode != SslMode::Disable {
                    params.push(format!("ssl-mode={}", self.ssl_mode.as_str()));
                }
            }
            DbType::Sqlite => {}
        }
        if let Some(extra) = &self.extra_params {
            let trimmed = extra.trim().trim_start_matches('?');
            if !trimmed.is_empty() {
                params.push(trimmed.to_string());
            }
        }

        let query = if params.is_empty() {
            String::new()
        } else {
            format!("?{}", params.join("&"))
        };

        format!("{scheme}://{auth}{host}{port_part}/{db}{query}")
    }
}

fn url_encode_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char);
            }
            other => {
                out.push('%');
                out.push(
                    char::from_digit((other >> 4) as u32, 16)
                        .unwrap_or('0')
                        .to_ascii_uppercase(),
                );
                out.push(
                    char::from_digit((other & 0xf) as u32, 16)
                        .unwrap_or('0')
                        .to_ascii_uppercase(),
                );
            }
        }
    }
    out
}

/// Returns the path to the master encryption key alongside `global_config_path`.
pub fn master_key_path(global_config_path: &Path) -> PathBuf {
    global_config_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("master.key")
}

/// Loads or creates the 256-bit AES-GCM master key.
pub fn load_or_create_master_key(global_config_path: &Path) -> Result<[u8; 32]> {
    if let Ok(env_key) = std::env::var("ENGINEER_MASTER_KEY") {
        let decoded = B64
            .decode(env_key.trim())
            .map_err(|e| EngineerError::CommandFailed {
                cmd: "decode_master_key".to_string(),
                reason: format!("Invalid ENGINEER_MASTER_KEY base64: {e}"),
            })?;
        if decoded.len() != 32 {
            return Err(EngineerError::CommandFailed {
                cmd: "decode_master_key".to_string(),
                reason: "ENGINEER_MASTER_KEY must decode to 32 bytes".to_string(),
            });
        }
        let mut key = [0u8; 32];
        key.copy_from_slice(&decoded);
        return Ok(key);
    }

    let key_path = master_key_path(global_config_path);
    if key_path.exists() {
        let raw = std::fs::read_to_string(&key_path).map_err(|source| EngineerError::Io {
            path: key_path.clone(),
            source,
        })?;
        let decoded = B64
            .decode(raw.trim())
            .map_err(|e| EngineerError::CommandFailed {
                cmd: "read_master_key".to_string(),
                reason: format!("Corrupt master key at {}: {e}", key_path.display()),
            })?;
        if decoded.len() != 32 {
            return Err(EngineerError::CommandFailed {
                cmd: "read_master_key".to_string(),
                reason: format!("Master key at {} must be 32 bytes", key_path.display()),
            });
        }
        let mut key = [0u8; 32];
        key.copy_from_slice(&decoded);
        return Ok(key);
    }

    if let Some(parent) = key_path.parent() {
        std::fs::create_dir_all(parent).map_err(|source| EngineerError::Io {
            path: parent.to_path_buf(),
            source,
        })?;
    }

    let mut key = [0u8; 32];
    rand::rngs::OsRng
        .try_fill_bytes(&mut key)
        .map_err(|e| EngineerError::CommandFailed {
            cmd: "generate_master_key".to_string(),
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

    match opts.open(&key_path) {
        Ok(mut f) => {
            f.write_all(encoded.as_bytes())
                .map_err(|source| EngineerError::Io {
                    path: key_path.clone(),
                    source,
                })?;
            Ok(key)
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            // Concurrent creation: read the existing key.
            load_or_create_master_key(global_config_path)
        }
        Err(source) => Err(EngineerError::Io {
            path: key_path,
            source,
        }),
    }
}

/// Encrypts a secret string with AES-256-GCM.
pub fn encrypt_secret(key: &[u8; 32], plaintext: &str) -> Result<EncryptedSecret> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|e| EngineerError::CommandFailed {
        cmd: "encrypt_secret".to_string(),
        reason: e.to_string(),
    })?;
    let mut nonce_bytes = [0u8; 12];
    rand::rngs::OsRng
        .try_fill_bytes(&mut nonce_bytes)
        .map_err(|e| EngineerError::CommandFailed {
            cmd: "encrypt_secret".to_string(),
            reason: format!("OS RNG failed: {e}"),
        })?;
    let nonce = Nonce::from(nonce_bytes);
    let ciphertext =
        cipher
            .encrypt(&nonce, plaintext.as_bytes())
            .map_err(|e| EngineerError::CommandFailed {
                cmd: "encrypt_secret".to_string(),
                reason: format!("Encryption failed: {e}"),
            })?;
    Ok(EncryptedSecret {
        nonce: B64.encode(nonce_bytes),
        ciphertext: B64.encode(ciphertext),
    })
}

/// Decrypts an `EncryptedSecret` with AES-256-GCM.
pub fn decrypt_secret(key: &[u8; 32], secret: &EncryptedSecret) -> Result<String> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|e| EngineerError::CommandFailed {
        cmd: "decrypt_secret".to_string(),
        reason: e.to_string(),
    })?;
    let nonce_bytes = B64
        .decode(&secret.nonce)
        .map_err(|e| EngineerError::CommandFailed {
            cmd: "decrypt_secret".to_string(),
            reason: format!("Invalid nonce: {e}"),
        })?;
    let nonce_arr: [u8; 12] = nonce_bytes
        .try_into()
        .map_err(|_| EngineerError::CommandFailed {
            cmd: "decrypt_secret".to_string(),
            reason: "Invalid nonce length".to_string(),
        })?;
    let nonce = Nonce::from(nonce_arr);
    let ciphertext = B64
        .decode(&secret.ciphertext)
        .map_err(|e| EngineerError::CommandFailed {
            cmd: "decrypt_secret".to_string(),
            reason: format!("Invalid ciphertext: {e}"),
        })?;
    let plaintext =
        cipher
            .decrypt(&nonce, ciphertext.as_ref())
            .map_err(|e| EngineerError::CommandFailed {
                cmd: "decrypt_secret".to_string(),
                reason: format!("Decryption failed: {e}"),
            })?;
    String::from_utf8(plaintext).map_err(|e| EngineerError::CommandFailed {
        cmd: "decrypt_secret".to_string(),
        reason: format!("Invalid UTF-8 in decrypted secret: {e}"),
    })
}

/// Generates a unique credential ID.
pub fn new_credential_id() -> String {
    let mut bytes = [0u8; 8];
    rand::rng().fill_bytes(&mut bytes);
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    format!("db_{hex}")
}

/// Redacts connection strings, passwords, and URI credentials from user-facing error text.
pub fn redact_connection_secrets(
    message: &str,
    connection_string: &str,
    password: Option<&str>,
) -> String {
    let mut out = message.to_string();
    if !connection_string.is_empty() {
        out = out.replace(connection_string, "<redacted-connection-string>");
    }
    if let Some(pw) = password.filter(|s| !s.is_empty()) {
        out = out.replace(pw, "***");
        let encoded = url_encode_component(pw);
        if !encoded.is_empty() && encoded != pw {
            out = out.replace(&encoded, "***");
        }
    }
    redact_uri_passwords(&out)
}

fn redact_uri_passwords(input: &str) -> String {
    let mut result = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(scheme_idx) = rest.find("://") {
        let after_scheme = scheme_idx + 3;
        result.push_str(&rest[..after_scheme]);
        let tail = &rest[after_scheme..];
        let auth_end = tail
            .find(|c: char| c.is_whitespace() || matches!(c, '/' | '?' | '#' | '"' | '\''))
            .unwrap_or(tail.len());
        let candidate = &tail[..auth_end];
        if let Some(at_idx) = candidate.rfind('@') {
            let userinfo = &candidate[..at_idx];
            if let Some(colon_idx) = userinfo.find(':') {
                result.push_str(&userinfo[..=colon_idx]);
                result.push_str("***");
                result.push_str(&candidate[at_idx..]);
            } else {
                result.push_str(candidate);
            }
            rest = &tail[auth_end..];
        } else {
            rest = tail;
        }
    }
    result.push_str(rest);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn encrypt_decrypt_roundtrip_and_master_key_persistence() {
        let tmp = TempDir::new().unwrap();
        let cfg_path = tmp.path().join("config.yaml");

        let key1 = load_or_create_master_key(&cfg_path).unwrap();
        let key2 = load_or_create_master_key(&cfg_path).unwrap();
        assert_eq!(key1, key2);

        let secret = encrypt_secret(&key1, "s3cr3t@pass!").unwrap();
        assert_ne!(secret.ciphertext, "s3cr3t@pass!");
        let decrypted = decrypt_secret(&key2, &secret).unwrap();
        assert_eq!(decrypted, "s3cr3t@pass!");
    }

    #[test]
    fn connection_string_encodes_special_characters_and_ssl() {
        let rec = DbCredentialRecord {
            id: "db_1".to_string(),
            name: "Prod".to_string(),
            db_type: DbType::Postgres,
            host: "db.example.com".to_string(),
            port: Some(5432),
            database: "app_db".to_string(),
            username: "admin@org".to_string(),
            ssl_mode: SslMode::VerifyFull,
            environment: "production".to_string(),
            projects: vec!["acme".to_string()],
            extra_params: Some("connect_timeout=5".to_string()),
            encrypted_password: None,
            created_at: Utc::now(),
            updated_at: Utc::now(),
        };

        let conn = rec.build_connection_string(Some("p@ss:w/rd#1"));
        assert_eq!(
            conn,
            "postgres://admin%40org:p%40ss%3Aw%2Frd%231@db.example.com:5432/app_db?sslmode=verify-full&connect_timeout=5"
        );
    }

    #[test]
    fn view_hides_password_and_exposes_has_password() {
        let tmp = TempDir::new().unwrap();
        let cfg_path = tmp.path().join("config.yaml");
        let key = load_or_create_master_key(&cfg_path).unwrap();
        let enc = encrypt_secret(&key, "hidden").unwrap();

        let rec = DbCredentialRecord {
            id: "db_1".to_string(),
            name: "Dev".to_string(),
            db_type: DbType::Mysql,
            host: "127.0.0.1".to_string(),
            port: Some(3306),
            database: "dev".to_string(),
            username: "root".to_string(),
            ssl_mode: SslMode::Disable,
            environment: "development".to_string(),
            projects: vec!["engineer".to_string()],
            extra_params: None,
            encrypted_password: Some(enc),
            created_at: Utc::now(),
            updated_at: Utc::now(),
        };

        let view = DbCredentialView::from(&rec);
        assert!(view.has_password);
        let json = serde_json::to_string(&view).unwrap();
        assert!(!json.contains("hidden"));
        assert!(!json.contains("ciphertext"));
    }

    #[test]
    fn redacts_passwords_and_connection_strings_from_error_messages() {
        let dsn = "postgres://admin:p%40ssword!@db.example.com:5432/app";
        let err = format!("connection failed for {dsn} using p@ssword! and postgres://other:topsecret@10.0.0.2/db");
        let redacted = redact_connection_secrets(&err, dsn, Some("p@ssword!"));
        assert!(!redacted.contains("p@ssword!"));
        assert!(!redacted.contains("p%40ssword!"));
        assert!(!redacted.contains("topsecret"));
        assert!(redacted.contains("<redacted-connection-string>"));
        assert!(redacted.contains("postgres://other:***@10.0.0.2/db"));
    }
}
