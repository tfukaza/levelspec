//! Read-only process adapters for saved-project still review.
use crate::{assets, files, review_inputs::Snapshot, workflows::bake::studio_input};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    ffi::OsString,
    fs::OpenOptions,
    io::{self, Read, Write},
    path::Path,
};
use superspec_engine::Session;

pub(crate) fn run(command: &str, args: &[OsString]) -> Result<(), String> {
    if command == "review-lock" {
        let [path] = args else {
            return Err("Expected review-lock <path>.".into());
        };
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(path)
            .map_err(|error| error.to_string())?;
        lock.lock().map_err(|error| error.to_string())?;
        println!("locked");
        io::stdout().flush().map_err(|error| error.to_string())?;
        // A supervising process holds the pipe open. Its exit also releases this lock.
        io::stdin()
            .read(&mut [0])
            .map_err(|error| error.to_string())?;
        return Ok(());
    }
    let mut output = io::stdout().lock();
    if command == "draft" {
        let (path, receipt) = match args {
            [path] => (path, None),
            [path, flag, receipt] if flag == "--receipt" => (path, Some(Path::new(receipt))),
            _ => return Err("Expected draft <project.studio.json> [--receipt <path>].".into()),
        };
        let path = Path::new(path);
        let project = studio_input::load(path)?.ok_or("Expected a saved World Studio project.")?;
        let mut session = Session::default();
        let snapshot = Snapshot::default();
        let read = |key: &str| snapshot.read(key, || project.asset(key));
        let scene = if project.is_composed() {
            let inputs = project.project()?;
            let model = session
                .build_project_draft(
                    &inputs,
                    0,
                    &|key| read(key).map(Into::into),
                    &files::cancelled,
                )
                .map_err(|diagnostics| studio_input::diagnostics(&diagnostics))?;
            project.scene(&model)?
        } else {
            session
                .compile_draft(&project.source, 0, &read, &files::cancelled)
                .map_err(|error| format!("{}: {error}", path.display()))?
        };
        snapshot.verify(|key| project.asset(key))?;
        if let Some(receipt) = receipt {
            let source = project
                .source
                .trim_start_matches('\u{feff}')
                .replace("\r\n", "\n")
                .replace('\r', "\n");
            let inputs = serde_json::json!({
                "source": format!("{:x}", Sha256::digest(source.as_bytes())),
                "composition": project.composition_hash(),
                "companions": snapshot.digests(false),
                "catalog": snapshot.digests(true),
            });
            files::replace(receipt, inputs.to_string().as_bytes())?;
        }
        return output
            .write_all(&scene.packet())
            .map_err(|error| error.to_string());
    }
    if !args.is_empty() {
        return Err("Pass canonical catalog keys as a JSON array on stdin.".into());
    }
    let bytes = files::take_bounded(io::stdin().lock(), 1024 * 1024)
        .map_err(|_| "Cannot read the catalog keys.")?;
    let keys: Vec<String> = serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
    if keys.len() > 16_384 {
        return Err("Too many catalog keys.".into());
    }
    let mut digests = BTreeMap::new();
    for key in keys {
        if !assets::is_catalog_key(&key) {
            return Err(format!("Expected a canonical catalog key, got {key}."));
        }
        let bytes = assets::read(Path::new("."), &key)?;
        digests.insert(key, format!("{:x}", Sha256::digest(&bytes)));
    }
    serde_json::to_writer(output, &digests).map_err(|error| error.to_string())
}
