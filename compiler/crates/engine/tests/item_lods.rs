//! Authored ItemSpec alternatives use the shared native/Wasm authoring boundary.
use serde_json::{Value, json};
use std::{collections::BTreeMap, sync::Arc};
use superspec_engine::{
    Session,
    authoring::{ModelSource, Project, Request},
    geometry_recipes::definition,
};

fn source() -> Value {
    json!({"format":"studiospec-geometry","version":1,"id":"pipe",
    "parameters": {
        "segments":{"type":"integer","role":"geometry","default":24,"min":3,"max":64},
        "length":{"type":"number","role":"geometry","default":2,"min":0.1,"max":20},
        "roughness":{"type":"number","role":"finish","default":0.5,"min":0,"max":1}
    },
    "parts": [{"id":"pipe","generator": {"kind":"pipe","length":{"parameter":"length"},"radius":0.2,"segments":{"parameter":"segments"},"capped":true}}],
    "collision":"mesh",
    "lods":[{"distance":20,"parameters":{"segments":8}},{"distance":50,"parameters":{"segments":4}}],"attachments":[{"name":"start","position":[0,0,0],"direction":[0,0,-1]},{"name":"end","position":[0,0,{"parameter":"length"}],"direction":[0,0,1]}]
    })
}
fn absent(name: &str) -> Result<Arc<[u8]>, String> {
    Err(format!("Unexpected asset {name}"))
}

#[test]
fn factory_run_terminal_elevation_spans_the_complete_run_at_constant_cost() {
    let key = "@standard/industrial/factory-wall-run.geometry.json";
    let item = definition::parse(key, superspec_catalog::text(key).unwrap()).unwrap();
    let terminal = item.lods.last().unwrap();
    assert_eq!(terminal.distance, Some(80.));
    for (length, height, depth) in [(1.2, 1.2, 0.22), (12.5, 3.2, 0.5), (62., 4.8, 1.)] {
        let controls = definition::Values::from([
            ("length".into(), json!(length)),
            ("height".into(), json!(height)),
            ("depth".into(), json!(depth)),
            ("services".into(), json!("pipe")),
        ]);
        let (distant, values) = item.render_alternative(terminal, &controls);
        let wall = definition::generate(&distant, &values, &absent, &|| false).unwrap();
        assert_eq!(wall.geometry.meshes.len(), 3);
        assert_eq!(
            wall.geometry
                .meshes
                .iter()
                .map(|m| m.indices.len())
                .sum::<usize>(),
            36
        );
        assert_eq!(
            wall.geometry.bounds,
            [[0., 0., 0.], [length, depth, height]]
        );
        assert_eq!(wall.materials.len(), 3);
        for binding in wall.materials.values() {
            assert_eq!(
                binding.entry,
                "@standard/industrial/factory-elevation.material.ts"
            );
        }
    }
}

#[test]
fn factory_window_retains_configured_mullions_and_glass_as_small_fittings_drop_out() {
    let key = "@standard/industrial/factory-window.geometry.json";
    let item = definition::parse(key, superspec_catalog::text(key).unwrap()).unwrap();
    let read = |name: &str| {
        superspec_catalog::text(name)
            .map(|source| Arc::<[u8]>::from(source.as_bytes()))
            .ok_or_else(|| format!("Missing catalog asset {name}"))
    };
    for (width, lights) in [(1.8, 2), (4.0, 4), (5.7, 6)] {
        let controls = definition::Values::from([
            ("width".into(), json!(width)),
            ("lights".into(), json!(lights)),
            ("glass".into(), json!("amber")),
        ]);
        let near = definition::generate(&item, &controls, &read, &|| false).unwrap();
        let (distant, values) = item.render_alternative(item.lods.last().unwrap(), &controls);
        let far = definition::generate(&distant, &values, &read, &|| false).unwrap();
        for name in ["sill", "head"] {
            let anchor = near.attachments.iter().find(|a| a.name == name).unwrap();
            assert!(far.attachments.contains(anchor));
        }
        let meshes = &far.geometry.meshes;
        assert!(
            meshes
                .iter()
                .any(|mesh| mesh.id.starts_with("rolled-steel-frame/"))
        );
        assert!(
            meshes
                .iter()
                .any(|mesh| mesh.id.starts_with("continuous-glazing-behind-frame/"))
        );
        assert!(!meshes.iter().any(|mesh| mesh.id.contains("retainer")));
        assert_eq!(near.materials["glass"].entry, far.materials["glass"].entry);
        assert_eq!(
            near.materials["glass"].parameters,
            far.materials["glass"].parameters
        );
        assert!(meshes.len() < near.geometry.meshes.len() / 4);
        let count = |item: &definition::GeneratedItem| {
            item.geometry
                .meshes
                .iter()
                .map(|mesh| mesh.indices.len())
                .sum::<usize>()
        };
        assert!(count(&far) < count(&near) / 2);
    }
}

#[test]
fn office_kit_capture_and_distance_renditions_preserve_the_authored_close_mesh() {
    use superspec_engine::authoring::Profile;
    let mut session = Session::default();
    for family in [
        "industrial/workstation",
        "industrial/open-stair",
        "industrial/office-window",
        "industrial/ribbed-panel",
        "industrial/glazed-entry-frame",
        "industrial/column-shoe",
        "industrial/folded-cassette",
        "industrial/pressure-cap",
    ] {
        let entry = format!("@standard/{family}.geometry.json");
        let source = superspec_catalog::text(&entry).unwrap().to_owned();
        let counts = |session: &mut Session, profile| {
            let request = Request {
                kind: "geometry-draft".into(),
                source: source.clone(),
                entry: entry.clone(),
                profile,
                ..Default::default()
            };
            let model = session
                .build(&request, 0, &absent, &|| false)
                .unwrap_or_else(|errors| panic!("{entry}: {errors:?}"))
                .model;
            if family == "industrial/workstation" {
                let distant = model.geometry_lods[0].levels.last().unwrap();
                assert!(
                    distant.meshes.iter().any(|id| id.contains("chair-back")),
                    "The far chair must retain its backrest silhouette"
                );
            }
            model.geometry_lods[0]
                .levels
                .iter()
                .map(|level| {
                    level
                        .meshes
                        .iter()
                        .map(|id| {
                            let instance = model.instances.iter().find(|i| &i.id == id).unwrap();
                            model.meshes[&instance.mesh].indices.len() / 3
                        })
                        .sum::<usize>()
                })
                .collect::<Vec<_>>()
        };
        let high = counts(&mut session, Profile::Production);
        let ultra = counts(&mut session, Profile::Ultra);
        assert!(
            high.windows(2).all(|pair| pair[0] > pair[1]),
            "{family} {high:?}"
        );
        assert!(ultra[0] > high[0], "{family}: {ultra:?} {high:?}");
        assert_eq!(
            ultra[1..],
            high[1..],
            "{family} capture detail in distant meshes"
        );
        println!("{family}: high/middle/far {high:?}, capture {}", ultra[0]);
    }
}

#[test]
fn capture_defaults_are_checked_and_keep_explicit_placement_controls() {
    let mut value = source();
    value["parameters"]["segments"]["captureDefault"] = json!(64);
    assert_eq!(
        definition::parse("pipe.geometry.json", &value.to_string())
            .unwrap_err()
            .pointer,
        "/parameters/segments/captureDefault"
    );
    value["collision"] = json!("none");
    let parsed = definition::parse("pipe.geometry.json", &value.to_string()).unwrap();
    assert_eq!(parsed.capture_parameters(&BTreeMap::new())["segments"], 64);
    let overrides = BTreeMap::from([("segments".into(), json!(31))]);
    assert_eq!(parsed.capture_parameters(&overrides)["segments"], 31);
    value["parameters"]["roughness"]["captureDefault"] = json!(0.1);
    assert_eq!(
        definition::parse("pipe.geometry.json", &value.to_string())
            .unwrap_err()
            .pointer,
        "/parameters/roughness/captureDefault"
    );
}

#[test]
fn courtyard_power_models_reuse_the_full_meshes_for_visible_distant_parts() {
    let mut session = Session::default();
    for name in ["courtyard-plug-body", "courtyard-socket"] {
        let entry = format!("@standard/power/{name}.geometry.json");
        let source = superspec_catalog::text(&entry).unwrap().to_owned();
        let request = Request {
            kind: "geometry-draft".into(),
            entry,
            source,
            ..Default::default()
        };
        let read = |key: &str| {
            let relative = superspec_catalog::asset(key)
                .ok_or_else(|| key.to_owned())?
                .source;
            std::fs::read(
                std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("src")
                    .join(relative),
            )
            .map(Arc::<[u8]>::from)
            .map_err(|e| e.to_string())
        };
        let model = session.build(&request, 0, &read, &|| false).unwrap().model;
        let counts: Vec<usize> = model.geometry_lods[0]
            .levels
            .iter()
            .map(|level| {
                level
                    .meshes
                    .iter()
                    .map(|id| {
                        let instance = model.instances.iter().find(|i| &i.id == id).unwrap();
                        model.meshes[&instance.mesh].indices.len() / 3
                    })
                    .sum()
            })
            .collect();
        assert_eq!(counts.len(), 3);
        assert!(
            counts[0] > counts[1] && counts[1] > counts[2] && counts[2] > 0,
            "{counts:?}"
        );
        println!("{name}: {counts:?}");
        // The far scene keeps only a subset of the import's declared finishes. A full
        // material build must bind that subset without manufacturing a Studio swatch.
        let mut far_source: Value = serde_json::from_str(&request.source).unwrap();
        let far_fields = far_source.as_object_mut().unwrap();
        far_fields.remove("lods");
        // A group name travels on the levels, so a definition without them cannot state one.
        far_fields.remove("batchGroup");
        let far = Request {
            kind: "geometry".into(),
            source: far_source.to_string(),
            resolution: 16,
            parameters: BTreeMap::from([("modelScene".into(), json!(2))]),
            ..request
        };
        let shaded = session.build(&far, 0, &read, &|| false).unwrap().model;
        assert!(
            shaded
                .instances
                .iter()
                .all(|instance| !instance.id.contains("swatch"))
        );
        assert!(!shaded.images.is_empty());
    }
}
fn request(value: &Value) -> Request {
    Request {
        kind: "geometry-draft".into(),
        entry: "pipe.geometry.json".into(),
        source: value.to_string(),
        ..Default::default()
    }
}

#[test]
fn folded_wall_pan_keeps_its_envelope_when_the_return_drops_out() {
    let key = "@standard/industrial/folded-cassette.geometry.json";
    let pan = definition::parse(key, superspec_catalog::text(key).unwrap()).unwrap();
    assert_eq!(pan.lods.len(), 1);
    for (width, height, depth) in [(5.8, 3.2, 0.055), (0.38, 7.2, 0.21), (0.05, 0.05, 0.045)] {
        let controls = definition::Values::from([
            ("width".into(), json!(width)),
            ("height".into(), json!(height)),
            ("depth".into(), json!(depth)),
        ]);
        let near = definition::generate(&pan, &controls, &absent, &|| false)
            .unwrap()
            .geometry;
        let (far_pan, far_controls) = pan.render_alternative(&pan.lods[0], &controls);
        let far = definition::generate(&far_pan, &far_controls, &absent, &|| false)
            .unwrap()
            .geometry;
        for geometry in [&near, &far] {
            for axis in 0..3 {
                assert!(geometry.bounds[0][axis].abs() < 0.00001);
                assert!((geometry.bounds[1][axis] - [width, depth, height][axis]).abs() < 0.00001);
            }
        }
        let flange = near
            .nodes
            .iter()
            .find(|n| n.id.contains("inset-return"))
            .unwrap();
        let [inset, y, bottom] = flange.transform[3];
        assert!((0.001..=0.0091).contains(&inset) && inset <= width * 0.05);
        assert!((bottom - inset).abs() < 0.00001 && (0.030..0.040).contains(&y));
        let triangles = |geometry: &definition::ItemGeometry| {
            geometry
                .meshes
                .iter()
                .map(|mesh| mesh.indices.len() / 3)
                .sum::<usize>()
        };
        assert!(triangles(&near) > triangles(&far) * 2);
        assert_eq!(triangles(&far), 12);
    }
}

#[test]
fn conditional_part_finishes_follow_the_generated_receivers() {
    let mut source = json!({
        "format":"studiospec-geometry", "version":1, "id":"framed-panel",
        "parameters":{"caps":{"type":"integer","default":1,"min":0,"max":2}},
        "parts":[
            {"id":"panel","generator":{"kind":"box","size":[2,0.1,1]}},
            {"id":"cap","repeat":[{"name":"i","count":"caps"}],
             "generator":{"kind":"box","size":[0.1,0.15,1]},"slots":{"side":"trim"}}
        ],
        "slots":{"trim":{"entry":"@standard/window/frame.material.ts"}},
        "lods":[{"distance":16,"parameters":{"caps":0}}]
    });
    let parse =
        |value: &Value| definition::parse("frame.geometry.json", &value.to_string()).unwrap();
    let item = parse(&source);
    let near = definition::generate(&item, &BTreeMap::new(), &absent, &|| false).unwrap();
    assert!(near.materials.contains_key("trim"));
    let (far, values) = item.render_alternative(&item.lods[0], &BTreeMap::new());
    let reduced = definition::generate(&far, &values, &absent, &|| false).unwrap();
    assert!(!reduced.materials.contains_key("trim"));
    assert!(reduced.geometry.meshes.len() < near.geometry.meshes.len());

    source["slots"]["trmi"] = source["slots"]["trim"].clone();
    let error = definition::generate(&parse(&source), &values, &absent, &|| false).unwrap_err();
    assert_eq!(
        (error.code.as_str(), error.pointer.as_str()),
        ("ITEM_MATERIAL", "/slots/trmi")
    );
}

#[test]
fn authored_levels_keep_near_geometry_and_collision_and_have_independent_render_meshes() {
    let value = source();
    let mut near = value.clone();
    near.as_object_mut().unwrap().remove("lods");
    let baseline = Session::default()
        .build(&request(&near), 1, &absent, &|| false)
        .unwrap()
        .scene(1)
        .unwrap();
    let mut session = Session::default();
    let result = session
        .build(&request(&value), 1, &absent, &|| false)
        .unwrap();
    let scene = result.scene(1).unwrap();
    let groups = &scene.manifest.geometry_lods;
    assert_eq!(groups.len(), 1);
    assert_eq!(
        groups[0]
            .levels
            .iter()
            .map(|l| l.distance)
            .collect::<Vec<_>>(),
        vec![0., 20., 50.]
    );
    assert_eq!(
        groups[0]
            .levels
            .iter()
            .map(|l| l.meshes.len())
            .collect::<Vec<_>>(),
        vec![1, 1, 1]
    );
    let counts: Vec<_> = groups[0]
        .levels
        .iter()
        .map(|level| {
            let id = &level.meshes[0];
            scene
                .manifest
                .meshes
                .iter()
                .find(|mesh| &mesh.id == id)
                .unwrap()
                .index_count
        })
        .collect();
    assert!(counts[0] > counts[1] && counts[1] > counts[2]);
    assert_eq!(scene.manifest.colliders, baseline.manifest.colliders);
    for id in &groups[0].levels[0].meshes {
        let full = result
            .model
            .instances
            .iter()
            .find(|mesh| &mesh.id == id)
            .unwrap();
        assert!(full.collidable && full.visible);
    }
    for level in &groups[0].levels[1..] {
        for id in &level.meshes {
            let alternative = result
                .model
                .instances
                .iter()
                .find(|mesh| &mesh.id == id)
                .unwrap();
            assert!(!alternative.collidable && alternative.visible);
        }
    }
    let warm = session
        .build(&request(&value), 1, &absent, &|| false)
        .unwrap()
        .scene(1)
        .unwrap();
    assert_eq!(scene.packet(), warm.packet());
    assert_eq!(
        result.metadata["geometryKey"],
        Session::default()
            .build(&request(&near), 1, &absent, &|| false)
            .unwrap()
            .metadata["geometryKey"]
    );
}

#[test]
fn alternatives_inherit_placement_and_non_overridden_controls_in_composed_worlds() {
    let project = Project {
        schema_version: 1,
        kind: "material".into(),
        entry: "main.material.ts".into(),
        modules: BTreeMap::from([
            ("pipe.geometry.json".into(), source().to_string()),
            (
                "main.material.ts".into(),
                r#"import { defineMaterial, vec3 } from "@superspec/material/v1";
export default defineMaterial({ base: { baseColor: vec3(0.5), roughness: 0.6 } });
"#
                .into(),
            ),
        ]),
        models: vec![ModelSource {
            id: "fixture".into(),
            kind: "geometry".into(),
            entry: Some("pipe.geometry.json".into()),
            parameters: BTreeMap::from([("length".into(), json!(5))]),
            transform: Some([[1., 0., 0.], [0., 1., 0.], [0., 0., 1.], [3., 4., 6.]]),
            ..Default::default()
        }],
        ..Default::default()
    };
    let output = Session::default()
        .build_project(&project, 1, &absent, &|| false)
        .unwrap();
    let scene = output.scene(1).unwrap();
    let group = &scene.manifest.geometry_lods[0];
    assert_eq!(group.levels.len(), 3);
    for level in &group.levels {
        for id in &level.meshes {
            assert!(id.starts_with("fixture/"));
            let mesh = scene
                .manifest
                .meshes
                .iter()
                .find(|mesh| &mesh.id == id)
                .unwrap();
            let z: Vec<_> = scene.positions
                [mesh.vertex_start * 3..(mesh.vertex_start + mesh.vertex_count) * 3]
                .chunks_exact(3)
                .map(|p| p[2])
                .collect();
            assert_eq!(z.iter().copied().reduce(f32::min), Some(6.));
            assert_eq!(z.iter().copied().reduce(f32::max), Some(11.));
        }
    }
    assert_eq!(scene.manifest.colliders.len(), 1);
}

#[test]
fn invalid_lod_controls_report_the_authored_source_and_pointer() {
    for (level, pointer) in [
        (
            json!({"distance":0,"parameters":{"segments":8}}),
            "/lods/0/distance",
        ),
        (
            json!({"distance":20,"parameters":{"roughness":1.3}}),
            "/lods/0/parameters/roughness",
        ),
        (
            json!({"distance":20,"parameters":{"segments":2}}),
            "/lods/0/parameters/segments",
        ),
        (
            json!({"distance":20,"parameters":{"missing":8}}),
            "/lods/0/parameters/missing",
        ),
    ] {
        let mut value = source();
        value["lods"] = json!([level]);
        let error = definition::parse("pipe.geometry.json", &value.to_string()).unwrap_err();
        assert_eq!(error.code, "ITEM_LOD");
        assert_eq!(error.source, "pipe.geometry.json");
        assert_eq!(error.pointer, pointer);
    }
    let mut value = source();
    value["lods"][1]["distance"] = json!(10);
    assert_eq!(
        definition::parse("pipe.geometry.json", &value.to_string())
            .unwrap_err()
            .pointer,
        "/lods/1/distance"
    );
}

#[test]
fn eight_renditions_can_change_finish_and_inherit_project_distances() {
    let mut value = source();
    value["lods"] =
        json!((1..=8).map(|n| {
        json!({"parameters":{"segments":24 - n * 2, "roughness":0.5 + f64::from(n) * 0.04}})
    }).collect::<Vec<_>>());
    let mut session = Session::default();
    let compiled = session
        .build(&request(&value), 1, &absent, &|| false)
        .unwrap();
    let group = &compiled.model.geometry_lods[0];
    assert_eq!(group.levels.len(), 9);
    assert!(group.use_project_distance);
    let item = definition::parse("pipe.geometry.json", &value.to_string()).unwrap();
    let (_, far_controls) = item.render_alternative(&item.lods[7], &BTreeMap::new());
    assert_eq!(far_controls["segments"], 8);
    assert!((far_controls["roughness"].as_f64().unwrap() - 0.82).abs() < 1e-12);
    let scene = compiled.model.scene(1).unwrap();
    assert!(
        group
            .levels
            .iter()
            .skip(1)
            .flat_map(|level| &level.meshes)
            .all(|id| !scene.manifest.colliders.contains(id))
    );
}

#[test]
fn an_alternative_edit_reuses_the_canonical_item_and_changes_only_its_render_chain() {
    let mut session = Session::default();
    let first = session
        .build(&request(&source()), 1, &absent, &|| false)
        .unwrap();
    let mut edited = source();
    edited["lods"][1]["parameters"]["segments"] = json!(3);
    let second = session
        .build(&request(&edited), 2, &absent, &|| false)
        .unwrap();
    assert_eq!(
        first.metadata["geometryKey"],
        second.metadata["geometryKey"]
    );
    let full = &first.model.instances[0];
    assert_eq!(
        first.model.meshes[&full.mesh].as_ref(),
        second.model.meshes[&full.mesh].as_ref()
    );
    let first_far = &first.model.geometry_lods[0].levels[2].meshes[0];
    let second_far = &second.model.geometry_lods[0].levels[2].meshes[0];
    let mesh = |model: &superspec_model::instances::Model, id: &String| {
        model.meshes[&model
            .instances
            .iter()
            .find(|instance| &instance.id == id)
            .unwrap()
            .mesh]
            .indices
            .len()
    };
    assert!(mesh(&second.model, second_far) < mesh(&first.model, first_far));
    assert!(
        session
            .build(&request(&edited), 3, &absent, &|| true)
            .is_err()
    );
    assert!(
        session
            .build(&request(&edited), 4, &absent, &|| false)
            .is_ok()
    );
}

#[test]
fn an_item_names_the_group_its_placements_draw_with() {
    let mut item = source();
    item["batchGroup"] = json!("service-pipes");
    let project = Project {
        schema_version: 1,
        kind: "material".into(),
        entry: "main.material.ts".into(),
        modules: BTreeMap::from([
            ("pipe.geometry.json".into(), item.to_string()),
            (
                "main.material.ts".into(),
                r#"import { defineMaterial, vec3 } from "@superspec/material/v1";
export default defineMaterial({ base: { baseColor: vec3(0.5), roughness: 0.6 } });
"#
                .into(),
            ),
        ]),
        models: ["north", "south"]
            .map(|id| ModelSource {
                id: id.into(),
                kind: "geometry".into(),
                entry: Some("pipe.geometry.json".into()),
                ..Default::default()
            })
            .into(),
        ..Default::default()
    };
    let output = Session::default()
        .build_project(&project, 1, &absent, &|| false)
        .unwrap();
    let scene = output.scene(1).unwrap();
    let groups = &scene.manifest.geometry_lods;
    assert_eq!(groups.len(), 2);
    assert_ne!(groups[0].id, groups[1].id);
    for group in groups {
        assert_eq!(group.batch_group.as_deref(), Some("service-pipes"));
    }
    // The planner reads the name from the placements' detail chains.
    let plan = superspec_model::draw_plan::plan(&scene, &Default::default());
    let named: Vec<_> = plan
        .groups
        .iter()
        .filter(|group| group.authored_group.as_deref() == Some("service-pipes"))
        .collect();
    assert_eq!(named.len(), 3, "one draw per level for both placements");
    assert!(named.iter().all(|group| group.members.len() == 2));

    item["batchGroup"] = json!("service pipes");
    let error = definition::parse("pipe.geometry.json", &item.to_string())
        .and_then(|parsed| parsed.resolve_parameters(&Default::default()).map(|_| ()))
        .unwrap_err();
    assert_eq!(error.code, "ITEM_BATCH_GROUP");
    assert_eq!(error.pointer, "/batchGroup");
    // Without detail levels nothing would carry the name, so the item is told, not ignored.
    item["batchGroup"] = json!("service-pipes");
    item["lods"] = json!([]);
    let error = definition::parse("pipe.geometry.json", &item.to_string())
        .and_then(|parsed| parsed.resolve_parameters(&Default::default()).map(|_| ()))
        .unwrap_err();
    assert_eq!(error.code, "ITEM_BATCH_GROUP");
    assert!(error.message.contains("lods"));
}
