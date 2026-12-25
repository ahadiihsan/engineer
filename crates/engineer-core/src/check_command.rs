//! Runs a repository's check command, without letting it run forever or leave processes behind.

use std::io::{self, Read};
use std::path::Path;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use crate::work_location::GIT_LOCATION_VARIABLES;

/// Long enough for a full build with tests, short enough that a command that waits for input or
/// watches files ends on the same day.
const TIME_LIMIT: Duration = Duration::from_secs(60 * 60);
const POLL_INTERVAL: Duration = Duration::from_millis(50);
/// How long the last output may take to arrive once the command is over.
const LAST_OUTPUT_LIMIT: Duration = Duration::from_secs(2);
/// Only the end of the output is kept, because that is where a command says what went wrong.
const OUTPUT_MAX_CHARS: usize = 8_000;
const OUTPUT_MAX_BYTES: usize = 4 * OUTPUT_MAX_CHARS;

/// How a check command ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CheckRun {
    pub passed: bool,
    /// None when the command was ended by a signal or by the time limit.
    pub exit_code: Option<i32>,
    /// The last part of what it wrote, both to stdout and to stderr.
    pub output: String,
}

/// Runs `command` in `folder` and waits for it. Returns none when `is_called_off` said to stop.
pub fn run_check(
    command: &str,
    folder: &Path,
    is_called_off: &dyn Fn() -> bool,
) -> io::Result<Option<CheckRun>> {
    run_limited(command, folder, TIME_LIMIT, is_called_off)
}

enum End {
    Finished(ExitStatus),
    TimedOut,
    CalledOff,
}

fn run_limited(
    command: &str,
    folder: &Path,
    time_limit: Duration,
    is_called_off: &dyn Fn() -> bool,
) -> io::Result<Option<CheckRun>> {
    let mut child = spawn(command, folder)?;
    let written = Arc::new(Mutex::new(Vec::new()));
    let (reading, all_read) = mpsc::channel();
    read_in_background(child.stdout.take(), &written, reading.clone());
    read_in_background(child.stderr.take(), &written, reading);
    let end = wait(&mut child, time_limit, is_called_off);
    // Whatever the command left running would keep the pipes open.
    end_all(&mut child);
    let end = end?;
    // A process that moved out of the command's group still can, so this does not wait for ever.
    let _: Result<(), RecvTimeoutError> = all_read.recv_timeout(LAST_OUTPUT_LIMIT);

    let written = written.lock().unwrap_or_else(PoisonError::into_inner);
    let output = last_chars(String::from_utf8_lossy(&written).trim());
    Ok(match end {
        End::CalledOff => None,
        End::Finished(status) => Some(CheckRun {
            passed: status.success(),
            exit_code: status.code(),
            output,
        }),
        End::TimedOut => Some(CheckRun {
            passed: false,
            exit_code: None,
            output: format!(
                "{output}\n\nStopped by ecplane: the command was still running after {} minutes.",
                time_limit.as_secs() / 60
            )
            .trim()
            .to_owned(),
        }),
    })
}

fn spawn(command: &str, folder: &Path) -> io::Result<Child> {
    let mut shell = Command::new("sh");
    for name in GIT_LOCATION_VARIABLES {
        shell.env_remove(name);
    }
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut shell, 0);
    shell
        .arg("-c")
        .arg(command)
        .current_dir(folder)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
}

fn wait(
    child: &mut Child,
    time_limit: Duration,
    is_called_off: &dyn Fn() -> bool,
) -> io::Result<End> {
    let started = Instant::now();
    loop {
        if let Some(status) = child.try_wait()? {
            return Ok(End::Finished(status));
        }
        if is_called_off() {
            return Ok(End::CalledOff);
        }
        if started.elapsed() >= time_limit {
            return Ok(End::TimedOut);
        }
        std::thread::sleep(POLL_INTERVAL);
    }
}

/// Ends the command and everything it started. All of it may be gone already.
fn end_all(child: &mut Child) {
    #[cfg(unix)]
    let _ = Command::new("kill")
        .args(["-KILL", "--", &format!("-{}", child.id())])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    let _ = child.kill();
    let _ = child.wait();
}

/// Keeps `reading` until the pipe is closed.
fn read_in_background(
    pipe: Option<impl Read + Send + 'static>,
    written: &Arc<Mutex<Vec<u8>>>,
    reading: mpsc::Sender<()>,
) {
    let written = Arc::clone(written);
    std::thread::spawn(move || {
        if let Some(pipe) = pipe {
            keep_end(pipe, &written);
        }
        drop(reading);
    });
}

fn keep_end(mut pipe: impl Read, written: &Mutex<Vec<u8>>) {
    let mut chunk = [0; 8 * 1024];
    while let Ok(count @ 1..) = pipe.read(&mut chunk) {
        let mut written = written
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        written.extend_from_slice(&chunk[..count]);
        let surplus = written.len().saturating_sub(OUTPUT_MAX_BYTES);
        written.drain(..surplus);
    }
}

fn last_chars(text: &str) -> String {
    let surplus = text.chars().count().saturating_sub(OUTPUT_MAX_CHARS);
    if surplus == 0 {
        return text.to_owned();
    }
    let end: String = text.chars().skip(surplus).collect();
    format!("[only the end of the output is kept]\n{end}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use tempfile::TempDir;

    fn run(
        command: &str,
        time_limit: Duration,
        is_called_off: &dyn Fn() -> bool,
    ) -> Option<CheckRun> {
        let folder = TempDir::new().unwrap();
        run_limited(command, folder.path(), time_limit, is_called_off).unwrap()
    }

    fn finished(command: &str) -> CheckRun {
        run(command, TIME_LIMIT, &|| false).unwrap()
    }

    #[test]
    fn says_how_the_command_ended_and_what_it_wrote() {
        let passed = finished("echo fine");
        assert_eq!((passed.passed, passed.exit_code), (true, Some(0)));
        assert_eq!(passed.output, "fine");

        let failed = finished("echo tests; echo broken >&2; exit 3");
        assert_eq!((failed.passed, failed.exit_code), (false, Some(3)));
        assert!(failed.output.contains("tests") && failed.output.contains("broken"));
    }

    #[test]
    fn keeps_only_the_end_of_a_long_output() {
        let run = finished("i=0; while [ $i -lt 9000 ]; do echo line-$i; i=$((i+1)); done");
        assert!(run.output.starts_with("[only the end"));
        assert!(run.output.ends_with("line-8999"));
        assert!(run.output.chars().count() < OUTPUT_MAX_CHARS + 100);
    }

    #[test]
    fn a_command_that_never_ends_fails_with_the_reason() {
        let run = run(
            "echo watching; sleep 60",
            Duration::from_millis(300),
            &|| false,
        )
        .unwrap();
        assert_eq!((run.passed, run.exit_code), (false, None));
        assert!(run.output.starts_with("watching"));
        assert!(run.output.contains("still running after"), "{}", run.output);
    }

    #[test]
    fn a_check_that_is_called_off_has_no_result() {
        let started = Instant::now();
        let is_called_off = AtomicBool::new(false);
        let call_off = || is_called_off.swap(true, Ordering::Relaxed);
        assert_eq!(run("sleep 60", TIME_LIMIT, &call_off), None);
        assert!(started.elapsed() < Duration::from_secs(20));
    }

    #[test]
    #[cfg(unix)]
    fn does_not_wait_for_processes_the_command_left_behind() {
        let started = Instant::now();
        let run = finished("sleep 60 & echo done");
        assert!(run.passed);
        assert_eq!(run.output, "done");
        assert!(started.elapsed() < Duration::from_secs(20));
    }

    #[test]
    #[cfg(unix)]
    fn does_not_wait_for_a_process_that_left_the_group() {
        let started = Instant::now();
        // An interactive shell gives its jobs a process group of their own.
        let run = finished("set -m; sleep 15 & echo done");
        assert!(run.passed);
        assert_eq!(run.output, "done");
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn a_folder_that_is_gone_is_an_error() {
        assert!(run_check("true", Path::new("/no/such/folder"), &|| false).is_err());
    }
}
