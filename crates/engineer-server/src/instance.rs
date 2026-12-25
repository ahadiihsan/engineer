use std::io::ErrorKind;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

/// RAII guard that removes the PID file on exit only if it still belongs to this process.
pub struct PidFileGuard {
    path: PathBuf,
    pid: u32,
}

impl Drop for PidFileGuard {
    fn drop(&mut self) {
        if read_pid_file(&self.path) == Some(self.pid) {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

pub fn pid_file_path(global_config_path: &Path, port: u16) -> PathBuf {
    global_config_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."))
        .join(format!("ui-{port}.pid"))
}

fn read_pid_file(path: &Path) -> Option<u32> {
    let raw = std::fs::read_to_string(path).ok()?;
    raw.trim().parse::<u32>().ok().filter(|&pid| pid > 0)
}

fn write_pid_file(path: &Path, pid: u32) -> std::io::Result<()> {
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(path, format!("{pid}\n"))
}

fn is_process_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    #[cfg(unix)]
    {
        Command::new("kill")
            .args(["-0", &pid.to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
    #[cfg(windows)]
    {
        Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/FO", "CSV", "/NH"])
            .output()
            .map(|o| {
                o.status.success()
                    && String::from_utf8_lossy(&o.stdout).contains(&format!("\"{pid}\""))
            })
            .unwrap_or(false)
    }
    #[cfg(not(any(unix, windows)))]
    {
        false
    }
}

fn process_command_line(pid: u32) -> Option<String> {
    if pid == 0 {
        return None;
    }
    #[cfg(unix)]
    {
        let out = Command::new("ps")
            .args(["-p", &pid.to_string(), "-o", "command="])
            .stderr(Stdio::null())
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let cmd = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if cmd.is_empty() {
            None
        } else {
            Some(cmd)
        }
    }
    #[cfg(windows)]
    {
        let out = Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/FO", "CSV", "/NH"])
            .stderr(Stdio::null())
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let line = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if line.is_empty() || line.starts_with("INFO:") {
            None
        } else {
            Some(line)
        }
    }
    #[cfg(not(any(unix, windows)))]
    {
        None
    }
}

fn looks_like_engineer_cmd(cmd: &str) -> bool {
    let lower = cmd.to_ascii_lowercase();
    lower.contains("engineer")
}

fn is_engineer_process(pid: u32) -> bool {
    if pid == 0 || pid == std::process::id() {
        return false;
    }
    process_command_line(pid)
        .as_deref()
        .map(looks_like_engineer_cmd)
        .unwrap_or(false)
}

fn find_listening_pid_on_port(port: u16) -> Option<u32> {
    #[cfg(unix)]
    {
        let out = Command::new("lsof")
            .args(["-nP", "-ti", &format!("tcp:{port}"), "-sTCP:LISTEN"])
            .stderr(Stdio::null())
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let self_pid = std::process::id();
        String::from_utf8_lossy(&out.stdout)
            .lines()
            .filter_map(|line| line.trim().parse::<u32>().ok())
            .find(|&pid| pid > 0 && pid != self_pid)
    }
    #[cfg(not(unix))]
    {
        let _ = port;
        None
    }
}

/// An instance that is checking code needs a moment to remove its copy of that code.
#[cfg(unix)]
const STOP_LIMIT: Duration = Duration::from_secs(15);
#[cfg(unix)]
const STOP_POLL_INTERVAL: Duration = Duration::from_millis(50);

async fn stop_existing_engineer(pid: u32, port: u16) -> bool {
    if !is_engineer_process(pid) {
        return false;
    }
    eprintln!("Stopping existing engineer ui (PID {pid}) on 127.0.0.1:{port}...");

    #[cfg(unix)]
    {
        let _ = Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();

        let polls = STOP_LIMIT.as_millis() / STOP_POLL_INTERVAL.as_millis();
        for _ in 0..polls {
            if !is_process_alive(pid) {
                return true;
            }
            tokio::time::sleep(STOP_POLL_INTERVAL).await;
        }

        let _ = Command::new("kill")
            .args(["-KILL", &pid.to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();

        for _ in 0..10 {
            if !is_process_alive(pid) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        true
    }
    #[cfg(windows)]
    {
        let _ = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        tokio::time::sleep(Duration::from_millis(200)).await;
        true
    }
    #[cfg(not(any(unix, windows)))]
    {
        false
    }
}

/// Binds `addr` for `engineer ui`, gracefully taking over from any previous `engineer ui`
/// instance listening on the same port while refusing to kill unrelated processes.
pub async fn bind_with_takeover(
    global_config_path: &Path,
    addr: SocketAddr,
) -> Result<(tokio::net::TcpListener, PidFileGuard), std::io::Error> {
    let port = addr.port();
    let pid_path = pid_file_path(global_config_path, port);
    let current_pid = std::process::id();

    if let Some(old_pid) = read_pid_file(&pid_path) {
        if old_pid != current_pid && is_engineer_process(old_pid) {
            stop_existing_engineer(old_pid, port).await;
        }
    }

    let listener = match tokio::net::TcpListener::bind(addr).await {
        Ok(l) => l,
        Err(err) if err.kind() == ErrorKind::AddrInUse => {
            if let Some(other_pid) = find_listening_pid_on_port(port) {
                if stop_existing_engineer(other_pid, port).await {
                    let mut bound = None;
                    for _ in 0..15 {
                        match tokio::net::TcpListener::bind(addr).await {
                            Ok(l) => {
                                bound = Some(l);
                                break;
                            }
                            Err(e) if e.kind() == ErrorKind::AddrInUse => {
                                tokio::time::sleep(Duration::from_millis(100)).await;
                            }
                            Err(e) => return Err(e),
                        }
                    }
                    match bound {
                        Some(l) => l,
                        None => return Err(err),
                    }
                } else {
                    let proc_info = process_command_line(other_pid)
                        .unwrap_or_else(|| "unknown process".to_string());
                    return Err(std::io::Error::new(
                        ErrorKind::AddrInUse,
                        format!(
                            "Port {port} is already in use by another process (PID {other_pid}: {proc_info}). Use `--port <PORT>` to choose a different port."
                        ),
                    ));
                }
            } else {
                return Err(err);
            }
        }
        Err(err) => return Err(err),
    };

    write_pid_file(&pid_path, current_pid)?;
    Ok((
        listener,
        PidFileGuard {
            path: pid_path,
            pid: current_pid,
        },
    ))
}

/// Resolves when the terminal ecplane runs in is closed. Without a terminal it never does, so that
/// `nohup` keeps working.
#[cfg(unix)]
async fn terminal_closed() {
    use tokio::signal::unix::{signal, SignalKind};
    // Listening replaces what the process inherited, so it must not happen without a terminal.
    if std::io::IsTerminal::is_terminal(&std::io::stderr()) {
        if let Ok(mut hangup) = signal(SignalKind::hangup()) {
            hangup.recv().await;
            return;
        }
    }
    std::future::pending().await
}

/// Resolves on Ctrl-C (SIGINT), a closed terminal or Unix SIGTERM so `engineer ui` shuts down cleanly
/// when replaced by a newer instance or stopped by the user.
pub async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        } else {
            std::future::pending::<()>().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    #[cfg(unix)]
    let hangup = terminal_closed();
    #[cfg(not(unix))]
    let hangup = std::future::pending::<()>();

    tokio::select! {
        () = ctrl_c => {},
        () = terminate => {},
        () = hangup => {},
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn pid_file_guard_only_removes_own_pid() {
        let tmp = TempDir::new().unwrap();
        let cfg = tmp.path().join("config.yaml");
        let path = pid_file_path(&cfg, 4321);

        // Guard removes file when PID matches
        write_pid_file(&path, 11111).unwrap();
        {
            let _guard = PidFileGuard {
                path: path.clone(),
                pid: 11111,
            };
        }
        assert!(!path.exists());

        // Guard preserves file if a newer instance overwrote it with a new PID
        write_pid_file(&path, 22222).unwrap();
        {
            let _stale_guard = PidFileGuard {
                path: path.clone(),
                pid: 11111,
            };
        }
        assert_eq!(read_pid_file(&path), Some(22222));
    }

    #[test]
    fn engineer_command_detection_matches_engineer_binaries_only() {
        assert!(looks_like_engineer_cmd("/Users/dev/.local/bin/engineer ui"));
        assert!(looks_like_engineer_cmd(
            "target/debug/engineer ui --port 4321"
        ));
        assert!(!looks_like_engineer_cmd("node server.js"));
        assert!(!looks_like_engineer_cmd("/usr/sbin/httpd"));
    }
}
