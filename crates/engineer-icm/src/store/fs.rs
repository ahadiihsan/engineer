//! Atomic YAML/Markdown filesystem helpers and cross-process `.run.lock` management.

use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::{ErrorKind, Write as _};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use chrono::Utc;
use serde::de::DeserializeOwned;
use serde::Serialize;

use crate::error::{IcmError, Result};

static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

const LOCK_FILE_NAME: &str = ".run.lock";
const INITIAL_LOCK_BACKOFF_MS: u64 = 5;
const MAX_LOCK_BACKOFF_MS: u64 = 50;

/// Atomically writes `bytes` to `path` via a unique sibling temp file, `sync_all`, and rename.
pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<()> {
    let parent = path.parent().ok_or_else(|| {
        IcmError::InvalidPath(format!("path '{}' has no parent directory", path.display()))
    })?;
    if !parent.as_os_str().is_empty() {
        fs::create_dir_all(parent).map_err(|source| IcmError::io(parent, source))?;
    }

    let tmp = create_temp_file(parent, path, bytes)?;

    if let Err(source) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(IcmError::io(path, source));
    }

    Ok(())
}

/// Atomically writes `bytes` to `path` only if `path` does not already exist.
///
/// Uses a unique sibling temp file plus [`fs::hard_link`] so immutable published
/// versions can never be overwritten, even under concurrent writers.
pub(crate) fn atomic_write_new(path: &Path, bytes: &[u8]) -> Result<()> {
    if path.exists() {
        return Err(IcmError::InvalidTransition(format!(
            "immutable file '{}' already exists",
            path.display()
        )));
    }

    let parent = path.parent().ok_or_else(|| {
        IcmError::InvalidPath(format!("path '{}' has no parent directory", path.display()))
    })?;
    if !parent.as_os_str().is_empty() {
        fs::create_dir_all(parent).map_err(|source| IcmError::io(parent, source))?;
    }

    let tmp = create_temp_file(parent, path, bytes)?;
    let link_res = fs::hard_link(&tmp, path);
    let _ = fs::remove_file(&tmp);

    match link_res {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == ErrorKind::AlreadyExists => Err(IcmError::InvalidTransition(
            format!("immutable file '{}' already exists", path.display()),
        )),
        Err(source) => Err(IcmError::io(path, source)),
    }
}

fn create_temp_file(parent: &Path, target: &Path, bytes: &[u8]) -> Result<PathBuf> {
    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let file_name = target.file_name().and_then(|n| n.to_str()).unwrap_or("icm");
    let tmp = parent.join(format!(".{file_name}.tmp.{pid}.{seq}"));

    let write_res = (|| -> std::io::Result<()> {
        let mut file = OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(source) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(IcmError::io(&tmp, source));
    }

    Ok(tmp)
}

/// Serializes `value` as YAML and writes it atomically to `path`.
pub fn save_yaml<T: Serialize>(path: &Path, value: &T) -> Result<()> {
    let yaml = serde_yaml::to_string(value)?;
    atomic_write(path, yaml.as_bytes())
}

/// Serializes `value` as YAML and writes it atomically only if `path` does not exist.
pub(crate) fn save_yaml_new<T: Serialize>(path: &Path, value: &T) -> Result<()> {
    let yaml = serde_yaml::to_string(value)?;
    atomic_write_new(path, yaml.as_bytes())
}

/// Reads and deserializes a YAML file from `path`.
///
/// Missing files return [`IcmError::NotFound`].
pub fn load_yaml<T: DeserializeOwned>(path: &Path) -> Result<T> {
    let content = read_to_string_not_found(path)?;
    Ok(serde_yaml::from_str(&content)?)
}

/// Reads a UTF-8 file from `path`, mapping `ErrorKind::NotFound` to [`IcmError::NotFound`].
pub(crate) fn read_to_string_not_found(path: &Path) -> Result<String> {
    match fs::read_to_string(path) {
        Ok(content) => Ok(content),
        Err(err) if err.kind() == ErrorKind::NotFound => Err(IcmError::NotFound(format!(
            "file not found: {}",
            path.display()
        ))),
        Err(source) => Err(IcmError::io(path, source)),
    }
}

/// Reads raw bytes from `path`, mapping `ErrorKind::NotFound` to [`IcmError::NotFound`].
pub(crate) fn read_bytes_not_found(path: &Path) -> Result<Vec<u8>> {
    match fs::read(path) {
        Ok(bytes) => Ok(bytes),
        Err(err) if err.kind() == ErrorKind::NotFound => Err(IcmError::NotFound(format!(
            "file not found: {}",
            path.display()
        ))),
        Err(source) => Err(IcmError::io(path, source)),
    }
}

/// Formats YAML frontmatter followed by a Markdown body (`---\n<yaml>\n---\n<body>`).
pub fn format_markdown_frontmatter<T: Serialize>(meta: &T, body: &str) -> Result<String> {
    let yaml = serde_yaml::to_string(meta)?;
    let trimmed = yaml.strip_suffix('\n').unwrap_or(&yaml);
    Ok(format!("---\n{trimmed}\n---\n{body}"))
}

/// Parses YAML frontmatter (`---\n<yaml>\n---\n<body>`) into metadata and body.
pub fn parse_markdown_frontmatter<T: DeserializeOwned>(content: &str) -> Result<(T, String)> {
    let rest = if let Some(after) = content.strip_prefix("---\n") {
        after
    } else if let Some(after) = content.strip_prefix("---\r\n") {
        after
    } else {
        return Err(IcmError::ValidationFailed(
            "markdown file is missing opening YAML frontmatter delimiter '---'".into(),
        ));
    };

    let mut offset = 0usize;
    let mut closing: Option<(usize, usize)> = None;

    for chunk in rest.split_inclusive('\n') {
        let line = chunk
            .strip_suffix('\n')
            .unwrap_or(chunk)
            .strip_suffix('\r')
            .unwrap_or_else(|| chunk.strip_suffix('\n').unwrap_or(chunk));
        if line == "---" {
            closing = Some((offset, offset + chunk.len()));
            break;
        }
        offset += chunk.len();
    }

    let Some((yaml_end, body_start)) = closing else {
        return Err(IcmError::ValidationFailed(
            "markdown file is missing closing YAML frontmatter delimiter '---'".into(),
        ));
    };

    let yaml = &rest[..yaml_end];
    let body = &rest[body_start..];
    let meta: T = serde_yaml::from_str(yaml)?;
    Ok((meta, body.to_string()))
}

/// Cross-process exclusive run lock: an OS advisory lock on `<run_dir>/.run.lock`.
///
/// The OS releases the lock when its holder exits, however it exits, so a crash cannot leave
/// a run locked. The file itself is never deleted: removing it would let a waiter lock the
/// deleted file while someone else locks a new one. Its content (PID and timestamp) only
/// names the holder in error messages; a file nobody has locked means nothing.
#[derive(Debug)]
pub struct RunFileLock {
    file: File,
    path: PathBuf,
}

impl RunFileLock {
    /// Acquires `<run_dir>/.run.lock`, retrying with short backoff up to `timeout_ms`.
    ///
    /// Returns [`IcmError::LockBusy`] if the lock remains held when the timeout expires.
    pub fn acquire(run_dir: &Path, timeout_ms: u64) -> Result<Self> {
        fs::create_dir_all(run_dir).map_err(|source| IcmError::io(run_dir, source))?;
        let path = run_dir.join(LOCK_FILE_NAME);
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&path)
            .map_err(|source| IcmError::io(&path, source))?;

        let timeout = Duration::from_millis(timeout_ms);
        let start = Instant::now();
        let mut backoff_ms = INITIAL_LOCK_BACKOFF_MS;
        loop {
            match file.try_lock() {
                Ok(()) => {
                    let lock = Self { file, path };
                    lock.record_holder()?;
                    return Ok(lock);
                }
                Err(TryLockError::WouldBlock) => {
                    let elapsed = start.elapsed();
                    if elapsed >= timeout {
                        return Err(lock_busy(&path, timeout_ms));
                    }
                    let remaining = timeout.saturating_sub(elapsed);
                    std::thread::sleep(Duration::from_millis(backoff_ms).min(remaining));
                    backoff_ms = (backoff_ms.saturating_mul(2)).min(MAX_LOCK_BACKOFF_MS);
                }
                Err(TryLockError::Error(source)) => return Err(IcmError::io(&path, source)),
            }
        }
    }

    fn record_holder(&self) -> Result<()> {
        let record = format!(
            "pid={}\nacquired_at={}\n",
            std::process::id(),
            Utc::now().to_rfc3339()
        );
        self.file
            .set_len(0)
            .and_then(|()| (&self.file).write_all(record.as_bytes()))
            .map_err(|source| IcmError::io(&self.path, source))
    }

    /// Returns the path of the held `.run.lock` file.
    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for RunFileLock {
    fn drop(&mut self) {
        // Closing the file releases the lock too. Unlocking first also covers a child process
        // that is being spawned right now and still shares this file handle.
        let _ = self.file.unlock();
    }
}

fn lock_busy(path: &Path, timeout_ms: u64) -> IcmError {
    let holder = fs::read_to_string(path)
        .ok()
        .map(|s| s.trim().replace('\n', ", "))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "unknown holder".into());
    IcmError::LockBusy(format!(
        "lock '{}' still held after {timeout_ms}ms ({holder})",
        path.display()
    ))
}
