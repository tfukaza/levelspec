//! Host the same registered TypeScript generators used by Studio and opted-in games.
use std::{
    ffi::OsString,
    path::Path,
    process::{Command, ExitCode},
};

pub(crate) fn run(args: &[OsString]) -> Result<ExitCode, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let dir = exe
        .parent()
        .ok_or("Cannot locate the native distribution.")?
        .join("object-build");
    let (node, runner) = if dir.is_dir() {
        (
            dir.join(format!("node{}", std::env::consts::EXE_SUFFIX)),
            dir.join("build-object.mjs"),
        )
    } else {
        (
            "node".into(),
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../studiospec/build-object.mjs"),
        )
    };
    // A source checkout mounts the installed TypeScript SDK into the compiler. Keep
    // those paths outside node_modules so Node can strip their TypeScript annotations.
    let status = Command::new(node)
        .arg("--preserve-symlinks")
        .arg(runner)
        .args(args)
        .status()
        .map_err(|e| e.to_string())?;
    Ok(if status.success() {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    })
}
