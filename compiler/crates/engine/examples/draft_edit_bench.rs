//! Compact Draft edit benchmark: opens an AML project and replays editor edits against one
//! preview, reporting wall time per build phase and how many artifacts each build produced.
//!
//! `cargo run --release --example draft_edit_bench -- <scene.aml> [rounds]`
//!
//! `DRAFT_EDIT_DUMP=<dir>` also writes each packet to `<dir>/<revision>.bin`, for inspection.
//!
//! Each update is sent before its findings and context, as the editor's worker sends it, and the
//! settle update that follows is timed on its own line; `DRAFT_EDIT_DEFER=0` builds them into
//! the update instead.
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Instant,
};
use superspec_engine::{Session, studiospec::preview::Preview};

// `--features alloc-stats` prints the heap held after each build and the most held during it.
#[cfg(feature = "alloc-stats")]
#[global_allocator]
static ALLOCATOR: levelspec_alloc_stats::Counting = levelspec_alloc_stats::Counting::SYSTEM;

/// The heap held now and its peak since `reset`, when counted.
fn memory(reset: bool) -> String {
    #[cfg(feature = "alloc-stats")]
    {
        let stats = levelspec_alloc_stats::stats();
        if reset {
            levelspec_alloc_stats::reset_peak();
        }
        format!(
            ", heap {:.0} MB (peak {:.0} MB)",
            stats.current as f64 / 1048576.,
            stats.peak as f64 / 1048576.
        )
    }
    #[cfg(not(feature = "alloc-stats"))]
    {
        let _ = reset;
        String::new()
    }
}

fn read(project: &Path, name: &str) -> Result<Vec<u8>, String> {
    let catalog = superspec_catalog::image_name(name)
        .map(|file| format!("@standard/images/{file}"))
        .or_else(|| name.starts_with('@').then(|| name.to_owned()));
    let path: PathBuf = match catalog {
        Some(key) => Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join(
            superspec_catalog::asset(&key)
                .ok_or_else(|| format!("Unknown catalog asset {name}."))?
                .source,
        ),
        None => project.join(name),
    };
    std::fs::read(&path).map_err(|error| format!("{name}: {error}"))
}

fn main() {
    let mut arguments = std::env::args().skip(1);
    let scene = PathBuf::from(arguments.next().expect("scene.aml path"));
    let rounds: usize = arguments.next().map_or(2, |n| n.parse().expect("rounds"));
    let project = scene.parent().expect("project directory").to_owned();
    let mut source = std::fs::read_to_string(&scene)
        .expect("AML source")
        .replace("\r\n", "\n");
    // Named edits, such as `projects/open-park/draft-edits.json`, replace the Stoa sequence.
    let scenarios: Option<serde_json::Value> =
        std::env::var("DRAFT_EDIT_SCENARIOS").ok().map(|path| {
            serde_json::from_str(&std::fs::read_to_string(path).expect("scenario file"))
                .expect("scenario JSON")
        });
    let replaced = |source: &str, step: &serde_json::Value| {
        let field = |name: &str| {
            step[name]
                .as_str()
                .expect("scenario edits have from and to")
        };
        assert!(
            source.contains(field("from")),
            "The scene has no {}.",
            field("from")
        );
        source.replacen(field("from"), field("to"), 1)
    };
    let steps = |name: &str| {
        scenarios
            .as_ref()
            .and_then(|file| file[name].as_array().cloned())
            .unwrap_or_default()
    };
    for step in steps("setup") {
        source = replaced(&source, &step);
    }
    let phases = Arc::new(Mutex::new(Vec::<(String, Instant)>::new()));
    let recorded = phases.clone();
    let session = Session::default();
    let mut preview = Preview::default();
    preview.draft_materials = true;
    preview.compact = true;
    // `DRAFT_EDIT_FLAT=1` sends each update as one flat scene, as before chunked updates.
    preview.flat_draft = std::env::var_os("DRAFT_EDIT_FLAT").is_some();
    preview.defer = std::env::var("DRAFT_EDIT_DEFER").map_or(true, |value| value != "0");
    preview.observe = Some(Arc::new(move |phase: &str| {
        recorded
            .lock()
            .unwrap()
            .push((phase.to_owned(), Instant::now()));
    }));
    let dump = std::env::var_os("DRAFT_EDIT_DUMP").map(PathBuf::from);
    let mut revision = 0;
    let mut build = |label: &str, source: &str| {
        revision += 1;
        phases.lock().unwrap().clear();
        memory(true);
        let before = session.artifact_usage();
        let items = session.cache_stats().items;
        let start = Instant::now();
        let packet = preview
            .update(
                &session,
                source,
                revision,
                (revision > 1).then(|| revision - 1),
                &|name| read(&project, name),
                &|| false,
            )
            .unwrap_or_else(|error| panic!("{label}: {} {}", error.code, error.message));
        let end = Instant::now();
        let after = session.artifact_usage();
        let now = session.cache_stats().items;
        if let Some(directory) = &dump {
            std::fs::create_dir_all(directory).expect("dump directory");
            std::fs::write(directory.join(format!("{revision}.bin")), &packet)
                .expect("dumped packet");
        }
        println!(
            "{label}: {:.0} ms, packet {} bytes, produced {} world + {} catalog artifacts, catalog store {} entries {:.1} MB",
            (end - start).as_secs_f64() * 1000.,
            packet.len(),
            after[0].2 - before[0].2,
            after[1].2 - before[1].2,
            after[1].0,
            after[1].1 as f64 / 1048576.,
        );
        println!(
            "  item memo: grass {}/{}, plants {}/{}, row groups {}/{}, catalog pieces {}/{} (hits/misses), appended {:.1} MB, holds {} pieces {:.1} MB, evicted {}",
            now.grass_hits.saturating_sub(items.grass_hits),
            now.grass_misses.saturating_sub(items.grass_misses),
            now.plant_hits.saturating_sub(items.plant_hits),
            now.plant_misses.saturating_sub(items.plant_misses),
            now.row_hits.saturating_sub(items.row_hits),
            now.row_misses.saturating_sub(items.row_misses),
            now.placed_hits.saturating_sub(items.placed_hits),
            now.placed_misses.saturating_sub(items.placed_misses),
            now.appended_bytes.saturating_sub(items.appended_bytes) as f64 / 1048576.,
            now.pieces,
            now.piece_bytes as f64 / 1048576.,
            now.evicted.saturating_sub(items.evicted),
        );
        #[cfg(feature = "alloc-stats")]
        println!("  memory after the build{}", memory(true));
        let print = |end: Instant| {
            let phases = phases.lock().unwrap();
            for (index, (phase, at)) in phases.iter().enumerate() {
                let next = phases.get(index + 1).map_or(end, |(_, at)| *at);
                let ms = (next - *at).as_secs_f64() * 1000.;
                if ms >= 1. {
                    println!("    {phase:<24}{ms:>8.0} ms");
                }
            }
        };
        print(end);
        if preview.settling() {
            phases.lock().unwrap().clear();
            let start = Instant::now();
            let settle = preview
                .settle(&session, &|name| read(&project, name), &|| false)
                .unwrap_or_else(|error| panic!("{label} settle: {} {}", error.code, error.message))
                .expect("a settle update");
            let end = Instant::now();
            println!(
                "  settle: {:.0} ms, packet {} bytes",
                (end - start).as_secs_f64() * 1000.,
                settle.len()
            );
            #[cfg(feature = "alloc-stats")]
            println!("  memory after the settle{}", memory(true));
            print(end);
        }
    };
    if scenarios.is_some() {
        build("open", &source);
        for step in steps("edits") {
            let label = step["label"].as_str().unwrap_or("edit").to_owned();
            build(&label, &replaced(&source, &step));
            build(&format!("restore after {label}"), &source);
        }
        return;
    }
    // The edits default to the Stoa survey's; another scene names its own as `from=>to`.
    let edit = |variable: &str, from: &str, to: &str| {
        let stated = std::env::var(variable).ok();
        let (from, to) = stated
            .as_deref()
            .map_or((from, to), |edit| edit.split_once("=>").expect("from=>to"));
        let edited = source.replacen(from, to, 1);
        assert_ne!(edited, source, "{variable} must change the source");
        edited
    };
    let moved = edit(
        "DRAFT_EDIT_MOVE",
        r#"id="brush-0-support" position="-7 -9 -4""#,
        r#"id="brush-0-support" position="-6.9 -9 -4""#,
    );
    let resized = edit("DRAFT_EDIT_RESIZE", r#""length":2.4"#, r#""length":2.0"#);
    build("open", &source);
    for _ in 0..rounds {
        build("move support", &moved);
        build("move back", &source);
    }
    build("identical", &source);
    build(
        "title",
        &source.replacen("Stoa · Modern Industrial", "Stoa", 1),
    );
    build("resize bench", &resized);
    build("restore bench", &source);
}
