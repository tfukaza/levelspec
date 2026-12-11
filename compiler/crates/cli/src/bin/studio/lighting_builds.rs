//! Serve the current build record and hand authored snapshots to the shared tier publisher.
use super::{artifact, files, message, reply};
use serde::Deserialize;
use std::{
    ffi::OsString,
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::mpsc,
    thread,
};
use superspec_types::limits::MAX_PROJECT_FILE_BYTES;
use superspec_aml::studio_project::{WORLD_PROJECT_ENTRY, WorldProject, WorldProjectKind};
use tiny_http::{Header, Method, Request, Response};

pub(super) struct Builds {
    root: PathBuf,
    project: Option<PathBuf>,
    jobs: Option<mpsc::SyncSender<(Request, PathBuf, bool)>>,
}

fn identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
}

fn slot(value: &str) -> bool {
    match value.split_once('/') {
        Some(("world" | "world-composed" | "industrial-courtyard", id)) => identifier(id),
        _ => false,
    }
}

impl Builds {
    pub(super) fn new(root: Option<PathBuf>, project: Option<PathBuf>) -> Self {
        let workspace = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let root = root.unwrap_or_else(|| workspace.join("generated/lighting-builds"));
        let publisher = std::env::var_os("SUPERSPEC_LIGHTING_PUBLISHER")
            .map(PathBuf::from)
            .unwrap_or_else(|| workspace.join("tools/lighting/publish.mjs"));
        let jobs = publisher.is_file().then(|| {
            let (send, receive) = mpsc::sync_channel::<(Request, PathBuf, bool)>(0);
            thread::spawn(move || {
                for (mut request, directory, save) in receive {
                    match build(&mut request, &directory, &publisher, save) {
                        Ok(receipt) => reply(request, 200, "application/json", receipt),
                        Err(error) => message(request, 422, &error),
                    }
                }
            });
            send
        });
        Self {
            root,
            project,
            jobs,
        }
    }

    pub(super) fn can_build(&self) -> bool {
        self.jobs.is_some()
    }

    pub(super) fn has_project(&self) -> bool {
        self.project.is_some()
    }

    fn directory(&self, name: &str) -> Option<PathBuf> {
        if name == "project" {
            return self.project.clone();
        }
        if !slot(name) {
            return None;
        }
        // Resolve each existing component before handing a writable path to the publisher.
        let root = self.root.canonicalize().ok()?;
        let mut folder = root.clone();
        for part in name.split('/') {
            folder.push(part);
            match folder.canonicalize() {
                Ok(actual) if actual.starts_with(&root) => folder = actual,
                Ok(_) => return None,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => return None,
            }
        }
        Some(folder)
    }

    pub(super) fn enqueue(&self, request: Request, name: &str) {
        let (name, save) = name
            .strip_suffix("/save")
            .map_or((name, false), |slot| (slot, true));
        if request.method() != &Method::Post {
            message(request, 404, "Unknown lighting build.");
        } else if request
            .body_length()
            .is_some_and(|len| len > MAX_PROJECT_FILE_BYTES)
        {
            message(request, 413, "Oversized project.");
        } else if let Some(jobs) = &self.jobs {
            if name != "project"
                && let Err(error) = fs::create_dir_all(&self.root)
            {
                return message(request, 422, &error.to_string());
            }
            let Some(directory) = self.directory(name) else {
                return message(request, 404, "Unknown project.");
            };
            if let Err(err) = jobs.try_send((request, directory, save)) {
                let (mpsc::TrySendError::Full((request, _, _))
                | mpsc::TrySendError::Disconnected((request, _, _))) = err;
                message(request, 503, "The lighting builder is busy.");
            }
        } else {
            message(request, 503, "The local lighting publisher is unavailable.");
        }
    }

    pub(super) fn serve(&self, request: Request, name: &str) {
        if !matches!(request.method(), Method::Get | Method::Head) {
            message(request, 405, "Lighting builds support GET and HEAD.");
            return;
        }
        if let Some((slot_name, entry)) = name.rsplit_once('/')
            && matches!(entry, "latest.json" | WORLD_PROJECT_ENTRY)
            && let Some(root) = self.directory(slot_name)
            && let Ok((bytes, mime)) = files::static_file(&root, &format!("/{WORLD_PROJECT_ENTRY}"))
        {
            if entry == WORLD_PROJECT_ENTRY {
                return reply(request, 200, mime, bytes);
            }
            if let Ok(project) = serde_json::from_slice::<WorldProject>(&bytes)
                && project.schema_version == 1
                && let Some(path) = project.lighting
                && path
                    .strip_prefix("builds/")
                    .and_then(|part| part.strip_suffix("/lighting.json"))
                    .is_some_and(identifier)
                && let Ok((bytes, mime)) = files::static_file(&root, &format!("/{path}"))
            {
                return reply(request, 200, mime, bytes);
            }
        }
        if let Some((slot_name, path)) = name.split_once("/builds/")
            && path
                .split_once('/')
                .is_some_and(|(generation, _)| identifier(generation))
            && let Some(root) = self.directory(slot_name)
            && let Ok((file, mime)) = artifact::artifact(&root, &format!("/builds/{path}"))
        {
            return send_file(request, file, mime);
        }
        if let Some((slot_name, path)) = name.split_once("/sources/")
            && let Some(root) = self.directory(slot_name)
            && let Some(path) = unescape(path)
            && let Some(path) = source_path(&root, &path)
            && let Ok(file) = File::open(path)
            && file.metadata().is_ok_and(|metadata| metadata.is_file())
        {
            return send_file(request, file, "application/octet-stream");
        }
        message(request, 404, "Lighting build unavailable.");
    }
}

fn source_path(root: &Path, name: &str) -> Option<PathBuf> {
    if !local_input(name) {
        return None;
    }
    let sources = root.join("sources").canonicalize().ok()?;
    if !sources.starts_with(root) {
        return None;
    }
    let path = sources.join(name).canonicalize().ok()?;
    path.starts_with(sources).then_some(path)
}

fn local_input(name: &str) -> bool {
    !name.contains(['\\', ':'])
        && !name.split('/').any(|part| {
            part.is_empty() || part == "." || part == ".." || part.ends_with(['.', ' '])
        })
}

fn send_file(request: Request, file: File, mime: &str) {
    let _ = request.respond(
        Response::from_file(file)
            .with_header(Header::from_bytes("Content-Type", mime).unwrap())
            .with_header(Header::from_bytes("X-Content-Type-Options", "nosniff").unwrap()),
    );
}

fn unescape(path: &str) -> Option<String> {
    let mut bytes = path.bytes();
    let mut decoded = Vec::new();
    while let Some(byte) = bytes.next() {
        decoded.push(if byte == b'%' {
            let high = char::from(bytes.next()?).to_digit(16)? as u8;
            let low = char::from(bytes.next()?).to_digit(16)? as u8;
            (high << 4) | low
        } else {
            byte
        });
    }
    String::from_utf8(decoded).ok()
}

#[derive(Deserialize)]
struct Draft {
    source: String,
}

fn build(
    request: &mut Request,
    destination: &Path,
    publisher: &Path,
    save: bool,
) -> Result<Vec<u8>, String> {
    let bytes = crate::files::take_bounded(request.as_reader(), MAX_PROJECT_FILE_BYTES)
        .map_err(|_| "Incomplete or oversized project.")?;
    let ((document, assets), composition) = super::super::archive::lighting_draft(&bytes)?;
    drop(bytes);
    let draft: Draft = serde_json::from_value(document).map_err(|e| e.to_string())?;
    let snapshot = tempfile::tempdir().map_err(|e| e.to_string())?;
    let folder = snapshot.path().join("inputs");
    fs::create_dir(&folder).map_err(|e| e.to_string())?;
    let source = folder.join(".superspec-scene.aml");
    fs::write(&source, draft.source).map_err(|e| e.to_string())?;
    let mut paths = std::collections::BTreeMap::new();
    for (name, bytes) in assets {
        if name.starts_with('@') || !local_input(&name) {
            return Err(format!("Invalid lighting companion path {name}."));
        }
        let file = folder.join(&name);
        fs::create_dir_all(file.parent().expect("snapshot parent")).map_err(|e| e.to_string())?;
        File::create_new(file)
            .and_then(|mut file| file.write_all(&bytes))
            .map_err(|e| e.to_string())?;
        paths.insert(name.clone(), format!("inputs/{name}"));
    }
    let composition = if let Some(source) = composition {
        let value: serde_json::Value =
            serde_json::from_slice(&source).map_err(|e| e.to_string())?;
        if value["schemaVersion"] != 1 || value["kind"] != "world" || !value["world"].is_object() {
            return Err("Expected a version 1 Studio world composition.".into());
        }
        let file = folder.join(".superspec-composition.json");
        File::create_new(&file)
            .and_then(|mut file| file.write_all(&source))
            .map_err(|e| e.to_string())?;
        Some("inputs/.superspec-composition.json".into())
    } else {
        None
    };
    let project = snapshot.path().join(WORLD_PROJECT_ENTRY);
    fs::write(
        &project,
        serde_json::to_vec(&WorldProject {
            schema_version: 1,
            kind: WorldProjectKind::World,
            entry: "inputs/.superspec-scene.aml".into(),
            assets: paths,
            composition,
            lighting: None,
        })
        .map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    let cli: OsString = std::env::var_os("RUST_CLI").unwrap_or_else(|| {
        let name = format!("levelspec-compiler{}", std::env::consts::EXE_SUFFIX);
        std::env::current_exe()
            .ok()
            .map(|path| path.with_file_name(&name))
            .filter(|path| path.is_file())
            .map(PathBuf::into_os_string)
            .unwrap_or_else(|| name.into())
    });
    let mut command = Command::new("node");
    command
        .arg("--experimental-transform-types")
        .arg(publisher)
        .arg(project)
        .arg("--out")
        .arg(destination)
        .arg("--superspec")
        .arg(cli)
        .stdin(Stdio::null())
        .stderr(Stdio::inherit());
    if save {
        command.arg("--save-only");
    }
    let output = command
        .output()
        .map_err(|e| format!("Cannot start the lighting publisher: {e}"))?;
    if !output.status.success() {
        let details = serde_json::from_slice::<serde_json::Value>(&output.stdout).ok();
        return Err(details.as_ref().and_then(|value| value["error"].as_str())
            .unwrap_or("Could not save the World Studio project or build its lighting. See the native Studio console for details.").into());
    }
    Ok(output.stdout)
}
