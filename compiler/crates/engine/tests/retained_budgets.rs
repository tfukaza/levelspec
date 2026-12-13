//! The retained Draft scene's parts against the budgets a whole build shares between all of its
//! elements (`superspec_engine::budgets`): the parts' counts add up to what the whole build
//! counts, and wherever the whole build would refuse the document, the parts are not joined and
//! the document is built whole, with the whole build's diagnostic.
use std::path::{Path, PathBuf};
use superspec_engine::{
    Session,
    budgets::{self, Limits, Usage},
    studiospec::preview::Preview,
};
use superspec_types::diagnostic::Diagnostic;

fn project() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../projects/open-park")
}

/// A catalog key from the engine's library roots, or a file of the open-park project.
fn read(name: &str) -> Result<Vec<u8>, String> {
    let catalog = superspec_catalog::image_name(name)
        .map(|file| format!("@standard/images/{file}"))
        .or_else(|| name.starts_with('@').then(|| name.to_owned()));
    let path = match catalog {
        Some(key) => Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join(
            superspec_catalog::asset(&key)
                .ok_or_else(|| format!("Unknown catalog asset {name}."))?
                .source,
        ),
        None => project().join(name),
    };
    std::fs::read(&path).map_err(|error| format!("{name}: {error}"))
}

fn open_park() -> String {
    std::fs::read_to_string(project().join("scene.aml"))
        .unwrap()
        .replace("\r\n", "\n")
}

/// Open-park with the authored tree and lawn patch its Draft edit benchmark adds, so that
/// plants stand alone beside the plazas.
fn planted_park() -> String {
    open_park().replacen(
        "  <marker id=\"spawn\"",
        "  <foliage id=\"bench-tree\" src=\"@standard/trees/industrial-courtyard/painterly-young.tree.json\" position=\"100 20 0\"/>\n  <foliage id=\"bench-lawn\" src=\"@standard/grass/painted.grass.json\" position=\"100 40 0.01\" width=\"8\" depth=\"6\"/>\n  <marker id=\"spawn\"",
        1,
    )
}

/// A park with a subtraction on the open ground, whose faces look for coplanar candidates among
/// every authored triangle of the scene, so that face painting does work.
fn painted_park() -> String {
    planted_park().replacen(
        "  <marker id=\"spawn\"",
        "  <subtract id=\"paint-study\" material=\"park-ground\" position=\"-3 -3 0\">\n    <box id=\"paint-block\" width=\"1.5\" depth=\"1.5\" height=\"0.6\"/>\n    <cylinder id=\"paint-void\" radius=\"0.35\" height=\"1\" position=\"0.75 0.75 -0.2\"/>\n  </subtract>\n  <marker id=\"spawn\"",
        1,
    )
}

/// Ten more trees, each a part of its own.
fn with_ten_trees(source: &str) -> String {
    let trees: String = (0..10)
        .map(|index| {
            format!(
                "  <foliage id=\"extra-tree-{index}\" src=\"@standard/trees/industrial-courtyard/painterly-young.tree.json\" position=\"{} 20 0\"/>\n",
                110 + 6 * index
            )
        })
        .collect();
    source.replacen(
        "  <marker id=\"spawn\"",
        &format!("{trees}  <marker id=\"spawn\""),
        1,
    )
}

/// What one update of an editor did.
struct Opened {
    result: Result<Vec<u8>, Diagnostic>,
    /// What each build counted, in order: the parts built for this update, then the whole
    /// document if it was built. Kept parts are not built again and report nothing.
    builds: Vec<Usage>,
}

impl Opened {
    /// Whether the scene arrived as the retained parts (a chunked update), not built whole.
    fn in_parts(&self) -> bool {
        self.result
            .as_ref()
            .is_ok_and(|packet| packet.starts_with(b"LSU3"))
    }
}

/// An editor on one session, as the Wasm worker keeps it between edits.
struct Editor {
    session: Session,
    preview: Preview,
    revision: u32,
    accepted: Option<u32>,
}

impl Editor {
    fn new() -> Self {
        let mut preview = Preview::default();
        preview.draft_materials = true;
        preview.compact = true;
        Self {
            session: Session::default(),
            preview,
            revision: 0,
            accepted: None,
        }
    }

    /// Sends `source` against the last revision the client accepted.
    fn update(&mut self, source: &str) -> Opened {
        self.revision += 1;
        let (session, preview, revision, base) = (
            &self.session,
            &mut self.preview,
            self.revision,
            self.accepted,
        );
        let (result, builds) = budgets::recording(|| {
            preview.update(session, source, revision, base, &read, &|| false)
        });
        if result.is_ok() {
            self.accepted = Some(revision);
        }
        Opened { result, builds }
    }
}

fn open(source: &str) -> Opened {
    Editor::new().update(source)
}

/// The document built whole, as the editor builds it when the parts do not join.
fn whole(source: &str) -> (Result<(), Diagnostic>, Usage) {
    let (result, builds) = budgets::recording(|| {
        Session::default()
            .compile_draft(source, 1, &read, &|| false)
            .map(drop)
    });
    let usage = builds.last().copied().unwrap_or_default();
    (result, usage)
}

fn sum(builds: &[Usage]) -> Usage {
    builds.iter().fold(Usage::default(), |sum, build| Usage {
        lowered_positions: sum.lowered_positions + build.lowered_positions,
        lowered_indices: sum.lowered_indices + build.lowered_indices,
        physical_positions: sum.physical_positions + build.physical_positions,
        physical_indices: sum.physical_indices + build.physical_indices,
        generated_triangles: sum.generated_triangles + build.generated_triangles,
        elements: sum.elements + build.elements,
        paint_work: sum.paint_work + build.paint_work,
        paint_searches: sum.paint_searches + build.paint_searches,
        authored_triangles: sum.authored_triangles + build.authored_triangles,
    })
}

/// The parts of a document that opens in parts.
fn part_builds(source: &str) -> Vec<Usage> {
    let opened = open(source);
    assert!(opened.in_parts(), "the document opens in parts");
    assert!(opened.builds.len() > 1, "the document has several parts");
    opened.builds
}

/// The sums of a document's parts.
fn parts(source: &str) -> Usage {
    sum(&part_builds(source))
}

fn described(diagnostic: &Diagnostic) -> (String, String, String) {
    (
        diagnostic.code.to_owned(),
        diagnostic.message.to_string(),
        format!("{:?}", diagnostic.source),
    )
}

/// The update was built whole, and the editor reports what the whole build of `source`
/// reports. Returns the whole build's diagnostic, if it failed.
fn reported_whole(opened: &Opened, source: &str) -> Option<Diagnostic> {
    assert!(!opened.in_parts(), "the parts are not joined");
    let (whole, _) = whole(source);
    match (&opened.result, &whole) {
        (Err(editor), Err(whole)) => assert_eq!(described(editor), described(whole)),
        (Ok(_), Ok(())) => {}
        (editor, whole) => panic!(
            "the editor and the whole build disagree: {:?} against {:?}",
            editor.as_ref().map(Vec::len).map_err(described),
            whole.as_ref().map_err(described)
        ),
    }
    whole.err()
}

/// Under `limits` a fresh editor builds the document whole, and reports what the whole build
/// reports. Returns the whole build's diagnostic, if it failed.
fn falls_back(source: &str, limits: Limits) -> Option<Diagnostic> {
    let _lowered = budgets::lower_for_test(limits);
    reported_whole(&open(source), source)
}

/// The update used the retained parts and succeeded.
fn joined(opened: &Opened) {
    if let Err(error) = &opened.result {
        panic!("{:?}", described(error));
    }
    assert!(opened.in_parts(), "the parts join");
}

/// Under `limits` the document opens in parts and succeeds.
fn joins(source: &str, limits: Limits) {
    let _lowered = budgets::lower_for_test(limits);
    joined(&open(source));
}

#[test]
fn the_parts_count_what_the_whole_build_counts() {
    for source in [open_park(), planted_park()] {
        let parts = parts(&source);
        let (built, whole) = whole(&source);
        built.expect("the document builds whole");
        assert_eq!(parts.lowered_positions, whole.lowered_positions);
        assert_eq!(parts.lowered_indices, whole.lowered_indices);
        assert_eq!(parts.physical_positions, whole.physical_positions);
        assert_eq!(parts.physical_indices, whole.physical_indices);
        assert_eq!(parts.generated_triangles, whole.generated_triangles);
        assert!(
            parts.elements >= whole.elements,
            "the parts count {} elements, the whole build {}",
            parts.elements,
            whole.elements
        );
        assert!(whole.physical_positions >= whole.lowered_positions);
    }
}

#[test]
fn the_parts_join_up_to_the_physical_geometry_budget_and_no_further() {
    let source = planted_park();
    let parts = parts(&source);
    // A triangle is admitted while the layer holds at most the limit with its nine floats.
    joins(
        &source,
        Limits {
            physical_positions: parts.physical_positions + 9,
            ..Limits::WHOLE
        },
    );
    let refused = falls_back(
        &source,
        Limits {
            physical_positions: parts.physical_positions - 1,
            ..Limits::WHOLE
        },
    )
    .expect("the whole build exceeds the lowered budget");
    assert_eq!(refused.code, "AML_COMPLEXITY");
    joins(
        &source,
        Limits {
            physical_indices: parts.physical_indices + 3,
            ..Limits::WHOLE
        },
    );
    falls_back(
        &source,
        Limits {
            physical_indices: parts.physical_indices - 1,
            ..Limits::WHOLE
        },
    )
    .expect("the whole build exceeds the lowered budget");
}

#[test]
fn the_parts_join_up_to_the_triangle_budget_and_no_further() {
    let source = planted_park();
    let parts = parts(&source);
    joins(
        &source,
        Limits {
            generated_triangles: parts.generated_triangles,
            ..Limits::WHOLE
        },
    );
    let refused = falls_back(
        &source,
        Limits {
            generated_triangles: parts.generated_triangles - 1,
            ..Limits::WHOLE
        },
    )
    .expect("the whole build exceeds the lowered budget");
    assert_eq!(refused.code, "AML_COMPLEXITY");
}

#[test]
fn the_parts_join_up_to_the_element_budget_and_no_further() {
    let source = planted_park();
    let parts = parts(&source);
    joins(
        &source,
        Limits {
            expanded_elements: parts.elements,
            ..Limits::WHOLE
        },
    );
    // The parts count at least what the whole build counts, so they may refuse where the
    // whole build still fits; either way the editor reports what the whole build reports.
    falls_back(
        &source,
        Limits {
            expanded_elements: parts.elements - 1,
            ..Limits::WHOLE
        },
    );
    let (_, whole) = whole(&source);
    let refused = falls_back(
        &source,
        Limits {
            expanded_elements: whole.elements / 2,
            ..Limits::WHOLE
        },
    )
    .expect("the whole build exceeds the lowered budget");
    assert_eq!(refused.code, "AML_COMPLEXITY");
}

#[test]
fn the_parts_join_up_to_the_face_painting_bound_and_no_further() {
    let source = painted_park();
    let builds = part_builds(&source);
    let total = sum(&builds);
    // Each part's own work, and every search a part made among the authored triangles of the
    // other parts, which the whole build would also visit.
    let bound = builds.iter().fold(total.paint_work, |bound, part| {
        bound + part.paint_searches * (total.authored_triangles - part.authored_triangles)
    });
    assert!(
        total.paint_searches > 0,
        "the subtraction's faces look for candidates"
    );
    assert!(bound > 0, "face painting does work");
    joins(
        &source,
        Limits {
            paint_work: bound,
            ..Limits::WHOLE
        },
    );
    falls_back(
        &source,
        Limits {
            paint_work: bound - 1,
            ..Limits::WHOLE
        },
    );
    let (_, whole) = whole(&source);
    let refused = falls_back(
        &source,
        Limits {
            paint_work: whole.paint_work - 1,
            ..Limits::WHOLE
        },
    )
    .expect("the whole build exceeds the lowered budget");
    assert_eq!(refused.code, "AML_COMPLEXITY");
}

#[test]
fn an_edit_that_keeps_parts_is_refused_on_the_combined_sums_and_joins_again_after() {
    let source = planted_park();
    let grown = with_ten_trees(&source);
    let before = parts(&source);
    let grown_parts = part_builds(&grown);
    assert!(sum(&grown_parts).elements > before.elements);
    let _lowered = budgets::lower_for_test(Limits {
        expanded_elements: before.elements,
        ..Limits::WHOLE
    });
    let mut editor = Editor::new();
    joined(&editor.update(&source));
    // The new trees are built, the parts already held are kept, and only their sum exceeds
    // the budget.
    let edit = editor.update(&grown);
    assert!(
        edit.builds.len() < grown_parts.len(),
        "the edit keeps parts it already holds"
    );
    reported_whole(&edit, &grown);
    // Back within the budget (the tree moved, the extra trees gone), the store still holds
    // its parts and joins them again.
    let moved = source.replacen("position=\"100 20 0\"", "position=\"101 20 0\"", 1);
    let restore = editor.update(&moved);
    joined(&restore);
    assert!(
        restore.builds.len() < part_builds(&moved).len(),
        "the restore builds only what the store no longer holds"
    );
}

#[test]
fn limits_changed_between_two_updates_of_one_session_apply_to_the_next_join() {
    let source = planted_park();
    let moved = source.replacen("position=\"100 20 0\"", "position=\"101 20 0\"", 1);
    let held = parts(&source);
    let mut editor = Editor::new();
    joined(&editor.update(&source));
    {
        let _lowered = budgets::lower_for_test(Limits {
            generated_triangles: held.generated_triangles - 1,
            ..Limits::WHOLE
        });
        // Only the tree's part is built again; the kept parts' counts meet the new limit.
        reported_whole(&editor.update(&moved), &moved).expect("the whole build is refused");
    }
    let again = source.replacen("position=\"100 20 0\"", "position=\"102 20 0\"", 1);
    joined(&editor.update(&again));
}
