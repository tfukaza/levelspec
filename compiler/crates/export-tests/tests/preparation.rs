use std::{
    collections::BTreeMap,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
};
use superspec_export::{Options, glb, prepare_lightmap, prepare_lightmap_sized};
use superspec_model::Scene;

fn source() -> Scene {
    let mut scene = superspec_engine::compile(r#"<architecture version="1" id="immutable-export"><box id="box" width="2" depth="1" height="1"/><box id="hidden" position="3 0 0" width="1" depth="1" height="1" visible="false"/></architecture>"#, 9).unwrap();
    for mesh in &scene.manifest.meshes {
        let tangents = (0..mesh.vertex_count)
            .map(|index| {
                let start = (mesh.vertex_start + index) * 3;
                let n = &scene.normals[start..start + 3];
                let axis = if n[0].abs() < 0.5 {
                    [1., 0., 0.]
                } else {
                    [0., 1., 0.]
                };
                let dot = axis[0] * n[0] + axis[1] * n[1] + axis[2] * n[2];
                let direction: [f32; 3] = std::array::from_fn(|i| axis[i] - n[i] * dot);
                let length = direction.iter().map(|v| v * v).sum::<f32>().sqrt();
                [
                    direction[0] / length,
                    direction[1] / length,
                    direction[2] / length,
                    if index % 2 == 0 { 1. } else { -1. },
                ]
            })
            .collect();
        scene
            .manifest
            .mesh_tangents
            .insert(mesh.id.clone(), tangents);
        scene.manifest.mesh_attributes.insert(
            mesh.id.clone(),
            BTreeMap::from([(
                "_DISTANCE".into(),
                superspec_model::attributes::VertexAttribute {
                    components: 2,
                    values: (0..mesh.vertex_count)
                        .flat_map(|index| [index as f32, -1.])
                        .collect::<Vec<_>>()
                        .into(),
                },
            )]),
        );
        for index in 0..mesh.vertex_count {
            scene.colors[(mesh.vertex_start + index) * 3] = 0.25 + index as f32 / 128.;
        }
    }
    superspec_engine::validation::audit(&mut scene, &|| false).unwrap();
    scene
}

fn corners(scene: &Scene) -> BTreeMap<String, Vec<[f32; 3]>> {
    scene
        .manifest
        .meshes
        .iter()
        .map(|mesh| {
            let points = scene.indices[mesh.index_start..mesh.index_start + mesh.index_count]
                .iter()
                .map(|index| {
                    let start = (mesh.vertex_start + *index as usize) * 3;
                    scene.positions[start..start + 3].try_into().unwrap()
                })
                .collect();
            (mesh.id.clone(), points)
        })
        .collect()
}

#[test]
fn transparent_glazing_retains_its_geometry_and_uv0_without_a_lightmap_chart() {
    let source = superspec_engine::compile(
        r#"<architecture version="1" id="glazing">
               <material id="pane" opacity="0.22"/>
               <box id="wall" width="2" depth="1" height="1"/>
               <box id="window" position="3 0 0" width="2" depth="0.1" height="1" material="pane"/>
           </architecture>"#,
        1,
    )
    .unwrap();
    let derived = prepare_lightmap_sized(&source, 128, &|| false).unwrap();
    assert_eq!(corners(&source), corners(&derived));
    assert_eq!(source.manifest.colliders, derived.manifest.colliders);
    let bytes = glb(&derived, &Options::default()).unwrap();
    let length = u32::from_le_bytes(bytes[12..16].try_into().unwrap()) as usize;
    let doc: serde_json::Value = serde_json::from_slice(&bytes[20..20 + length]).unwrap();
    let meshes = doc["meshes"].as_array().unwrap();
    let attributes =
        |id| &meshes.iter().find(|mesh| mesh["name"] == id).unwrap()["primitives"][0]["attributes"];
    assert!(attributes("wall").get("TEXCOORD_1").is_some());
    assert!(attributes("window").get("TEXCOORD_0").is_some());
    assert!(attributes("window").get("TEXCOORD_1").is_none());
}

#[test]
fn default_export_charts_surfaces_and_preserves_probe_receivers() {
    use superspec_types::{
        bake::BakeReceiver,
        lighting::{Bake, GlobalIllumination, Lighting},
    };

    let mut source = superspec_engine::compile(
        r#"<architecture version="1" id="receivers">
             <box id="surface" width="1" depth="1" height="1"/>
             <box id="probe" width="1" depth="1" height="1" position="3 0 0"/>
           </architecture>"#,
        1,
    )
    .unwrap();
    let probe = source
        .manifest
        .architecture
        .as_mut()
        .unwrap()
        .objects
        .iter_mut()
        .find(|object| object.id == "probe")
        .unwrap();
    probe.baked_lighting = Some(BakeReceiver::Probes);

    let hybrid = prepare_lightmap(&source, &|| false).unwrap();
    source.manifest.lighting = Some(Lighting {
        bake: Some(Bake {
            global_illumination: Some(GlobalIllumination::Lightmaps),
            ..Bake::default()
        }),
        ..Lighting::default()
    });
    let all = prepare_lightmap(&source, &|| false).unwrap();
    for (scene, probe_has_chart) in [(&hybrid, false), (&all, true)] {
        let bytes = glb(scene, &Options::default()).unwrap();
        let length = u32::from_le_bytes(bytes[12..16].try_into().unwrap()) as usize;
        let doc: serde_json::Value = serde_json::from_slice(&bytes[20..20 + length]).unwrap();
        let meshes = doc["meshes"].as_array().unwrap();
        let has_chart = |id| {
            let mesh = meshes.iter().find(|mesh| mesh["name"] == id).unwrap();
            mesh["primitives"][0]["attributes"]
                .get("TEXCOORD_1")
                .is_some()
        };
        assert!(has_chart("surface"));
        assert_eq!(has_chart("probe"), probe_has_chart);
    }
}

#[test]
fn independent_lightmap_views_preserve_source_collision_and_authored_tangents() {
    let source = Arc::new(source());
    let original = source.packet();
    let before = glb(&source, &Options::default()).unwrap();
    let (small, large) = std::thread::scope(|scope| {
        let small = scope.spawn(|| prepare_lightmap_sized(&source, 128, &|| false).unwrap());
        let large = scope.spawn(|| prepare_lightmap_sized(&source, 256, &|| false).unwrap());
        (small.join().unwrap(), large.join().unwrap())
    });
    assert_eq!(source.packet(), original);
    assert!(source.lightmap_uvs.is_none() && source.manifest.lightmap.is_none());
    assert_eq!(source.manifest.colliders, small.manifest.colliders);
    assert_eq!(
        source.manifest.geometry_validation,
        small.manifest.geometry_validation
    );
    assert_eq!(
        source.manifest.navigation_validation,
        small.manifest.navigation_validation
    );
    assert_eq!(corners(&source), corners(&small));
    assert_eq!(corners(&source), corners(&large));
    let small_atlas = small.manifest.lightmap.as_ref().unwrap();
    let large_atlas = large.manifest.lightmap.as_ref().unwrap();
    assert_eq!(small_atlas.texels_per_meter, 16.);
    assert_eq!(large_atlas.texels_per_meter, 16.);
    for (atlas, limit) in [(small_atlas, 128), (large_atlas, 256)] {
        assert!(!atlas.pages.is_empty());
        assert!(
            atlas
                .pages
                .iter()
                .all(|page| page.width <= limit && page.height <= limit)
        );
    }
    assert_eq!(
        small.lightmap_uvs.as_ref().unwrap().len(),
        small.manifest.vertex_count * 2
    );
    for mesh in &small.manifest.meshes {
        let original_mesh = source
            .manifest
            .meshes
            .iter()
            .find(|old| old.id == mesh.id)
            .unwrap();
        let basis = &small.manifest.mesh_tangents[&mesh.id];
        assert_eq!(basis.len(), mesh.vertex_count);
        for (index, tangent) in basis.iter().enumerate() {
            let p = (mesh.vertex_start + index) * 3;
            let source_index = (0..original_mesh.vertex_count)
                .find(|i| {
                    let q = (original_mesh.vertex_start + i) * 3;
                    source.positions[q..q + 3] == small.positions[p..p + 3]
                        && source.normals[q..q + 3] == small.normals[p..p + 3]
                        && source.colors[q..q + 3] == small.colors[p..p + 3]
                })
                .expect("Every seam vertex retains an authored corner");
            assert_eq!(
                *tangent,
                source.manifest.mesh_tangents[&mesh.id][source_index]
            );
            assert_eq!(
                small.manifest.mesh_attributes[&mesh.id]["_DISTANCE"].row(index),
                source.manifest.mesh_attributes[&mesh.id]["_DISTANCE"].row(source_index),
            );
            let q = (original_mesh.vertex_start + source_index) * 2;
            let p = (mesh.vertex_start + index) * 2;
            assert_eq!(small.uvs[p..p + 2], source.uvs[q..q + 2]);
        }
    }
    assert!(glb(&small, &Options::default()).is_ok());
    assert!(glb(&large, &Options::default()).is_ok());
    assert_eq!(glb(&source, &Options::default()).unwrap(), before);
}

#[test]
fn failed_and_cancelled_preparation_leaves_inputs_and_other_exports_usable() {
    let source = source();
    let original = source.packet();
    let prepared = prepare_lightmap_sized(&source, 128, &|| false).unwrap();
    let ready = glb(&prepared, &Options::default()).unwrap();
    assert!(
        prepare_lightmap_sized(&source, 127, &|| false)
            .unwrap_err()
            .contains("power of two")
    );
    assert!(
        prepare_lightmap_sized(&source, 128, &|| true)
            .unwrap_err()
            .contains("cancelled")
    );
    let calls = AtomicUsize::new(0);
    assert!(
        prepare_lightmap_sized(&source, 128, &|| calls.fetch_add(1, Ordering::Relaxed) > 3)
            .is_err()
    );
    assert!(calls.load(Ordering::Relaxed) > 3);
    let mut invalid = source.clone();
    invalid.manifest.meshes[0].vertex_count = usize::MAX;
    assert!(
        prepare_lightmap_sized(&invalid, 128, &|| false)
            .unwrap_err()
            .contains("range")
    );
    assert_eq!(source.packet(), original);
    assert_eq!(glb(&prepared, &Options::default()).unwrap(), ready);
    assert_eq!(
        glb(
            &prepare_lightmap_sized(&source, 128, &|| false).unwrap(),
            &Options::default()
        )
        .unwrap(),
        ready
    );
}

#[test]
fn only_an_audited_scene_whose_requirements_hold_is_prepared_for_publishing() {
    use superspec_engine::studiospec::audit;
    let circulation = include_str!("../../../tests/fixtures/aml/circulation.aml");
    let unreachable = circulation.replace(r#"max-distance="6""#, r#"max-distance="0.1""#);
    assert_ne!(
        circulation, unreachable,
        "the fixture declares the route this test shortens"
    );

    let scene = superspec_engine::compile(&unreachable, 0).unwrap();
    let checked = audit::check(scene, &|| false).unwrap();
    assert!(!checked.success());
    let refused = checked
        .require()
        .err()
        .expect("a failed route is not publishable");
    assert!(
        refused
            .manifest
            .diagnostics
            .iter()
            .any(|d| d.code == "ROUTE_DISTANCE" && d.severity == "error")
    );
    assert!(
        refused
            .manifest
            .validation
            .as_ref()
            .is_some_and(|report| !report.success)
    );
    let message = audit::audit(
        superspec_engine::compile(&unreachable, 0).unwrap(),
        &|| false,
        "refused",
    );
    assert_eq!(message.err().as_deref(), Some("refused"));

    // The stages produce the bytes of the sequence they replace.
    let audited = audit::audit(
        superspec_engine::compile(circulation, 0).unwrap(),
        &|| false,
        "failed",
    )
    .unwrap();
    let mut expected = superspec_engine::compile(circulation, 0).unwrap();
    superspec_engine::validation::audit(&mut expected, &|| false).unwrap();
    assert_eq!(
        glb(&audited, &Options::default()).unwrap(),
        glb(&expected, &Options::default()).unwrap()
    );
    let unwrapped = prepare_lightmap_sized(&expected, 4096, &|| false).unwrap();
    let prepared = audited
        .derive(|scene| prepare_lightmap_sized(scene, 4096, &|| false))
        .unwrap();
    assert!(prepared.manifest.lightmap.is_some());
    assert_eq!(
        glb(&prepared, &Options::default()).unwrap(),
        glb(&unwrapped, &Options::default()).unwrap()
    );
}
