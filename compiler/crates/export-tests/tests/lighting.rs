//! Lighting delivery: a scene exported with a lighting record carries its sun as a
//! `KHR_lights_punctual` light and the whole record in the extras; one without is unchanged.
use serde_json::{Value, json};
use superspec_engine::{Scene, compile};
use superspec_export::{Options, Purpose, glb, project_lighting};
use superspec_model::lighting::{Lighting, from_json};

fn scene() -> Scene {
    compile(
        r##"<architecture version="1" id="lit"><box id="block" width="1" depth="1" height="1"/></architecture>"##,
        1,
    )
    .unwrap()
}

fn document(bytes: &[u8]) -> Value {
    let length = u32::from_le_bytes(bytes[12..16].try_into().unwrap()) as usize;
    serde_json::from_slice(&bytes[20..20 + length]).unwrap()
}

/// Hamilton product of quaternions (x, y, z, w).
fn multiply(a: [f64; 4], b: [f64; 4]) -> [f64; 4] {
    [
        a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
        a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
        a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
        a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ]
}

/// `v` turned by the unit quaternion `q`, by the rotation matrix a glTF reader builds from it.
fn rotate(q: [f64; 4], v: [f64; 3]) -> [f64; 3] {
    let [x, y, z, w] = q;
    let rows = [
        [
            1.0 - 2.0 * (y * y + z * z),
            2.0 * (x * y - z * w),
            2.0 * (x * z + y * w),
        ],
        [
            2.0 * (x * y + z * w),
            1.0 - 2.0 * (x * x + z * z),
            2.0 * (y * z - x * w),
        ],
        [
            2.0 * (x * z - y * w),
            2.0 * (y * z + x * w),
            1.0 - 2.0 * (x * x + y * y),
        ],
    ];
    rows.map(|row| row[0] * v[0] + row[1] * v[1] + row[2] * v[2])
}

fn quaternion(value: &Value) -> [f64; 4] {
    let parts: Vec<f64> = value
        .as_array()
        .unwrap()
        .iter()
        .map(|part| part.as_f64().unwrap())
        .collect();
    parts.try_into().unwrap()
}

fn record() -> Lighting {
    from_json(
        r#"{"version":1,"exposure":1.4,"toneMapping":"neutral",
        "lights":[{"id":"low-sun","direction":[0.6,-0.64,0.48],"color":[1.0,0.5,0.25],"intensity":4.5}]}"#,
    )
    .unwrap()
}

#[test]
fn a_fixed_density_stage_splits_regions_and_leaves_props_for_probes() {
    use superspec_export::lightmap::{PlanSettings, ReceiverPolicy, plan_stage};
    use superspec_types::bake::{BakeReceiver, ReceiverIntent, Stage, StageMesh};

    let panel = |x, size, mode, baked_lighting, region: &str| StageMesh {
        instances: vec![],
        positions: vec![
            [x, 0., 0.],
            [x + size, 0., 0.],
            [x + size, size, 0.],
            [x, size, 0.],
        ],
        indices: vec![0, 1, 2, 0, 2, 3],
        albedo: vec![[0.5; 3]; 2],
        transmission: vec![],
        emission: vec![],
        receives: true,
        lightmap_receiver: Some(mode),
        baked_lighting,
        dedicated_lightmap: None,
        lightmap_region: Some(region.into()),
        double_sided: false,
    };
    let stage = Stage {
        lighting: record(),
        lightmap: Some(128),
        probes: None,
        regional_probes: false,
        probe_bounds: None,
        reflections: vec![],
        meshes: vec![
            // Old intents deliberately disagree with the classifier.
            panel(0., 4., ReceiverIntent::Probe, None, "west"),
            panel(4., 4., ReceiverIntent::Auto, None, "east"),
            panel(
                0.,
                0.15,
                ReceiverIntent::Surface,
                Some(BakeReceiver::Probes),
                "west",
            ),
        ],
    };
    let settings = PlanSettings {
        policy: ReceiverPolicy::Hybrid,
        page_size: 128,
        texels_per_meter: 16.,
        volumes: &[],
        lit_level: 0,
    };
    let plan = plan_stage(&stage, settings, &|| false).unwrap();
    let pages: Vec<_> = plan.pages().collect();
    assert_eq!(pages.len(), 2);
    let corners = plan.stage_corners(&stage).unwrap();
    assert_eq!([corners[0].0, corners[1].0], [0, 1]);
    assert_ne!(corners[0].1.pages, corners[1].1.pages);
    assert!(
        corners
            .iter()
            .all(|(_, c)| c.uv.len() == 6 && c.pages[0] == c.pages[1])
    );
    assert!(plan.has_probe_receivers());
    let report = serde_json::to_value(plan).unwrap();
    assert_eq!(report["texelsPerMeter"], 16.);
    // Each square has 4 × 4 world units at the same 16 texels per unit.
    assert!((report["usefulTexels"].as_f64().unwrap() - 2. * 64. * 64.).abs() < 1.);

    let mut same_region = stage;
    same_region.meshes[1].lightmap_region = Some("west".into());
    let small = plan_stage(&same_region, settings, &|| false).unwrap();
    let large = plan_stage(
        &same_region,
        PlanSettings {
            page_size: 256,
            ..settings
        },
        &|| false,
    )
    .unwrap();
    assert_eq!(small.pages().count(), 2);
    assert_eq!(large.pages().count(), 1);
    let small = serde_json::to_value(small).unwrap();
    let large = serde_json::to_value(large).unwrap();
    assert!(
        (small["usefulTexels"].as_f64().unwrap() - large["usefulTexels"].as_f64().unwrap()).abs()
            < 1.
    );
}

#[test]
fn local_density_clips_a_rotated_surface_without_losing_source_area() {
    use superspec_export::lightmap::{PlanSettings, ReceiverPolicy, plan_stage};
    use superspec_types::bake::Stage;

    let stage: Stage = serde_json::from_value(json!({
        "lighting":{"version":1,"volumes":[
            {"id":"entry","kind":"density","bounds":{"min":[-0.5,-0.5,-1.0],"max":[0.5,0.5,1.0]},"texelsPerMeter":12}
        ]},
        "lightmap":128,"meshes":[{
            "positions":[[0,-2,0],[2,0,0],[0,2,0],[-2,0,0]],"indices":[0,1,2,0,2,3],
            "albedo":[[0.3,0.3,0.3],[0.6,0.6,0.6]],"receives":true
        }]
    })).unwrap();
    let plan = plan_stage(
        &stage,
        PlanSettings {
            policy: ReceiverPolicy::Hybrid,
            page_size: 128,
            texels_per_meter: 4.,
            volumes: &stage.lighting.volumes,
            lit_level: 0,
        },
        &|| false,
    )
    .unwrap();
    let corners = plan.stage_corners(&stage).unwrap();
    let faces = corners[0].1.source_faces.as_ref().unwrap();
    assert_eq!(faces.len() * 3, corners[0].1.uv.len());
    let mesh = &stage.meshes[0];
    let mut areas = [0.; 2];
    for &face in faces {
        let triangle = &mesh.indices.as_chunks::<3>().0[face.triangle];
        let points: [[f32; 2]; 3] = std::array::from_fn(|corner| {
            std::array::from_fn(|axis| {
                face.sample(
                    corner,
                    triangle.map(|index| mesh.positions[index as usize][axis]),
                )
            })
        });
        let [a, b, c] = points;
        let area = ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) * 0.5;
        assert!(area > 0.);
        assert!(
            face.weights
                .iter()
                .all(|w| (w.iter().sum::<f32>() - 1.).abs() < 1e-6)
        );
        areas[face.triangle] += area;
    }
    assert!(areas.iter().all(|&area| (area - 4.).abs() < 1e-5));
    let report = serde_json::to_value(&plan).unwrap();
    for (density, area) in [(4., 7.), (12., 1.)] {
        let patch = report["receivers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["texelsPerMeter"] == density)
            .unwrap();
        assert!((patch["usefulTexels"].as_f64().unwrap() - area * density * density).abs() < 2.);
    }
}

#[test]
fn asset_and_mobility_choose_storage_independently_of_texel_density() {
    use superspec_export::lightmap::{PlanSettings, ReceiverPolicy, plan_scene};

    let source = r#"<architecture version="1" id="receivers">
        <path id="wall-path" points="0 0 0; 0.4 0 0"/>
        <wall id="reveal" path="wall-path" height="1" thickness="0.12"/>
        <box id="pier" position="3 0 0" width="2.25" depth="0.25" height="3.3"/>
        <box id="moving" position="6 0 0" width="2.25" depth="0.25" height="3.3" dynamic="true"/>
        <box id="trim" position="0 5 0" rotation="0 0 45" width="12" depth="0.08" height="0.08"/>
        <visual-item id="curved" position="0 10 0" src="@standard/concrete/curved-wall.geometry.json"/>
        <visual-item id="moving-curved" position="5 10 0" dynamic="true" src="@standard/concrete/curved-wall.geometry.json"/>
        <visual-item id="detailed-curved" position="10 10 0" src="@standard/concrete/curved-wall.geometry.json"
            dedicated-lightmap="true" lightmap-texels-per-meter="24"/>
        <visual-item id="probe-curved" position="15 10 0" src="@standard/concrete/curved-wall.geometry.json" baked-lighting="probes"/>
    </architecture>"#;
    let scene = superspec_engine::compile_with_assets(source, 1, &|id| {
        let name = id
            .strip_prefix("@standard/textures/")
            .ok_or_else(|| format!("Unexpected asset {id}"))?;
        std::fs::read(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../engine/src/materialspec/assets/textures")
                .join(name),
        )
        .map_err(|error| error.to_string())
    })
    .unwrap();
    for density in [1.5, 8.] {
        let plan = plan_scene(
            &scene,
            PlanSettings {
                policy: ReceiverPolicy::Hybrid,
                page_size: 256,
                texels_per_meter: density,
                volumes: &[],
                lit_level: 0,
            },
            &|| false,
        )
        .unwrap();
        let report = serde_json::to_value(plan).unwrap();
        let receivers = report["receivers"].as_array().unwrap();
        for (owner, class, reason) in [
            ("reveal", "surface", "staticSurface"),
            ("pier", "surface", "staticSurface"),
            ("moving", "probe", "dynamic"),
            ("trim", "surface", "staticSurface"),
            ("curved", "surface", "staticSurface"),
            ("moving-curved", "probe", "dynamic"),
            ("detailed-curved", "surface", "staticSurface"),
            ("probe-curved", "probe", "probeAsset"),
        ] {
            assert!(
                receivers.iter().any(|receiver| receiver["owner"] == owner
                    && receiver["class"] == class
                    && receiver["reason"] == reason),
                "{owner}: {receivers:?}"
            );
        }
        assert!(
            receivers
                .iter()
                // Its distant levels are lit by probes and have no texel density of their own.
                .filter(|receiver| receiver["owner"] == "detailed-curved"
                    && receiver["class"] == "surface")
                .all(|receiver| receiver["texelsPerMeter"] == 24.0)
        );
        assert!(
            report["pages"]
                .as_array()
                .unwrap()
                .iter()
                .any(|page| page["region"] == "object:detailed-curved")
        );
    }

    let exported = document(&glb(&scene, &Options::default()).unwrap());
    let nodes = exported["nodes"].as_array().unwrap();
    assert!(nodes.iter().any(|node| node["extras"]["objectId"] == "curved"
        && exported["meshes"][node["mesh"].as_u64().unwrap() as usize]["extras"]["superspecBakedLighting"] == "surface"));
    assert!(nodes.iter().any(|node| node["extras"]["objectId"] == "moving"
        && node["extras"]["dynamic"] == true));
    assert!(nodes.iter().any(|node| node["extras"]["objectId"] == "detailed-curved"
        && exported["meshes"][node["mesh"].as_u64().unwrap() as usize]["extras"]["superspecDedicatedLightmap"]["texelsPerMeter"] == 24.0));
}

#[test]
fn a_tier_lights_the_finest_lod_level_it_delivers() {
    use superspec_export::lightmap::{PlanSettings, ReceiverPolicy, plan_scene};
    let source = r#"<architecture version="1" id="lit-level">
        <visual-item id="curved" position="0 0 0" src="@standard/concrete/curved-wall.geometry.json"/>
    </architecture>"#;
    let scene = superspec_engine::compile_with_assets(source, 1, &|id| {
        let name = id
            .strip_prefix("@standard/textures/")
            .ok_or_else(|| format!("Unexpected asset {id}"))?;
        std::fs::read(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../engine/src/materialspec/assets/textures")
                .join(name),
        )
        .map_err(|error| error.to_string())
    })
    .unwrap();
    let chain = scene
        .manifest
        .geometry_lods
        .iter()
        .find(|group| group.levels.len() > 1)
        .expect("the curved wall has an authored LOD chain");
    let last = chain.levels.len() - 1;
    // A level beyond the chain lights its coarsest level.
    for (lit_level, expected) in [(0, 0), (last, last), (last + 3, last)] {
        let plan = plan_scene(
            &scene,
            PlanSettings {
                policy: ReceiverPolicy::Hybrid,
                page_size: 256,
                texels_per_meter: 4.,
                volumes: &[],
                lit_level,
            },
            &|| false,
        )
        .unwrap();
        let report = serde_json::to_value(plan).unwrap();
        let class = |id: &str| {
            report["receivers"]
                .as_array()
                .unwrap()
                .iter()
                .find(|receiver| receiver["id"] == id)
                .map(|receiver| receiver["class"].as_str().unwrap().to_owned())
        };
        for (index, level) in chain.levels.iter().enumerate() {
            for mesh in &level.meshes {
                let Some(class) = class(mesh) else { continue };
                if index == expected {
                    assert_ne!(class, "probe", "level {index} lit at {lit_level}: {mesh}");
                } else {
                    assert_eq!(class, "probe", "level {index} lit at {lit_level}: {mesh}");
                }
            }
        }
        assert!(
            chain.levels[expected]
                .meshes
                .iter()
                .any(|mesh| class(mesh).as_deref() == Some("surface")),
            "level {expected} receives a surface lightmap at {lit_level}"
        );
    }
}

#[test]
fn a_dedicated_lightmap_groups_one_object_and_overrides_spatial_density() {
    use superspec_export::lightmap::{PlanSettings, ReceiverPolicy, plan_stage};
    use superspec_types::bake::{DedicatedLightmap, Stage};

    let mut stage: Stage = serde_json::from_value(json!({
        "lighting":{"version":1,"volumes":[
            {"id":"entry","kind":"density","bounds":{"min":[0,0,-1],"max":[0.5,2,1]},"texelsPerMeter":12}
        ]},
        "lightmap":128,"meshes":[{
            "positions":[[0,0,0],[2,0,0],[2,2,0],[0,2,0]],"indices":[0,1,2,0,2,3],
            "albedo":[[0.5,0.5,0.5],[0.5,0.5,0.5]],"receives":true,
            "dedicatedLightmap":{"texelsPerMeter":24},"lightmapRegion":"cabinet"
        }]
    }))
    .unwrap();
    let mut second_part = stage.meshes[0].clone();
    second_part
        .positions
        .iter_mut()
        .for_each(|position| position[0] += 2.0);
    stage.meshes.push(second_part.clone());
    second_part.dedicated_lightmap = None;
    stage.meshes.push(second_part);

    let plan = plan_stage(
        &stage,
        PlanSettings {
            policy: ReceiverPolicy::Hybrid,
            page_size: 128,
            texels_per_meter: 4.,
            volumes: &stage.lighting.volumes,
            lit_level: 0,
        },
        &|| false,
    )
    .unwrap();
    let corners = plan.stage_corners(&stage).unwrap();
    assert_eq!(corners[0].1.pages[0], corners[1].1.pages[0]);
    assert_ne!(corners[0].1.pages[0], corners[2].1.pages[0]);
    assert!(
        corners
            .iter()
            .all(|(_, corner)| corner.source_faces.is_none())
    );

    let report = serde_json::to_value(plan).unwrap();
    assert_eq!(report["receivers"][0]["texelsPerMeter"], 24.0);
    assert_eq!(report["receivers"][1]["texelsPerMeter"], 24.0);
    assert_eq!(report["receivers"][2]["texelsPerMeter"], 4.0);
    stage.meshes[0].dedicated_lightmap = Some(DedicatedLightmap {
        texels_per_meter: Some(0.5),
    });
    assert!(stage.check().is_err());
}

#[test]
fn oversized_lightmap_chart_gets_a_larger_page_at_the_same_density() {
    use superspec_export::lightmap::{PlanSettings, ReceiverPolicy, plan_stage};
    use superspec_types::bake::{Stage, StageMesh};

    let panel = |width: f32, region: &str| StageMesh {
        positions: vec![[0., 0., 0.], [width, 0., 0.], [width, 4., 0.], [0., 4., 0.]],
        indices: vec![0, 1, 2, 0, 2, 3],
        instances: vec![],
        albedo: vec![[0.5; 3]; 2],
        transmission: vec![],
        emission: vec![],
        receives: true,
        lightmap_receiver: None,
        baked_lighting: None,
        dedicated_lightmap: None,
        lightmap_region: Some(region.into()),
        double_sided: false,
    };
    let mut stage = Stage {
        lighting: record(),
        lightmap: Some(1024),
        probes: None,
        regional_probes: false,
        probe_bounds: None,
        reflections: vec![],
        meshes: vec![panel(135., "apron"), panel(4., "room")],
    };
    let plan = plan_stage(
        &stage,
        PlanSettings {
            policy: ReceiverPolicy::All,
            page_size: 1024,
            texels_per_meter: 16.,
            volumes: &[],
            lit_level: 0,
        },
        &|| false,
    )
    .unwrap();
    let pages: Vec<_> = plan.pages().collect();
    assert_eq!(pages.len(), 2);
    let corners = plan.stage_corners(&stage).unwrap();
    for (index, (_, layout)) in corners.iter().enumerate() {
        assert_eq!(layout.uv.len(), 6);
        let page = pages[layout.pages[0].unwrap() as usize];
        assert_eq!(layout.pages[0], layout.pages[1]);
        let longest = page.width.max(page.height);
        if index == 0 {
            assert!((2160..2200).contains(&longest));
        } else {
            assert!(longest < 100);
        }
    }
    let report = serde_json::to_value(plan).unwrap();
    let expected_area = (135. + 4.) * 4. * 16. * 16.;
    assert!((report["usefulTexels"].as_f64().unwrap() - expected_area).abs() < 1.);

    stage.meshes[0] = panel(300., "apron");
    let plan = plan_stage(
        &stage,
        PlanSettings {
            policy: ReceiverPolicy::All,
            page_size: 1024,
            texels_per_meter: 16.,
            volumes: &[],
            lit_level: 0,
        },
        &|| false,
    )
    .unwrap();
    assert!(plan.pages().all(|page| page.width.max(page.height) <= 4096));
    let corners = plan.stage_corners(&stage).unwrap();
    let faces = corners[0].1.source_faces.as_ref().unwrap();
    assert!(faces.len() > 2);
    assert_eq!(corners[0].1.uv.len(), 3 * faces.len());
    assert!(corners[1].1.source_faces.is_none());
    assert_eq!(stage.meshes[0].indices, [0, 1, 2, 0, 2, 3]);
    let report = serde_json::to_value(plan).unwrap();
    let expected_area = (300. + 4.) * 4. * 16. * 16.;
    assert!((report["usefulTexels"].as_f64().unwrap() - expected_area).abs() < 1.);
}

#[test]
fn native_lightmap_subdivision_keeps_canonical_collision() {
    use superspec_export::lightmap::prepare_lightmap_sized;

    let source = superspec_engine::compile(
        r#"<architecture version="1" id="long-receiver" theme="standard">
          <box id="apron" width="300" depth="4" height="0.2"/>
        </architecture>"#,
        0,
    )
    .unwrap();
    let baked = prepare_lightmap_sized(&source, 1024, &|| false).unwrap();
    assert!(baked.indices.len() > source.indices.len());
    assert_eq!(baked.manifest.colliders, source.manifest.colliders);
    for id in &source.manifest.colliders {
        let buffers = |scene: &superspec_model::Scene| {
            let mesh = scene
                .manifest
                .meshes
                .iter()
                .find(|mesh| &mesh.id == id)
                .unwrap();
            (
                scene.indices[mesh.index_start..mesh.index_start + mesh.index_count].to_vec(),
                scene.positions[mesh.vertex_start * 3..(mesh.vertex_start + mesh.vertex_count) * 3]
                    .to_vec(),
            )
        };
        assert_eq!(buffers(&source), buffers(&baked));
    }
}

#[test]
fn lightmap_plans_cross_former_aggregate_caps_at_the_authored_density() {
    use superspec_export::lightmap::{PlanSettings, ReceiverPolicy, plan_stage};
    use superspec_types::bake::{ReceiverIntent, Stage, StageMesh};

    for (count, size, page_size) in [(289, 4., 128), (16, 126., 2048)] {
        let stage = Stage {
            lighting: record(),
            lightmap: Some(page_size),
            probes: None,
            regional_probes: false,
            probe_bounds: None,
            reflections: vec![],
            meshes: (0..count)
                .map(|id| {
                    let x = (id % 17) as f32 * 128.;
                    let y = (id / 17) as f32 * 128.;
                    StageMesh {
                        instances: vec![],
                        positions: vec![
                            [x, y, 0.],
                            [x + size, y, 0.],
                            [x + size, y + size, 0.],
                            [x, y + size, 0.],
                        ],
                        indices: vec![0, 1, 2, 0, 2, 3],
                        albedo: vec![[0.5; 3]; 2],
                        transmission: vec![],
                        emission: vec![],
                        receives: true,
                        lightmap_receiver: Some(ReceiverIntent::Surface),
                        baked_lighting: None,
                        dedicated_lightmap: None,
                        lightmap_region: Some(format!("region-{id}")),
                        double_sided: false,
                    }
                })
                .collect(),
        };
        let plan = plan_stage(
            &stage,
            PlanSettings {
                policy: ReceiverPolicy::Hybrid,
                page_size,
                texels_per_meter: 16.,
                volumes: &[],
                lit_level: 0,
            },
            &|| false,
        )
        .unwrap();
        assert_eq!(plan.pages().count(), count);
        let report = serde_json::to_value(plan).unwrap();
        let expected_texels = count as f64 * (f64::from(size) * 16.).powi(2);
        assert!(
            (report["usefulTexels"].as_f64().unwrap() - expected_texels).abs()
                < 0.0001 * expected_texels
        );
        if page_size == 2048 {
            let bytes: u64 = report["pages"]
                .as_array()
                .unwrap()
                .iter()
                .map(|page| page["uncompressedBytes"].as_u64().unwrap())
                .sum();
            assert!(bytes > 512 * 1024 * 1024);
        }
    }
}

#[test]
fn one_large_receiver_can_spill_past_the_uv_packers_working_budget() {
    use superspec_export::lightmap::{PlanSettings, ReceiverPolicy, plan_stage};
    use superspec_types::bake::{ReceiverIntent, Stage, StageMesh};

    let panel_count = 68;
    let size = 252.;
    let panels = (0..panel_count)
        .map(|id| {
            let x = (id % 17) as f32 * 256.;
            let y = (id / 17) as f32 * 256.;
            [
                [x, y, 0.],
                [x + size, y, 0.],
                [x + size, y + size, 0.],
                [x, y + size, 0.],
            ]
        })
        .collect::<Vec<_>>();
    let mesh = |positions, indices: Vec<u32>| StageMesh {
        instances: vec![],
        positions,
        albedo: vec![[0.5; 3]; indices.len() / 3],
        indices,
        transmission: vec![],
        emission: vec![],
        receives: true,
        lightmap_receiver: Some(ReceiverIntent::Surface),
        baked_lighting: None,
        dedicated_lightmap: None,
        lightmap_region: Some("large authored region".into()),
        double_sided: false,
    };
    let triangle_order = [0, 1, 2, 0, 2, 3];
    let combined = mesh(
        panels.iter().flatten().copied().collect(),
        (0..panel_count)
            .flat_map(|id| triangle_order.map(|index| index + id * 4))
            .collect(),
    );
    let individual = panels
        .into_iter()
        .map(|positions| mesh(positions.to_vec(), triangle_order.to_vec()))
        .collect();
    for meshes in [vec![combined], individual] {
        let stage = Stage {
            lighting: record(),
            lightmap: Some(4096),
            probes: None,
            regional_probes: false,
            probe_bounds: None,
            reflections: vec![],
            meshes,
        };
        let plan = plan_stage(
            &stage,
            PlanSettings {
                policy: ReceiverPolicy::Hybrid,
                page_size: 4096,
                texels_per_meter: 16.,
                volumes: &[],
                lit_level: 0,
            },
            &|| false,
        )
        .unwrap();
        assert_eq!(plan.pages().count(), panel_count as usize);
        let corners = plan.stage_corners(&stage).unwrap();
        let pages = corners
            .iter()
            .flat_map(|(_, corners)| corners.pages.iter().copied())
            .collect::<std::collections::BTreeSet<_>>();
        assert_eq!(pages, (0..panel_count).map(Some).collect());
        let report = serde_json::to_value(plan).unwrap();
        let expected = f64::from(panel_count) * (f64::from(size) * 16.).powi(2);
        assert!((report["usefulTexels"].as_f64().unwrap() - expected).abs() < 0.0001 * expected);
    }
}

#[test]
fn a_scene_without_a_record_exports_as_before() {
    let scene = scene();
    let doc = document(&glb(&scene, &Options::default()).unwrap());
    assert!(doc.get("extensions").is_none());
    assert!(doc.get("extensionsUsed").is_none());
    assert!(doc["extras"]["superspec"].get("lighting").is_none());
    // Mesh nodes and then the root, with nothing between them.
    let nodes = doc["nodes"].as_array().unwrap();
    assert_eq!(nodes.len(), doc["meshes"].as_array().unwrap().len() + 1);
}

#[test]
fn the_sun_is_a_punctual_light_that_shines_the_recorded_way_in_y_up() {
    let mut scene = scene();
    let without = glb(&scene, &Options::default()).unwrap();
    let lighting = record();
    scene.manifest.lighting = Some(lighting.clone());
    let bytes = glb(&scene, &Options::default()).unwrap();
    assert_eq!(bytes, glb(&scene, &Options::default()).unwrap());
    // The same record handed over with the export instead of in the scene writes the same file.
    scene.manifest.lighting = None;
    let handed = Options {
        lighting: Some(&lighting),
        ..Options::default()
    };
    assert_eq!(glb(&scene, &handed).unwrap(), bytes);
    assert_eq!(glb(&scene, &Options::default()).unwrap(), without);

    let doc = document(&bytes);
    assert_eq!(doc["extensionsUsed"], json!(["KHR_lights_punctual"]));
    assert!(doc.get("extensionsRequired").is_none());
    let lights = doc["extensions"]["KHR_lights_punctual"]["lights"]
        .as_array()
        .unwrap();
    assert_eq!(
        lights[..],
        [json!({"name":"low-sun","type":"directional","color":[1.0,0.5,0.25],"intensity":4.5})]
    );

    let nodes = doc["nodes"].as_array().unwrap();
    let root_index = doc["scenes"][0]["nodes"][0].as_u64().unwrap() as usize;
    let root = &nodes[root_index];
    let (index, node) = nodes
        .iter()
        .enumerate()
        .find(|(_, node)| node.get("extensions").is_some())
        .expect("a light node");
    assert_eq!(node["name"], "low-sun");
    assert_eq!(node["extensions"]["KHR_lights_punctual"]["light"], 0);
    assert!(node.get("mesh").is_none());
    assert!(
        root["children"].as_array().unwrap().contains(&json!(index)),
        "the light is placed in the domain frame, under the root"
    );
    // A punctual light shines along its node's -Z. In the world the file describes (Y-up), that
    // must be the recorded direction reversed, with the domain's (x, y, z) at glTF's (x, z, -y).
    let world = multiply(quaternion(&root["rotation"]), quaternion(&node["rotation"]));
    let travel = rotate(world, [0.0, 0.0, -1.0]);
    let [x, y, z] = lighting.lights[0].direction;
    for (actual, expected) in travel.iter().zip([-x, -z, y]) {
        assert!((actual - expected).abs() < 1e-9, "{travel:?}");
    }
}

#[test]
fn the_whole_record_round_trips_through_the_extras() {
    let mut scene = scene();
    let lighting = record();
    scene.manifest.lighting = Some(lighting.clone());
    let doc = document(&glb(&scene, &Options::default()).unwrap());
    let extras = &doc["extras"]["superspec"]["lighting"];
    assert_eq!(from_json(&extras.to_string()), Ok(lighting.clone()));
    assert_eq!(extras["toneMapping"], "neutral");
    // A record naming no style is photoreal, and publishes none.
    assert!(doc["extras"]["superspec"].get("style").is_none());
    // The record a project document carries is the one the export is handed.
    let project = json!({"schemaVersion": 1, "lighting": extras});
    assert_eq!(project_lighting(&project), Ok(Some(lighting)));
}

#[test]
fn the_scene_s_style_is_published_beside_its_record() {
    let mut scene = scene();
    scene.manifest.lighting = Some(record());
    let mut explicit = superspec_types::style::Style::photoreal();
    explicit.shadow.darkness = 0.5;
    scene.manifest.style = Some(explicit);
    let doc = document(&glb(&scene, &Options::default()).unwrap());
    let superspec = &doc["extras"]["superspec"];
    assert!(superspec["lighting"]["lights"][0].get("shadow").is_none());
    assert_eq!(superspec["style"]["shadow"]["look"], "physical");
    assert_eq!(superspec["style"]["shadow"]["darkness"], 0.5);
    scene.manifest.style = None;
    // A named style must be resolved by the host, which hands it over.
    let mut named = record();
    named.style = Some("@standard/illustration".into());
    scene.manifest.lighting = Some(named);
    assert!(
        glb(&scene, &Options::default())
            .unwrap_err()
            .contains("@standard/illustration")
    );
    let mut style: superspec_types::style::Style = serde_json::from_value(json!({
        "version": 1, "camera": {"grassBlur": {"radiusPixels": 0.8, "patch": "lawn"}}
    }))
    .unwrap();
    style.edges.outline = true;
    let options = Options {
        style: Some(&style),
        ..Options::default()
    };
    let doc = document(&glb(&scene, &options).unwrap());
    let published = &doc["extras"]["superspec"]["style"];
    assert_eq!(published["edges"]["outline"], true);
    assert!(published.get("camera").is_none());
    assert_eq!(style.camera.unwrap().grass_blur.unwrap().radius_pixels, 0.8);
}

#[test]
fn a_record_without_lights_and_a_collision_export_carry_no_punctual_light() {
    let mut scene = scene();
    let mut dark = record();
    dark.lights.clear();
    scene.manifest.lighting = Some(dark);
    let doc = document(&glb(&scene, &Options::default()).unwrap());
    assert!(doc.get("extensions").is_none());
    assert_eq!(doc["extras"]["superspec"]["lighting"]["lights"], json!([]));

    scene.manifest.lighting = Some(record());
    let collision = Options {
        purpose: Purpose::Collision,
        ..Options::default()
    };
    let doc = document(&glb(&scene, &collision).unwrap());
    assert!(doc.get("extensions").is_none());
    assert!(doc["extras"]["superspec"].get("lighting").is_none());
}
