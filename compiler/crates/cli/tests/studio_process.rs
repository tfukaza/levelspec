use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{
    fs,
    path::Path,
    process::{Command, Output},
};

fn run(command: &str, source: &Path, options: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_superspec-studio"))
        .arg(command)
        .arg(source)
        .args(options)
        .env("PATH", "")
        .output()
        .unwrap()
}

fn succeeded(output: &Output) {
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(output.stderr.is_empty());
}

/// The JSON document and binary chunk of a GLB.
fn glb_parts(bytes: &[u8]) -> (Value, &[u8]) {
    assert_eq!(&bytes[..4], b"glTF");
    let length = u32::from_le_bytes(bytes[12..16].try_into().unwrap()) as usize;
    (
        serde_json::from_slice(&bytes[20..20 + length]).unwrap(),
        &bytes[28 + length..],
    )
}

/// Every embedded image of a GLB, decoded, in image order.
fn glb_pixels(bytes: &[u8]) -> Vec<Vec<u8>> {
    let (document, binary) = glb_parts(bytes);
    document["images"]
        .as_array()
        .unwrap()
        .iter()
        .map(|image| {
            let view = &document["bufferViews"][image["bufferView"].as_u64().unwrap() as usize];
            let start = view["byteOffset"].as_u64().unwrap_or(0) as usize;
            let length = view["byteLength"].as_u64().unwrap() as usize;
            superspec_codec::image::decode(&binary[start..start + length])
                .unwrap()
                .rgba
        })
        .collect()
}

fn manifest(packet: &[u8]) -> Value {
    assert_eq!(&packet[..4], b"LSP1");
    let length = u32::from_le_bytes(packet[4..8].try_into().unwrap()) as usize;
    serde_json::from_slice(&packet[8..8 + length]).unwrap()
}

#[test]
fn composed_collision_exports_only_the_authored_gameplay_shapes() {
    let temp = tempfile::tempdir().unwrap();
    let mut tree: Value = serde_json::from_str(include_str!(
        "../../engine/src/treespec/fixtures/trees/courtyard-photographic.tree.json"
    ))
    .unwrap();
    tree.as_object_mut().unwrap().remove("appearance");
    tree["collision"] = json!({"center":[0,0,1],"size":[0.5,1,2]});
    let tree_path = temp.path().join("park.tree.json");
    fs::write(&tree_path, tree.to_string()).unwrap();
    let standalone = run("collision", &tree_path, &[]);
    succeeded(&standalone);
    let standalone = glb_parts(&standalone.stdout).0;
    assert_eq!(standalone["meshes"].as_array().unwrap().len(), 1);

    let aml = r#"<architecture version="1" id="editable-collision">
      <building id="auto" width="8" depth="6"/>
      <building id="custom" width="8" depth="6" position="20 10 0" rotation="0 0 90">
        <collision-box id="left" position="0 1 0" width="1" depth="2" height="3"/>
        <collision-box id="right" position="4 1 0" width="1" depth="2" height="3"/>
      </building>
      <foliage id="tree" src="park.tree.json" visible="false" collidable="true" position="42 3 1" rotation="0 0 90" scale="2 1 1"/>
      <foliage id="old-hidden-tree" src="omitted.tree.json" visible="false"/>
    </architecture>"#;
    let project = json!({
        "schemaVersion": 1, "kind": "world", "entry": "scene.aml", "parameters": {}, "seed": 0, "resolution": 16,
        "inspection": "final", "mapping": "object", "domain": [1, 1], "base": {"kind": "swatch"},
        "target": {"scope": "mesh", "enabled": false},
        "modules": {
            "scene.aml": aml,
            "prop.geometry.json": json!({
                "format": "studiospec-geometry", "version": 1, "id": "prop",
                "collision": {"kind": "box", "center": [0,0,0.5], "size": [0.5,0.5,1]},
                "parts": [{"id": "body", "generator": {"kind": "box", "size": [1,1,2]}}]
            }).to_string()
        },
        "assets": {"park.tree.json": STANDARD.encode(tree.to_string())},
        "world": {"items": [{"id": "tool", "entry": "prop.geometry.json", "transform": [[1,0,0],[0,1,0],[0,0,1],[40,0,0]]}]}
    });
    let project_path = temp.path().join("world.studio.json");
    fs::write(&project_path, project.to_string()).unwrap();

    let packet = run("scene", &project_path, &[]);
    succeeded(&packet);
    let scene = manifest(&packet.stdout);
    let colliders = scene["colliders"].as_array().unwrap();
    assert_eq!(colliders.len(), 5, "{colliders:?}");
    let meshes = scene["meshes"].as_array().unwrap();
    let collider = |owner: &str| {
        meshes
            .iter()
            .find(|mesh| mesh["objectId"] == owner && colliders.contains(&mesh["id"]))
            .unwrap_or_else(|| panic!("Missing collider for {owner}: {colliders:?}"))
    };
    for (owner, bounds) in [
        ("auto/body", json!([[0, 0, 0], [8, 6, 3.6]])),
        ("custom/collision/left", json!([[17, 10, 0], [19, 11, 3]])),
        ("custom/collision/right", json!([[17, 14, 0], [19, 15, 3]])),
        ("tree", json!([[41.5, 2.5, 1], [42.5, 3.5, 3]])),
        ("item/tool", json!([[39.75, -0.25, 0], [40.25, 0.25, 1]])),
    ] {
        let mesh = collider(owner);
        assert_eq!(mesh["visible"], false);
        assert_eq!(mesh["indexCount"], 36);
        for (actual, expected) in mesh["bounds"]
            .as_array()
            .unwrap()
            .iter()
            .zip(bounds.as_array().unwrap())
        {
            for (actual, expected) in actual
                .as_array()
                .unwrap()
                .iter()
                .zip(expected.as_array().unwrap())
            {
                assert!(
                    (actual.as_f64().unwrap() - expected.as_f64().unwrap()).abs() < 1e-5,
                    "{owner} {:?}",
                    mesh["bounds"]
                );
            }
        }
    }
    assert!(
        meshes
            .iter()
            .any(|mesh| mesh["objectId"] == "custom/body" && mesh["visible"] == true)
    );
    assert!(!superspec_engine::validation::ray_blocked(
        &superspec_engine::compile_collision_with_assets(aml, 0, &|_| Ok(tree
            .to_string()
            .into_bytes()))
        .unwrap(),
        [16., 12., 1.],
        [20., 12., 1.]
    ));
    let collision = run("collision", &project_path, &[]);
    succeeded(&collision);
    let (document, _) = glb_parts(&collision.stdout);
    assert_eq!(document["extras"]["superspec"]["purpose"], "collision");
    assert_eq!(
        document["meshes"].as_array().unwrap().len(),
        colliders.len()
    );
    assert!(
        document
            .get("images")
            .and_then(Value::as_array)
            .is_none_or(Vec::is_empty)
    );
}

#[test]
fn raw_modules_parameters_and_item_definitions_use_the_native_authoring_engine() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("main.material.ts");
    fs::write(
        &source,
        r#"import { defineMaterial, param, vec3 } from "@superspec/material/v1";
import { finish } from "./common.material";
const tint = param.vec3({ default: vec3(0.2, 0.3, 0.4) });
export default defineMaterial({ base: { baseColor: finish(tint), roughness: 0.7 } });
"#,
    )
    .unwrap();
    fs::write(
        temp.path().join("common.material.ts"),
        r#"import { mul, type Vec3 } from "@superspec/material/v1";
export const finish = (color: Vec3): Vec3 => mul(color, 0.5);
"#,
    )
    .unwrap();
    let parameters = temp.path().join("values.json");
    fs::write(&parameters, r#"{"tint":[0.8,0.2,0.1]}"#).unwrap();
    let first = run("scene", &source, &["--resolution", "16"]);
    succeeded(&first);
    let changed = run(
        "scene",
        &source,
        &[
            "--resolution",
            "16",
            "--parameters",
            parameters.to_str().unwrap(),
        ],
    );
    succeeded(&changed);
    assert_ne!(
        first.stdout, changed.stdout,
        "supplied parameters affect actual encoded material bytes"
    );
    let scene = manifest(&changed.stdout);
    assert!(scene["success"].as_bool().unwrap());
    assert!(!scene["assets"].as_array().unwrap().is_empty());
    let glb = run("glb", &source, &["--resolution", "16"]);
    succeeded(&glb);
    assert_eq!(&glb.stdout[..4], b"glTF");
    assert_eq!(
        u32::from_le_bytes(glb.stdout[8..12].try_into().unwrap()) as usize,
        glb.stdout.len()
    );
    let report = run("check", &source, &["--resolution", "16"]);
    succeeded(&report);
    let report: Value = serde_json::from_slice(&report.stdout).unwrap();
    assert_eq!(
        report["metadata"]["dependencies"],
        json!(["common.material.ts"])
    );

    let item = temp.path().join("pipe.geometry.json");
    fs::write(&item, json!({"format":"studiospec-geometry","version":1,"id":"pipe","parameters":{},
        "parts": [{"id":"pipe","generator": {"kind":"pipe","length":2,"radius":0.1,"wallThickness":0.01,"segments":8,"capped":true}}],
        "slots":{"surface":{"entry":"main.material.ts","parameters":{},"seed":0}},"collision":"mesh","attachments":[{"name":"start","position":[0,0,0],"direction":[0,0,-1]},{"name":"end","position":[0,0,2],"direction":[0,0,1]}]
        }).to_string()).unwrap();
    let report = run("check", &item, &["--resolution", "16"]);
    succeeded(&report);
    let report: Value = serde_json::from_slice(&report.stdout).unwrap();
    assert_eq!(report["metadata"]["collision"], "mesh");
    // The authored attachments are reported beside the generator's own endpoints.
    let attachments = report["metadata"]["attachments"].as_array().unwrap();
    for name in ["start", "end"] {
        assert!(
            attachments.iter().any(|attachment| attachment["name"] == name),
            "{name} in {attachments:?}"
        );
    }
    let scene = run("scene", &item, &["--resolution", "16"]);
    succeeded(&scene);
    assert!(
        !manifest(&scene.stdout)["colliders"]
            .as_array()
            .unwrap()
            .is_empty()
    );
}

#[test]
fn portable_bundle_keeps_scene_bindings_and_embedded_inputs_after_relocation() {
    let temp = tempfile::tempdir().unwrap();
    let source = r#"import { defineMaterial, sampleColor, uv } from "@superspec/material/v1";
export default defineMaterial({ base: { baseColor: sampleColor("finish.png", uv), roughness: 0.6 } });
"#;
    let image = include_bytes!("../../../tests/fixtures/aml/asymmetric-heightmap.png");
    let mut project = json!({"schemaVersion":1,"kind":"material","entry":"main.material.ts","modules":{"main.material.ts":source},
        "parameters":{},"seed":7,"resolution":16,"inspection":"final","mapping":"object","domain":[1,1],
        "assets":{"finish.png":STANDARD.encode(image)},
        "base":{"kind":"aml","source":"<architecture version=\"1\" id=\"portable\"><box id=\"host\" width=\"1\" depth=\"0.2\" height=\"1\"/></architecture>"},
        "target":{"scope":"mesh","mesh":"host","enabled":true}});
    let file = temp.path().join("material.studio.json");
    fs::write(&file, project.to_string()).unwrap();
    let first = run("scene", &file, &[]);
    succeeded(&first);
    let scene = manifest(&first.stdout);
    assert_eq!(scene["id"], "portable");
    assert!(
        scene["meshes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|mesh| mesh["id"] == "host")
    );
    let relocated = tempfile::tempdir().unwrap();
    let moved = relocated.path().join("moved.studio.json");
    fs::copy(&file, &moved).unwrap();
    let again = run("scene", &moved, &[]);
    succeeded(&again);
    assert_eq!(first.stdout, again.stdout);
    let mut unversioned = project.clone();
    unversioned.as_object_mut().unwrap().remove("schemaVersion");
    fs::write(&moved, unversioned.to_string()).unwrap();
    let invalid = run("scene", &moved, &[]);
    assert_eq!(invalid.status.code(), Some(1));
    assert!(invalid.stdout.is_empty());
    project["assets"] = json!({});
    fs::write(&moved, project.to_string()).unwrap();
    fs::write(relocated.path().join("finish.png"), image).unwrap();
    let missing = run("scene", &moved, &[]);
    assert_eq!(missing.status.code(), Some(1));
    assert!(missing.stdout.is_empty());
    let errors: Value = serde_json::from_slice(&missing.stderr).unwrap();
    assert!(!errors["success"].as_bool().unwrap());
    assert!(String::from_utf8_lossy(&missing.stderr).contains("finish.png"));
}

#[test]
fn source_failure_has_locations_no_partial_output_and_corrected_source_recovers() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("main.material.ts");
    fs::write(
        &source,
        "import { defineMaterial } from \"@superspec/material/v1\";\nexport default defineMaterial({ base: { baseColor: missing } });\n",
    )
    .unwrap();
    let failed = run("glb", &source, &[]);
    assert_eq!(failed.status.code(), Some(1));
    assert!(failed.stdout.is_empty());
    let error: Value = serde_json::from_slice(&failed.stderr).unwrap();
    assert_eq!(error["diagnostics"][0]["sourceName"], "main.material.ts");
    assert_eq!(error["diagnostics"][0]["line"], 2);
    fs::write(
        &source,
        "import { defineMaterial, vec3 } from \"@superspec/material/v1\";\nexport default defineMaterial({ base: { baseColor: vec3(0.4, 0.5, 0.6) } });\n",
    )
    .unwrap();
    succeeded(&run("scene", &source, &["--resolution", "16"]));
    for options in [
        vec!["--unknown"],
        vec!["--resolution", "0"],
        vec!["--seed", "-1"],
    ] {
        let invalid = run("scene", &source, &options);
        assert_eq!(invalid.status.code(), Some(2));
        assert!(invalid.stdout.is_empty());
    }
}

#[test]
fn the_production_profile_threads_bakes_without_changing_their_bytes() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("main.material.ts");
    fs::write(
        &source,
        r#"import { defineMaterial, div, fbm, seed, surface, vec3 } from "@superspec/material/v1";
export default defineMaterial({
  base: { baseColor: vec3(fbm(div(surface, 0.05), seed("grain"), 3)), roughness: 0.6 },
});
"#,
    )
    .unwrap();
    let preview = run("glb", &source, &["--resolution", "64", "--textures", "png"]);
    succeeded(&preview);
    let production = run(
        "glb",
        &source,
        &[
            "--profile",
            "production",
            "--resolution",
            "64",
            "--textures",
            "png",
        ],
    );
    succeeded(&production);
    // Production compresses its PNGs harder: the files differ, the pixels do not.
    assert_eq!(glb_pixels(&preview.stdout), glb_pixels(&production.stdout));
    assert!(production.stdout.len() <= preview.stdout.len());
    // GLB exports store KTX2 textures unless asked for PNG.
    let compressed = run("glb", &source, &["--resolution", "64"]);
    succeeded(&compressed);
    let (document, _) = glb_parts(&compressed.stdout);
    assert_eq!(
        document["extensionsRequired"],
        json!(["KHR_texture_basisu"])
    );
    assert!(
        document["images"]
            .as_array()
            .unwrap()
            .iter()
            .all(|image| image["mimeType"] == "image/ktx2")
    );
    // Large textures need the production profile; unknown profiles are usage errors.
    let large = run("glb", &source, &["--resolution", "1024"]);
    assert!(!large.status.success());
    assert!(String::from_utf8_lossy(&large.stderr).contains("16–512"));
    for options in [
        vec!["--profile", "fast"],
        // Past the portable KTX2 edge that bounds production images.
        vec!["--profile", "production", "--resolution", "32768"],
    ] {
        let invalid = run("glb", &source, &options);
        assert_eq!(invalid.status.code(), Some(2));
    }
}
