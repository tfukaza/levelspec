use serde_json::Value;
use std::process::Command;

fn document(bytes: &[u8]) -> Value {
    let number = |at| u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap()) as usize;
    assert_eq!(&bytes[..4], b"glTF");
    assert_eq!(number(4), 2);
    assert_eq!(number(8), bytes.len());
    assert_eq!(&bytes[16..20], b"JSON");
    let json_end = 20 + number(12);
    assert_eq!(&bytes[json_end + 4..json_end + 8], b"BIN\0");
    assert_eq!(json_end + 8 + number(json_end), bytes.len());
    serde_json::from_slice(&bytes[20..json_end]).unwrap()
}

#[test]
fn a_distant_tower_preserves_local_probe_and_wall_density_in_the_published_bake() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let record = root.join("record.json");
    std::fs::write(&record, r#"{
      "version":1,
      "bake":{"globalIllumination":"hybrid","texelsPerMeter":4,"pageSize":128,
        "probeSpacing":1.5,"maxSamples":16,"bounces":1,"reflections":"off"},
      "volumes":[
        {"id":"entry","kind":"density","bounds":{"min":[-1,-1,-1],"max":[4,1,3]},"texelsPerMeter":12},
        {"id":"room","kind":"interior","bounds":{"min":[0,1,0],"max":[3,3,2]}},
        {"id":"street","kind":"irradiance","bounds":{"min":[0,-8,0],"max":[12,-1,3]},"spacing":3}
      ]
    }"#).unwrap();
    let mut room_region = None;
    for (name, width, tower) in [
        ("short", 20, ""),
        (
            "long",
            600,
            r#"<box id="tower" position="602 5 0" width="1" depth="1" height="180"/>"#,
        ),
    ] {
        let source = root.join(format!("{name}.aml"));
        std::fs::write(
            &source,
            format!(
                r#"<architecture version="1" id="density" validation="premap">
          <box id="wall" width="{width}" depth="0.16" height="2"/>{tower}
        </architecture>"#
            ),
        )
        .unwrap();
        let invoke = |args: &[&str]| {
            let out = Command::new(env!("CARGO_BIN_EXE_levelspec-compiler"))
                .arg("bake")
                .arg(&source)
                .args(["--json", "--lighting"])
                .arg(&record)
                .args(args)
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "{}",
                String::from_utf8_lossy(&out.stdout)
            );
            serde_json::from_slice::<Value>(&out.stdout).unwrap()
        };
        let plan = invoke(&["--plan"]);
        let regions = plan["report"]["probeRegions"].as_array().unwrap();
        let room = regions.iter().find(|r| r["interior"] == true).unwrap();
        assert_eq!(room["grid"]["spacing"], 0.375);
        assert!(regions.iter().any(|r| r["grid"]["spacing"] == 3.0));
        assert!(
            regions
                .iter()
                .all(|r| r["grid"]["spacing"].as_f64().unwrap() <= 3.)
        );
        if let Some(short) = &room_region {
            assert_eq!(room, short);
            assert!(
                regions.len() > 3,
                "the large scene needs additional coverage"
            );
        }
        room_region = Some(room.clone());
        let walls = plan["report"]["lightmap"]["receivers"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|r| r["id"] == "wall" && r["class"] == "surface");
        let detail = walls.clone().find(|r| r["texelsPerMeter"] == 12.0).unwrap();
        assert!(walls.clone().any(|r| r["texelsPerMeter"] == 4.0));
        assert!(
            (detail["usefulTexels"].as_f64().unwrap() - 4. * (2. + 0.16) * 2. * 144.).abs() < 80.
        );
        if name == "short" {
            let out = root.join("baked");
            let report = invoke(&["--out", out.to_str().unwrap()]);
            assert_eq!(report["report"]["stages"], plan["report"]["stages"]);
            let glb = document(&std::fs::read(out.join("scene.glb")).unwrap());
            let records = glb["scenes"][0]["extras"]["superspec"]["lighting"]["probeRegions"]
                .as_array()
                .unwrap();
            assert_eq!(records.len(), regions.len());
            for record in records {
                let volume = &record["volume"];
                let count: u64 = volume["dimensions"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|n| n.as_u64().unwrap())
                    .product();
                assert_eq!(
                    glb["bufferViews"][volume["bufferView"].as_u64().unwrap() as usize]["byteLength"],
                    count * 96
                );
            }
        }
    }
}

#[test]
fn regional_staging_writes_all_local_probe_payloads() {
    let folder = tempfile::tempdir().unwrap();
    std::fs::write(
        folder.path().join("stage.json"),
        r#"{
      "regionalProbes":true,"lightmap":128,"meshes":[],
      "lighting":{"version":1,"bake":{"maxSamples":16,"bounces":1},
        "volumes":[
          {"id":"covered","kind":"irradiance","bounds":{"min":[0,0,0],"max":[2,2,2]},"spacing":0.5},
          {"id":"open","kind":"irradiance","bounds":{"min":[3,0,0],"max":[8,4,3]},"spacing":2}
        ]}
    }"#,
    )
    .unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_levelspec-compiler"))
        .args(["bake", "--stage"])
        .arg(folder.path())
        .arg("--json")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stdout)
    );
    let json: Value =
        serde_json::from_slice(&std::fs::read(folder.path().join("probeRegions.json")).unwrap())
            .unwrap();
    let rows = json.as_array().unwrap();
    assert_eq!(rows.len(), 2);
    for (row, spacing) in rows.iter().zip([0.5, 2.0]) {
        let volume = &row["volume"];
        assert_eq!(volume["spacing"], spacing);
        let count: u64 = volume["dimensions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| n.as_u64().unwrap())
            .product();
        let bytes = std::fs::metadata(folder.path().join(row["file"].as_str().unwrap()))
            .unwrap()
            .len();
        assert_eq!(bytes, count * 96);
    }
}

#[test]
fn saved_world_bakes_use_the_delivery_material_profile() {
    let temp = tempfile::tempdir().unwrap();
    let folder = temp.path();
    std::fs::write(
        folder.join("scene.aml"),
        r#"<architecture version="1" id="material-quality" theme="standard-photographic" validation="premap">
<material id="tile" role="paving-tile" recipe-mapping="metric" recipe-preview-resolution="32"/>
<box id="slab" width="2" depth="1" height="0.12"/>
<face-material id="finish" host="slab" face="top" material="tile"/>
</architecture>"#,
    )
    .unwrap();
    std::fs::write(
        folder.join("composition.json"),
        r#"{"schemaVersion":1,"kind":"world","entry":"scene.aml","profile":"preview","world":{}}"#,
    )
    .unwrap();
    let project = folder.join("project.studio.json");
    std::fs::write(
        &project,
        r#"{"schemaVersion":1,"kind":"world","entry":"scene.aml","assets":{},"composition":"composition.json","lighting":null}"#,
    )
    .unwrap();
    let lighting = folder.join("quick.lighting.json");
    std::fs::write(
        &lighting,
        r#"{"version":1,"bake":{"globalIllumination":"off","reflections":"off"}}"#,
    )
    .unwrap();
    let mut previous = 0;
    for (mode, profile) in [
        (None, "preview"),
        (Some("--game"), "production"),
        (Some("--ultra"), "ultra"),
    ] {
        let target = folder.join(profile);
        let output = Command::new(env!("CARGO_BIN_EXE_levelspec-compiler"))
            .arg("bake")
            .arg(&project)
            .arg("--lighting")
            .arg(&lighting)
            .args(["--resolution", "128", "--json", "--out"])
            .arg(&target)
            .args(mode)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stdout)
        );
        let result: Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(result["report"]["materialProfile"], profile);
        let bytes = std::fs::read(target.join("scene.glb")).unwrap();
        let json = document(&bytes);
        let texture = json["materials"]
            .as_array()
            .unwrap()
            .iter()
            .find_map(|material| {
                material["pbrMetallicRoughness"]["baseColorTexture"]["index"].as_u64()
            })
            .unwrap() as usize;
        let image = json["textures"][texture]["source"].as_u64().unwrap() as usize;
        let view = json["images"][image]["bufferView"].as_u64().unwrap() as usize;
        let offset = json["bufferViews"][view]["byteOffset"]
            .as_u64()
            .unwrap_or(0) as usize;
        let start = 28 + u32::from_le_bytes(bytes[12..16].try_into().unwrap()) as usize + offset;
        let png_height = u32::from_be_bytes(bytes[start + 20..start + 24].try_into().unwrap());
        // Each delivery profile resolves the one-metre side more finely than the last.
        assert!(png_height > previous, "{profile}: {png_height} after {previous}");
        previous = png_height;
    }
}

#[test]
fn game_tiers_share_one_scene_and_match_single_tier_files() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("tiers.aml");
    std::fs::write(&source, r#"<architecture version="1" id="tiers"><box id="floor" width="2" depth="2" height="0.2"/></architecture>"#).unwrap();
    let budget = r#"{"texelsPerMeter":2,"maxSamples":16,"bounces":1,"reflections":"off"}"#;
    let invoke = |name: &str, args: &[&str]| {
        let output = Command::new(env!("CARGO_BIN_EXE_levelspec-compiler"))
            .arg("bake")
            .arg(&source)
            .args(["--game", "--json", "--out"])
            .arg(temp.path().join(name))
            .args(args)
            .output()
            .unwrap();
        serde_json::from_slice::<Value>(&output.stdout).unwrap()
    };
    let group =
        format!(r#"[{{"name":"low","resolution":128,"budget":{budget}}},{{"name":"standard"}}]"#);
    let together = invoke("together", &["--game-tiers", &group]);
    assert_eq!(together["success"], true, "{together}");
    assert_eq!(together["report"]["compiledScenes"], 1);
    for (tier, args) in [
        ("low", vec!["--resolution", "128", "--bake-budget", budget]),
        ("standard", vec![]),
    ] {
        let alone = invoke(tier, &args);
        assert_eq!(alone["success"], true, "{alone}");
        let shared = &together["report"]["tiers"][tier];
        for field in ["inputs", "settings", "stages", "visualDeliveryBytes"] {
            assert_eq!(shared[field], alone["report"][field]);
        }
        for entry in std::fs::read_dir(temp.path().join(tier)).unwrap() {
            let entry = entry.unwrap();
            assert_eq!(
                std::fs::read(entry.path()).unwrap(),
                std::fs::read(
                    temp.path()
                        .join("together")
                        .join(tier)
                        .join(entry.file_name())
                )
                .unwrap()
            );
        }
    }
    let invalid = r#"[{"name":"first","resolution":128},{"name":"second","resolution":65}]"#;
    assert_eq!(
        invoke("broken", &["--game-tiers", invalid])["success"],
        false
    );
    assert!(!temp.path().join("broken").exists());
}

#[test]
fn production_bakes_reuse_material_groups_across_rigs_and_recover_corruption() {
    let folder = tempfile::tempdir().unwrap();
    let root = folder.path();
    let source = root.join("scene.aml");
    let cache = root.join("lighting-cache");
    let scene = r#"<architecture version="1" id="material-reuse" theme="standard-photographic" lighting-profile="@standard/photographic-day.lighting.ts">
<material id="tile" role="paving-tile" recipe-mapping="metric"/>
<box id="slab" width="2" depth="1" height="0.12"/>
<face-material id="finish" host="slab" face="top" material="tile"/>
</architecture>"#;
    let night = scene.replace("photographic-day", "photographic-night");
    let build = |name: &str, source_text: &str, cached: bool| {
        std::fs::write(&source, source_text).unwrap();
        let target = root.join(name);
        let mut command = Command::new(env!("CARGO_BIN_EXE_levelspec-compiler"));
        command
            .args([
                "bake",
                "--game",
                "--json",
                "--resolution",
                "128",
                "--bake-budget",
                r#"{"texelsPerMeter":2,"maxSamples":16,"bounces":1,"reflections":"off"}"#,
            ])
            .arg(&source)
            .arg("--out")
            .arg(&target);
        if cached {
            command.arg("--cache").arg(&cache);
        }
        let output = command.output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stdout)
        );
        let result: Value = serde_json::from_slice(&output.stdout).unwrap();
        (
            result["report"].clone(),
            std::fs::read(target.join("scene.glb")).unwrap(),
        )
    };
    let (day, day_glb) = build("day", scene, true);
    assert!(day["materialBake"]["groupsEvaluated"].as_u64().unwrap() >= 3);
    assert_eq!(day["materialBake"]["diskHits"], 0);
    let (night_report, night_glb) = build("night", &night, true);
    assert_eq!(night_report["materialBake"]["groupsEvaluated"], 0);
    assert_eq!(night_report["materialBake"]["diskMisses"], 0);
    assert!(night_report["materialBake"]["diskHits"].as_u64().unwrap() >= 3);
    assert_eq!(night_report["transportCache"], "miss");
    assert_eq!(night_glb, build("night-clean", &night, false).1);

    let (returned, returned_glb) = build("day-return", scene, true);
    assert_eq!(returned["transportCache"], "hit");
    assert_eq!(returned["materialBake"]["groupsEvaluated"], 0);
    assert!(returned["lightmapPages"][0]["paths"].as_u64().unwrap() > 0);
    assert!(returned["lightmapPages"][0].get("seconds").is_none());
    assert_eq!(returned_glb, day_glb);

    let artifact = std::fs::read_dir(cache.join("materials"))
        .unwrap()
        .map(Result::unwrap)
        .find(|entry| entry.path().extension().is_some_and(|ext| ext == "maps"))
        .unwrap();
    let mut bytes = std::fs::read(artifact.path()).unwrap();
    *bytes.last_mut().unwrap() ^= 1;
    std::fs::write(artifact.path(), bytes).unwrap();
    let (recovered, recovered_glb) = build("day-recovered", scene, true);
    assert_eq!(recovered["materialBake"]["diskMisses"], 1);
    assert_eq!(recovered["materialBake"]["groupsEvaluated"], 1);
    assert_eq!(recovered_glb, day_glb);
    assert_eq!(
        build("day-repaired", scene, true).0["materialBake"]["diskMisses"],
        0
    );

    let edited = scene.replace(
        "recipe-mapping",
        "recipe-parameters='{\"tint\":[0.2,0.3,0.4]}' recipe-mapping",
    );
    let (changed, edited_glb) = build("edited", &edited, true);
    assert!(changed["materialBake"]["diskMisses"].as_u64().unwrap() > 0);
    assert_eq!(changed["transportCache"], "miss");
    assert_ne!(edited_glb, day_glb);
    assert_eq!(edited_glb, build("edited-clean", &edited, false).1);
}

#[test]
fn native_glb_visual_and_collision_commands_need_no_node_and_publish_only_binary() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../tests/fixtures/aml/rust-architecture.aml");
    let source = std::fs::read_to_string(&path).unwrap();
    let scene = superspec_engine::compile(&source, 0).unwrap();
    for (purpose, no_uv) in [("visual", false), ("visual", true), ("collision", false)] {
        let mut command = Command::new(env!("CARGO_BIN_EXE_levelspec-compiler"));
        command
            .arg("glb")
            .arg(&path)
            .env("PATH", "")
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH");
        if purpose == "collision" {
            command.arg("--collision");
        }
        if no_uv {
            command.arg("--no-uv");
        }
        let output = command.output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(output.stderr.is_empty());
        let doc = document(&output.stdout);
        let metadata = &doc["extras"]["superspec"];
        assert_eq!(metadata["id"], "rust-architecture");
        assert_eq!(metadata["purpose"], purpose);
        assert_eq!(metadata["geometryValidation"], "checked");
        assert_eq!(metadata["navigationValidation"], "sampled");
        let expected: Vec<_> = scene
            .manifest
            .meshes
            .iter()
            .filter(|mesh| {
                if purpose == "visual" {
                    mesh.visible
                } else {
                    scene.manifest.colliders.contains(&mesh.id)
                }
            })
            .collect();
        let meshes = doc["meshes"].as_array().unwrap();
        assert_eq!(meshes.len(), expected.len());
        for (mesh, original) in meshes.iter().zip(expected) {
            assert_eq!(mesh["name"], original.id);
            let primitive = &mesh["primitives"][0];
            let accessor = primitive["indices"].as_u64().unwrap() as usize;
            assert_eq!(doc["accessors"][accessor]["count"], original.index_count);
            let attributes = primitive["attributes"].as_object().unwrap();
            assert!(attributes.contains_key("POSITION"));
            assert!(attributes.contains_key("NORMAL"));
            assert_eq!(attributes.contains_key("TEXCOORD_0"), purpose == "visual");
            assert_eq!(
                attributes.contains_key("TEXCOORD_1"),
                purpose == "visual" && !no_uv
            );
            if purpose == "collision" {
                assert!(primitive.get("material").is_none());
            }
        }
    }
}

#[test]
fn invalid_export_publishes_no_partial_bytes_and_next_source_succeeds() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("source.aml");
    std::fs::write(&path,"<architecture version=\"1\" id=\"invalid\"><sphere id=\"bad\" radius=\"-1\"/></architecture>").unwrap();
    let run = || {
        Command::new(env!("CARGO_BIN_EXE_levelspec-compiler"))
            .arg("glb")
            .arg(&path)
            .env("PATH", "")
            .output()
            .unwrap()
    };
    let failed = run();
    assert_eq!(failed.status.code(), Some(1));
    assert!(failed.stdout.is_empty());
    assert!(!failed.stderr.is_empty());
    std::fs::write(&path,"<architecture version=\"1\" id=\"valid\"><box id=\"box\" width=\"1\" depth=\"1\" height=\"1\"/></architecture>").unwrap();
    let recovered = run();
    assert!(recovered.status.success());
    assert_eq!(&recovered.stdout[..4], b"glTF");
    for arguments in [["scene", "--collision"], ["glb", "--json"]] {
        let output = Command::new(env!("CARGO_BIN_EXE_levelspec-compiler"))
            .args(arguments)
            .arg(&path)
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(2));
    }
}

#[test]
fn build_publishes_fbx_in_the_same_generation_without_external_tools() {
    let source = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("assets/room-starter.aml");
    let output = tempfile::tempdir().unwrap();
    let built = Command::new(env!("CARGO_BIN_EXE_levelspec-compiler"))
        .arg("build")
        .arg(&source)
        .arg("--out")
        .arg(output.path())
        .args(["--fbx", "--textures", "png", "--json"])
        .env("PATH", "")
        .output()
        .unwrap();
    assert!(
        built.status.success(),
        "{}",
        String::from_utf8_lossy(&built.stdout)
    );
    let game: Value =
        serde_json::from_slice(&std::fs::read(output.path().join("game.json")).unwrap()).unwrap();
    let path = game["artifacts"]["scene.fbx"].as_str().unwrap();
    let fbx = std::fs::read(output.path().join(path)).unwrap();
    assert_eq!(&fbx[0..27], b"Kaydara FBX Binary  \0\x1a\0\xe8\x1c\0\0");
    assert!(
        fbx.windows(b"PolygonVertexIndex".len())
            .any(|word| word == b"PolygonVertexIndex")
    );
    assert!(
        fbx.windows(b"LayerElementUV".len())
            .any(|word| word == b"LayerElementUV")
    );
    assert_eq!(std::fs::read(output.path().join("scene.fbx")).unwrap(), fbx);
    assert!(!output.path().join("fbx.log").exists());
}

#[test]
fn game_delivery_keeps_route_points_out_of_gameplay_markers() {
    let input = tempfile::tempdir().unwrap();
    let source = input.path().join("level.aml");
    std::fs::write(
        &source,
        r#"<architecture version="1" id="route-points">
          <box id="floor" position="0 0 -0.2" width="8" depth="4" height="0.2"/>
          <marker id="spawn" kind="attacker_spawn" position="2 2 0"/>
          <marker id="approach" kind="waypoint" position="6 2 0"/>
          <route id="crossing" from="spawn" to="approach" min-routes="1"/>
        </architecture>"#,
    )
    .unwrap();
    let out = input.path().join("published");
    let built = Command::new(env!("CARGO_BIN_EXE_levelspec-compiler"))
        .arg("build")
        .arg(&source)
        .arg("--out")
        .arg(&out)
        .args(["--textures", "png", "--json"])
        .output()
        .unwrap();
    assert!(
        built.status.success(),
        "{}",
        String::from_utf8_lossy(&built.stdout)
    );
    let manifest: Value =
        serde_json::from_slice(&std::fs::read(out.join("manifest.json")).unwrap()).unwrap();
    assert_eq!(manifest["validation"]["routes"][0]["verifiedRoutes"], 1);
    let game: Value =
        serde_json::from_slice(&std::fs::read(out.join("game.json")).unwrap()).unwrap();
    let markers = game["markers"].as_array().unwrap();
    assert_eq!(markers.len(), 1);
    assert_eq!(markers[0]["id"], "spawn");
    assert_eq!(markers[0]["kind"], "attacker_spawn");
}

#[test]
fn collision_command_does_not_require_visual_texture_files() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("scene.aml");
    std::fs::write(&path,r##"<architecture version="1" id="collision"><material id="finish" texture="missing.png"/><box id="host" material="finish"/></architecture>"##).unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_levelspec-compiler"))
        .arg("glb")
        .arg(&path)
        .arg("--collision")
        .env("PATH", "")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(&output.stdout[..4], b"glTF");
    let visual = Command::new(env!("CARGO_BIN_EXE_levelspec-compiler"))
        .arg("glb")
        .arg(&path)
        .env("PATH", "")
        .output()
        .unwrap();
    assert_eq!(visual.status.code(), Some(1));
    assert!(visual.stdout.is_empty());
}

fn scratch(name: &str) -> std::path::PathBuf {
    let directory = std::env::temp_dir().join(format!("superspec-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&directory);
    std::fs::create_dir_all(&directory).unwrap();
    directory
}

/// A quick bake: one bounce, few paths.
const QUICK: &str =
    r#"{"version":1,"bake":{"bounces":1,"targetError":0.5,"maxSamples":16,"texelsPerMeter":8}}"#;

#[test]
fn project_lighting_profile_selects_bake_stages() {
    let directory = scratch("configured-lighting");
    let assets = directory.join("lighting");
    std::fs::create_dir(&assets).unwrap();
    let mut rig = serde_json::from_str::<Value>(QUICK).unwrap();
    rig["volumes"] = serde_json::json!([
        {"id":"lower", "kind":"reflection", "bounds":{"min":[-2,-2,0], "max":[2,2,2]}, "resolution":16},
        {"id":"upper", "kind":"reflection", "bounds":{"min":[-2,-2,2], "max":[2,2,4]}, "resolution":32}
    ]);
    std::fs::write(assets.join("rig.lighting.json"), rig.to_string()).unwrap();
    std::fs::write(
        assets.join("contact.lighting.ts"),
        r#"import { defineLightingEffect } from "@superspec/lighting/v1";
export default defineLightingEffect({"version":1,"effect":{"stage":"ambientOcclusion","settings":{"applyWhenBaked":true}}});"#,
    ).unwrap();
    let source = directory.join("room.aml");
    let room = include_str!("../assets/room-starter.aml").replace(
        r#"theme="standard-photographic">"#,
        r#"theme="standard-photographic" lighting-profile="lighting/room.lighting.ts">"#,
    );
    std::fs::write(&source, room).unwrap();
    let profile = assets.join("room.lighting.ts");
    for (gi, lightmaps, probes, reflections) in [
        ("hybrid", true, true, "on"),
        ("lightmaps", true, false, "off"),
        ("probes", false, true, "off"),
        ("off", false, false, "off"),
    ] {
        std::fs::write(&profile, format!(
            r#"import {{ defineLighting }} from "@superspec/lighting/v1";
export default defineLighting({{"version":1,"rig":"./rig.lighting.json","effects":["./contact.lighting.ts"],
"bake":{{"globalIllumination":"{gi}","pageSize":128,"probeSpacing":2,"reflections":"{reflections}","reflectionResolution":24}}}});"#
        )).unwrap();
        let destination = directory.join(gi);
        let bake = |plan: bool| {
            let mut command = Command::new(env!("CARGO_BIN_EXE_levelspec-compiler"));
            command.arg("bake").arg(&source).arg("--json");
            if plan {
                command.arg("--plan");
            } else {
                command.arg("--out").arg(&destination);
            }
            let output = command.output().unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stdout)
            );
            serde_json::from_slice::<Value>(&output.stdout).unwrap()
        };
        let report = bake(false)["report"].clone();
        let stages = &report["stages"];
        assert_eq!(bake(true)["report"]["stages"], *stages);
        assert_eq!(stages["lightmapPages"].as_u64().unwrap() > 0, lightmaps);
        assert_eq!(stages["irradianceProbes"].as_u64().unwrap() > 0, probes);
        assert_eq!(
            stages["reflectionProbes"],
            if reflections == "on" { 2 } else { 0 }
        );
        assert_eq!(stages["bakedSkyVisibility"], lightmaps || probes);
        assert_eq!(stages["screenSpaceAmbientOcclusion"], true);
        assert_eq!(
            report["settings"]["bounces"], 1,
            "profile retains the rig's settings"
        );
        let model = document(&std::fs::read(destination.join("scene.glb")).unwrap());
        let extras = &model["scenes"][0]["extras"];
        assert_eq!(extras["worldSpec"], true);
        assert_eq!(
            extras["worldSpecRender"]["style"]["occlusion"]["applyWhenBaked"],
            true
        );
        let baked = &extras["superspec"]["lighting"];
        assert_eq!(baked["lightmapPages"].is_array(), lightmaps);
        assert_eq!(baked["probes"].is_object(), probes);
        assert_eq!(baked["reflections"].is_object(), reflections == "on");
        if probes {
            assert_eq!(baked["probes"]["spacing"], 2.0);
        }
        if reflections == "on" {
            assert_eq!(baked["reflections"]["width"], 32);
            assert_eq!(baked["reflections"]["probes"].as_array().unwrap().len(), 2);
        }
        assert_eq!(
            model["extras"]["superspec"]["style"]["occlusion"]["applyWhenBaked"],
            true
        );
    }
    std::fs::remove_dir_all(directory).unwrap();
}

#[test]
fn reflection_receivers_request_a_cached_capture_automatically() {
    let directory = scratch("automatic-reflection");
    let source = directory.join("room.aml");
    let record = directory.join("quick.lighting.json");
    let destination = directory.join("out");
    let starter = include_str!("../assets/room-starter.aml");
    let room = starter.replace(
        "</architecture>",
        r#"<visual-item id="pane" src="@standard/window/courtyard-window.geometry.json"
             position="9 1 0" parameters='{"bayCount":1}'/>
           </architecture>"#,
    );
    std::fs::write(&source, &room).unwrap();
    std::fs::write(&record, QUICK).unwrap();
    let bake = || {
        let output = Command::new(env!("CARGO_BIN_EXE_levelspec-compiler"))
            .arg("bake")
            .arg(&source)
            .arg("--out")
            .arg(&destination)
            .arg("--lighting")
            .arg(&record)
            .arg("--cache")
            .arg(directory.join("cache"))
            .args(["--reflections-only", "--json"])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stdout)
        );
        serde_json::from_slice::<Value>(&output.stdout).unwrap()
    };
    let first = bake();
    assert_eq!(first["report"]["transportCache"], "miss");
    let bytes = std::fs::read(destination.join("scene.glb")).unwrap();
    let model = document(&bytes);
    let published = &model["scenes"][0]["extras"]["superspec"]["lighting"];
    assert!(published["lightmapPages"].is_null() && published["probes"].is_null());
    let reflection = &published["reflections"];
    assert_eq!(
        reflection["width"],
        superspec_types::lighting::DEFAULT_REFLECTION_RESOLUTION
    );
    assert!(
        reflection["probes"][0]["max"][0].as_f64().unwrap() > 9.825,
        "the influence bounds include the exposed pane and its fade"
    );
    assert_eq!(bake()["report"]["transportCache"], "hit");
    assert_eq!(bytes, std::fs::read(destination.join("scene.glb")).unwrap());
    std::fs::write(&source, room.replace("height=\"3\"", "height=\"3.45\"")).unwrap();
    assert_eq!(bake()["report"]["transportCache"], "miss");
    std::fs::remove_dir_all(directory).unwrap();
}

#[test]
fn bake_publishes_a_scene_with_its_lightmap_probes_and_reflection() {
    let directory = scratch("bake-aml");
    let record = directory.join("quick.lighting.json");
    std::fs::write(&record, QUICK).unwrap();
    let source = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("assets/room-starter.aml");
    let bake = |name: &str, args: &[&str]| {
        let destination = directory.join(name);
        let output = Command::new(env!("CARGO_BIN_EXE_levelspec-compiler"))
            .args(["bake"])
            .arg(&source)
            .arg("--out")
            .arg(&destination)
            .args([
                "--resolution",
                "128",
                "--probes",
                "2",
                "--reflections",
                "16",
                "--lighting",
            ])
            .arg(&record)
            .arg("--json")
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stdout)
        );
        let result: Value = serde_json::from_slice(&output.stdout).unwrap();
        (
            std::fs::read(destination.join("scene.glb")).unwrap(),
            result,
        )
    };
    let cache = directory.join("cache");
    let cache_args = ["--cache", cache.to_str().unwrap()];
    let (bytes, preview) = bake("out", &cache_args);
    assert_eq!(preview["report"]["materialProfile"], "preview");
    assert_eq!(preview["report"]["transportCache"], "miss");
    let (reused_bytes, republished) = bake("out", &cache_args);
    assert_eq!(republished["report"]["transportCache"], "hit");
    assert_eq!(bytes, reused_bytes);
    assert_eq!(preview["artifacts"], republished["artifacts"]);
    // An entry in a retired layout is baked again. Entries beyond the capacity leave, oldest first.
    let entry = std::fs::read_dir(&cache)
        .unwrap()
        .filter_map(|entry| Some(entry.ok()?.path()))
        .find(|path| path.extension().is_some_and(|kind| kind == "transport"))
        .unwrap();
    std::fs::write(&entry, b"SSBAKEV1 retired layout").unwrap();
    let stale = cache.join("stale.transport");
    std::fs::write(&stale, vec![0; 2 << 20]).unwrap();
    let capped = [cache_args[0], cache_args[1], "--transport-cache-mib", "1"];
    let (rebaked_bytes, rebaked) = bake("out", &capped);
    assert_eq!(rebaked["report"]["transportCache"], "miss");
    assert_eq!(bytes, rebaked_bytes);
    assert!(!stale.exists());
    assert_eq!(bake("out", &cache_args).1["report"]["transportCache"], "hit");
    let (game_bytes, game) = bake("game", &["--game"]);
    assert_eq!(game["report"]["materialProfile"], "production");
    let json = document(&bytes);
    let extras = &json["scenes"][json["scene"].as_u64().unwrap_or(0) as usize]["extras"];
    assert_eq!(extras["worldSpec"], true);
    let views = json["bufferViews"].as_array().unwrap();
    let length = |view: &Value| {
        views[view.as_u64().unwrap() as usize]["byteLength"]
            .as_u64()
            .unwrap()
    };
    let resources = &extras["superspec"]["lighting"];
    let typed: superspec_types::baked_resources::BakedLightingResources =
        serde_json::from_value(resources.clone()).unwrap();
    assert_eq!(typed.version, superspec_types::baked_resources::VERSION);
    assert!(!typed.lightmap_pages.is_empty());
    for page in resources["lightmapPages"].as_array().unwrap() {
        let width = page["width"].as_u64().unwrap();
        let height = page["height"].as_u64().unwrap();
        let texels = width * height;
        let chroma = width.div_ceil(2) * height.div_ceil(2) * 2;
        assert_eq!(page["transportFormat"], "split-luma-chroma");
        assert_eq!(page["filterPadding"], 4);
        let buffer = views[page["transport"].as_u64().unwrap() as usize]["buffer"]
            .as_u64()
            .unwrap() as usize;
        let uri = json["buffers"][buffer]["uri"].as_str().unwrap();
        assert!(uri.starts_with("lightmap-"));
        // Every bake stores its raw planes compressed. Each plane restores to its texel count.
        assert_eq!(page["encoding"], "gzip");
        let stored = std::fs::read(directory.join("out").join(uri)).unwrap();
        let restored = |plane: &Value| {
            use std::io::Read;
            let view = &views[plane.as_u64().unwrap() as usize];
            let start = view["byteOffset"].as_u64().unwrap_or(0) as usize;
            let mut bytes = vec![];
            flate2::read::GzDecoder::new(&stored[start..start + length(plane) as usize])
                .read_to_end(&mut bytes)
                .unwrap();
            bytes.len() as u64
        };
        assert_eq!(restored(&page["transport"]), texels * 2);
        assert_eq!(restored(&page["chroma"]), chroma);
        assert_eq!(restored(&page["sky"]), texels);
        assert_eq!(restored(&page["shadow"]), texels);
        assert!((stored.len() as u64) < texels * 4 + chroma);
    }
    let game_json = document(&game_bytes);
    let game_lighting = &game_json["scenes"][0]["extras"]["superspec"]["lighting"];
    for page in game_lighting["lightmapPages"].as_array().unwrap() {
        assert_eq!(page["transportFormat"], "uastc-hdr-luma-chroma");
        assert_eq!(page["encoding"], "gzip");
        let view = &game_json["bufferViews"][page["transport"].as_u64().unwrap() as usize];
        let uri = game_json["buffers"][view["buffer"].as_u64().unwrap() as usize]["uri"]
            .as_str()
            .unwrap();
        let bytes = std::fs::read(directory.join("game").join(uri)).unwrap();
        assert!(bytes.starts_with(&superspec_codec::ktx2::MAGIC));
    }
    let probes = &resources["probes"];
    let count: u64 = probes["dimensions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| n.as_u64().unwrap())
        .product();
    assert_eq!(
        probes["version"],
        superspec_types::lighting::ProbeLayout::VERSION
    );
    assert_eq!(probes["encoding"], "sky-bounce-rgba16f");
    assert_eq!(
        length(&probes["bufferView"]),
        count * superspec_types::lighting::ProbeLayout::LOCAL_BYTES as u64
    );
    let reflections = &resources["reflections"];
    assert_eq!(
        (
            reflections["width"].as_u64(),
            reflections["height"].as_u64()
        ),
        (Some(16), Some(8))
    );
    for removed in [["--receivers", "legacy"], ["--baked-resources", "flat"]] {
        let output = Command::new(env!("CARGO_BIN_EXE_levelspec-compiler"))
            .args(["bake", "--plan"])
            .arg(&source)
            .args(removed)
            .arg("--json")
            .output()
            .unwrap();
        assert!(!output.status.success());
    }
    // Every lightmapped primitive names its coordinates as the receiver reads them, and only
    // the sun is a punctual light.
    let primitives: Vec<&Value> = json["meshes"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|m| m["primitives"].as_array().unwrap())
        .collect();
    assert!(
        primitives
            .iter()
            .all(|p| p["attributes"].get("TEXCOORD_1").is_none()
                || p["attributes"]["_SUPERSPEC_LIGHT_UV"] == p["attributes"]["TEXCOORD_1"])
    );
    assert_eq!(
        json["extensions"]["KHR_lights_punctual"]["lights"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let _ = std::fs::remove_dir_all(&directory);
}

#[test]
fn a_staged_scene_bakes_beside_its_stage() {
    let directory = scratch("bake-stage");
    let lighting: Value = serde_json::from_str(QUICK).unwrap();
    let stage = serde_json::json!({
        "lighting": lighting,
        "meshes": [{"positions": [[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0]], "indices": [0, 1, 2, 0, 2, 3],
            "albedo": [[0.5, 0.5, 0.5], [0.5, 0.5, 0.5]], "receives": true},
            {"positions": [[0, 0, 0], [1, 0, 0], [0, 1, 0]], "indices": [0, 1, 2],
             "albedo": [[0.25, 0.5, 0.25]], "instances": [
                {"transform": [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, 2]]},
                {"transform": [[2, 0, 0], [0, 2, 0], [0, 0, 1], [2, 2, 2]]}], "receives": true}],
        "lightmap": 128,
        "probes": {"origin": [1, 1, 1], "dimensions": [2, 2, 1], "spacing": 1},
    });
    std::fs::write(
        directory.join("stage.json"),
        serde_json::to_vec(&stage).unwrap(),
    )
    .unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_levelspec-compiler"))
        .args(["bake", "--stage"])
        .arg(&directory)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let lightmap: Value =
        serde_json::from_slice(&std::fs::read(directory.join("lightmap.json")).unwrap()).unwrap();
    assert_eq!(lightmap["version"], 1);
    let page = &lightmap["pages"][0];
    assert_eq!(page["transportFormat"], "luma-chroma");
    let texels = page["width"].as_u64().unwrap() * page["height"].as_u64().unwrap();
    assert_eq!(
        std::fs::metadata(directory.join(page["transportFile"].as_str().unwrap()))
            .unwrap()
            .len(),
        texels * 5
    );
    assert_eq!(
        std::fs::metadata(directory.join(page["shadowFile"].as_str().unwrap()))
            .unwrap()
            .len(),
        texels
    );
    let receiver = &lightmap["receivers"][0];
    assert_eq!(lightmap["receivers"].as_array().unwrap().len(), 1);
    let report: Value =
        serde_json::from_slice(&std::fs::read(directory.join("report.json")).unwrap()).unwrap();
    assert_eq!(report["rayScene"]["instances"], 2);
    assert_eq!(receiver["mesh"], 0);
    assert_eq!(receiver["uv"].as_array().unwrap().len(), 6 * 2);
    assert_eq!(receiver["pages"], serde_json::json!([0, 0]));
    assert_eq!(
        std::fs::read(directory.join("probes.bin")).unwrap().len(),
        4 * superspec_types::lighting::ProbeLayout::LOCAL_BYTES
    );
    let _ = std::fs::remove_dir_all(&directory);
}

#[test]
fn staged_movable_geometry_can_receive_sky_probes_without_static_triangles() {
    let directory = scratch("bake-stage-moving-only");
    let mut lighting: Value = serde_json::from_str(QUICK).unwrap();
    lighting["bake"]["probeSpacing"] = serde_json::json!(1);
    lighting["indirectLighting"] = serde_json::json!({"probeSamples": 16});
    let stage = serde_json::json!({
        "lighting": lighting, "meshes": [], "lightmap": 128,
        "probeBounds": [[10., 20., 30.], [11., 21., 31.]],
    });
    std::fs::write(
        directory.join("stage.json"),
        serde_json::to_vec(&stage).unwrap(),
    )
    .unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_levelspec-compiler"))
        .args(["bake", "--stage"])
        .arg(&directory)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let record: Value =
        serde_json::from_slice(&std::fs::read(directory.join("probes.json")).unwrap()).unwrap();
    assert_eq!(record["origin"], serde_json::json!([10., 20., 30.]));
    assert_eq!(record["dimensions"], serde_json::json!([2, 2, 2]));
    let report: Value =
        serde_json::from_slice(&std::fs::read(directory.join("report.json")).unwrap()).unwrap();
    assert_eq!(report["rayScene"]["triangles"], 0);
    assert_eq!(report["probes"]["local"]["valid"], 8);
    let _ = std::fs::remove_dir_all(&directory);
}
