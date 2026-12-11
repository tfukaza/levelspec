use serde_json::{Value, json};
use std::{cell::RefCell, collections::BTreeMap, fs, path::Path, process::Command};
use superspec_engine::{
    materialspec::authoring::Inputs,
    worldspec::themes::kowloon::authoring::{atlas, kit::lettering},
};

fn fixture(name: &str) -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/offline")
        .join(name)
}
fn run(arguments: &[&std::ffi::OsStr]) -> std::process::Output {
    Command::new(env!("CARGO_BIN_EXE_superspec-materials"))
        .args(arguments)
        .output()
        .unwrap()
}
/// A published map decodes as a nonempty image.
fn image(name: &str, bytes: &[u8]) {
    let image = superspec_codec::image::decode(bytes).unwrap_or_else(|e| panic!("{name}: {e}"));
    assert!(image.width > 0 && image.height > 0, "{name}");
}
fn names(directory: &Path) -> Vec<String> {
    let mut names = fs::read_dir(directory)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect::<Vec<_>>();
    names.sort();
    names
}

#[test]
fn intrinsic_maps_publish_decodable_images_and_refuse_occupied_output() {
    let temp = tempfile::tempdir().unwrap();
    let occupied = temp.path().join("occupied");
    fs::create_dir(&occupied).unwrap();
    fs::write(occupied.join("sentinel"), b"retained").unwrap();
    assert!(
        !run(&["brushed-metal".as_ref(), occupied.as_os_str()])
            .status
            .success()
    );
    assert_eq!(names(&occupied), ["sentinel"]);
    assert_eq!(fs::read(occupied.join("sentinel")).unwrap(), b"retained");
    let output = temp.path().join("fresh");
    let result = run(&["brushed-metal".as_ref(), output.as_os_str()]);
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    assert_eq!(
        names(&output),
        [
            "brushed-metal-normal.png",
            "brushed-metal-properties.png",
            "brushed-metal.png"
        ]
    );
    for name in names(&output) {
        image(&name, &fs::read(output.join(&name)).unwrap());
    }
}

#[test]
fn prepares_optional_reflection_layers_from_a_bounded_srgb_capture() {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let temp = tempfile::tempdir().unwrap();
    let input = temp.path().join("captures.json");
    let field = json!({"version": 1, "width": 1, "height": 1,
        "probes": [{"id": "sample", "min": [-1, -1, -1], "max": [1, 1, 1],
            "center": [0, 0, 0], "fade": 0.25, "rgb": STANDARD.encode([255, 128, 0])}]
    });
    fs::write(&input, serde_json::to_vec(&field).unwrap()).unwrap();
    for strong in [false, true] {
        let out = temp.path().join(if strong { "strong" } else { "filtered" });
        let mut command = vec![
            "prepare-reflections".as_ref(),
            input.as_os_str(),
            out.as_os_str(),
        ];
        if strong {
            command.push("--strong".as_ref());
        }
        let result = run(&command);
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        let mut prepared: Value =
            serde_json::from_slice(&fs::read(out.join("reflection-probes.json")).unwrap()).unwrap();
        let layers = prepared["probes"][0]
            .as_object_mut()
            .unwrap()
            .remove("preparedLayers")
            .unwrap();
        assert_eq!(
            prepared
                .as_object_mut()
                .unwrap()
                .remove("preparedLayersVersion"),
            Some(json!(1))
        );
        assert_eq!(prepared, field);
        let linear = STANDARD.encode([255, 55, 0]);
        assert_eq!(layers["filtered"], linear);
        assert_eq!(layers["strong"].as_str(), strong.then_some(linear.as_str()));
    }
    fs::write(
        &input,
        br#"{"version":1,"width":257,"height":1,"probes":[]}"#,
    )
    .unwrap();
    let invalid = temp.path().join("invalid");
    let rejected = run(&[
        "prepare-reflections".as_ref(),
        input.as_os_str(),
        invalid.as_os_str(),
    ]);
    assert!(!rejected.status.success());
    assert!(!invalid.exists());
}

#[test]
fn regenerated_material_companions_keep_the_shipped_pixels() {
    let temp = tempfile::tempdir().unwrap();
    let recipes = [
        (
            "sand-cast-iron",
            [512, 512],
            &["drain-base.png", "drain-normal.png", "drain-properties.png"][..],
        ),
        (
            "ribbed-opal-cover",
            [256, 1024],
            &[
                "batten-opal-emission.png",
                "batten-opal-normal.png",
                "batten-opal-properties.png",
                "batten-opal.png",
            ][..],
        ),
        (
            "bulkhead-reflection",
            [384, 384],
            &["bulkhead-spun-metal-reflection.png"][..],
        ),
        (
            "vine-leaves",
            [1024, 1024],
            &["creeping-fig-leaf-properties.png", "creeping-fig-leaf.png"][..],
        ),
        (
            "passage-ochre",
            [2048, 1024],
            &["ochre-base.png", "ochre-normal.png", "ochre-properties.png"][..],
        ),
        (
            "maintenance-zinc",
            [192, 192],
            &["maintenance-zinc.png"][..],
        ),
        (
            "passage-art",
            [1024, 384],
            &["passage-left.png", "passage.png"][..],
        ),
        (
            "maintenance-markings",
            [1024, 512],
            &["maintenance-markings.png"][..],
        ),
        (
            "cabinet-markings",
            [512, 512],
            &["cabinet-markings.png"][..],
        ),
        (
            "casement-finishes",
            [512, 512],
            &[
                "casement-enamel-normal.png",
                "casement-enamel-properties.png",
                "casement-enamel.png",
                "casement-nickel-normal.png",
                "casement-nickel-properties.png",
                "casement-nickel.png",
                "casement-surround-normal.png",
                "casement-surround-properties.png",
                "casement-surround.png",
            ][..],
        ),
    ];
    for (recipe, dimensions, expected) in recipes {
        let output = temp.path().join(recipe);
        let result = run(&[recipe.as_ref(), output.as_os_str()]);
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        assert_eq!(names(&output), expected);
        if recipe == "bulkhead-reflection" {
            let png = run(&[recipe.as_ref(), "-".as_ref()]);
            assert!(
                png.status.success(),
                "{}",
                String::from_utf8_lossy(&png.stderr)
            );
            assert_eq!(png.stdout, fs::read(output.join(expected[0])).unwrap());
        }
        if recipe == "cabinet-markings" {
            let explicit = temp.path().join("explicit-cabinet");
            let source = Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../engine/src/worldspec/themes/kowloon/authoring")
                .join("cabinet_markings/transfer-print.png");
            let result = run(&[recipe.as_ref(), source.as_os_str(), explicit.as_os_str()]);
            assert!(
                result.status.success(),
                "{}",
                String::from_utf8_lossy(&result.stderr)
            );
            assert_eq!(
                fs::read(explicit.join(expected[0])).unwrap(),
                fs::read(output.join(expected[0])).unwrap()
            );
            let jpeg = Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../engine/src/materialspec/assets/images/posters-atlas.jpg");
            let invalid = temp.path().join("invalid-cabinet");
            let result = run(&[recipe.as_ref(), jpeg.as_os_str(), invalid.as_os_str()]);
            assert!(!result.status.success());
            let message = String::from_utf8_lossy(&result.stderr);
            assert!(message.contains("posters-atlas.jpg") && message.contains("a PNG source"));
            assert!(!invalid.exists());
        }
        for name in expected {
            let asset = superspec_catalog::asset(&format!("@standard/images/{name}")).unwrap();
            let source = Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../engine/src")
                .join(asset.source);
            let shipped = superspec_codec::image::decode(&fs::read(source).unwrap()).unwrap();
            let actual =
                superspec_codec::image::decode(&fs::read(output.join(name)).unwrap()).unwrap();
            assert_eq!([actual.width, actual.height], dimensions);
            assert!(actual.rgba == shipped.rgba, "{name} pixels differ");
        }
    }
}

#[test]
fn theme_catalog_publishes_exclusively_after_input_failures() {
    let temp = tempfile::tempdir().unwrap();
    let source = fixture("bags.json");
    let output = temp.path().join("bags.json");
    let missing = temp.path().join("missing.json");
    assert!(
        !run(&[
            "bag-clusters".as_ref(),
            missing.as_os_str(),
            output.as_os_str()
        ])
        .status
        .success()
    );
    assert!(!output.exists());
    let invalid = temp.path().join("invalid.json");
    fs::write(&invalid, b"{}").unwrap();
    assert!(
        !run(&[
            "bag-clusters".as_ref(),
            invalid.as_os_str(),
            output.as_os_str()
        ])
        .status
        .success()
    );
    assert!(!output.exists());
    let occupied = temp.path().join("occupied.json");
    fs::write(&occupied, b"retained").unwrap();
    assert!(
        !run(&[
            "bag-clusters".as_ref(),
            source.as_os_str(),
            occupied.as_os_str()
        ])
        .status
        .success()
    );
    assert_eq!(fs::read(&occupied).unwrap(), b"retained");
    let result = run(&[
        "bag-clusters".as_ref(),
        source.as_os_str(),
        output.as_os_str(),
    ]);
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let catalog: Value = serde_json::from_slice(&fs::read(output).unwrap()).unwrap();
    assert!(catalog.is_object() || catalog.is_array());
}

#[test]
fn theme_atlas_accepts_memory_sources_in_the_original_order_and_recovers_from_corruption() {
    let directory = Path::new("virtual");
    let source_names = [
        "catalog.json",
        "chicken-color",
        "chicken-properties",
        "slices-color",
    ];
    let sources = RefCell::new(
        source_names
            .into_iter()
            .map(|name| {
                (
                    directory.join(name),
                    fs::read(fixture(&format!("food/{name}"))).unwrap(),
                )
            })
            .collect::<BTreeMap<_, _>>(),
    );
    let reads = RefCell::new(Vec::new());
    let read = |path: &Path| {
        reads
            .borrow_mut()
            .push(path.file_name().unwrap().to_str().unwrap().to_owned());
        sources
            .borrow()
            .get(path)
            .cloned()
            .ok_or_else(|| "missing fixture source".to_owned())
    };
    let exists = |path: &Path| sources.borrow().contains_key(path);
    let catalog = |_: &str| panic!("this recipe must use its caller's source catalog");
    let inputs = Inputs {
        read: &read,
        exists: &exists,
        catalog: &catalog,
    };
    let files = atlas::pack(&inputs, directory, true).unwrap();
    assert_eq!(
        *reads.borrow(),
        [
            "catalog.json",
            "chicken-color",
            "chicken-properties",
            "chicken-color",
            "chicken-properties",
            "chicken-color",
            "chicken-properties",
            "slices-color"
        ]
    );
    assert_eq!(
        files
            .iter()
            .map(|(name, _)| name.as_str())
            .collect::<Vec<_>>(),
        [
            "restaurant-food.png",
            "restaurant-food-normal.png",
            "restaurant-food-properties.png",
            "restaurant-food.json"
        ]
    );
    for (name, bytes) in &files {
        if name.ends_with(".png") {
            image(name, bytes);
        }
    }
    let original = sources
        .borrow_mut()
        .insert(directory.join("chicken-color"), b"invalid image".to_vec())
        .unwrap();
    assert!(atlas::pack(&inputs, directory, true).is_err());
    sources
        .borrow_mut()
        .insert(directory.join("chicken-color"), original);
    assert_eq!(atlas::pack(&inputs, directory, true).unwrap(), files);

    let temp = tempfile::tempdir().unwrap();
    let output = temp.path().join("food");
    let result = run(&[
        "pack-restaurant-food".as_ref(),
        fixture("food").as_os_str(),
        output.as_os_str(),
    ]);
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    for (name, bytes) in files {
        assert_eq!(fs::read(output.join(name)).unwrap(), bytes);
    }
}

#[test]
fn lettering_checks_capacity_before_acquiring_fonts_and_propagates_loader_failure() {
    let extra: String = (0x3400..0x3800)
        .map(|value| char::from_u32(value).unwrap())
        .collect();
    assert!(
        lettering::bake(&extra, &mut |_| panic!(
            "oversized glyph set must fail before font acquisition"
        ))
        .is_err()
    );
    let mut seen = Vec::new();
    let error = lettering::bake("", &mut |spec| {
        seen.push((spec.filename, spec.weight));
        Err("fixture font unavailable".into())
    })
    .unwrap_err();
    assert_eq!(error, "fixture font unavailable");
    assert_eq!(seen, [("NotoSansHK[wght].ttf", Some(900.))]);
}

#[test]
fn lettering_extension_rejects_another_atlas_before_acquiring_fonts() {
    let other = superspec_codec::image::Image {
        width: 2,
        height: 2,
        rgba: vec![255; 16],
        mime: "image/png",
    };
    let error = lettering::extend("修", &other, &mut |_| {
        panic!("an image of another layout must fail before font acquisition")
    })
    .unwrap_err();
    assert!(error.contains("cannot be extended"), "{error}");
}

fn embedded_maps(invalid_properties: bool) -> Vec<u8> {
    let document: Value = json!({
        "materials":[{"pbrMetallicRoughness":{"baseColorTexture":{"index":0},"metallicRoughnessTexture":{"index":1}}}],
        "textures":[{"source":0},{"source":1}],
        "images":[{"bufferView":0},{"bufferView":1}],
        "bufferViews":[{"buffer":0,"byteOffset":0,"byteLength":4},{"buffer":0,"byteOffset":if invalid_properties {100} else {4},"byteLength":4}]
    });
    let mut json = serde_json::to_vec(&document).unwrap();
    while !json.len().is_multiple_of(4) {
        json.push(b' ');
    }
    let mut bytes = b"glTF".to_vec();
    for number in [2_u32, (28 + json.len() + 8) as u32, json.len() as u32] {
        bytes.extend(number.to_le_bytes());
    }
    bytes.extend(b"JSON");
    bytes.extend(json);
    bytes.extend(8_u32.to_le_bytes());
    bytes.extend(b"BIN\0new-pbr!");
    bytes
}

#[test]
fn embedded_image_failure_preserves_original_channel_publication_order() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("source.glb");
    let output = temp.path().join("maps");
    fs::create_dir(&output).unwrap();
    for name in ["color", "normal", "properties"] {
        fs::write(output.join(format!("item-{name}")), b"old").unwrap();
    }
    fs::write(&source, embedded_maps(true)).unwrap();
    let arguments = [
        "extract-glb-maps".as_ref(),
        source.as_os_str(),
        "item".as_ref(),
        output.as_os_str(),
    ];
    assert!(!run(&arguments).status.success());
    assert_eq!(fs::read(output.join("item-color")).unwrap(), b"new-");
    assert!(!output.join("item-normal").exists());
    assert_eq!(fs::read(output.join("item-properties")).unwrap(), b"old");
    fs::write(&source, embedded_maps(false)).unwrap();
    let result = run(&arguments);
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    assert_eq!(fs::read(output.join("item-properties")).unwrap(), b"pbr!");
}
