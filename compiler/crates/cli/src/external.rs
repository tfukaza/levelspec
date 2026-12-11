//! Optional process boundary with bounded waiting and cancellation.
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
    process::{Command, ExitStatus, Stdio},
    time::{Duration, Instant},
};

pub struct QuakeOptions {
    pub palette: std::path::PathBuf,
    pub qbsp: std::path::PathBuf,
    pub vis: std::path::PathBuf,
    pub light: std::path::PathBuf,
}

/// What a supervised child may use before it is stopped.
struct Allowance {
    time: Duration,
    log_bytes: Option<u64>,
}

/// Why a supervised child did not finish on its own.
enum Stopped {
    Start(std::io::Error),
    Cancelled,
    Allowance,
    Wait(std::io::Error),
}

/// Runs `command` with its output in `log` and waits for it, killing it on cancellation, after
/// its time allowance or when its log outgrows the allowance. Cancellation is a polled flag and
/// std cannot kill a child that another thread is blocked waiting on, so this one loop polls.
fn supervise(
    command: &mut Command,
    log: &Path,
    allowance: Allowance,
    cancelled: &dyn Fn() -> bool,
) -> Result<ExitStatus, Stopped> {
    let file = File::create(log).map_err(Stopped::Start)?;
    command
        .stdin(Stdio::null())
        .stdout(file.try_clone().map_err(Stopped::Start)?)
        .stderr(file);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command.spawn().map_err(Stopped::Start)?;
    let start = Instant::now();
    loop {
        let oversized = allowance
            .log_bytes
            .is_some_and(|limit| std::fs::metadata(log).is_ok_and(|m| m.len() > limit));
        let stop = if cancelled() {
            Some(Stopped::Cancelled)
        } else if oversized || start.elapsed() > allowance.time {
            Some(Stopped::Allowance)
        } else {
            match child.try_wait() {
                Ok(Some(status)) => return Ok(status),
                Ok(None) => None,
                Err(error) => Some(Stopped::Wait(error)),
            }
        };
        if let Some(stop) = stop {
            let _ = child.kill();
            let _ = child.wait();
            return Err(stop);
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// The last 16 KiB of a log, as bounded failure evidence.
fn tail(log: &Path) -> String {
    let read = || -> std::io::Result<String> {
        let mut file = File::open(log)?;
        let count = file.metadata()?.len().min(16 * 1024);
        file.seek(SeekFrom::End(-(count as i64)))?;
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes)?;
        Ok(String::from_utf8_lossy(&bytes).trim().to_owned())
    };
    read().unwrap_or_default()
}

fn absolute(executable: &Path) -> Result<std::path::PathBuf, String> {
    if executable.components().count() > 1 {
        std::path::absolute(executable).map_err(|e| e.to_string())
    } else {
        Ok(executable.to_owned())
    }
}

/// Runs the explicitly configured Quake tools in the unpublished staging directory.
pub fn quake(
    options: &QuakeOptions,
    directory: &Path,
    cancelled: &dyn Fn() -> bool,
) -> Result<(), String> {
    for (name, executable, args) in [
        (
            "qbsp",
            &options.qbsp,
            vec!["-bsp2", "-leaktest", "scene.map"],
        ),
        ("vis", &options.vis, vec!["-fast", "scene.bsp"]),
        ("light", &options.light, vec!["scene.bsp"]),
    ] {
        if cancelled() {
            return Err("BSP export cancelled.".into());
        }
        eprintln!("Running {name}…");
        let log = directory.join(format!("scene.{name}.log"));
        let mut command = Command::new(absolute(executable)?);
        command.args(args).current_dir(directory);
        let allowance = Allowance {
            time: Duration::from_secs(600),
            log_bytes: Some(8 * 1024 * 1024),
        };
        match supervise(&mut command, &log, allowance, cancelled) {
            Ok(status) if status.success() => {}
            Ok(status) => return Err(format!("{name} failed ({status}). {}", tail(&log))),
            Err(Stopped::Start(e)) => return Err(format!("Cannot start {name}: {e}")),
            Err(Stopped::Cancelled | Stopped::Allowance) => {
                return Err(format!(
                    "{name} stopped after cancellation or exceeding its time/log allowance."
                ));
            }
            Err(Stopped::Wait(e)) => return Err(e.to_string()),
        }
    }
    let mut header = [0; 4];
    File::open(directory.join("scene.bsp"))
        .and_then(|mut f| f.read_exact(&mut header))
        .map_err(|e| e.to_string())?;
    if &header != b"BSP2" {
        return Err("Quake compiler did not produce BSP2.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_supervised_child_reports_its_status_and_is_stopped_on_cancellation() {
        let directory = tempfile::tempdir().unwrap();
        let log = directory.path().join("child.log");
        let cargo = std::env::var_os("CARGO").unwrap_or_else(|| "cargo".into());
        let allowance = || Allowance {
            time: Duration::from_secs(60),
            log_bytes: Some(1024 * 1024),
        };
        let mut succeeding = Command::new(&cargo);
        succeeding.arg("--version");
        let status = supervise(&mut succeeding, &log, allowance(), &|| false)
            .ok()
            .unwrap();
        assert!(status.success());
        assert!(tail(&log).starts_with("cargo "));

        let mut failing = Command::new(&cargo);
        failing.arg("--no-such-flag");
        let status = supervise(&mut failing, &log, allowance(), &|| false)
            .ok()
            .unwrap();
        assert!(!status.success());
        assert!(!tail(&log).is_empty());

        let mut cancelled = Command::new(&cargo);
        cancelled.arg("--version");
        assert!(matches!(
            supervise(&mut cancelled, &log, allowance(), &|| true),
            Err(Stopped::Cancelled)
        ));
        let mut missing = Command::new(directory.path().join("no-such-tool"));
        assert!(matches!(
            supervise(&mut missing, &log, allowance(), &|| false),
            Err(Stopped::Start(_))
        ));
    }
}
