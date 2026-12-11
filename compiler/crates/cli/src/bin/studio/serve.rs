//! One warm native compiler per open project. Each worker owns its engine and last good packet.
#[path = "artifact.rs"]
mod artifact;
#[path = "../../static_file.rs"]
mod files;
#[path = "lighting_builds.rs"]
mod lighting_builds;

use super::input::Input;
use serde_json::json;
use std::{
    collections::HashMap,
    ffi::OsString,
    io::Read,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU32, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};
use superspec_engine::{Session, authoring::Diagnostic};
use superspec_types::limits::MAX_PROJECT_FILE_BYTES;
use tiny_http::{Header, Method, Request, Response, Server};

fn reply(request: Request, status: u16, mime: &str, bytes: impl AsRef<[u8]>) {
    let response = Response::new(
        status.into(),
        vec![],
        std::io::Cursor::new(bytes.as_ref()),
        Some(bytes.as_ref().len()),
        None,
    )
    .with_header(Header::from_bytes("Content-Type", mime).unwrap())
    .with_header(Header::from_bytes("Cache-Control", "no-store").unwrap())
    .with_header(Header::from_bytes("X-Content-Type-Options", "nosniff").unwrap());
    let response = match header(&request, "X-Revision") {
        Some(value) => response.with_header(Header::from_bytes("X-Revision", value).unwrap()),
        None => response,
    };
    let _ = request.respond(response);
}
fn message(request: Request, status: u16, text: &str) {
    reply(
        request,
        status,
        "application/json",
        json!({"error":text}).to_string().into_bytes(),
    );
}
fn header<'a>(request: &'a Request, name: &'static str) -> Option<&'a str> {
    request
        .headers()
        .iter()
        .find(|h| h.field.equiv(name))
        .map(|h| h.value.as_str())
}

struct Job {
    _lease: Arc<()>,
    request: Request,
    revision: u32,
    action: String,
}

struct Delivery {
    job: Job,
    bytes: Arc<Vec<u8>>,
    mime: &'static str,
}

impl Delivery {
    fn enqueue(self, queue: &mpsc::SyncSender<Self>) {
        if let Err(err) = queue.try_send(self) {
            let (mpsc::TrySendError::Full(undelivered)
            | mpsc::TrySendError::Disconnected(undelivered)) = err;
            message(
                undelivered.job.request,
                503,
                "Native delivery workers are busy.",
            );
        }
    }
}

// A slow client owns a bounded delivery slot, independent of its warm compiler.
fn delivery_workers() -> mpsc::SyncSender<Delivery> {
    let (queue, receiver) = mpsc::sync_channel::<Delivery>(2);
    let receiver = Arc::new(Mutex::new(receiver));
    for _ in 0..2 {
        let receiver = receiver.clone();
        thread::spawn(move || {
            loop {
                let next = receiver.lock().expect("delivery queue").recv();
                let Ok(delivery) = next else { break };
                reply(
                    delivery.job.request,
                    200,
                    delivery.mime,
                    delivery.bytes.as_slice(),
                );
            }
        });
    }
    queue
}

struct Project {
    lease: Arc<()>,
    last_used: Instant,
    queue: mpsc::SyncSender<Job>,
    latest: Arc<AtomicU32>,
    alive: Arc<AtomicBool>,
}

fn compile(
    session: &mut Session,
    store: &mut superspec_engine::authoring::occlusion_store::OcclusionStore,
    input: &Input,
    job: &Job,
    cancelled: &dyn Fn() -> bool,
) -> Result<Vec<u8>, Vec<Diagnostic>> {
    let (output, occlusion) =
        super::delivery::build(session, store, input, job.revision, cancelled)?;
    let textures = if job.action == "glb-png" {
        superspec_export::Textures::Png
    } else {
        superspec_export::Textures::Ktx2
    };
    let result = super::delivery::project(
        &output,
        input,
        job.revision,
        &job.action,
        occlusion.as_ref(),
        superspec_export::Options {
            textures,
            cancelled,
            ..Default::default()
        },
    );
    result.map_err(|error| vec![Diagnostic::message(&input.project.entry, error)])
}

fn editor_build(
    session: &mut Session,
    (doc, assets): super::archive::Contents,
    revision: u32,
    cancelled: &dyn Fn() -> bool,
) -> Result<Vec<u8>, Vec<Diagnostic>> {
    let invalid = |e| vec![Diagnostic::message("request", e)];
    let request: superspec_engine::authoring::Request =
        serde_json::from_value(doc).map_err(|e| invalid(e.to_string()))?;
    let asset = |name: &str| super::archive::asset(&assets, name);
    let output = session.build(&request, u64::from(revision), &asset, cancelled)?;
    output
        .scene(revision)
        .and_then(|scene| {
            super::delivery::editor_packet(&json!({"metadata":output.metadata}), scene.packet())
        })
        .map_err(invalid)
}

impl Project {
    fn open(deliveries: mpsc::SyncSender<Delivery>) -> Self {
        let (queue, receiver) = mpsc::sync_channel::<Job>(2);
        let latest = Arc::new(AtomicU32::new(0));
        let alive = Arc::new(AtomicBool::new(true));
        let wanted = latest.clone();
        let active = alive.clone();
        thread::spawn(move || {
            let mut compiler = Session::default();
            let mut planes = Default::default();
            let mut charts = Default::default();
            let mut snapshot: Option<Arc<Vec<u8>>> = None;
            let mut world_snapshot = Default::default();
            // A revision identifies the last complete companion set admitted in this session.
            let mut companions = None;
            while let Ok(mut job) = receiver.recv_timeout(Duration::from_secs(1800)) {
                if job.action == "snapshot" {
                    match &snapshot {
                        Some(bytes) => Delivery {
                            job,
                            bytes: bytes.clone(),
                            mime: "application/octet-stream",
                        }
                        .enqueue(&deliveries),
                        None => message(job.request, 404, "No successful scene yet."),
                    }
                    continue;
                }
                let cancelled = || wanted.load(Ordering::Acquire) != job.revision;
                if cancelled() {
                    message(job.request, 409, "Superseded revision.");
                    continue;
                }
                let Ok(bytes) =
                    crate::files::take_bounded(job.request.as_reader(), MAX_PROJECT_FILE_BYTES)
                else {
                    message(job.request, 413, "Incomplete or oversized project.");
                    continue;
                };
                let mode = header(&job.request, "X-Input").unwrap_or("project");
                let result = if job.action == "prepare-canopy" {
                    superspec_engine::treespec::looks::prepared::preview(&bytes, &cancelled)
                        .map_err(|e| vec![Diagnostic::message("canopy", e)])
                } else if job.action == "prepare-canopy-stamp" {
                    superspec_engine::treespec::looks::canopy::stamp::raster(&cancelled)
                        .map(|image| image.rgba)
                        .map_err(|e| vec![Diagnostic::message("canopy", e)])
                } else if job.action == "prepare-stroke-normals" {
                    superspec_engine::treespec::looks::canopy::stroke_normals::preview(
                        &bytes, &cancelled,
                    )
                    .map_err(|error| vec![Diagnostic::message("leaf stroke normals", error)])
                } else if job.action == "prepare-foliage-atlas" {
                    superspec_engine::treespec::looks::canopy::card_atlas::preview(
                        &bytes, &cancelled,
                    )
                    .map_err(|error| vec![Diagnostic::message("foliage atlas", error)])
                } else if job.action == "prepare-mass" {
                    superspec_engine::treespec::looks::density::packet(&bytes, &cancelled)
                        .map_err(|e| vec![Diagnostic::message("painted mass", e)])
                } else if mode == "archive" || mode.starts_with("reuse-") {
                    let decoded = if mode == "archive" {
                        super::archive::read(&bytes)
                    } else {
                        let token = mode
                            .strip_prefix("reuse-")
                            .and_then(|s| s.parse::<u32>().ok());
                        let Some((_, assets)) =
                            companions.as_ref().filter(|(id, _)| Some(*id) == token)
                        else {
                            message(job.request, 412, "Companions must be uploaded again.");
                            continue;
                        };
                        serde_json::from_slice(&bytes)
                            .map(|doc| (doc, std::collections::BTreeMap::clone(assets)))
                            .map_err(|e| e.to_string())
                    };
                    drop(bytes);
                    decoded
                        .map_err(|e| vec![Diagnostic::message("request", e)])
                        .and_then(|contents| {
                            if mode == "archive" {
                                companions = Some((job.revision, contents.1.clone()));
                            }
                            if job.action.starts_with("aml-") {
                                super::world::build(
                                    &compiler,
                                    contents,
                                    &job.action,
                                    &mut world_snapshot,
                                    &cancelled,
                                )
                            } else if matches!(
                                job.action.as_str(),
                                "shade" | "shade-layouts" | "project-fields" | "fields"
                            ) {
                                super::shading::build(
                                    &mut compiler,
                                    &mut planes,
                                    &mut charts,
                                    contents,
                                    job.revision,
                                    &job.action,
                                    &cancelled,
                                )
                            } else if job.action == "editor-build" {
                                editor_build(&mut compiler, contents, job.revision, &cancelled)
                            } else {
                                Input::with_companions(contents)
                                    .map_err(|e| vec![Diagnostic::message("project", e)])
                                    .and_then(|input| {
                                        compile(
                                            &mut compiler,
                                            &mut planes,
                                            &input,
                                            &job,
                                            &cancelled,
                                        )
                                    })
                            }
                        })
                } else if matches!(mode, "tree" | "grass") {
                    let (entry, site) = if mode == "grass" {
                        (
                            "source.grass.json",
                            Some(super::foliage::GRASS_PREVIEW_SITE),
                        )
                    } else {
                        ("source.tree.json", None)
                    };
                    superspec_engine::treespec::scene::compile_with_assets(
                        entry,
                        &bytes,
                        site,
                        job.revision,
                        &|path| {
                            // An uploaded standalone tree has no local source directory.
                            if !path.starts_with('@') && !path.starts_with("superspec-material:") {
                                return Err(format!(
                                    "Uploaded tree companion {path} is not a library asset."
                                ));
                            }
                            crate::assets::read_confined(std::path::Path::new("."), path)
                                .map(std::sync::Arc::from)
                        },
                        &cancelled,
                    )
                    .and_then(|scene| {
                        super::foliage::deliver(
                            scene,
                            &job.action,
                            if job.action == "glb-png" {
                                superspec_export::Textures::Png
                            } else {
                                superspec_export::Textures::Ktx2
                            },
                            &cancelled,
                        )
                    })
                    .map_err(|e| vec![Diagnostic::message(entry, e)])
                } else {
                    Input::uploaded(&bytes)
                        .map_err(|error| vec![Diagnostic::message("", error)])
                        .and_then(|input| {
                            drop(bytes);
                            compile(&mut compiler, &mut planes, &input, &job, &cancelled)
                        })
                };
                if cancelled() {
                    message(job.request, 409, "Superseded revision.");
                    continue;
                }
                match result {
                    Ok(bytes) => {
                        let mime = match job.action.as_str() {
                            "check" | "aml-validate" => "application/json",
                            "scene"
                            | "aml-scene"
                            | "aml-update"
                            | "aml-asset-pack"
                            | "editor-project"
                            | "editor-build"
                            | "shade"
                            | "shade-layouts"
                            | "project-fields"
                            | "fields"
                            | "prepare-canopy"
                            | "prepare-canopy-stamp"
                            | "prepare-stroke-normals"
                            | "prepare-foliage-atlas"
                            | "prepare-mass" => "application/octet-stream",
                            _ => "model/gltf-binary",
                        };
                        let bytes = Arc::new(bytes);
                        if job.action == "scene" {
                            snapshot = Some(bytes.clone());
                        }
                        Delivery { job, bytes, mime }.enqueue(&deliveries);
                    }
                    Err(errors) => reply(
                        job.request,
                        422,
                        "application/json",
                        json!({"diagnostics":errors}).to_string().into_bytes(),
                    ),
                }
            }
            active.store(false, Ordering::Release);
        });
        Self {
            lease: Arc::new(()),
            last_used: Instant::now(),
            queue,
            latest,
            alive,
        }
    }
}

fn recipe_worker() -> mpsc::SyncSender<Request> {
    let (queue, receiver) = mpsc::sync_channel::<Request>(8);
    thread::spawn(move || {
        use superspec_engine::authoring::recipe;
        for mut request in receiver {
            let mut source = String::new();
            let limit = 16 * 1024 * 1024;
            if request
                .as_reader()
                .take(limit + 1)
                .read_to_string(&mut source)
                .is_err()
                || source.len() > limit as usize
            {
                message(request, 413, "Invalid or oversized recipe request.");
                continue;
            }
            let report = match request.url() {
                "/api/recipe/check" => recipe::check(&source),
                "/api/recipe/inspect" => recipe::inspect(&source),
                "/api/recipe/edit" => recipe::edit(&source),
                "/api/recipe/catalog" => recipe::catalog_json(),
                "/api/recipe/sdk" => recipe::sdk_json(),
                _ => {
                    message(request, 404, "Unknown recipe operation.");
                    continue;
                }
            };
            reply(request, 200, "application/json", report);
        }
    });
    queue
}

pub fn run(mut args: impl Iterator<Item = OsString>) -> Result<(), String> {
    let mut port = 0u16;
    let mut ui = None;
    let mut artifacts = None;
    let mut lighting_root = None;
    let mut studio_project = None;
    while let Some(arg) = args.next() {
        let value = args.next().ok_or("Missing serve option value.")?;
        if arg == "--port" {
            port = value
                .to_str()
                .and_then(|s| s.parse().ok())
                .ok_or("Invalid port.")?;
        } else if arg == "--artifacts" {
            let root = PathBuf::from(value)
                .canonicalize()
                .map_err(|e| e.to_string())?;
            if !root.is_dir() {
                return Err("Expected an artifact directory.".into());
            }
            artifacts = Some(root);
        } else if arg == "--ui" {
            ui = Some(PathBuf::from(value));
        } else if arg == "--lighting-builds" {
            lighting_root = Some(PathBuf::from(value));
        } else if arg == "--project" {
            let path = PathBuf::from(value)
                .canonicalize()
                .map_err(|error| error.to_string())?;
            let entry = superspec_aml::studio_project::WORLD_PROJECT_ENTRY;
            studio_project = if path.join(entry).is_file() {
                Some(path)
            } else if path.is_file() && path.file_name().is_some_and(|name| name == entry) {
                path.parent().map(Path::to_path_buf)
            } else {
                return Err(
                    "Expected a World Studio project folder or project.studio.json.".into(),
                );
            };
        } else {
            return Err(format!("Unknown serve option {arg:?}."));
        }
    }
    let ui = ui
        .unwrap_or_else(|| {
            let packaged = std::env::current_exe()
                .ok()
                .and_then(|path| path.parent().map(|p| p.join("native-viewer")));
            packaged.filter(|p| p.is_dir()).unwrap_or_else(|| {
                let viewer = "../../generated/native-viewer";
                Path::new(env!("CARGO_MANIFEST_DIR")).join(viewer)
            })
        })
        .canonicalize()
        .map_err(|_| "Build the native viewer with npm run build:native-viewer.")?;
    if !ui.join("native.html").is_file() {
        return Err("Missing native.html in the viewer directory.".into());
    }
    let server = Server::http(("127.0.0.1", port)).map_err(|e| e.to_string())?;
    let authority = server.server_addr().to_string();
    let origin = format!("http://{authority}");
    eprintln!("Native Studio listening at {origin}/");
    let mut projects = HashMap::<String, Project>::new();
    let mut next = 0u64;
    let recipes = recipe_worker();
    let deliveries = delivery_workers();
    let lighting = lighting_builds::Builds::new(lighting_root, studio_project);
    for request in server.incoming_requests() {
        if header(&request, "Host") != Some(&authority)
            || header(&request, "Origin").is_some_and(|h| h != origin)
        {
            message(request, 403, "Invalid local origin.");
            continue;
        }
        let path = request.url().split('?').next().unwrap_or("/").to_string();
        if let Some(relative) = path.strip_prefix("/lighting-builds/") {
            lighting.serve(request, relative);
            continue;
        }
        if let Some(relative) = path.strip_prefix("/artifacts") {
            if !matches!(request.method(), Method::Get | Method::Head) {
                message(request, 405, "Artifacts support GET and HEAD.");
            } else if let Some((file, mime)) = artifacts
                .as_ref()
                .filter(|_| relative.starts_with('/'))
                .and_then(|root| artifact::artifact(root, relative).ok())
            {
                let response = Response::from_file(file)
                    .with_header(Header::from_bytes("Content-Type", mime).unwrap())
                    .with_header(Header::from_bytes("X-Content-Type-Options", "nosniff").unwrap());
                let _ = request.respond(response);
            } else {
                message(request, 404, "Artifact unavailable.");
            }
            continue;
        }
        if !path.starts_with("/api/") && request.method() == &Method::Get {
            let page = match path.as_str() {
                "/" if artifacts.is_none() && ui.join("index.html").is_file() => "/index.html",
                "/" => "/native.html",
                _ => &path,
            };
            match files::static_file(&ui, page) {
                Ok((bytes, mime)) => reply(request, 200, mime, bytes),
                Err(_) => message(request, 404, "Viewer resource unavailable."),
            }
            continue;
        }
        // The custom header also prevents cross-origin simple requests from changing sessions.
        if header(&request, "X-SuperSpec") != Some("1") {
            message(request, 403, "Missing Studio header.");
            continue;
        }
        if path == "/api/geometry-catalog" && request.method() == &Method::Get {
            let url = reqwest::Url::parse(&format!("{origin}{}", request.url()));
            let key = url.ok().and_then(|url| {
                url.query_pairs()
                    .find(|(name, _)| name == "key")
                    .map(|(_, key)| key.into_owned())
            });
            if let Some(key) = key {
                if key.starts_with("@standard/") && key.ends_with(".geometry.json") {
                    match crate::assets::read(Path::new(""), &key) {
                        Ok(bytes) => reply(request, 200, "application/json", bytes),
                        Err(error) => message(request, 404, &error),
                    }
                } else {
                    message(request, 400, "Expected a standard mesh geometry key.");
                }
            } else {
                let keys: Vec<_> = superspec_catalog::assets()
                    .iter()
                    .filter(|asset| superspec_types::asset::is_geometry_source(asset.key))
                    .map(|asset| asset.key)
                    .collect();
                reply(request, 200, "application/json", json!(keys).to_string());
            }
            continue;
        }
        if path == "/api/lighting-builds" && request.method() == &Method::Get {
            reply(
                request,
                200,
                "application/json",
                json!({"build":lighting.can_build(), "project":lighting.has_project(), "composed":true})
                    .to_string(),
            );
            continue;
        }
        if let Some(slot) = path.strip_prefix("/api/lighting-builds/") {
            lighting.enqueue(request, slot);
            continue;
        }
        if path.starts_with("/api/recipe/") && request.method() == &Method::Post {
            if let Err(err) = recipes.try_send(request) {
                let request = match err {
                    mpsc::TrySendError::Full(r) | mpsc::TrySendError::Disconnected(r) => r,
                };
                message(request, 503, "Recipe worker busy.");
            }
            continue;
        }
        projects.retain(|_, p| p.alive.load(Ordering::Acquire));
        if path == "/api/session" && request.method() == &Method::Post {
            if projects.len() >= 4 {
                let idle = projects
                    .iter()
                    .filter(|(_, p)| Arc::strong_count(&p.lease) == 1)
                    .min_by_key(|(_, p)| p.last_used)
                    .map(|(id, _)| id.clone());
                let Some(id) = idle else {
                    message(request, 429, "All native compilers are busy.");
                    continue;
                };
                projects.remove(&id);
            }
            next += 1;
            let id = format!("{}-{next}", std::process::id());
            projects.insert(id.clone(), Project::open(deliveries.clone()));
            reply(
                request,
                201,
                "application/json",
                json!({"session":id}).to_string().into_bytes(),
            );
            continue;
        }
        let parts: Vec<_> = path.trim_start_matches('/').split('/').collect();
        let ["api", "session", id, action] = parts.as_slice() else {
            message(request, 404, "Unknown operation.");
            continue;
        };
        let Some(project) = projects.get_mut(*id) else {
            message(request, 410, "Session expired.");
            continue;
        };
        project.last_used = Instant::now();
        if *action == "close" && request.method() == &Method::Post {
            project.latest.store(u32::MAX, Ordering::Release);
            projects.remove(*id);
            reply(request, 204, "text/plain", Vec::new());
            continue;
        }
        let snapshot = *action == "snapshot" && request.method() == &Method::Get;
        if !snapshot
            && (request.method() != &Method::Post
                || !matches!(
                    *action,
                    "scene"
                        | "glb"
                        | "glb-png"
                        | "collision"
                        | "check"
                        | "cancel"
                        | "aml-scene"
                        | "aml-update"
                        | "aml-validate"
                        | "aml-glb"
                        | "aml-asset-pack"
                        | "aml-glb-png"
                        | "shade"
                        | "shade-layouts"
                        | "project-fields"
                        | "fields"
                        | "editor-project"
                        | "editor-build"
                        | "prepare-canopy"
                        | "prepare-canopy-stamp"
                        | "prepare-stroke-normals"
                        | "prepare-foliage-atlas"
                        | "prepare-mass"
                ))
        {
            message(request, 404, "Unknown operation.");
            continue;
        }
        let revision = if snapshot {
            0
        } else {
            let Some(rev) =
                header(&request, "X-Revision").and_then(|value| value.parse::<u32>().ok())
            else {
                message(request, 400, "Missing revision.");
                continue;
            };
            if project.latest.fetch_max(rev, Ordering::AcqRel) >= rev {
                message(request, 409, "Superseded revision.");
                continue;
            }
            rev
        };
        if *action == "cancel" {
            reply(request, 204, "text/plain", Vec::new());
            continue;
        }
        if request
            .body_length()
            .is_some_and(|n| n > MAX_PROJECT_FILE_BYTES)
        {
            message(request, 413, "Oversized project.");
            continue;
        }
        if let Err(err) = project.queue.try_send(Job {
            _lease: project.lease.clone(),
            request,
            revision,
            action: (*action).to_string(),
        }) {
            let job = match err {
                mpsc::TrySendError::Full(job) | mpsc::TrySendError::Disconnected(job) => job,
            };
            message(job.request, 503, "Native session busy or expired.");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tiny_http::TestRequest;

    #[test]
    fn snapshot_and_new_revision_can_finish_while_a_scene_is_still_being_delivered() {
        let (egress, completed) = mpsc::sync_channel(2);
        let project = Project::open(egress);
        let tree = include_str!("../../../../engine/src/treespec/assets/trees/street.tree.json");
        let send = |action: &str, revision| {
            let request = TestRequest::new()
                .with_body(tree)
                .with_header(Header::from_bytes("X-Input", "tree").unwrap());
            project.latest.store(revision, Ordering::Release);
            project
                .queue
                .send(Job {
                    _lease: project.lease.clone(),
                    request: request.into(),
                    revision,
                    action: action.into(),
                })
                .expect("running compiler");
            completed
                .recv_timeout(Duration::from_secs(10))
                .expect("independent response")
        };
        let held = send("scene", 1);
        let snapshot = send("snapshot", 1);
        assert!(Arc::ptr_eq(&held.bytes, &snapshot.bytes));
        let newer = send("scene", 2);
        assert_eq!(newer.job.revision, 2);
        assert_ne!(newer.bytes, held.bytes);
    }
}
