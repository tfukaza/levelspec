//! Multi-model, multi-material projects: models compose under their own identities, and each
//! material bakes onto its own meshes through the same `build_project` preview and export use.
use std::{collections::BTreeMap, path::PathBuf, sync::Arc};
use superspec_engine::{
    Session,
    authoring::{MaterialAssignment, ModelSource, Project},
};

/// The standard library directory, which holds the images recipes name as `textures/...`.
fn examples() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src/materialspec/assets")
}

/// A shipped module's source by the key recipes import it with.
fn read(name: &str) -> String {
    superspec_catalog::text(name)
        .unwrap_or_else(|| panic!("no library module {name}"))
        .to_owned()
}

/// A recipe whose base channels are the given TypeScript object members.
fn solid(channels: &str) -> String {
    format!(
        "import {{ defineMaterial, vec3 }} from \"@superspec/material/v1\";\nexport default defineMaterial({{ base: {{ {channels} }} }});\n"
    )
}

fn asset(name: &str) -> Result<Arc<[u8]>, String> {
    let path = match name.strip_prefix("superspec-material:") {
        Some(catalog) => PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("src/materialspec/assets/images")
            .join(catalog),
        None => examples().join(name),
    };
    std::fs::read(&path)
        .map(Arc::from)
        .map_err(|e| format!("{name}: {e}"))
}

/// Two small AML scenes that both name an element `wall`.
fn models() -> Vec<ModelSource> {
    let scene = |id: &str, boxes: &str| ModelSource {
        id: id.into(),
        kind: "aml".into(),
        source: Some(format!(
            r##"<architecture version="1" id="{id}"><material id="plain" color="#888888"/>{boxes}</architecture>"##
        )),
        name: None,
        ..ModelSource::default()
    };
    vec![
        scene(
            "yard",
            r#"<box id="wall" width="0.8" depth="0.2" height="0.6" material="plain"/><box id="slab" position="0 0.6 0" width="0.8" depth="0.6" height="0.1" material="plain"/>"#,
        ),
        scene(
            "steel",
            r#"<box id="wall" position="1.2 0 0" width="0.3" depth="0.2" height="0.25" material="plain"/>"#,
        ),
    ]
}

fn project(materials: Vec<MaterialAssignment>) -> Project {
    let modules: BTreeMap<String, String> = [
        "@standard/modules/noise.material.ts",
        "@standard/concrete/weathered.material.ts",
        "@standard/metal/rusted-steel.material.ts",
        "@standard/metal/painted.material.ts",
        "@standard/modules/common.material.ts",
    ]
    .into_iter()
    .map(|name| (name.to_owned(), read(name)))
    .collect();
    Project {
        schema_version: 1,
        kind: "material".into(),
        entry: "@standard/concrete/weathered.material.ts".into(),
        modules,
        resolution: 64,
        mapping: superspec_engine::authoring::Mapping::World,
        models: models(),
        materials,
        ..Project::default()
    }
}

fn assign(id: &str, entry: &str, meshes: &[&str]) -> MaterialAssignment {
    MaterialAssignment {
        id: id.into(),
        entry: entry.into(),
        meshes: meshes.iter().map(|mesh| (*mesh).to_owned()).collect(),
        ..MaterialAssignment::default()
    }
}

fn build(project: &Project) -> Result<superspec_engine::authoring::ProjectOutput, String> {
    Session::default()
        .build_project(project, 1, &asset, &|| false)
        .map_err(|errors| {
            errors
                .iter()
                .map(|e| e.message.clone())
                .collect::<Vec<_>>()
                .join("; ")
        })
}

/// The diagnostics of a project expected to fail.
fn failure(project: &Project) -> String {
    match build(project) {
        Ok(_) => panic!("the project should be rejected"),
        Err(message) => message,
    }
}

#[test]
fn recipe_renditions_follow_project_policy_and_allow_an_explicit_project_override() {
    let source = solid("baseColor: vec3(0.5)").replace("base:", "lods: [{resolution: 16}], base:");
    let mut project = Project {
        entry: "paint.material.ts".into(),
        modules: BTreeMap::from([("paint.material.ts".into(), source.clone())]),
        resolution: 32,
        ..Project::default()
    };
    let scene = build(&project).unwrap().scene(1).unwrap();
    let level = &scene.manifest.materials[0].lods[0];
    assert_eq!((level.screen_coverage, level.distance), (None, None));
    assert_ne!(scene.manifest.materials[0].texture, level.material.texture);
    project.material_lods.insert(project.entry.clone(), vec![]);
    assert!(
        build(&project)
            .unwrap()
            .scene(1)
            .unwrap()
            .manifest
            .materials[0]
            .lods
            .is_empty()
    );
    project.material_lods.clear();
    let set_source = |project: &mut Project, value: &str| {
        project.modules.insert(
            project.entry.clone(),
            source.replace("{resolution: 16}", value),
        );
    };
    set_source(&mut project, "{distance: 4, resolution: 16}");
    assert_eq!(
        build(&project)
            .unwrap()
            .scene(1)
            .unwrap()
            .manifest
            .materials[0]
            .lods[0]
            .distance,
        Some(4.)
    );
    set_source(&mut project, "{distance: 4}, {distance: 3}");
    assert!(failure(&project).contains("distance"));
    set_source(&mut project, &["{resolution: 16}"; 9].join(","));
    assert!(failure(&project).contains("LOD8"));

    set_source(&mut project, "{resolution: 128}, {resolution: 64}");
    let small = build(&project).unwrap().scene(1).unwrap();
    let levels = &small.manifest.materials[0].lods;
    assert_eq!(levels.len(), 2);
    assert_ne!(levels[0].material.id, levels[1].material.id);
    assert_eq!(levels[0].material.texture, levels[1].material.texture);

    project.entry = "concrete/paint.material.ts".into();
    project.modules = BTreeMap::from([
        (
            project.entry.clone(),
            source.replace(
                "{resolution: 16}",
                "{entry: './distant.material.ts', distance: 18}",
            ),
        ),
        (
            "concrete/distant.material.ts".into(),
            solid("baseColor: vec3(0.3), roughness: 0.9"),
        ),
    ]);
    let alternate = build(&project).unwrap().scene(1).unwrap();
    assert_eq!(alternate.manifest.materials[0].lods[0].distance, Some(18.));
}

#[test]
fn authored_material_lods_keep_the_receiver_and_deliver_the_lower_recipe() {
    let mut project = Project {
        entry: "paint.material.ts".into(),
        modules: BTreeMap::from([
            (
                "paint.material.ts".into(),
                solid("baseColor: vec3(0.8, 0.1, 0.1), roughness: 0.25"),
            ),
            (
                "distant.material.ts".into(),
                solid("baseColor: vec3(0.1, 0.2, 0.6), roughness: 0.8"),
            ),
        ]),
        resolution: 32,
        ..Project::default()
    };
    let before = build(&project).unwrap().scene(1).unwrap();
    project.material_lods = serde_json::from_value(serde_json::json!({
        "paint.material.ts":[{"screenCoverage":0.2,"entry":"distant.material.ts","resolution":16}]
    }))
    .unwrap();
    let after = build(&project).unwrap().scene(1).unwrap();
    assert_eq!(before.positions, after.positions);
    assert_eq!(before.indices, after.indices);
    assert_eq!(before.uvs, after.uvs);
    let main = &after.manifest.materials[0];
    let level = &main.lods[0];
    assert_eq!(level.screen_coverage, Some(0.2));
    assert_ne!(main.texture, level.material.texture);
    assert!(level.material.lods.is_empty());
    assert!(
        main.companions()
            .contains(&level.material.texture.as_deref().unwrap())
    );
    let image = after
        .manifest
        .assets
        .iter()
        .find(|a| Some(&a.id) == level.material.texture.as_ref())
        .unwrap();
    let bytes = &after.asset_bytes[image.byte_start..image.byte_start + image.byte_length];
    let decoded = superspec_codec::image::decode(bytes).unwrap();
    assert_eq!(decoded.width.max(decoded.height), 16);
    project.material_lods.get_mut("paint.material.ts").unwrap()[0].entry =
        Some("missing.material.ts".into());
    assert!(failure(&project).contains("missing.material.ts"));
    project.material_lods.get_mut("paint.material.ts").unwrap()[0].screen_coverage = Some(0.);
    assert!(failure(&project).contains("screenCoverage"));
}

#[test]
fn material_lod_overrides_only_the_named_layers_on_matching_slots() {
    use serde_json::json;
    let base = "paint.material.ts";
    let grime = "grime.material.ts";
    let mut coated = assign("coated", base, &["yard/wall"]);
    coated.layers = serde_json::from_value(json!([
        {"entry":grime, "seed":71, "parameters":{"amount":0.18,"shade":0.4}, "follow":{"source":"sill"}},
        {"entry":"dust.material.ts", "seed":19}
    ]))
    .unwrap();
    let plain = assign("plain", base, &["yard/slab"]);
    let mut project = Project {
        schema_version: 1,
        kind: "material".into(),
        entry: base.into(),
        modules: BTreeMap::from([
            (base.into(), solid("baseColor: vec3(0.5)")),
            (
                grime.into(),
                r#"import { defineLayer, featureDistance, mul, param, seed, sub, surface, valueNoise, vec3 } from "@superspec/material/v1";
const amount = param.scalar({default: 0.25, range: [0, 1]});
const shade = param.scalar({default: 0.1, range: [0, 1]});
const reach = sub(1, featureDistance("source", 0.5));
export default defineLayer({coverage:mul(mul(amount, reach), valueNoise(mul(surface, 6), seed("mask"))), baseColor:vec3(shade, 0.03, 0.04)});"#.into(),
            ),
            (
                "dust.material.ts".into(),
                r#"import { defineLayer, vec3 } from "@superspec/material/v1";
export default defineLayer({coverage:0.27, baseColor:vec3(0.15, 0.11, 0.08)});"#.into(),
            ),
        ]),
        resolution: 32,
        models: models(),
        materials: vec![coated, plain],
        features: serde_json::from_value(
            json!({"yard/wall":[{"name":"sill","points":[[0.1,0.0,0.2],[0.7,0.0,0.2]]}]}),
        )
        .unwrap(),
        ..Project::default()
    };
    let baseline = build(&project).unwrap().scene(1).unwrap();
    let mut expected = project.clone();
    expected.materials[0].layers[0]
        .parameters
        .insert("amount".into(), json!(0.82));
    let expected = build(&expected).unwrap().scene(1).unwrap();
    project.material_lods = serde_json::from_value(json!({
        (base): [{"screenCoverage":0.26, "layerParameters": {(grime): {"amount":0.82}}}]
    }))
    .unwrap();
    project.kind = "geometry".into();
    let after = build(&project).unwrap().scene(1).unwrap();
    let material_of = |scene: &superspec_model::Scene, id: &str| {
        let manifest = &scene.manifest;
        let mesh = manifest.meshes.iter().find(|mesh| mesh.id == id).unwrap();
        manifest
            .materials
            .iter()
            .find(|material| Some(&material.id) == mesh.material.as_ref())
            .unwrap()
            .clone()
    };
    let wall = material_of(&after, "yard/wall");
    let baseline_wall = material_of(&baseline, "yard/wall");
    assert_eq!(wall.texture, baseline_wall.texture);
    assert_eq!(wall.lods.len(), 1);
    assert_eq!(wall.lods[0].screen_coverage, Some(0.26));
    let lower = &wall.lods[0].material;
    assert_ne!(lower.texture, wall.texture);
    assert_eq!(**lower, material_of(&expected, "yard/wall"));
    assert_eq!(
        material_of(&after, "yard/slab"),
        material_of(&baseline, "yard/slab")
    );
    assert_eq!(after.uvs, baseline.uvs);
    assert_eq!(after.positions, baseline.positions);
}

fn mesh_ids(project: &Project) -> Vec<String> {
    let output = build(&Project {
        materials: vec![],
        ..project.clone()
    })
    .unwrap();
    output.metadata["meshes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn models_compose_under_their_own_identities() {
    let ids = mesh_ids(&project(vec![]));
    assert!(ids.iter().any(|id| id.starts_with("yard/")), "{ids:?}");
    assert!(ids.iter().any(|id| id.starts_with("steel/")), "{ids:?}");
    // Both scenes name an element `wall`; the prefixes keep their meshes apart.
    let walls: Vec<_> = ids.iter().filter(|id| id.ends_with("/wall")).collect();
    assert_eq!(walls.len(), 2, "{ids:?}");
}

#[test]
fn world_places_two_independent_item_chains_with_their_authored_finish() {
    use serde_json::json;
    let definition = json!({"format":"studiospec-geometry","version":1,"id":"pipe",
    "parameters":{"segments":{"type":"integer","role":"geometry","default":16,"min":3,"max":32}},
    "parts": [{"id":"pipe","generator": {"kind":"pipe","length":1,"radius":0.12,"segments":{"parameter":"segments"},"capped":true}}],
    "slots":{"surface":{"entry":"paint.material.ts","parameters":{},"seed":1}},
    "lods":[{"distance":12,"parameters":{"segments":6}}],"collision":"mesh","attachments":[{"name":"start","position":[0,0,0],"direction":[0,0,-1]},{"name":"end","position":[0,0,1],"direction":[0,0,1]}]
    });
    let project: Project = serde_json::from_value(json!({
        "schemaVersion":1,"kind":"world","entry":"scene.aml","resolution":32,
        "modules":{"scene.aml":"<architecture version=\"1\" id=\"room\"><box id=\"slab\" width=\"4\" height=\"0.2\" depth=\"2\"/></architecture>",
            "pipe.geometry.json":definition.to_string(),
            "paint.material.ts":solid("baseColor: vec3(0.2, 0.5, 0.3)"),
            "far.material.ts":solid("baseColor: vec3(0.1, 0.3, 0.2)")},
        "world":{"items":[{"id":"left","entry":"pipe.geometry.json"},{"id":"right","entry":"pipe.geometry.json",
            "transform":[[1,0,0],[0,1,0],[0,0,1],[3,0,0]]}],
            "materialLods":{"paint.material.ts":[{"screenCoverage":0.2,"entry":"far.material.ts"}]}}
    })).unwrap();
    let scene = build(&project).unwrap().scene(1).unwrap();
    assert_eq!(scene.manifest.geometry_lods.len(), 2);
    for owner in ["item/left/", "item/right/"] {
        let group = scene
            .manifest
            .geometry_lods
            .iter()
            .find(|g| g.id.starts_with(owner))
            .unwrap();
        for (i, level) in group.levels.iter().enumerate() {
            for id in &level.meshes {
                assert!(id.starts_with(owner));
                let mesh = scene
                    .manifest
                    .meshes
                    .iter()
                    .find(|mesh| &mesh.id == id)
                    .unwrap();
                assert_eq!(scene.manifest.colliders.contains(id), i == 0);
                let material = scene
                    .manifest
                    .materials
                    .iter()
                    .find(|m| Some(&m.id) == mesh.material.as_ref())
                    .unwrap();
                assert_eq!(material.lods.len(), 1);
            }
        }
    }
}

#[test]
fn each_material_bakes_onto_its_own_meshes() {
    let base = project(vec![]);
    let ids = mesh_ids(&base);
    let yard: Vec<&str> = ids
        .iter()
        .filter(|id| id.starts_with("yard/"))
        .map(String::as_str)
        .collect();
    let steel: Vec<&str> = ids
        .iter()
        .filter(|id| id.starts_with("steel/"))
        .map(String::as_str)
        .collect();
    let project = project(vec![
        assign(
            "concrete",
            "@standard/concrete/weathered.material.ts",
            &yard,
        ),
        assign("rust", "@standard/metal/rusted-steel.material.ts", &steel),
        assign("spare", "@standard/metal/painted.material.ts", &[]),
    ]);
    let output = build(&project).unwrap();
    let scene = output.scene(1).unwrap();
    let material_of = |id: &str| {
        scene
            .manifest
            .meshes
            .iter()
            .find(|mesh| mesh.id == id)
            .unwrap()
            .material
            .clone()
            .unwrap()
    };
    let concrete: std::collections::BTreeSet<_> = yard.iter().map(|id| material_of(id)).collect();
    let rust: std::collections::BTreeSet<_> = steel.iter().map(|id| material_of(id)).collect();
    assert!(
        concrete
            .iter()
            .chain(&rust)
            .all(|m| m.starts_with("studio/material/")),
        "{concrete:?} {rust:?}"
    );
    assert!(
        concrete.is_disjoint(&rust),
        "different materials bake different maps"
    );
    // Every material reports its parameters, including one not yet applied to a mesh.
    let materials = output.metadata["materials"].as_object().unwrap();
    assert_eq!(materials.len(), 3);
    for (id, parameter) in [
        ("concrete", "chipAmount"),
        ("rust", "edgeRust"),
        ("spare", "damage"),
    ] {
        let names: Vec<_> = materials[id]["parameters"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| p["name"].as_str().unwrap())
            .collect();
        assert!(names.contains(&parameter), "{id}: {names:?}");
    }
    // The same inputs build the same scene.
    let again = build(&project).unwrap().scene(1).unwrap();
    assert_eq!(again.packet(), scene.packet());
}

#[test]
fn invalid_assignments_and_models_are_reported() {
    let ids = mesh_ids(&project(vec![]));
    let first = ids[0].as_str();
    let twice = failure(&project(vec![
        assign("a", "@standard/concrete/weathered.material.ts", &[first]),
        assign("b", "@standard/metal/rusted-steel.material.ts", &[first]),
    ]));
    assert!(twice.contains("more than one material"), "{twice}");
    let unknown = failure(&project(vec![assign(
        "a",
        "@standard/concrete/weathered.material.ts",
        &["yard/missing"],
    )]));
    assert!(unknown.contains("not a visible mesh"), "{unknown}");
    let missing = failure(&project(vec![assign("a", "nowhere.material.ts", &[])]));
    assert!(missing.contains("missing module"), "{missing}");
    let mut duplicate = project(vec![]);
    duplicate.models[1].id = "yard".into();
    assert!(failure(&duplicate).contains("unique"));
    let mut slashed = project(vec![]);
    slashed.models[0].id = "a/b".into();
    assert!(failure(&slashed).contains("unique"));
}

/// A slab with a block on it, or `gap` meters above it, as one AML model.
fn pile(gap: f64) -> Project {
    let compose = |z: f64| Project {
        models: vec![ModelSource {
            id: "pile".into(),
            kind: "aml".into(),
            source: Some(format!(
                r##"<architecture version="1" id="pile"><material id="plain" color="#808080"/><box id="slab" width="1" depth="1" height="0.2" material="plain"/><box id="block" position="0 0 {z}" width="0.4" depth="0.4" height="0.3" material="plain"/></architecture>"##
            )),
            name: None,
            ..ModelSource::default()
        }],
        ..project(vec![])
    };
    // Measure where AML places the boxes rather than assume center or base positioning.
    let scene = build(&compose(0.2)).unwrap().scene(1).unwrap();
    let bounds = |id: &str| {
        scene
            .manifest
            .meshes
            .iter()
            .find(|mesh| mesh.id == id)
            .unwrap()
            .bounds
    };
    let lift = bounds("pile/slab")[1][2] - bounds("pile/block")[0][2] + gap;
    let mut project = compose(0.2 + lift);
    project.modules.insert(
        "contact.material.ts".into(),
        r#"import { clamp, creaseDistance, defineMaterial, mul, vec3 } from "@superspec/material/v1";
const d = creaseDistance("contact", 0, 0.05);
export default defineMaterial({ base: { baseColor: vec3(clamp(mul(d, 20), 0, 1)) } });
"#
        .into(),
    );
    project.materials = vec![assign("contact", "contact.material.ts", &["pile/block"])];
    project
}

/// The darkest and lightest baked base color bytes of a mesh.
fn color_range(output: &superspec_engine::authoring::ProjectOutput, mesh: &str) -> (u8, u8) {
    let scene = output.scene(1).unwrap();
    let material = scene
        .manifest
        .meshes
        .iter()
        .find(|m| m.id == mesh)
        .unwrap()
        .material
        .clone()
        .unwrap();
    let texture = scene
        .manifest
        .materials
        .iter()
        .find(|m| m.id == material)
        .unwrap()
        .texture
        .clone()
        .unwrap();
    let asset = scene
        .manifest
        .assets
        .iter()
        .find(|a| a.id == texture)
        .unwrap();
    let image = superspec_codec::image::decode(
        &scene.asset_bytes[asset.byte_start..asset.byte_start + asset.byte_length],
    )
    .unwrap();
    let reds: Vec<u8> = image
        .rgba
        .chunks_exact(4)
        .filter(|t| t[3] > 0)
        .map(|t| t[0])
        .collect();
    (*reds.iter().min().unwrap(), *reds.iter().max().unwrap())
}

#[test]
fn edges_resting_on_another_surface_are_contacts() {
    // Resting: the block's base edges touch the slab, so texels there are near zero distance.
    let (darkest, lightest) = color_range(&build(&pile(0.)).unwrap(), "pile/block");
    assert!(
        darkest < 40,
        "contact distance reaches zero at the base ({darkest})"
    );
    assert_eq!(lightest, 255, "faces away from the base stay at the limit");
    // Lifted 10 cm: no edge touches another surface.
    let (darkest, _) = color_range(&build(&pile(0.1)).unwrap(), "pile/block");
    assert_eq!(darkest, 255, "no contact without touching");
}

/// The same pile as a version 1 project: one material on one target mesh of an AML base scene.
fn single_material_pile(gap: f64) -> Project {
    let scene = pile(gap);
    Project {
        schema_version: 1,
        entry: "contact.material.ts".into(),
        base: superspec_engine::authoring::Base {
            kind: "aml".into(),
            source: scene.models[0].source.clone(),
            name: None,
        },
        target: superspec_engine::authoring::Target {
            mesh: Some("block".into()),
            enabled: true,
            ..superspec_engine::authoring::Target::default()
        },
        models: vec![],
        materials: vec![],
        ..scene
    }
}

#[test]
fn single_material_projects_see_contacts_too() {
    let (darkest, lightest) = color_range(&build(&single_material_pile(0.)).unwrap(), "block");
    assert!(darkest < 40, "contact at the base ({darkest})");
    assert_eq!(lightest, 255);
    let (darkest, _) = color_range(&build(&single_material_pile(0.1)).unwrap(), "block");
    assert_eq!(darkest, 255, "no contact without touching");
}

/// One build of a distributing session reports every large bake of the project, and the build
/// repeated with those rows equals an undistributed one.
#[test]
fn one_build_reports_every_bake_other_sessions_can_share() {
    let project = Project {
        resolution: 128,
        ..project(vec![
            assign(
                "concrete",
                "@standard/concrete/weathered.material.ts",
                &["yard/wall"],
            ),
            assign(
                "rust",
                "@standard/metal/rusted-steel.material.ts",
                &["steel/wall"],
            ),
        ])
    };
    let whole = build(&project).unwrap().scene(1).unwrap();
    let mut session = Session::default();
    session.distribute_bakes(true);
    let stopped = session
        .build_project(&project, 1, &asset, &|| false)
        .err()
        .expect("the bakes are handed out");
    assert!(
        stopped.iter().all(|d| d.code == "BAKE_PENDING"),
        "{stopped:?}"
    );
    let mut entries = Vec::new();
    while let Some(pending) = session.take_pending_bake() {
        entries.push(pending.request.entry.clone());
        for index in 0..2 {
            let share = Session::default()
                .bake_share(&pending, index, 2, &asset, &|| false)
                .unwrap_or_else(|e| panic!("{e:?}"));
            session.provide_bake_share(&share).unwrap();
        }
    }
    assert_eq!(
        entries,
        [
            "@standard/concrete/weathered.material.ts",
            "@standard/metal/rusted-steel.material.ts"
        ]
    );
    let distributed = session
        .build_project(&project, 2, &asset, &|| false)
        .unwrap_or_else(|e| panic!("{e:?}"));
    assert!(session.take_pending_bake().is_none());
    let distributed = distributed.scene(1).unwrap();
    assert_eq!(distributed.asset_bytes, whole.asset_bytes);
    assert_eq!(distributed.positions, whole.positions);
    assert_eq!(distributed.uvs, whole.uvs);
}

/// Variants of one recipe keep one decoded copy of the images they sample: a scene of many
/// parameter sets stays inside the session's cache instead of evicting its own bakes.
#[test]
fn material_variants_fit_the_session_cache_together() {
    let variant = |index: usize| MaterialAssignment {
        parameters: [(
            "chipAmount".to_owned(),
            serde_json::json!(0.1 + index as f64 * 0.05),
        )]
        .into_iter()
        .collect(),
        ..assign(
            &format!("concrete-{index}"),
            "@standard/concrete/weathered.material.ts",
            &[],
        )
    };
    let mut materials: Vec<MaterialAssignment> = (0..8).map(variant).collect();
    materials[0].meshes = vec!["yard/wall".into()];
    materials[7].meshes = vec!["yard/slab".into()];
    let project = Project {
        resolution: 128,
        ..project(materials)
    };
    let mut session = Session::default();
    session.distribute_bakes(true);
    session
        .build_project(&project, 1, &asset, &|| false)
        .err()
        .expect("the bakes are handed out");
    let mut handed = 0;
    while let Some(pending) = session.take_pending_bake() {
        handed += 1;
        let share = Session::default()
            .bake_share(&pending, 0, 1, &asset, &|| false)
            .unwrap_or_else(|e| panic!("{e:?}"));
        session.provide_bake_share(&share).unwrap();
    }
    assert_eq!(handed, 2);
    // Both bakes are still held after the second build, so nothing is handed out again.
    session
        .build_project(&project, 2, &asset, &|| false)
        .unwrap_or_else(|e| panic!("{e:?}"));
    assert!(session.take_pending_bake().is_none());
    session
        .build_project(&project, 3, &asset, &|| false)
        .unwrap_or_else(|e| panic!("{e:?}"));
    assert!(session.take_pending_bake().is_none());
}
