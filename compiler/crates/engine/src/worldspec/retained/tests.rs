//! The retained Draft scene against builds of the same source from nothing: the document built
//! whole, and its parts built by a session that kept none.
use crate::{Scene, Session};
use serde_json::{Value, json};
use std::{
    cell::{Cell, RefCell},
    collections::{BTreeMap, HashMap},
    sync::atomic::{AtomicUsize, Ordering},
};

const KIT: &str = include_str!("../../studiospec/assets/plaza.prefab.json");

/// Two plazas of a project-local kit, a tree and a lawn patch on a slab, with a marker.
fn park(plazas: &str, tree: &str, rest: &str) -> String {
    format!(
        r##"<architecture version="1" id="park" name="Park" theme="modern-industrial">
  <material id="deck" role="wall-concrete" color="#8e939a" roughness="0.82"/>
  <profile id="outline" points="-4 -4; 60 -4; 60 40; -4 40"/>
  <slab id="ground" profile="outline" elevation="0" thickness="0.25" material="deck"/>
{plazas}
  <foliage id="oak" src="@standard/trees/industrial-courtyard/painterly-young.tree.json" position="{tree}"/>
  <foliage id="patch" src="@standard/grass/painted.grass.json" position="50 30 0.01" width="3" depth="2"/>
{rest}
  <marker id="spawn" kind="spawn" position="-2 -2 0"/>
</architecture>"##
    )
}

fn plaza(id: &str, points: &str, density: &str) -> String {
    format!(
        r#"  <floor id="{id}" src="kit.prefab.json" points="{points}" elevation="0.05" program="garden" density="{density}" seed="3" use="plaza" thickness="0.05"/>"#
    )
}

const FIRST: &str = "0 0; 14 0; 14 12; 0 12";
const SECOND: &str = "20 0; 34 0; 34 12; 20 12";

fn catalog(name: &str) -> Result<Vec<u8>, String> {
    let image = superspec_catalog::image_name(name).map(|file| format!("@standard/images/{file}"));
    let asset = superspec_catalog::asset(image.as_deref().unwrap_or(name))
        .ok_or_else(|| format!("Missing {name}"))?;
    std::fs::read(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("src")
            .join(asset.source),
    )
    .map_err(|error| error.to_string())
}

fn bits(values: &[f32]) -> Vec<u32> {
    values.iter().map(|v| v.to_bits()).collect()
}

/// A mesh's delivered triangles, whichever ranges hold them.
fn geometry(scene: &Scene, id: &str) -> Value {
    let mesh = scene
        .manifest
        .meshes
        .iter()
        .find(|mesh| mesh.id == id)
        .unwrap();
    let vertices = mesh.vertex_start..mesh.vertex_start + mesh.vertex_count;
    let local = scene.local_placements.get(id).map(|placement| {
        (
            placement.transform.map(f64::to_bits).to_vec(),
            format!("{:?}", placement.mesh),
        )
    });
    json!([
        bits(&scene.positions[vertices.start * 3..vertices.end * 3]),
        bits(&scene.normals[vertices.start * 3..vertices.end * 3]),
        bits(&scene.colors[vertices.start * 3..vertices.end * 3]),
        bits(&scene.uvs[vertices.start * 2..vertices.end * 2]),
        scene.indices[mesh.index_start..mesh.index_start + mesh.index_count],
        local,
        scene
            .material_receivers
            .get(id)
            .map(|receiver| format!("{receiver:?}")),
    ])
}

/// Everything a scene delivers, with the records whose order follows build order (and
/// nothing else) keyed or sorted, and each mesh's buffer ranges replaced by its data.
fn delivered(scene: &Scene) -> Value {
    let mut manifest = serde_json::to_value(&scene.manifest).unwrap();
    let sorted = |list: &mut Value| {
        if let Some(list) = list.as_array_mut() {
            list.sort_by_key(|value| value.to_string());
        }
    };
    let meshes: BTreeMap<String, Value> = manifest["meshes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|mesh| {
            let id = mesh["id"].as_str().unwrap().to_owned();
            let mut record = mesh.clone();
            for range in ["vertexStart", "indexStart"] {
                record.as_object_mut().unwrap().remove(range);
            }
            (id.clone(), json!([record, geometry(scene, &id)]))
        })
        .collect();
    assert_eq!(meshes.len(), scene.manifest.meshes.len());
    manifest["meshes"] = json!(meshes);
    let batches: BTreeMap<&str, Value> = scene
        .manifest
        .batches
        .iter()
        .map(|batch| {
            let mut record = serde_json::to_value(batch).unwrap();
            for range in [
                "vertexStart",
                "indexStart",
                "instanceStart",
                "valueStart",
                "tintStart",
            ] {
                record.as_object_mut().unwrap().remove(range);
            }
            let attributes: Vec<_> = batch
                .attributes
                .iter()
                .map(|attribute| bits(scene.batches.attribute(batch, attribute)))
                .collect();
            if let Some(list) = record.get_mut("attributes").and_then(Value::as_array_mut) {
                for attribute in list {
                    attribute.as_object_mut().unwrap().remove("start");
                }
            }
            let view = scene.batches.view(batch);
            let data = json!([
                bits(view.positions),
                bits(view.normals),
                bits(view.uvs),
                bits(view.colors),
                view.indices,
                bits(view.placements),
                view.values.map(bits),
                view.tints.map(bits),
                attributes,
                scene.manifest.batch_owners(batch),
            ]);
            (batch.id.as_str(), json!([record, data]))
        })
        .collect();
    assert_eq!(batches.len(), scene.manifest.batches.len());
    manifest["batches"] = json!(batches);
    for list in [
        "materials",
        "colliders",
        "decals",
        "diagnostics",
        "reviews",
        "geometryLods",
        "assemblyLods",
        "openings",
    ] {
        sorted(&mut manifest[list]);
    }
    let images: BTreeMap<&str, &[u8]> = scene
        .manifest
        .assets
        .iter()
        .map(|asset| {
            (
                asset.id.as_str(),
                &scene.asset_bytes[asset.byte_start..asset.byte_start + asset.byte_length],
            )
        })
        .collect();
    manifest["assets"] = json!(images);
    for list in ["metadata", "volumes"] {
        sorted(&mut manifest["architecture"][list]);
    }
    let mut transport: Vec<String> = scene
        .tree_transport
        .iter()
        .map(|placed| format!("{placed:?}"))
        .collect();
    transport.sort();
    json!({ "manifest": manifest, "transport": transport })
}

/// Where two delivered scenes first differ, briefly.
fn difference(a: &Value, b: &Value, path: &str) -> Option<String> {
    let brief = |value: &Value| value.to_string().chars().take(300).collect::<String>();
    match (a, b) {
        _ if a == b => None,
        (Value::Object(a), Value::Object(b)) => {
            a.keys()
                .chain(b.keys())
                .find_map(|key| match (a.get(key), b.get(key)) {
                    (Some(a), Some(b)) => difference(a, b, &format!("{path}/{key}")),
                    (a, _) => Some(format!(
                        "{path}/{key} is only in the {}",
                        if a.is_some() { "first" } else { "second" }
                    )),
                })
        }
        (Value::Array(a), Value::Array(b)) if a.len() == b.len() => a
            .iter()
            .zip(b)
            .enumerate()
            .find_map(|(index, (a, b))| difference(a, b, &format!("{path}/{index}"))),
        _ => Some(format!("{path}: {} against {}", brief(a), brief(b))),
    }
}

#[track_caller]
fn alike(label: &str, other: &str, a: &Scene, b: &Scene) {
    if let Some(difference) = difference(&delivered(a), &delivered(b), "") {
        panic!("{label} differs from {other} at {difference}");
    }
}

/// A world session, the kit it is served and the sub-builds its last edit ran.
struct Editor {
    session: Session,
    kit: RefCell<String>,
    revision: Cell<u32>,
    built: Cell<usize>,
    /// Whole builds the last edit fell back to.
    wholes: Cell<usize>,
    /// Assets served in place of the catalog's.
    served: RefCell<HashMap<String, Vec<u8>>>,
    /// The edit is cancelled once it has asked this many times whether to go on.
    patience: AtomicUsize,
}

impl Editor {
    fn new() -> Self {
        Self {
            session: Session::default(),
            kit: RefCell::new(KIT.to_owned()),
            revision: Cell::new(0),
            built: Cell::new(0),
            wholes: Cell::new(0),
            served: RefCell::default(),
            patience: AtomicUsize::new(usize::MAX),
        }
    }

    fn read(&self, name: &str) -> Result<Vec<u8>, String> {
        if name == "kit.prefab.json" {
            Ok(self.kit.borrow().clone().into_bytes())
        } else if let Some(bytes) = self.served.borrow().get(name) {
            Ok(bytes.clone())
        } else {
            catalog(name)
        }
    }

    /// Builds `source` from the parts kept, and counts the parts it built anew.
    fn edit(&self, source: &str) -> Result<Scene, superspec_types::diagnostic::Diagnostic> {
        self.revision.set(self.revision.get() + 1);
        self.built.set(0);
        let (asked, parsed) = (AtomicUsize::new(0), Cell::new(0usize));
        let patience = &self.patience;
        let result = self.session.compile_draft_local(
            source,
            self.revision.get(),
            &|name| self.read(name),
            &|| asked.fetch_add(1, Ordering::Relaxed) >= patience.load(Ordering::Relaxed),
            &|phase| match phase {
                "physical-solids" => self.built.set(self.built.get() + 1),
                "parse-resolve" => parsed.set(parsed.get() + 1),
                _ => {}
            },
        );
        // The source is read once for its parts, and once more by a whole build.
        self.wholes.set(parsed.get().saturating_sub(1));
        result
    }

    /// An edit's scene must be the scene of its source: the same as a session that kept
    /// nothing builds, and, record for record, the same as the document built whole.
    fn check(&self, label: &str, source: &str) -> Scene {
        let scene = self
            .edit(source)
            .unwrap_or_else(|error| panic!("{label}: {} {}", error.code, error.message));
        let revision = self.revision.get();
        let fresh = Session::default()
            .compile_draft_local(
                source,
                revision,
                &|name| self.read(name),
                &|| false,
                &|_| {},
            )
            .unwrap();
        alike(label, "a build that kept nothing", &scene, &fresh);
        assert!(
            scene.packet() == fresh.packet(),
            "{label}: the packet differs from a build that kept nothing"
        );
        let whole = Session::default()
            .compile_draft_whole(source, revision, &|name| self.read(name))
            .unwrap();
        alike(label, "the document built whole", &scene, &whole);
        scene
    }
}

#[test]
fn edits_through_kept_parts_deliver_the_scene_of_their_source() {
    let editor = Editor::new();
    let two = |first: &str, density: &str| {
        format!(
            "{}\n{}",
            plaza("north", first, density),
            plaza("south", SECOND, "sparse")
        )
    };
    let open = park(&two(FIRST, "sparse"), "44 6 0", "");
    let opened = editor.check("open", &open);
    let parts = editor.built.get();
    assert!(parts > 2, "The plazas and plants are parts of their own.");
    assert!(
        opened
            .manifest
            .meshes
            .iter()
            .any(|mesh| mesh.object_id.starts_with("south/")),
        "The plaza generated its parts."
    );

    // One plaza's parameter, then its outline: the other parts are not built again.
    let dense = park(&two(FIRST, "dense"), "44 6 0", "");
    editor.check("plaza parameter", &dense);
    assert_eq!(editor.built.get(), 1, "Only the edited plaza is built.");
    let refit = park(&two("0 0; 15 0; 15 12; 0 12", "dense"), "44 6 0", "");
    editor.check("plaza refit", &refit);
    assert_eq!(editor.built.get(), 1);

    // A plaza more, and one fewer.
    let three = format!(
        "{}\n{}",
        two(FIRST, "sparse"),
        plaza("east", "0 18; 14 18; 14 30; 0 30", "standard")
    );
    editor.check("plaza added", &park(&three, "44 6 0", ""));
    editor.check("plaza removed", &open);
    assert!(editor.built.get() <= 1, "Removing a plaza builds no other.");

    // A plant of its own.
    let moved = park(&two(FIRST, "sparse"), "45 7 0", "");
    editor.check("tree moved", &moved);
    assert_eq!(editor.built.get(), 1);

    // The rest of the document is one part.
    let thick = moved.replace(r#"thickness="0.25""#, r#"thickness="0.3""#);
    editor.check("slab edited", &thick);
    assert_eq!(editor.built.get(), 1);
    let boxed = park(
        &two(FIRST, "sparse"),
        "45 7 0",
        r#"  <box id="crate" position="50 10 0" width="1" depth="1" height="1"/>"#,
    );
    editor.check("box added", &boxed);
    assert_eq!(editor.built.get(), 1);

    // A plaza another node names is built with the rest, and alone again once it is not.
    let named = park(
        &two(FIRST, "sparse"),
        "44 6 0",
        r#"  <marker id="gate" kind="objective" position="1 1 0" element="north"/>"#,
    );
    editor.check("plaza named by a marker", &named);
    let walled = park(
        &two(FIRST, "sparse"),
        "44 6 0",
        r#"  <path id="edge" points="2 6 0; 12 6 0"/>
  <wall id="fence" path="edge" height="1" thickness="0.2" base-floor="north/ground"/>"#,
    );
    editor.check("plaza under a wall", &walled);
    editor.check("plaza alone again", &open);

    // A declaration every part can read.
    let recolored = open.replace("#8e939a", "#70757c");
    editor.check("material edited", &recolored);
    let surfaced = recolored.replace(
        r#"id="north" src="kit.prefab.json""#,
        r#"id="north" material="deck" src="kit.prefab.json""#,
    );
    editor.check("plaza takes the material", &surfaced);
    editor.check(
        "material edited under a plaza",
        &surfaced.replace("#70757c", "#8e939a"),
    );

    // An asset the plazas read.
    assert!(KIT.contains("#b1b5aa"));
    *editor.kit.borrow_mut() = KIT.replace("#b1b5aa", "#c0c4b8");
    editor.check("kit edited", &open);
    assert!(editor.built.get() >= 2, "Both plazas read the kit.");
    assert!(editor.built.get() < parts, "The plants do not.");
}

#[test]
fn kept_parts_follow_their_source_ranges() {
    let editor = Editor::new();
    let plazas = format!(
        "{}\n{}",
        plaza("north", FIRST, "sparse"),
        plaza("south", SECOND, "sparse")
    );
    let open = park(&plazas, "44 6 0", "");
    editor.check("open", &open);
    // Text ahead of every part, on its line and on lines before it.
    let shifted = open
        .replace("<slab", "<!-- the ground -->\n\n  <slab")
        .replace(
            r#"  <floor id="south""#,
            r#" <!-- south -->   <floor id="south""#,
        )
        .replace("name=\"Park\"", "name=\"Park\"   ");
    let scene = editor.check("ranges moved", &shifted);
    assert_eq!(editor.built.get(), 0, "Moved text builds nothing.");
    let at = shifted.find(r#"<floor id="south""#).unwrap();
    let mesh = scene
        .manifest
        .meshes
        .iter()
        .find(|mesh| mesh.object_id.starts_with("south/"))
        .unwrap();
    assert_eq!(
        shifted[..at].encode_utf16().count(),
        mesh.source.offset,
        "A generated part names its plaza's element."
    );
    // A longer attribute in one plaza moves the other.
    let longer = shifted.replace(
        r#"points="0 0; 14 0; 14 12; 0 12""#,
        r#"points="0 0; 14.5 0; 14.5 12.25; 0 12.25""#,
    );
    editor.check("an edit ahead of a kept part", &longer);
    assert_eq!(editor.built.get(), 1);
}

#[test]
fn a_failed_part_leaves_the_others_and_a_valid_edit_recovers() {
    let editor = Editor::new();
    let plazas = |north: &str| {
        format!(
            "{}\n{}",
            plaza("north", north, "sparse"),
            plaza("south", SECOND, "sparse")
        )
    };
    let open = park(&plazas(FIRST), "44 6 0", "");
    editor.check("open", &open);
    // A plaza outline that crosses itself cannot be built.
    let broken = park(&plazas("0 0; 14 12; 14 0; 0 12"), "44 6 0", "");
    let error = editor.edit(&broken).unwrap_err();
    let whole = Session::default()
        .compile_draft_whole(&broken, 9, &|name| editor.read(name))
        .unwrap_err();
    assert_eq!(
        (error.code, &error.message, &error.source),
        (whole.code, &whole.message, &whole.source),
        "A failed part reports what the whole document reports."
    );
    // The part that failed is built again; the others were kept through the failure.
    let repaired = park(&plazas("0 0; 13 0; 13 12; 0 12"), "44 6 0", "");
    editor.check("repaired", &repaired);
    assert_eq!(editor.built.get(), 1);
    editor.check("restored", &open);
    assert_eq!(editor.built.get(), 1);
    // Source that does not parse changes nothing either.
    assert!(editor.edit("<architecture").is_err());
    editor.check("after a parse error", &open);
    assert_eq!(editor.built.get(), 0);
    // An asset that stops being served fails the parts that read it, until it is back.
    let kit = std::mem::take(&mut *editor.kit.borrow_mut());
    *editor.kit.borrow_mut() = "{".into();
    assert!(editor.edit(&open).is_err());
    *editor.kit.borrow_mut() = kit;
    editor.check("kit restored", &open);
}

const TREE: &str = "@standard/trees/industrial-courtyard/painterly-young.tree.json";

fn two_plazas(first: &str, second: &str) -> String {
    format!(
        "{}\n{}",
        plaza(first, FIRST, "sparse"),
        plaza(second, SECOND, "sparse")
    )
}

#[test]
fn an_identity_with_a_colon_is_named_whole() {
    let editor = Editor::new();
    // The marker names the plaza, so the plaza is built with it; the other stands alone.
    let named = park(
        &two_plazas("p:north", "p:south"),
        "44 6 0",
        r#"  <marker id="gate" kind="objective" position="1 1 0" element="p:north"/>"#,
    );
    editor.check("open", &named);
    assert_eq!(
        editor.wholes.get(),
        0,
        "The parts build; nothing is built twice."
    );
    let edited = named.replace(
        r#"id="p:south" src="kit.prefab.json" points="20 0; 34 0; 34 12; 20 12""#,
        r#"id="p:south" src="kit.prefab.json" points="20 0; 33 0; 33 12; 20 12""#,
    );
    assert_ne!(edited, named);
    editor.check("the other plaza edited", &edited);
    assert_eq!((editor.built.get(), editor.wholes.get()), (1, 0));
}

#[test]
fn a_value_names_every_identity_its_words_are_joined_from() {
    let named = |value: &str| {
        let mut all = vec![];
        super::names(value, |name| all.push(name.to_owned()));
        all
    };
    // `:` and `/` are part of an identity and also join identities.
    let scoped = named("p:north/ground");
    for name in [
        "p:north/ground",
        "p:north",
        "north/ground",
        "north",
        "p",
        "ground",
    ] {
        assert!(
            scoped.iter().any(|found| found == name),
            "{name}: {scoped:?}"
        );
    }
    assert_eq!(named("a, b;c (d)"), ["a", "b", "c", "d"]);
    assert!(
        !named("northern north-east")
            .iter()
            .any(|name| name == "north")
    );
}

#[test]
fn independent_elements_keep_their_parts_when_reordered() {
    let editor = Editor::new();
    let open = park(&two_plazas("north", "south"), "44 6 0", "");
    editor.check("open", &open);
    let swapped = park(
        &format!(
            "{}\n{}",
            plaza("south", SECOND, "sparse"),
            plaza("north", FIRST, "sparse")
        ),
        "44 6 0",
        "",
    );
    editor.check("plazas swapped", &swapped);
    assert_eq!((editor.built.get(), editor.wholes.get()), (0, 0));
    // A plant ahead of the ground it stands on.
    let lifted = swapped
        .replace(
            &format!("  <foliage id=\"oak\" src=\"{TREE}\" position=\"44 6 0\"/>\n"),
            "",
        )
        .replace(
            "  <slab id=\"ground\"",
            &format!(
                "  <foliage id=\"oak\" src=\"{TREE}\" position=\"44 6 0\"/>\n  <slab id=\"ground\""
            ),
        );
    assert_ne!(lifted, swapped);
    editor.check("tree moved ahead of the slab", &lifted);
    assert_eq!((editor.built.get(), editor.wholes.get()), (0, 0));
}

#[test]
fn a_cancelled_edit_leaves_the_parts_for_the_next() {
    let editor = Editor::new();
    let plazas = |density: &str| {
        format!(
            "{}\n{}",
            plaza("north", FIRST, density),
            plaza("south", SECOND, "sparse")
        )
    };
    let open = park(&plazas("sparse"), "44 6 0", "");
    editor.check("open", &open);
    let dense = park(&plazas("dense"), "44 6 0", "");
    // The edit is stopped inside the plaza it builds.
    editor.patience.store(1, Ordering::Relaxed);
    let error = editor.edit(&dense).unwrap_err();
    assert_eq!(error.code, "CANCELLED");
    assert_eq!(
        editor.wholes.get(),
        0,
        "A cancelled part is not built whole."
    );
    editor.patience.store(usize::MAX, Ordering::Relaxed);
    editor.check("the same edit, allowed", &dense);
    assert_eq!(editor.built.get(), 1, "Only the plaza that was cancelled.");
    // Cancelled before anything was built.
    editor.patience.store(0, Ordering::Relaxed);
    assert_eq!(editor.edit(&open).unwrap_err().code, "CANCELLED");
    editor.patience.store(usize::MAX, Ordering::Relaxed);
    editor.check("restored", &open);
    assert_eq!(editor.built.get(), 1);
}

#[test]
fn an_identity_under_a_plaza_is_decided_by_the_whole_document() {
    let editor = Editor::new();
    let open = park(&two_plazas("north", "south"), "44 6 0", "");
    editor.check("open", &open);
    // An element takes the identity a plaza gives its ground. Its identity is a path into
    // the plaza, so the two are built together, and what that build cannot decide the whole
    // document does.
    let clash = park(
        &two_plazas("north", "south"),
        "44 6 0",
        r#"  <box id="north/ground" position="50 10 0" width="1" depth="1" height="1"/>"#,
    );
    let retained = editor.edit(&clash);
    assert_eq!(editor.wholes.get(), 1, "The whole document decides.");
    let whole = Session::default()
        .compile_draft_whole(&clash, editor.revision.get(), &|name| editor.read(name));
    match (retained, whole) {
        (Ok(retained), Ok(whole)) => alike("clash", "the document built whole", &retained, &whole),
        (Err(retained), Err(whole)) => assert_eq!(
            (retained.code, &retained.message, &retained.source),
            (whole.code, &whole.message, &whole.source)
        ),
        (retained, whole) => panic!(
            "The parts {} and the whole document {}.",
            if retained.is_ok() { "built" } else { "failed" },
            if whole.is_ok() { "built" } else { "failed" }
        ),
    }
    editor.check("clash removed", &open);
    assert_eq!(editor.wholes.get(), 0);
    assert_eq!(
        editor.built.get(),
        2,
        "The plaza stands alone again; the other parts were kept through the clash."
    );
}

#[test]
fn a_part_answered_from_the_catalog_depends_on_what_the_answer_read() {
    let editor = Editor::new();
    // Two trees of one species: the second is answered from what the first built.
    let grove = park(
        &two_plazas("north", "south"),
        "44 6 0",
        r#"  <foliage id="elm" src="young.tree.json" position="48 20 0"/>
  <foliage id="ash" src="young.tree.json" position="52 20 0"/>"#,
    );
    let species = String::from_utf8(catalog(TREE).unwrap()).unwrap();
    let serve = |species: &str| {
        editor
            .served
            .borrow_mut()
            .insert("young.tree.json".into(), species.as_bytes().to_vec());
    };
    serve(&species);
    editor.check("open", &grove);
    let taller = species.replace("\"height\": 2.43", "\"height\": 2.6");
    assert_ne!(taller, species);
    serve(&taller);
    editor.check("species file replaced", &grove);
    assert_eq!(editor.wholes.get(), 0);
    assert_eq!(editor.built.get(), 2, "Both trees read the species.");
    serve(&species);
    editor.check("species file restored", &grove);
    assert_eq!(editor.built.get(), 2);
}

/// The retained scene kept as parts: the tail and, in scene order, each part's key and build.
fn parts(editor: &Editor, source: &str) -> (Scene, Vec<(String, u64)>) {
    editor.revision.set(editor.revision.get() + 1);
    let draft = editor
        .session
        .compile_draft_parts(
            source,
            editor.revision.get(),
            &|name| editor.read(name),
            &|| false,
            &|_| {},
        )
        .unwrap();
    let super::Draft::Parts { tail, parts } = draft else {
        panic!("the scene was built whole");
    };
    assert!(tail.manifest.meshes.is_empty() && tail.positions.is_empty());
    let keys = parts
        .into_iter()
        .map(|(key, serial, _)| (key, serial))
        .collect();
    (tail, keys)
}

#[test]
fn a_kept_scene_names_each_part_and_the_build_it_came_from() {
    let editor = Editor::new();
    let open = park(&two_plazas("north", "south"), "44 6 0", "");
    let (_, first) = parts(&editor, &open);
    let keys: Vec<&str> = first.iter().map(|(key, _)| key.as_str()).collect();
    assert_eq!(keys, [super::REST, "north", "south", "oak", "patch"]);
    // An edit builds one part again; the others keep their builds.
    let edited = open.replace(
        r#"id="south" src="kit.prefab.json" points="20 0; 34 0; 34 12; 20 12""#,
        r#"id="south" src="kit.prefab.json" points="20 0; 33 0; 33 12; 20 12""#,
    );
    let (_, second) = parts(&editor, &edited);
    for ((key, before), (_, after)) in first.iter().zip(&second) {
        assert_eq!(before == after, key != "south", "{key}");
    }
    // The scene's title is the document's, and changing it builds nothing again.
    let renamed = edited.replace(r#"name="Park""#, r#"name="Pocket park""#);
    let (tail, third) = parts(&editor, &renamed);
    assert_eq!(third, second);
    assert_eq!(
        (tail.manifest.id.as_str(), tail.manifest.name.as_str()),
        ("park", "Pocket park")
    );
    // Parts from another session never share a build.
    let other = Editor::new();
    let (_, elsewhere) = parts(&other, &renamed);
    assert!(elsewhere.iter().all(|part| !third.contains(part)));
}

#[test]
fn a_preview_sends_the_parts_built_again_as_chunks() {
    use crate::studiospec::preview::Preview;
    use superspec_model::updates::{chunks, compact};
    let editor = Editor::new();
    let read = |name: &str| editor.read(name);
    let header = |bytes: &[u8]| -> Value {
        let length = u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize;
        serde_json::from_slice(&bytes[8..8 + length]).unwrap()
    };
    let sent = |header: &Value| -> Vec<String> {
        header["chunks"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|entry| entry["key"].as_str().map(str::to_owned))
            .collect()
    };
    let mut preview = Preview::default();
    preview.draft_materials = true;
    preview.compact = true;
    let open = park(&two_plazas("north", "south"), "44 6 0", "");
    let first = preview
        .update(&editor.session, &open, 1, None, &read, &|| false)
        .unwrap();
    assert_eq!(&first[..4], &chunks::MAGIC);
    assert!(header(&first)["baseRevision"].is_null());
    assert_eq!(sent(&header(&first)).len(), 5);
    let edited = open.replace(
        r#"id="south" src="kit.prefab.json" points="20 0; 34 0; 34 12; 20 12""#,
        r#"id="south" src="kit.prefab.json" points="20 0; 33 0; 33 12; 20 12""#,
    );
    let edit = preview
        .update(&editor.session, &edited, 2, Some(1), &read, &|| false)
        .unwrap();
    assert_eq!(header(&edit)["baseRevision"], 1);
    assert_eq!(sent(&header(&edit)), ["south"]);
    assert!(edit.len() < first.len());
    // A client without the base is sent every chunk again.
    let fresh = preview
        .update(&editor.session, &open, 3, None, &read, &|| false)
        .unwrap();
    assert_eq!(sent(&header(&fresh)).len(), 5);
    // A host that asks for flat scenes gets one, and no chunked base is used for it.
    preview.flat_draft = true;
    let flat = preview
        .update(&editor.session, &edited, 4, Some(3), &read, &|| false)
        .unwrap();
    assert_eq!(&flat[..4], &compact::MAGIC);
    assert!(header(&flat)["baseRevision"].is_null());
}

#[test]
fn a_root_identity_edit_rebuilds_parts_that_resolve_profiles_under_it() {
    let editor = Editor::new();
    // The plaza's outline is a profile, which its build resolves under the document's root.
    let outlined = |root: &str| {
        park(
            r#"  <floor id="north" src="kit.prefab.json" profile="north-outline" elevation="0.05" program="garden" density="sparse" seed="3" use="plaza" thickness="0.05"/>"#,
            "44 6 0",
            r#"  <profile id="north-outline" points="0 0; 14 0; 14 12; 0 12"/>"#,
        )
        .replace(r#"id="park""#, &format!(r#"id="{root}""#))
    };
    editor.check("open", &outlined("park"));
    let renamed = editor.check("root identity edited", &outlined("pocket"));
    assert_eq!(renamed.manifest.id, "pocket");
    assert!(
        editor.built.get() > 0,
        "parts that read the root identity are built again"
    );
}
