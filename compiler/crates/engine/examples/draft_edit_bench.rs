//! Compact Draft edit benchmark: opens an AML project and replays editor edits against one
//! preview, reporting wall time per build phase and how many artifacts each build produced.
//!
//! `cargo run --release --example draft_edit_bench -- <scene.aml> [rounds]`
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Instant,
};
use superspec_engine::{Session, studiospec::preview::Preview};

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
    let source = std::fs::read_to_string(&scene).expect("AML source");
    let phases = Arc::new(Mutex::new(Vec::<(String, Instant)>::new()));
    let recorded = phases.clone();
    let session = Session::default();
    let mut preview = Preview::default();
    preview.draft_materials = true;
    preview.compact = true;
    preview.observe = Some(Arc::new(move |phase: &str| {
        recorded
            .lock()
            .unwrap()
            .push((phase.to_owned(), Instant::now()));
    }));
    let mut revision = 0;
    let mut build = |label: &str, source: &str| {
        revision += 1;
        phases.lock().unwrap().clear();
        let before = session.artifact_usage();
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
        println!(
            "{label}: {:.0} ms, packet {} bytes, produced {} world + {} catalog artifacts, catalog store {} entries {:.1} MB",
            (end - start).as_secs_f64() * 1000.,
            packet.len(),
            after[0].2 - before[0].2,
            after[1].2 - before[1].2,
            after[1].0,
            after[1].1 as f64 / 1048576.,
        );
        let phases = phases.lock().unwrap();
        for (index, (phase, at)) in phases.iter().enumerate() {
            let next = phases.get(index + 1).map_or(end, |(_, at)| *at);
            let ms = (next - *at).as_secs_f64() * 1000.;
            if ms >= 1. {
                println!("    {phase:<24}{ms:>8.0} ms");
            }
        }
    };
    let moved = source.replacen(
        r#"id="brush-0-support" position="-7 -9 -4""#,
        r#"id="brush-0-support" position="-6.9 -9 -4""#,
        1,
    );
    assert_ne!(moved, source, "the support move must change the source");
    let resized = source.replacen(r#""length":2.4"#, r#""length":2.0"#, 1);
    assert_ne!(resized, source, "the bench edit must change the source");
    build("open", &source);
    for _ in 0..rounds {
        build("move support", &moved);
        build("move back", &source);
    }
    build("identical", &source);
    build("title", &source.replacen("Stoa · Modern Industrial", "Stoa", 1));
    build("resize bench", &resized);
    build("restore bench", &source);
}
