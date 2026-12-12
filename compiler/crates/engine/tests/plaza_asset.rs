#[path = "support/catalog_asset.rs"]
mod catalog;
#[path = "support/plaza_geometry_contract.rs"]
mod geometry_contract;
use catalog::catalog_asset;
use superspec_engine::{Session, library_assets};

const PARCELS: &str = include_str!("../src/construction/fixtures/plaza-parcels.aml");

#[test]
fn composed_parcels_use_their_own_footprints_and_shared_catalog() {
    let deps = library_assets(PARCELS).unwrap();
    assert!(
        deps.iter().any(|k| k.contains("ground-asphalt")),
        "{deps:?}"
    );
    let session = Session::default();
    let collision = session
        .compile_collision(PARCELS, 0, &|key| panic!("Unexpected collision read {key}"))
        .unwrap();
    let scene = session
        .compile(PARCELS, 0, &|key| {
            assert!(deps.contains(key), "Undiscovered companion {key}");
            catalog_asset(key)
        })
        .unwrap();
    for (receiver, finish) in [
        ("loading/route", "builtin:asphalt"),
        ("loading/ground", "builtin:concrete"),
    ] {
        assert!(
            scene.manifest.meshes.iter().any(|m| m.visible
                && m.object_id == receiver
                && m.material.as_deref() == Some(finish)),
            "Wrong finish on {receiver}"
        );
    }
    for (id, expected) in [
        ("loading/ground", [[0., 0., -0.2], [39., 23., 0.]]),
        ("terrace/ground", [[0., 26., 1.], [22., 44., 1.2]]),
    ] {
        // Surfacing cut into the ground leaves it in parts; together they cover the parcel.
        let part = format!("{id}/");
        for packet in [&scene, &collision] {
            let mut bounds = [[f64::MAX; 3], [f64::MIN; 3]];
            for m in packet.manifest.meshes.iter().filter(|m| {
                (m.object_id == id || m.object_id.starts_with(&part))
                    && packet.manifest.colliders.contains(&m.id)
            }) {
                for axis in 0..3 {
                    bounds[0][axis] = bounds[0][axis].min(m.bounds[0][axis]);
                    bounds[1][axis] = bounds[1][axis].max(m.bounds[1][axis]);
                }
            }
            for (got, want) in bounds.iter().flatten().zip(expected.iter().flatten()) {
                assert!((got - want).abs() < 1e-5, "{id}: {bounds:?}");
            }
        }
    }
    assert!(
        scene
            .manifest
            .batches
            .iter()
            .any(|b| b.object_id.starts_with("terrace/"))
    );
    for (id, soil_height) in [("loading", 0.164), ("terrace", 1.364)] {
        let grass: Vec<_> = scene
            .manifest
            .batches
            .iter()
            .filter(|batch| {
                batch.object_id.starts_with(id)
                    && batch.object_id.contains("/lawn-")
                    && batch.id.contains("/painted-verge/")
                    && batch.foliage_wind.is_some()
            })
            .collect();
        assert!(!grass.is_empty(), "Missing fitted TreeSpec grass on {id}");
        assert!(
            grass
                .iter()
                .all(|batch| batch.bounds[0][2] >= soil_height - 0.002),
            "Grass is below the soil on {id}"
        );
    }
    assert!(
        !collision
            .manifest
            .meshes
            .iter()
            .any(|m| m.object_id.contains("/lawn-"))
    );
    assert!(scene.manifest.meshes.iter().any(|m| m.visible
        && m.object_id.starts_with("loading/")
        && m.object_id != "loading/ground"));
    assert_eq!(scene.manifest.navigation_validation, "not-run");
}

type Flat = ([[f64; 2]; 3], f64);

/// Upward-facing triangles of each matching mesh, as plan triangles and their height.
fn upward_faces(
    scene: &superspec_model::Scene,
    keep: impl Fn(&superspec_model::Mesh) -> bool,
) -> Vec<(String, Vec<Flat>)> {
    let point = |i: usize| [0, 1, 2].map(|k| f64::from(scene.positions[3 * i + k]));
    scene
        .manifest
        .meshes
        .iter()
        .filter(|m| keep(m))
        .map(|m| {
            let faces = scene.indices[m.index_start..m.index_start + m.index_count]
                .chunks_exact(3)
                .filter_map(|t| {
                    let [a, b, c] = [0, 1, 2].map(|k| point(m.vertex_start + t[k] as usize));
                    let cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
                    let flat = (a[2] - b[2]).abs() < 1e-4 && (a[2] - c[2]).abs() < 1e-4;
                    (flat && cross > 1e-8).then(|| ([a, b, c].map(|p| [p[0], p[1]]), a[2]))
                })
                .collect();
            (m.object_id.clone(), faces)
        })
        .collect()
}

fn contains(t: &[[f64; 2]; 3], p: [f64; 2]) -> bool {
    let side =
        |a: [f64; 2], b: [f64; 2]| (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    side(t[0], t[1]) > 1e-6 && side(t[1], t[2]) > 1e-6 && side(t[2], t[0]) > 1e-6
}

fn centroid(t: &[[f64; 2]; 3]) -> [f64; 2] {
    [0, 1].map(|k| (t[0][k] + t[1][k] + t[2][k]) / 3.)
}

#[test]
fn resting_surfacing_is_cut_into_the_ground_and_keeps_its_collision() {
    // A curbless street (asphalt, edge lines, walks), a quay forecourt and a planted
    // garden verge: every surface that rests on another one, with the ground below.
    let aml = r#"<architecture version="1" id="site" theme="standard">
      <floor id="street" use="road" points="0 0;28 0;28 8;0 8" circulation="crossing" thickness="0.05"
        gates="0 4;28 4" path-width="3" sidewalk-left="1.8" sidewalk-right="2.25" curb-height="0"/>
      <floor id="court" position="0 12 0" points="0 0;16 0;16 12;0 12" density="none" paving="quay-stripe" thickness="0.05"/>
      <floor id="garden" position="0 30 0" points="0 0;24 0;24 16;0 16" program="garden" density="sparse"/>
    </architecture>"#;
    let session = Session::default();
    let scene = session.compile(aml, 0, &catalog_asset).unwrap();
    let collision = session
        .compile_collision(aml, 0, &|key| panic!("Unexpected collision read {key}"))
        .unwrap();
    // The parcel's own surfacing; placed items stand on it by design.
    let surfacing: std::collections::BTreeSet<_> = scene
        .manifest
        .architecture
        .as_ref()
        .unwrap()
        .objects
        .iter()
        .filter(|o| matches!(o.kind.as_str(), "slab" | "extrusion" | "terrain"))
        .map(|o| o.id.clone())
        .collect();
    let surfaces = upward_faces(&scene, |m| m.visible && surfacing.contains(&m.object_id));
    for floor in ["street/", "court/", "garden/"] {
        let mut ids: Vec<(String, Vec<Flat>)> = Vec::new();
        for (id, faces) in surfaces.iter().filter(|(id, _)| id.starts_with(floor)) {
            match ids.iter_mut().find(|(known, _)| known == id) {
                Some((_, known)) => known.extend(faces.iter().copied()),
                None => ids.push((id.clone(), faces.clone())),
            }
        }
        assert!(ids.iter().any(|(id, _)| id.ends_with("/ground")));
        // No two visible surfaces of the floor share plan area within 6 mm of height:
        // at overview distances a depth buffer cannot order them.
        for (i, (a, faces_a)) in ids.iter().enumerate() {
            for (b, faces_b) in &ids[i + 1..] {
                for (ta, za) in faces_a {
                    for (tb, zb) in faces_b {
                        if (za - zb).abs() < 0.006
                            && (contains(tb, centroid(ta)) || contains(ta, centroid(tb)))
                        {
                            panic!(
                                "{a} at {za} and {b} at {zb} overlap near {:?}",
                                centroid(ta)
                            );
                        }
                    }
                }
            }
        }
    }
    assert!(surfaces.iter().any(|(id, _)| id == "street/route"));
    assert!(
        surfaces
            .iter()
            .any(|(id, _)| id.starts_with("street/route/left-line-"))
    );
    assert!(
        surfaces
            .iter()
            .any(|(id, _)| id.starts_with("street/street/left-sidewalk-"))
    );
    assert!(surfaces.iter().any(|(id, _)| id == "court/forecourt"));
    assert!(surfaces.iter().any(|(id, _)| id.contains("/soil-")));
    // The ground's collision still spans the whole parcel at its own height.
    let colliders = upward_faces(&collision, |m| collision.manifest.colliders.contains(&m.id));
    let ground: Vec<_> = colliders
        .iter()
        .filter(|(id, _)| id.starts_with("street/ground"))
        .flat_map(|(_, faces)| faces)
        .filter(|(_, z)| z.abs() < 1e-4)
        .collect();
    for i in 0..28 {
        for j in 0..8 {
            let p = [f64::from(i) + 0.37, f64::from(j) + 0.41];
            assert!(
                ground.iter().any(|(t, _)| contains(t, p)),
                "no ground collision at {p:?}"
            );
        }
    }
}

#[test]
fn project_compositor_resolves_child_assets_relative_to_the_owner() {
    let input = r#"<architecture version="1" id="site" theme="standard" construction-profile="kit/site.prefab.json">
        <group id="block" position="5 7 2"><floor id="pad" points="0 0; 9 0; 0 6" density="none" thickness=".4"/></group>
    </architecture>"#;
    let load = |key: &str| {
        match key {
        "kit/site.prefab.json" => Ok(br#"{"format":"studiospec-prefab","version":1,"root":{"id":"kit","components":[{"type":"construction.generate","id":"construction","config":{"settings":{"input":"architecture","generator":"compose","subAssets":{"group":"./parcel-group.prefab.json"}}}}]}}"#.to_vec()),
        "kit/parcel-group.prefab.json" => Ok(br#"{"format":"studiospec-prefab","version":1,"root":{"id":"kit","components":[{"type":"construction.generate","id":"construction","config":{"settings":{"input":"group","generator":"compose","subAssets":{"floor":"./finish.prefab.json"}}}}]}}"#.to_vec()),
        "kit/finish.prefab.json" => Ok(br##"{"format":"studiospec-prefab","version":1,"root":{"id":"kit","components":[{"type":"construction.generate","id":"construction","config":{"settings":{"input":"floor","generator":"plaza","finishes":{"plaza-asphalt":"#888888"}}}}]}}"##.to_vec()),
        unknown => panic!("unexpected local dependency {unknown}"),
    }
    };
    let scene = Session::default().compile(input, 0, &load).unwrap();
    let mesh = scene
        .manifest
        .meshes
        .iter()
        .find(|m| m.object_id == "pad/ground" && m.visible)
        .unwrap();
    assert_eq!(mesh.bounds[1], [14., 13., 2.]);
    assert!(
        mesh.material
            .as_ref()
            .is_some_and(|id| id.contains("888888"))
    );
}

#[test]
fn edited_child_asset_recovers_in_the_same_session() {
    let xml = r#"<architecture version="1" id="site" theme="standard"><floor id="pad" src="floor.prefab.json" points="0 0; 6 0; 6 4; 0 4" density="none"/></architecture>"#;
    let session = Session::default();
    let build = |revision, color: &str| {
        session.compile(xml, revision, &|file| {
        assert_eq!(file, "floor.prefab.json");
        Ok(serde_json::to_vec(&serde_json::json!({"format":"studiospec-prefab","version":1,"root":{"id":"kit","components":[{"id":"construction","type":"construction.generate","config":{"settings":{"input":"floor","generator":"plaza","finishes":{"plaza-asphalt":color}}}}]}})).unwrap())
    })
    };
    let original = build(0, "#aca082").unwrap();
    assert_eq!(build(1, "unknown").err().unwrap().objects, ["pad"]);
    let edited = build(2, "#879ca2").unwrap();
    let bound = |scene: &superspec_model::Scene| {
        scene
            .manifest
            .meshes
            .iter()
            .find(|m| m.visible && m.object_id == "pad/ground")
            .unwrap()
            .material
            .clone()
    };
    assert_ne!(bound(&original), bound(&edited));
    assert_eq!(original.positions, edited.positions);
}

#[test]
fn wrong_node_type_is_a_source_linked_error() {
    let bad = r#"<architecture version="1" id="scene"><floor id="dock" src="@standard/industrial-office.prefab.json" points="0 0; 10 0; 10 7"/></architecture>"#;
    let error = library_assets(bad).unwrap_err();
    assert_eq!(error.code, "AML_CONSTRUCTION");
    assert_eq!(error.objects, ["dock"]);
}

#[test]
fn office_asset_selects_a_dressed_building_in_a_plain_scene() {
    let source = r#"<architecture version="1" id="site" theme="standard"><building id="office" src="@standard/industrial-office.prefab.json" width="12" depth="8" height="4" floors="1"/></architecture>"#;
    let assets = library_assets(source).unwrap();
    assert!(assets.iter().any(|s| s.contains("concrete")), "{assets:?}");
    let scene = Session::default()
        .compile_collision(source, 0, &|p| panic!("{p}"))
        .unwrap();
    assert!(
        scene
            .manifest
            .meshes
            .iter()
            .any(|m| m.object_id == "office/body")
    );
}

#[test]
fn a_planted_plaza_draws_each_species_once_with_one_owner_per_tree() {
    // A garden's trees of one species are rows of that species' batches: one batch per part,
    // its instances the trees, each tree still its own owner for selection and moves.
    let aml = r#"<architecture version="1" id="site" theme="standard">
      <floor id="garden" points="0 0;30 0;30 30;0 30" program="garden" density="dense"/>
    </architecture>"#;
    let scene = Session::default().compile(aml, 0, &catalog_asset).unwrap();
    let owners = &scene.manifest.batch_placement_owners;
    let shared: Vec<_> = scene
        .manifest
        .batches
        .iter()
        .filter(|b| b.template.is_some() && owners.contains_key(&b.object_id))
        .filter(|b| b.object_id.starts_with("garden/") && b.instance_count > 1)
        .collect();
    assert!(!shared.is_empty(), "no shared plant batch");
    for batch in shared {
        let rows = &owners[&batch.object_id];
        assert_eq!(rows.len(), batch.instance_count, "{}", batch.id);
        let distinct: std::collections::BTreeSet<_> = rows.iter().collect();
        assert_eq!(distinct.len(), rows.len(), "{} repeats an owner", batch.id);
        assert!(rows.iter().all(|row| row.starts_with("garden/")));
        // Each row is its own tile, so a renderer culls each tree and finds its base.
        assert!(
            batch.attributes.iter().any(|attribute| attribute.name == "tile"),
            "{} has no tiles",
            batch.id
        );
    }
}
