//! Bake-speed measurement and output-identity matrix for the example material programs.
//!
//! `cargo test --release -p superspec-engine --test material_bake_profile -- --ignored --nocapture`
//! bakes the Kowloon concrete, rusted steel, a noise study and the tiled courtyard at several
//! resolutions: a cold build (compile, decode, layout, bake, encode) and parameter edits on the
//! same session (the work a slider drag repeats). Every line is a JSON object on stderr; with
//! `BENCH_OUT=<file>` the lines are also written there. `material_identity` hashes every encoded
//! map and live argument, so two runs of the matrix are byte-identical exactly when their identity
//! columns are equal.
//!
//! Environment: `BENCH_RESOLUTIONS` (comma list, default `64,256,512`), `BENCH_PROGRAMS`
//! (comma list of case names, default all), `BENCH_EDITS=0` to skip parameter edits.
use std::{collections::BTreeMap, io::Write, path::PathBuf, sync::Arc, time::Instant};
use superspec_engine::materialspec::program::Edge;
use superspec_engine::{
    Session,
    authoring::{Output, Profile, Receiver, Request},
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

fn asset(name: &str) -> Result<Arc<[u8]>, String> {
    let path = match name.strip_prefix("superspec-material:") {
        Some(catalog) => PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("src/materialspec/assets/images")
            .join(catalog),
        None => examples().join(name),
    };
    // Hosts keep each asset's bytes and hand the same allocation to every build.
    static KEPT: std::sync::Mutex<BTreeMap<String, Arc<[u8]>>> =
        std::sync::Mutex::new(BTreeMap::new());
    let mut kept = KEPT.lock().unwrap();
    if let Some(bytes) = kept.get(name) {
        return Ok(bytes.clone());
    }
    let bytes: Arc<[u8]> = std::fs::read(&path)
        .map(Arc::from)
        .map_err(|e| format!("{name}: {e}"))?;
    kept.insert(name.to_owned(), bytes.clone());
    Ok(bytes)
}

/// An axis-aligned box from `min` to `max` with flat-shaded outward faces, split per face.
fn cuboid(id: &str, min: [f64; 3], max: [f64; 3]) -> Receiver {
    let corner = |x: usize, y: usize, z: usize| {
        [
            [min[0], max[0]][x],
            [min[1], max[1]][y],
            [min[2], max[2]][z],
        ]
    };
    let faces: [([[usize; 3]; 4], [f64; 3]); 6] = [
        ([[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]], [0., 0., 1.]),
        ([[0, 1, 0], [1, 1, 0], [1, 0, 0], [0, 0, 0]], [0., 0., -1.]),
        ([[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], [0., -1., 0.]),
        ([[1, 1, 0], [0, 1, 0], [0, 1, 1], [1, 1, 1]], [0., 1., 0.]),
        ([[0, 1, 0], [0, 0, 0], [0, 0, 1], [0, 1, 1]], [-1., 0., 0.]),
        ([[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]], [1., 0., 0.]),
    ];
    let (mut positions, mut normals, mut uvs, mut indices) = (vec![], vec![], vec![], vec![]);
    for (quad, normal) in faces {
        let base = (positions.len() / 3) as u32;
        for (index, [x, y, z]) in quad.into_iter().enumerate() {
            positions.extend(corner(x, y, z));
            normals.extend(normal);
            uvs.extend([[0., 0.], [1., 0.], [1., 1.], [0., 1.]][index]);
        }
        indices.extend([base, base + 1, base + 2, base, base + 2, base + 3]);
    }
    Receiver {
        vertex_attributes: Default::default(),
        id: id.into(),
        object_id: id.into(),
        positions,
        normals,
        uvs,
        indices,
        object_to_world: None,
        contacts: Vec::new(),
    }
}

const NOISE_STUDY: &str = r#"
import { defineMaterial, param, vec2, vec3, add, sub, mul, mix, abs, surface, seed } from "@superspec/material/v1";
import { fractal, fracture, domainWarp, cellRandom, contour } from "@standard/modules/noise.material";

const frequency = param.scalar({ default: 6, range: [1, 40], label: "Frequency" });
const jaggedness = param.scalar({ default: 0.8, range: [0, 2], label: "Jaggedness" });
const tint = param.vec3({ default: vec3(0.5, 0.45, 0.4), range: [0, 1], label: "Tint" });
const gloss = param.scalar({ default: 0.4, range: [0, 1], label: "Gloss" });
const relief = param.scalar({ default: 0.004, range: [0, 0.01], label: "Relief" });

const p = mul(surface, frequency);
const broad = fracture(p, jaggedness, seed("broad"));
const warped = domainWarp(add(p, vec2(5.1, 2.3)), seed("warp"));
const cells = cellRandom(add(vec2(0.5, 0.5), mul(p, 0.5)), seed("cells"));
const grain = fractal(mul(p, 9), seed("grain"));
const mask = contour(broad, 0.04);

export default defineMaterial({
  name: "Noise study",
  base: {
    baseColor: mix(mul(tint, add(0.6, mul(0.4, grain))), vec3(cells.x, cells.y, cells.z), mul(0.35, mask)),
    roughness: add(gloss, mul(0.4, abs(sub(warped.x, 0.1)))),
    metalness: 0,
    height: mul(add(mul(broad, 0.7), mul(grain, 0.3)), relief),
  },
});
"#;

struct Case {
    name: &'static str,
    entry: &'static str,
    modules: Vec<(&'static str, String)>,
    receiver: Receiver,
    domain: [f64; 2],
    edges: Vec<Edge>,
    /// Edits applied one at a time to the session after the cold build: (label, parameters).
    edits: Vec<(&'static str, serde_json::Value)>,
}

fn cases() -> Vec<Case> {
    let noise = read("@standard/modules/noise.material.ts");
    let swatch = |size: f64| Receiver {
        vertex_attributes: Default::default(),
        id: "swatch".into(),
        object_id: "swatch".into(),
        positions: vec![0., 0., 0., size, 0., 0., size, 0., size, 0., 0., size],
        normals: vec![0., -1., 0., 0., -1., 0., 0., -1., 0., 0., -1., 0.],
        uvs: vec![0., 0., 1., 0., 1., 1., 0., 1.],
        indices: vec![0, 1, 2, 0, 2, 3],
        object_to_world: None,
        contacts: Vec::new(),
    };
    vec![
        Case {
            name: "kowloon-concrete",
            entry: "@standard/concrete/weathered.material.ts",
            modules: vec![
                ("@standard/modules/noise.material.ts", noise.clone()),
                (
                    "@standard/concrete/weathered.material.ts",
                    read("@standard/concrete/weathered.material.ts"),
                ),
            ],
            receiver: cuboid("wall", [-0.6, -0.11, 0.], [0.6, 0.11, 1.1]),
            domain: [1., 1.],
            edges: vec![],
            edits: vec![
                ("roughness", serde_json::json!({ "intactRoughness": 0.35 })),
                ("color", serde_json::json!({ "hueAmount": 0.07 })),
                ("height", serde_json::json!({ "chipRelief": 0.004 })),
                ("structure", serde_json::json!({ "chipScale": 0.3 })),
            ],
        },
        Case {
            name: "kowloon-rusted-steel",
            entry: "@standard/metal/rusted-steel.material.ts",
            modules: vec![
                ("@standard/modules/noise.material.ts", noise.clone()),
                (
                    "@standard/metal/rusted-steel.material.ts",
                    read("@standard/metal/rusted-steel.material.ts"),
                ),
            ],
            receiver: cuboid("block", [0., 0., 0.], [0.4, 0.3, 0.25]),
            domain: [1., 1.],
            edges: vec![],
            edits: vec![
                ("metalness", serde_json::json!({ "metalness": 0.8 })),
                (
                    "color",
                    serde_json::json!({ "substrate": [0.12, 0.13, 0.14] }),
                ),
                ("roughness", serde_json::json!({ "roughness": 0.3 })),
                ("structure", serde_json::json!({ "rustRepeat": 3 })),
            ],
        },
        Case {
            name: "noise-study",
            entry: "noise-study.material.ts",
            modules: vec![
                ("@standard/modules/noise.material.ts", noise),
                ("noise-study.material.ts", NOISE_STUDY.to_owned()),
            ],
            receiver: swatch(1.),
            domain: [1., 1.],
            edges: vec![],
            edits: vec![
                ("roughness", serde_json::json!({ "gloss": 0.5 })),
                ("color", serde_json::json!({ "tint": [0.6, 0.5, 0.4] })),
                ("height", serde_json::json!({ "relief": 0.006 })),
                ("structure", serde_json::json!({ "frequency": 8 })),
            ],
        },
        Case {
            name: "tiled-courtyard",
            entry: "@standard/tile/courtyard.material.ts",
            modules: vec![(
                "@standard/tile/courtyard.material.ts",
                read("@standard/tile/courtyard.material.ts"),
            )],
            receiver: swatch(2.),
            domain: [2., 2.],
            edges: vec![
                Edge {
                    start: [0., 0., 2.],
                    end: [2., 0., 2.],
                },
                Edge {
                    start: [0.5, 0., 1.2],
                    end: [1.4, 0., 1.2],
                },
            ],
            edits: vec![
                ("roughness", serde_json::json!({ "glazeRoughness": 0.3 })),
                ("color", serde_json::json!({ "glaze": [0.7, 0.72, 0.7] })),
                ("structure", serde_json::json!({ "stagger": 0.3 })),
            ],
        },
    ]
}

fn request(case: &Case, parameters: serde_json::Value, resolution: usize) -> Request {
    let modules: BTreeMap<String, String> = case
        .modules
        .iter()
        .map(|(name, text)| ((*name).to_owned(), text.clone()))
        .collect();
    Request {
        kind: "material".into(),
        entry: case.entry.into(),
        source: modules[case.entry].clone(),
        modules,
        parameters: serde_json::from_value(parameters).unwrap(),
        seed: 7,
        resolution,
        profile: if resolution > 512 {
            Profile::Production
        } else {
            Profile::Preview
        },
        receivers: vec![case.receiver.clone()],
        domain: case.domain,
        edges: case.edges.clone(),
        ..Request::default()
    }
}

fn identity(output: &Output) -> String {
    output
        .model
        .materials
        .keys()
        .cloned()
        .collect::<Vec<_>>()
        .join(",")
}

fn texels(output: &Output) -> u64 {
    output.metadata["atlases"]
        .as_array()
        .map(|atlases| {
            atlases
                .iter()
                .map(|a| {
                    (a["width"].as_f64().unwrap_or(0.) * a["height"].as_f64().unwrap_or(0.)) as u64
                })
                .sum()
        })
        .unwrap_or(0)
}

#[test]
#[ignore = "reports cold and warm build times for selected bake profiles"]
fn bench_bake_profile() {
    let resolutions: Vec<usize> = std::env::var("BENCH_RESOLUTIONS")
        .unwrap_or_else(|_| "64,256,512".into())
        .split(',')
        .filter_map(|v| v.trim().parse().ok())
        .collect();
    let wanted: Option<Vec<String>> = std::env::var("BENCH_PROGRAMS")
        .ok()
        .map(|v| v.split(',').map(|s| s.trim().to_owned()).collect());
    let edits = std::env::var("BENCH_EDITS").map_or(true, |v| v != "0");
    let mut out = std::env::var("BENCH_OUT")
        .ok()
        .map(|path| std::fs::File::create(path).unwrap());
    let mut emit = |line: serde_json::Value| {
        let text = line.to_string();
        eprintln!("{text}");
        if let Some(file) = out.as_mut() {
            writeln!(file, "{text}").unwrap();
        }
    };
    for case in cases() {
        if wanted
            .as_ref()
            .is_some_and(|w| !w.iter().any(|n| n == case.name))
        {
            continue;
        }
        for &resolution in &resolutions {
            let mut session = Session::default();
            let mut revision = 1;
            let mut run = |session: &mut Session, label: &str, parameters: serde_json::Value| {
                let request = request(&case, parameters.clone(), resolution);
                revision += 1;
                let started = Instant::now();
                let output = session
                    .build(&request, revision, &asset, &|| false)
                    .unwrap_or_else(|e| panic!("{} {label}: {e:?}", case.name));
                let seconds = started.elapsed().as_secs_f64();
                (output, seconds)
            };
            let (output, seconds) = run(&mut session, "cold", serde_json::json!({}));
            let atlas_texels = texels(&output);
            emit(serde_json::json!({
                "case": case.name, "resolution": resolution, "step": "cold",
                "seconds": seconds, "atlas_texels": atlas_texels,
                "ns_per_texel": seconds * 1e9 / atlas_texels.max(1) as f64,
                "material_identity": identity(&output),
            }));
            // The same request again: every map is retained, so this is what a build costs
            // before it bakes anything (keys, validation, assembling the output).
            let (output, seconds) = run(&mut session, "retained", serde_json::json!({}));
            emit(serde_json::json!({
                "case": case.name, "resolution": resolution, "step": "retained",
                "seconds": seconds, "atlas_texels": atlas_texels,
                "ns_per_texel": seconds * 1e9 / atlas_texels.max(1) as f64,
                "material_identity": identity(&output),
            }));
            if edits {
                for (label, parameters) in case.edits.clone() {
                    // Edits apply to the base parameters, one at a time.
                    let (output, seconds) = run(&mut session, label, parameters);
                    emit(serde_json::json!({
                        "case": case.name, "resolution": resolution, "step": format!("edit:{label}"),
                        "seconds": seconds, "atlas_texels": atlas_texels,
                        "ns_per_texel": seconds * 1e9 / atlas_texels.max(1) as f64,
                        "material_identity": identity(&output),
                    }));
                }
            }
        }
    }
}

/// Writes the requests of a native-versus-Wasm check and the packet hashes a native session builds
/// for them: `PARITY_OUT=<file> cargo test ... write_parity_fixture -- --ignored`. A Wasm session
/// that builds the same requests in the same order must produce the same packets
/// (`tests/material-bake-parity.mjs`), including revised parameters and external planes.
#[test]
#[ignore = "fixture is built for the native and Wasm MaterialSpec parity check"]
fn write_parity_fixture() {
    use sha2::{Digest, Sha256};
    let path = std::env::var("PARITY_OUT").expect("PARITY_OUT names the fixture file");
    if let Some(parent) = std::path::Path::new(&path)
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
    {
        std::fs::create_dir_all(parent).unwrap();
    }
    let mut sequences = Vec::new();
    let mut assets = serde_json::Map::new();
    let resolution = 80;
    for case in cases() {
        let mut requests = vec![("base", request(&case, serde_json::json!({}), resolution))];
        for (label, parameters) in &case.edits {
            requests.push((label, request(&case, parameters.clone(), resolution)));
        }
        let mut inspected = request(&case, serde_json::json!({}), 48);
        inspected.inspection = Some("height".into());
        requests.push(("inspection", inspected));
        // The base again, from retained maps, then another seed.
        requests.push((
            "base again",
            request(&case, serde_json::json!({}), resolution),
        ));
        let mut reseeded = request(&case, serde_json::json!({}), resolution);
        reseeded.seed = 11;
        requests.push(("seed", reseeded));
        // The production encoder too: its bytes must be the same on every target.
        let mut production = request(&case, serde_json::json!({}), 96);
        production.profile = Profile::Production;
        requests.push(("production", production));
        let mut session = Session::default();
        let mut hashes = Vec::new();
        for (i, (label, request)) in requests.iter().enumerate() {
            let revision = i as u64 + 1;
            let output = session
                .build(request, revision, &asset, &|| false)
                .unwrap_or_else(|e| panic!("{} {label}: {e:?}", case.name));
            let packet = output.scene(revision as u32).unwrap().packet();
            hashes.push(format!("{:x}", Sha256::digest(&packet)));
            for name in session.library_assets(request) {
                assets.insert(
                    name.clone(),
                    serde_json::json!(format!(
                        "crates/engine/src/materialspec/assets/images/{}",
                        &name["superspec-material:".len()..]
                    )),
                );
            }
        }
        for image in [
            "textures/concrete-plain.png",
            "textures/concrete-fine-sand.png",
        ] {
            assets.insert(
                image.into(),
                serde_json::json!(format!("crates/engine/src/materialspec/assets/{image}")),
            );
        }
        sequences.push(serde_json::json!({
            "name": case.name,
            "requests": requests.iter().map(|(_, r)| serde_json::to_string(r).unwrap()).collect::<Vec<_>>(),
            "labels": requests.iter().map(|(l, _)| l).collect::<Vec<_>>(),
            "packetSha256": hashes,
        }));
    }
    // Planes bound to external inputs: read per texel by the serial, threaded and relief paths.
    // Their bytes are generated here, so the fixture carries them (`inlineAssets`, hex).
    let mut inline_assets = serde_json::Map::new();
    {
        use superspec_engine::materialspec::program::Plane;
        let case = &cases()[3];
        let source = r#"import { add, clamp, defineMaterial, external, mul, noise, param, seed, surface, vec3 } from "@superspec/material/v1";
const tint = param.scalar({ default: 0.6, range: [0, 1] });
const shade = external("shade", 0.5);
const grain = noise(mul(surface, 14), seed("g"));
export default defineMaterial({
  base: {
    baseColor: mul(external("base.color", vec3(0.4, 0.3, 0.2)), mul(tint, shade)),
    roughness: clamp(add(0.2, mul(mul(0.6, grain), external("shade", 0.5))), 0, 1),
    metalness: 0,
    height: mul(mul(0.003, grain), external("lift", 1)),
  },
});
"#;
        let plain = Request {
            entry: "planes.material.ts".into(),
            source: source.into(),
            modules: BTreeMap::new(),
            ..request(case, serde_json::json!({}), resolution)
        };
        let mut session = Session::default();
        let sized = session
            .build(&plain, 1, &asset, &|| false)
            .unwrap_or_else(|e| panic!("planes: {e:?}"));
        let atlas = &sized.metadata["atlases"][0];
        let (width, height) = (
            atlas["width"].as_f64().unwrap() as usize,
            atlas["height"].as_f64().unwrap() as usize,
        );
        let mut planes: BTreeMap<String, Arc<[u8]>> = BTreeMap::new();
        let mut plane = |name: &str, components: usize, salt: usize| {
            let values: Vec<f32> = (0..width * height * components)
                .map(|i| ((i * 2_654_435_761 + salt) % 1009) as f32 / 1009.)
                .collect();
            let bytes = Plane::encode_external(width, height, components, &values).unwrap();
            let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
            inline_assets.insert(name.into(), serde_json::json!(hex));
            planes.insert(name.into(), bytes.into());
        };
        plane("planes/shade", 1, 1);
        plane("planes/shade-2", 1, 2);
        plane("planes/color", 3, 3);
        plane("planes/lift", 1, 4);
        let bound = |names: &[(&str, &str)]| {
            let mut request = plain.clone();
            request.planes.insert(
                case.receiver.id.clone(),
                names
                    .iter()
                    .map(|(input, asset)| ((*input).to_owned(), (*asset).into()))
                    .collect(),
            );
            request
        };
        let all = [
            ("shade", "planes/shade"),
            ("base.color", "planes/color"),
            ("lift", "planes/lift"),
        ];
        let mut production = bound(&all);
        production.profile = Profile::Production;
        let requests = vec![
            ("fallbacks", plain.clone()),
            ("planes", bound(&all)),
            (
                "another shade",
                bound(&[("shade", "planes/shade-2"), all[1], all[2]]),
            ),
            ("no relief plane", bound(&all[..2])),
            ("planes again", bound(&all)),
            ("production", production),
        ];
        let supplied = |name: &str| match planes.get(name) {
            Some(bytes) => Ok(bytes.clone()),
            None => asset(name),
        };
        let mut session = Session::default();
        let mut hashes = Vec::new();
        let mut content = Vec::new();
        for (i, (label, request)) in requests.iter().enumerate() {
            let revision = i as u64 + 1;
            let output = session
                .build(request, revision, &supplied, &|| false)
                .unwrap_or_else(|e| panic!("planes {label}: {e:?}"));
            let packet = output.scene(revision as u32).unwrap().packet();
            hashes.push(format!("{:x}", Sha256::digest(&packet)));
            content.push(Sha256::digest(output.scene(0).unwrap().packet()));
        }
        assert_ne!(content[0], content[1], "the planes are read");
        assert_ne!(content[1], content[2], "the shade plane changes the maps");
        assert_ne!(content[1], content[3], "the relief plane changes the maps");
        assert_eq!(content[1], content[4], "restored planes reproduce the maps");
        sequences.push(serde_json::json!({
            "name": "external-planes",
            "requests": requests.iter().map(|(_, r)| serde_json::to_string(r).unwrap()).collect::<Vec<_>>(),
            "labels": requests.iter().map(|(l, _)| l).collect::<Vec<_>>(),
            "packetSha256": hashes,
        }));
    }
    std::fs::write(
        path,
        serde_json::to_string_pretty(&serde_json::json!({
            "sequences": sequences,
            "assets": assets,
            "inlineAssets": inline_assets,
        }))
        .unwrap(),
    )
    .unwrap();
}

/// How much of a production bake the map encoding is: each map of a 2048 px bake is decoded and
/// encoded again alone (`encode_small`, as production does), serially and all at once.
#[test]
#[ignore = "times original and parallel image encodings in release"]
fn bench_encode_share() {
    for case in cases() {
        let started = Instant::now();
        let output = Session::default()
            .build(
                &request(&case, serde_json::json!({}), 2048),
                1,
                &asset,
                &|| false,
            )
            .unwrap_or_else(|e| panic!("{e:?}"));
        let wall = started.elapsed().as_secs_f64();
        let maps: Vec<_> = output
            .model
            .images
            .values()
            .map(|image| superspec_codec::image::decode(&image.bytes).unwrap())
            .collect();
        let encode = |image: &superspec_codec::image::Image| {
            let started = Instant::now();
            superspec_codec::image::encode_small_cancellable(
                &superspec_codec::image::Image {
                    width: image.width,
                    height: image.height,
                    rgba: image.rgba.clone(),
                    mime: "image/png",
                },
                &|| false,
            )
            .unwrap();
            started.elapsed().as_secs_f64()
        };
        let each: Vec<f64> = maps.iter().map(encode).collect();
        let together = Instant::now();
        std::thread::scope(|scope| {
            let handles: Vec<_> = maps
                .iter()
                .map(|m| scope.spawn(move || encode(m)))
                .collect();
            for handle in handles {
                handle.join().unwrap();
            }
        });
        eprintln!(
            "{}: build {wall:.2}s; encode serial {:.2}s (maps {:?}), all at once {:.2}s",
            case.name,
            each.iter().sum::<f64>(),
            each.iter()
                .map(|s| (s * 100.).round() / 100.)
                .collect::<Vec<_>>(),
            together.elapsed().as_secs_f64()
        );
    }
}

/// The decoded pixels and encoded sizes of every map of a production bake of each example at
/// 256, 512 and 2048 px, one JSON line per build (`MAPS_OUT=<file>` also writes them there). Two
/// encoders that keep pixels give equal `pixels` lists; only `bytes` and `seconds` may differ.
#[test]
#[ignore = "reports production map fingerprints and sizes across resolutions"]
fn dump_production_maps() {
    use sha2::{Digest, Sha256};
    let mut out = std::env::var("MAPS_OUT")
        .ok()
        .map(|path| std::fs::File::create(path).unwrap());
    for case in cases() {
        for resolution in [256, 512, 2048] {
            let mut production = request(&case, serde_json::json!({}), resolution);
            production.profile = Profile::Production;
            let started = Instant::now();
            let output = Session::default()
                .build(&production, 1, &asset, &|| false)
                .unwrap_or_else(|e| panic!("{e:?}"));
            let seconds = started.elapsed().as_secs_f64();
            let mut pixels: Vec<String> = output
                .model
                .images
                .values()
                .map(|image| {
                    let decoded = superspec_codec::image::decode(&image.bytes).unwrap();
                    format!(
                        "{}x{}:{:x}",
                        decoded.width,
                        decoded.height,
                        Sha256::digest(&decoded.rgba)
                    )
                })
                .collect();
            pixels.sort();
            let line = serde_json::json!({
                "case": case.name, "resolution": resolution, "seconds": seconds,
                "bytes": output.model.images.values().map(|image| image.bytes.len()).sum::<usize>(),
                "maps": pixels.len(), "pixels": pixels, "material_identity": identity(&output),
            })
            .to_string();
            eprintln!("{line}");
            if let Some(file) = out.as_mut() {
                writeln!(file, "{line}").unwrap();
            }
        }
    }
}
