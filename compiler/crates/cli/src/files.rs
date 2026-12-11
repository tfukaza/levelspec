//! The CLI's filesystem and signal adapters, shared by every binary through `#[path]`: one
//! bounded read, one atomic file replacement, one multi-file publication and one ctrl-c handler.
#![allow(dead_code)] // Each binary uses its own subset.

use std::{
    collections::BTreeSet,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, AtomicU64, Ordering},
};

static CANCELLED: AtomicBool = AtomicBool::new(false);

/// Whether ctrl-c was pressed after [`cancel_on_ctrl_c`].
pub fn cancelled() -> bool {
    CANCELLED.load(Ordering::Relaxed)
}

/// Installs the process's ctrl-c handler, which sets [`cancelled`]. Call it once per process.
pub fn cancel_on_ctrl_c() -> Result<(), String> {
    ctrlc::set_handler(|| CANCELLED.store(true, Ordering::Relaxed))
        .map_err(|error| format!("Cannot install cancellation handler: {error}"))
}

/// Why a bounded read returned no bytes.
#[derive(Debug)]
pub enum Bounded {
    Io(io::Error),
    /// The source holds more than the limit.
    Exceeded,
}

/// Reads at most `limit` bytes, refusing a longer source rather than truncating it.
pub fn take_bounded(source: impl Read, limit: usize) -> Result<Vec<u8>, Bounded> {
    let mut bytes = Vec::new();
    source
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(Bounded::Io)?;
    if bytes.len() > limit {
        return Err(Bounded::Exceeded);
    }
    Ok(bytes)
}

/// Reads a file of at most `limit` bytes.
pub fn read_bounded(path: &Path, limit: usize) -> Result<Vec<u8>, Bounded> {
    take_bounded(File::open(path).map_err(Bounded::Io)?, limit)
}

/// Replaces `path` with `bytes`, keeping an existing file's permissions. The bytes are written
/// to a new file beside `path` and renamed over it, so a failure leaves the previous file.
pub fn replace(path: &Path, bytes: &[u8]) -> Result<(), String> {
    static NEXT_TEMPORARY: AtomicU64 = AtomicU64::new(0);
    let filename = path
        .file_name()
        .ok_or_else(|| format!("{} has no filename.", path.display()))?
        .to_string_lossy();
    let permissions = match fs::metadata(path) {
        Ok(metadata) => Some(metadata.permissions()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => None,
        Err(error) => return Err(format!("Cannot inspect {}: {error}", path.display())),
    };
    for _ in 0..128 {
        let serial = NEXT_TEMPORARY.fetch_add(1, Ordering::Relaxed);
        let temporary = path.with_file_name(format!(
            ".{filename}.{}.{serial}.superspec-write",
            std::process::id()
        ));
        let mut file = match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)
        {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(format!("Cannot create {}: {error}", temporary.display())),
        };
        let result = file.write_all(bytes).and_then(|()| {
            permissions.as_ref().map_or(Ok(()), |permissions| {
                file.set_permissions(permissions.clone())
            })
        });
        drop(file);
        let result = result.and_then(|()| fs::rename(&temporary, path));
        if let Err(error) = result {
            let _ = fs::remove_file(&temporary);
            return Err(format!("Cannot replace {}: {error}", path.display()));
        }
        return Ok(());
    }
    Err(format!(
        "Cannot allocate a temporary file beside {}.",
        path.display()
    ))
}

/// Publishes several files together. Every file is staged before any destination is replaced;
/// a failure removes what was committed and restores the files it replaced.
pub fn publish(
    files: Vec<(PathBuf, Vec<u8>)>,
    cancelled: &dyn Fn() -> bool,
) -> Result<Vec<PathBuf>, String> {
    publish_from(files, cancelled, |bytes, file| file.write_all(&bytes))
}

pub fn publish_from<T>(
    files: Vec<(PathBuf, T)>,
    cancelled: &dyn Fn() -> bool,
    mut write: impl FnMut(T, &mut File) -> io::Result<()>,
) -> Result<Vec<PathBuf>, String> {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_nanos();
    let mut staged = vec![];
    let mut backups = vec![];
    let mut committed = vec![];
    let operation = (|| {
        let mut unique = BTreeSet::new();
        for (i, (path, source)) in files.into_iter().enumerate() {
            if cancelled() {
                return Err("Source publication cancelled.".into());
            }
            let path = std::path::absolute(path).map_err(|e| e.to_string())?;
            let identity = if cfg!(windows) {
                path.to_string_lossy().to_lowercase()
            } else {
                path.to_string_lossy().into_owned()
            };
            if !unique.insert(identity) {
                return Err("Output paths must be distinct.".into());
            }
            let parent = path.parent().ok_or("Output needs a parent directory.")?;
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            let temp = parent.join(format!(
                ".superspec-source-{}-{stamp}-{i}",
                std::process::id()
            ));
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&temp)
                .map_err(|e| e.to_string())?;
            staged.push((path, temp.clone()));
            write(source, &mut file)
                .map_err(|e| format!("Cannot stage {}: {e}", temp.display()))?;
        }
        for (i, (path, temp)) in staged.iter().enumerate() {
            if cancelled() {
                return Err("Source publication cancelled.".into());
            }
            if path.symlink_metadata().is_ok() {
                if path.is_dir() {
                    return Err("Source output must be a file.".into());
                }
                let backup = path.parent().unwrap().join(format!(
                    ".superspec-source-backup-{}-{stamp}-{i}",
                    std::process::id()
                ));
                fs::rename(path, &backup).map_err(|e| e.to_string())?;
                backups.push((path.clone(), backup));
            }
            fs::rename(temp, path).map_err(|e| e.to_string())?;
            committed.push(path.clone());
        }
        Ok(())
    })();
    if let Err(error) = operation {
        for path in committed.iter().rev() {
            let _ = fs::remove_file(path);
        }
        let mut failed = vec![];
        for (path, backup) in backups.iter().rev() {
            if fs::rename(backup, path).is_err() {
                failed.push(backup.display().to_string());
            }
        }
        for (_, temp) in &staged {
            let _ = fs::remove_file(temp);
        }
        return Err(if failed.is_empty() {
            error
        } else {
            format!("{error}. Recovery files remain at {}.", failed.join(", "))
        });
    }
    for (_, backup) in backups {
        let _ = fs::remove_file(backup);
    }
    Ok(committed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_bounded_read_refuses_a_longer_source_instead_of_truncating_it() {
        assert_eq!(take_bounded(&b"four"[..], 4).unwrap(), b"four");
        assert!(matches!(
            take_bounded(&b"fives"[..], 4),
            Err(Bounded::Exceeded)
        ));
    }

    #[test]
    fn replacing_a_file_keeps_no_temporary_and_a_failed_publication_restores_the_original() {
        let directory = tempfile::tempdir().unwrap();
        let kept = directory.path().join("kept.txt");
        fs::write(&kept, "before").unwrap();
        replace(&kept, b"after").unwrap();
        assert_eq!(fs::read_to_string(&kept).unwrap(), "after");
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);

        // The second destination is a directory, so the first file's replacement is undone.
        let blocked = directory.path().join("blocked");
        fs::create_dir(&blocked).unwrap();
        let error = publish(
            vec![(kept.clone(), b"lost".to_vec()), (blocked, b"x".to_vec())],
            &|| false,
        )
        .unwrap_err();
        assert_eq!(error, "Source output must be a file.");
        assert_eq!(fs::read_to_string(&kept).unwrap(), "after");
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 2);
    }
}
