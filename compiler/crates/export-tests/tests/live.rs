//! A painted material in a GLB (roadmap stage 5, plan step 1C): the baked PBR maps every glTF
//! importer shows, the shading model and the per-pixel program under `extras.materialSpec` for a
//! SuperSpec runtime, and the export report naming what an importer without them skips.
use serde_json::Value;
use superspec_engine::{Session, authoring::Request};
use superspec_export::{Options, instance_glb, live_report};

const PAINTED: &str = r#"import { defineMaterial, param, vec3, mix, shadeBand, sunDirection, normal } from "@superspec/material/v1";
const lit = param.vec3({ default: vec3(0.62, 0.55, 0.4), range: [0, 1] });
export default defineMaterial({
  shading: "painted",
  base: { baseColor: lit },
  paint: mix(vec3(0.18, 0.2, 0.32), lit, shadeBand(normal, sunDirection, 0.2, 1.5, 0.05)),
});
"#;

fn document(glb: &[u8]) -> Value {
    let length = u32::from_le_bytes(glb[12..16].try_into().unwrap()) as usize;
    serde_json::from_slice(&glb[20..20 + length]).unwrap()
}

#[test]
fn a_painted_material_exports_its_baked_fallback_with_its_program_in_the_extras() {
    let request = Request {
        entry: "painted.material.ts".into(),
        source: PAINTED.into(),
        resolution: 16,
        ..Request::default()
    };
    let built = Session::default()
        .build(&request, 1, &|name| Err(name.to_owned()), &|| false)
        .unwrap_or_else(|e| panic!("{e:?}"));
    let glb = instance_glb(&built.model, &Options::default()).unwrap();
    let doc = document(&glb);
    let material = &doc["materials"][0];
    // Any importer: the baked maps.
    assert!(material["pbrMetallicRoughness"]["baseColorTexture"].is_object());
    assert!(material["normalTexture"].is_object());
    // Nothing a plain importer must understand.
    assert!(doc.get("extensionsRequired").is_none_or(|required| {
        !required
            .as_array()
            .unwrap()
            .iter()
            .any(|name| name.as_str().unwrap().contains("materialSpec"))
    }));
    let spec = &material["extras"]["materialSpec"];
    assert_eq!(spec["version"], 2);
    assert_eq!(spec["shading"], "painted");
    let program = &spec["program"];
    assert_eq!(program["version"], 1);
    assert!(
        program["source"]
            .as_str()
            .unwrap()
            .contains("void ms_evaluate()")
    );
    assert!(program["painted"].as_str().unwrap().starts_with("ms_f"));
    let requires: Vec<&str> = program["requires"]
        .as_array()
        .unwrap()
        .iter()
        .map(|value| value.as_str().unwrap())
        .collect();
    assert!(
        requires.contains(&"sun") && requires.contains(&"shadow"),
        "{requires:?}"
    );
    assert!(
        program["uniforms"]
            .as_array()
            .unwrap()
            .iter()
            .any(|uniform| {
                uniform["type"] == "vec3"
                    && uniform["value"] == serde_json::json!([0.62, 0.55, 0.4])
            })
    );
    // The export report names what an importer without the payload skips.
    let materials: Vec<_> = built.model.materials.values().cloned().collect();
    let report = live_report(&materials);
    assert_eq!(report.len(), 1, "{report:?}");
    assert!(report[0].contains("painted shading"), "{report:?}");
    assert!(
        report[0].contains("per-pixel program (reads "),
        "{report:?}"
    );
    assert!(report[0].contains("shows the baked maps"), "{report:?}");
}

#[test]
fn a_lit_material_exports_and_reports_as_before() {
    let request = Request {
        entry: "lit.material.ts".into(),
        source: "import { defineMaterial, vec3 } from \"@superspec/material/v1\";\nexport default defineMaterial({ base: { baseColor: vec3(0.5) } });\n".into(),
        resolution: 16,
        ..Request::default()
    };
    let built = Session::default()
        .build(&request, 1, &|name| Err(name.to_owned()), &|| false)
        .unwrap();
    let doc = document(&instance_glb(&built.model, &Options::default()).unwrap());
    assert!(doc["materials"][0].get("extras").is_none());
    let materials: Vec<_> = built.model.materials.values().cloned().collect();
    assert!(live_report(&materials).is_empty());
}

#[test]
fn procedural_concrete_uses_only_its_linked_program_in_the_compact_delivery() {
    let source = include_str!("../../engine/src/materialspec/assets/concrete/procedural.material.ts");
    let request = Request {
        entry: "procedural.material.ts".into(),
        source: source.into(),
        resolution: 128,
        ..Request::default()
    };
    let built = Session::default()
        .build(&request, 1, &|name| Err(name.to_owned()), &|| false)
        .unwrap_or_else(|error| panic!("{error:?}"));
    let portable = instance_glb(&built.model, &Options::default()).unwrap();
    let compact = instance_glb(&built.model, &Options { procedural_materials: true, ..Options::default() }).unwrap();
    let full = document(&portable);
    let small = document(&compact);
    let full_material = &full["materials"][0];
    let small_material = &small["materials"][0];
    assert!(full["images"].as_array().is_some_and(|images| !images.is_empty()));
    assert!(full_material["normalTexture"].is_object());
    assert!(small["images"].is_null() || small["images"].as_array().unwrap().is_empty());
    assert!(small_material["normalTexture"].is_null());
    assert_eq!(small["meshes"], full["meshes"]);
    let spec = &small_material["extras"]["materialSpec"];
    assert_eq!(spec["wgsl"], full_material["extras"]["materialSpec"]["wgsl"]);
    assert_eq!(spec["surfaceMaps"], "procedural");
    assert!(spec["wgsl"]["shader"]["relief"].is_object());
    let pbr = &small_material["pbrMetallicRoughness"];
    let color = pbr["baseColorFactor"][0].as_f64().unwrap();
    assert!((0.35..0.48).contains(&color), "{color}");
    assert_eq!(pbr["metallicFactor"].as_f64(), Some(0.));
    assert!(compact.len() < portable.len() / 2);
}

#[test]
fn checked_virtual_sky_exports_its_version_and_packed_arguments() {
    let request = Request {
        entry: "studio-sky.material.ts".into(),
        source: r#"import { defineMaterial, uv, vec3, virtualSky } from "@superspec/material/v1";
export default defineMaterial({
  base: { baseColor: vec3(0.65), roughness: 0.3, metalness: 1 },
  live: [virtualSky({ intensity: 0.75, verticals: uv.x })],
});"#
            .into(),
        resolution: 16,
        ..Request::default()
    };
    let mut built = Session::default()
        .build(&request, 1, &|name| Err(name.to_owned()), &|| false)
        .unwrap();
    let doc = document(&instance_glb(&built.model, &Options::default()).unwrap());
    let sky = &doc["materials"][0]["extras"]["materialSpec"]["live"][0];
    assert_eq!(sky["version"], 2);
    assert_eq!(sky["id"], "virtualSky");
    assert_eq!(sky["stage"], "environment-reflection");
    assert_eq!(sky["arguments"]["intensity"]["value"], 0.75);
    assert!(sky["arguments"]["verticals"]["texture"].is_u64());

    built.model.materials.values_mut().next().unwrap().live[0].version = 1;
    assert!(
        instance_glb(&built.model, &Options::default())
            .unwrap_err()
            .contains("Expected version 2 for live operation virtualSky")
    );
}

#[test]
fn virtual_sky_keeps_the_authored_radial_chart_in_baked_and_linked_delivery() {
    let source = r#"import { defineMaterial, vec3, virtualSky } from "@superspec/material/v1";
export default defineMaterial({
  base: { baseColor: vec3(0.65), roughness: 0.3, metalness: 1 },
  live: [virtualSky({ radial: 1.5 })],
});"#;
    for (linked, source) in [
        (false, source.to_owned()),
        (
            true,
            source.replace("base: {", "delivery: \"linked\", base: {"),
        ),
    ] {
        let request = Request {
            entry: "radial.material.ts".into(),
            source,
            resolution: 16,
            ..Request::default()
        };
        let built = Session::default()
            .build(&request, 1, &|name| Err(name.to_owned()), &|| false)
            .unwrap();
        let doc = document(&instance_glb(&built.model, &Options::default()).unwrap());
        let spec = &doc["materials"][0]["extras"]["materialSpec"];
        assert_eq!(spec["wgslLive"].is_object(), linked);
        assert_eq!(spec["live"][0]["arguments"]["radial"]["value"], 1.5);
        let attrs = &doc["meshes"][0]["primitives"][0]["attributes"];
        assert!(attrs["_MS_UV"].is_u64());
        assert_ne!(attrs["_MS_UV"], attrs["TEXCOORD_0"]);
        if linked {
            let shader = &spec["wgslLive"]["shader"];
            assert!(
                shader["inputs"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|input| input["kind"] == "uv")
            );
            assert!(shader["live"][0]["arguments"]["radial"].is_string());
            assert!(shader["live"][0]["arguments"].get("painted").is_none());
        }
    }
}
