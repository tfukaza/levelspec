//! Noise, power, triplanar, varied image sampling and receiver bounds primitives, plus the
//! cheaper evaluation modes bakes use. Expectations come from closed forms and constructed images.
use std::collections::BTreeMap;
use superspec_engine::materialspec::program::{
    self, BakeRequest, Domain, FieldValue, Image, Inputs, Program, Sample, Sources,
};

/// A recipe of the fields `lets` and the base channels `base`, written in the SDK's names.
fn material(lets: &str, base: &str) -> String {
    format!(
        "import {{ boundsMax, boundsMin, cellular, clamp, cos, defineMaterial, div, exp, fbm, hash, macroVariation, mul, noise, pow, seed, sub, textureScaleBlend, textureScatter, textureTiling, triplanarWeights, uv, valueNoise, variedColor, vec2, vec3, voronoiColor, world }} from \"@superspec/material/v1\";\n\
         {lets}\n\
         export default defineMaterial({{ base: {{ {base} }} }});\n"
    )
}

fn compile(text: &str) -> Result<Program, Vec<program::ProgramDiagnostic>> {
    program::compile(&Sources {
        entry: "main.material.ts".into(),
        modules: BTreeMap::from([("main.material.ts".into(), text.into())]),
    })
}

fn recipe(lets: &str, base: &str) -> Program {
    compile(&material(lets, base)).unwrap_or_else(|e| panic!("{e:?}"))
}

fn field(inputs: &Inputs, sample: &Sample, expression: &str) -> Result<FieldValue, String> {
    let program = compile(&material(
        &format!("const x = {expression};"),
        "baseColor: vec3(0.5)",
    ))
    .map_err(|e| e[0].message.clone())?;
    let out = program.evaluate(inputs, sample).map_err(|e| e.message)?;
    Ok(out.fields["x"].clone())
}

fn scalar(expression: &str) -> f64 {
    match field(&Inputs::default(), &Sample::default(), expression).unwrap() {
        FieldValue::Scalar(v) => v,
        other => panic!("{other:?}"),
    }
}

fn vec3(inputs: &Inputs, sample: &Sample, expression: &str) -> [f64; 3] {
    match field(inputs, sample, expression).unwrap() {
        FieldValue::Vec3(v) => v,
        other => panic!("{other:?}"),
    }
}

fn close(a: [f64; 3], b: [f64; 3], tolerance: f64) -> bool {
    (0..3).all(|i| (a[i] - b[i]).abs() <= tolerance)
}

#[test]
fn hash_is_stable_per_lattice_cell_and_seed() {
    let a = scalar("hash(vec2(3.2, -1.7), 5.0)");
    assert_eq!(
        a,
        scalar("hash(vec2(3.9, -1.1), 5.0)"),
        "the same floor cell"
    );
    assert_ne!(a, scalar("hash(vec2(4.2, -1.7), 5.0)"), "a neighbor cell");
    assert_ne!(a, scalar("hash(vec2(3.2, -1.7), 6.0)"), "another seed");
    assert_ne!(
        a,
        scalar("hash(vec3(3.2, -1.7, 1.0), 5.0)"),
        "a third coordinate"
    );
    for value in [
        a,
        scalar("hash(2.0, 1.0)"),
        scalar("hash(vec3(-9.0, 4.0, 7.0), 0.0)"),
    ] {
        assert!((0.0..1.0).contains(&value), "{value}");
    }
}

#[test]
fn tiling_helpers_keep_metric_pitch_and_bound_scatter_to_its_cell() {
    let program = recipe(
        "const p = vec2(world.x, world.y);\n\
         const tiles = textureTiling({ at: p, tileSize: 2, patchSize: 5, detailSize: 0.5, rotation: 180 });\n\
         const macro = macroVariation({ at: p, amount: 0 });\n\
         const stamps = textureScatter({ at: p, spacing: 2, diameter: 0.8, density: 1 });\n\
         const blend = textureScaleBlend({ start: 0.01, end: 0.05 });",
        "baseColor: vec3(stamps.coverage, blend.coarse, macro.offset)",
    );
    let evaluate = |x, y, footprint| {
        program
            .evaluate(&Inputs::default(), &sample_at([x, y, 0.], footprint))
            .unwrap()
            .fields
    };
    let edge = evaluate(-2., 1., 0.03);
    assert_eq!(edge["tiles.uv"], FieldValue::Vec2([-1., 0.5]));
    assert_eq!(edge["tiles.patchSpan"], FieldValue::Scalar(2.5));
    assert_eq!(edge["tiles.detailFootprint"], FieldValue::Scalar(0.25));
    assert_eq!(edge["tiles.randomized"], FieldValue::Bool(true));
    assert_eq!(edge["stamps.coverage"], FieldValue::Scalar(0.));
    assert_eq!(edge["macro.offset"], FieldValue::Scalar(0.));
    let FieldValue::Scalar(blend) = edge["blend.coarse"] else {
        panic!("Expected a scalar")
    };
    assert!((blend - 0.5).abs() < 1e-8);
    assert!((0..20).any(|x| (0..20).any(|y| {
        evaluate(x as f64 * 0.1, y as f64 * 0.1, 0.)["stamps.coverage"] != FieldValue::Scalar(0.)
    })));
    assert_eq!(
        evaluate(0.6, 0.7, 5.)["stamps.coverage"],
        FieldValue::Scalar(0.)
    );
}

#[test]
fn value_noise_is_smooth_bounded_and_fades_with_the_footprint() {
    let at = |x: f64, footprint: f64| match field(
        &Inputs::default(),
        &Sample {
            world: [x, 0.3, 0.7],
            footprint,
            ..Sample::default()
        },
        "valueNoise(world, 2.0)",
    )
    .unwrap()
    {
        FieldValue::Scalar(v) => v,
        other => panic!("{other:?}"),
    };
    let mut previous = at(0., 0.);
    for step in 1..200 {
        let value = at(step as f64 * 0.01, 0.);
        assert!((0.0..=1.0).contains(&value));
        assert!((value - previous).abs() < 0.05, "continuous at step {step}");
        previous = value;
    }
    // A footprint of a whole feature size or more leaves only the mean.
    assert_eq!(at(0.37, 1.0), 0.5);
    let partial = at(0.37, 0.5);
    assert!((partial - 0.5).abs() < (at(0.37, 0.) - 0.5).abs() + 1e-12);
}

#[test]
fn pow_and_exp_follow_their_closed_forms() {
    assert!((scalar("pow(0.5, 3.0)") - 0.125).abs() < 1e-15);
    assert!((scalar("pow(9.0, 0.5)") - 3.).abs() < 1e-15);
    assert!((scalar("exp(-1.0)") - (-1f64).exp()).abs() < 1e-15);
    assert!(
        field(&Inputs::default(), &Sample::default(), "pow(-0.5, 2.0)")
            .unwrap_err()
            .contains("nonnegative")
    );
    assert!(
        field(&Inputs::default(), &Sample::default(), "exp(300.0)")
            .unwrap_err()
            .contains("overflow")
    );
}

#[test]
fn triplanar_weights_raise_the_normal_and_normalize() {
    let w = |n: [f64; 3], k: f64| {
        vec3(
            &Inputs::default(),
            &Sample::default(),
            &format!(
                "triplanarWeights(vec3({}, {}, {}), {k:?})",
                n[0], n[1], n[2]
            ),
        )
    };
    assert!(close(w([0., 0., 1.], 4.), [0., 0., 1.], 1e-15));
    assert!(close(w([1., -1., 0.], 1.), [0.5, 0.5, 0.], 1e-15));
    let (a, b) = (0.6f64.powi(4), 0.8f64.powi(4));
    assert!(close(
        w([0.6, 0., -0.8], 4.),
        [a / (a + b), 0., b / (a + b)],
        1e-12
    ));
}

/// An image whose texels alternate between two bytes in a 2x2 checker, or a solid byte.
fn image(size: usize, bytes: [u8; 2]) -> Image {
    let mut rgba = Vec::with_capacity(size * size * 4);
    for y in 0..size {
        for x in 0..size {
            let byte = bytes[(x + y) % 2];
            rgba.extend([byte, byte, byte, 255]);
        }
    }
    Image {
        width: size,
        height: size,
        rgba,
    }
}

fn inputs(images: &[(&str, Image)]) -> Inputs {
    Inputs {
        images: images
            .iter()
            .map(|(id, image)| ((*id).to_owned(), image.clone().into()))
            .collect(),
        ..Inputs::default()
    }
}

fn sample_at(world: [f64; 3], footprint: f64) -> Sample {
    Sample {
        world,
        footprint,
        ..Sample::default()
    }
}

#[test]
fn varied_sampling_keeps_a_solid_image_and_decodes_srgb() {
    let solid = inputs(&[("solid", image(8, [128, 128]))]);
    // The sRGB transfer function, from its definition.
    let linear = ((128. / 255. + 0.055) / 1.055f64).powf(2.4);
    for (x, y) in [(0.1, 0.2), (3.7, -2.4), (11.3, 5.9)] {
        for correction in ["0.0", "1.0"] {
            let color = vec3(
                &solid,
                &sample_at([x, y, 0.], 0.),
                &format!(
                    "variedColor(\"solid\", vec2(world.x, world.y), 3.0, 6.283, {correction})"
                ),
            );
            assert!(close(color, [linear; 3], 1e-6), "{color:?}");
        }
    }
}

#[test]
fn varied_sampling_restores_contrast_and_filters_to_the_mean() {
    // Black and white texels: the linear mean is one half.
    let checker = inputs(&[("checker", image(16, [0, 255]))]);
    let spread = |correction: &str, footprint: f64| {
        let values: Vec<f64> = (0..400)
            .map(|i| {
                let world = [
                    (i % 20) as f64 * 0.173 + 0.01,
                    (i / 20) as f64 * 0.191 + 0.02,
                    0.,
                ];
                vec3(
                    &checker,
                    &sample_at(world, footprint),
                    &format!(
                        "variedColor(\"checker\", vec2(world.x, world.y), 1.0, 0.32, {correction})"
                    ),
                )[0]
            })
            .collect();
        let mean = values.iter().sum::<f64>() / values.len() as f64;
        let variance = values.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / values.len() as f64;
        (mean, variance)
    };
    let (_, blended) = spread("0.0", 0.);
    let (_, corrected) = spread("1.0", 0.);
    assert!(corrected > blended * 1.05, "{corrected} vs {blended}");
    // A footprint covering many texels samples the coarsest levels: the image mean.
    let (mean, variance) = spread("1.0", 4.);
    assert!(
        (mean - 0.5).abs() < 0.02 && variance < 1e-3,
        "{mean} {variance}"
    );
    // The same coordinate gives the same color.
    let again = |seed: &str| {
        vec3(
            &checker,
            &sample_at([1.234, 5.678, 0.], 0.),
            &format!("variedColor(\"checker\", vec2(world.x, world.y), {seed}, 6.283, 0.0)"),
        )
    };
    assert_eq!(again("1.0"), again("1.0"));
    assert!(
        field(
            &checker,
            &Sample::default(),
            "variedColor(\"missing\", uv, 1.0, 0.3, 1.0)"
        )
        .unwrap_err()
        .contains("not supplied")
    );
}

#[test]
fn varied_detail_uses_a_separate_patch_span_and_fades_to_its_source_mean() {
    let checker = inputs(&[("checker", image(16, [0, 255]))]);
    let expression =
        "variedColor(\"checker\", vec2(world.x, world.y), 3, 0.4, 0.8, true, 2.5, 0.25)";
    let distant = vec3(&checker, &sample_at([0.78, 0.22, 0.], 0.3), expression);
    assert!(close(distant, [0.5; 3], 1e-6));
    assert!((0..12).any(|i| {
        let sample = sample_at([0.78 + i as f64 * 0.057, 0.22, 0.], 0.);
        !close(vec3(&checker, &sample, expression), [0.5; 3], 0.1)
    }));
    let bad_span = "variedColor(\"checker\", vec2(0), 3, 0.4, 0.8, true, 0, 0.25)";
    assert!(
        field(&checker, &Sample::default(), bad_span)
            .unwrap_err()
            .contains("positive patch span")
    );
}

#[test]
fn voronoi_crops_blend_across_cells_and_filter_to_the_source_mean() {
    let source = inputs(&[("checker", image(16, [0, 255]))]);
    let program = recipe(
        "const fine = voronoiColor(\"checker\", vec2(world.x, world.y), 7, 1.0, 0.8, 0.35, 0.24, vec2(0.1, 0.2));
         const large = voronoiColor(\"checker\", vec2(world.x, world.y), 7, 1.0, 0.8, 0.85, 0.24, vec2(0.1, 0.2));
         const reflected = voronoiColor(\"checker\", vec2(world.x, world.y), 7, 1.0, 0.8, 0.85, 0.24, vec2(0.1, 0.2), true);",
        "baseColor: fine",
    );
    let color = |field, x, y, footprint| {
        let result = program
            .evaluate(&source, &sample_at([x, y, 0.], footprint))
            .unwrap();
        let FieldValue::Vec3(value) = result.fields[field] else {
            panic!("Expected a color")
        };
        value
    };
    let mut range = [1.0f64, 0.0f64];
    let mut spacing_changes_color = false;
    let mut mirroring_changes_color = false;
    for row in -4..5 {
        for col in -200..201 {
            let x = col as f64 * 0.0037;
            let y = row as f64 * 0.061;
            let a = color("fine", x, y, 0.);
            let large = color("large", x, y, 0.);
            let reflected = color("reflected", x, y, 0.);
            assert!(close(a, color("fine", x + 0.000001, y, 0.), 0.002));
            assert!(close(large, color("large", x + 0.000001, y, 0.), 0.002));
            assert!(close(
                reflected,
                color("reflected", x + 0.000001, y, 0.),
                0.002
            ));
            spacing_changes_color |= !close(a, large, 0.1);
            mirroring_changes_color |= !close(large, reflected, 0.1);
            range = [range[0].min(a[0]), range[1].max(a[0])];
        }
    }
    assert!(range[1] - range[0] > 0.3, "{range:?}");
    assert!(spacing_changes_color);
    assert!(mirroring_changes_color);
    assert!(close(color("large", 0.78, -0.33, 0.25), [0.5; 3], 1e-6));
}

#[test]
fn receiver_bounds_are_sample_inputs_and_bakes_supply_their_rectangle() {
    let sample = Sample {
        bounds_min: [-1., 0., 0.5],
        bounds_max: [2., 3., 1.5],
        ..Sample::default()
    };
    let extent = vec3(&Inputs::default(), &sample, "sub(boundsMax, boundsMin)");
    assert_eq!(extent, [3., 3., 1.]);
    let program = recipe(
        "const e = sub(boundsMax, boundsMin);",
        "baseColor: clamp(e, 0.0, 1.0)",
    );
    assert!(
        program
            .metadata()
            .required_inputs
            .contains(&"bounds_max".to_owned())
    );
    let baked = program
        .bake(
            &BakeRequest {
                width: 2,
                height: 2,
                domain: Domain {
                    u: [0.5, 0., 0.],
                    v: [0., 0., 0.25],
                    ..Domain::default()
                },
                inspection: Some("e".into()),
            },
            &Inputs::default(),
        )
        .unwrap();
    // The inspection map normalizes nothing for vectors: 0.5 m by 0 m by 0.25 m encodes directly.
    let texel = &baked.inspection.unwrap()[..4];
    assert_eq!(texel, [128, 0, 64, 255]);
}

/// Small deterministic stand-ins for the recipes' images, so the fixture stays portable.
fn fixture_image(size: usize, salt: u32) -> Image {
    let mut rgba = Vec::with_capacity(size * size * 4);
    for i in 0..size * size {
        let h = (i as u32).wrapping_mul(2654435761) ^ salt.wrapping_mul(40503);
        rgba.extend([
            (h & 255) as u8,
            ((h >> 8) & 255) as u8,
            ((h >> 16) & 255) as u8,
            255,
        ]);
    }
    Image {
        width: size,
        height: size,
        rgba,
    }
}

/// The Kowloon ports and the primitives they use, evaluated on a swatch bake and on a crate's
/// creases. Native tests and the Wasm acceptance artifact must produce the same bytes.
pub fn kowloon_program_result() -> Vec<u8> {
    let modules: BTreeMap<String, String> = [
        (
            "@standard/modules/noise.material.ts",
            superspec_catalog::text("@standard/modules/noise.material.ts").unwrap(),
        ),
        (
            "@standard/concrete/weathered.material.ts",
            superspec_catalog::text("@standard/concrete/weathered.material.ts").unwrap(),
        ),
        (
            "@standard/metal/rusted-steel.material.ts",
            superspec_catalog::text("@standard/metal/rusted-steel.material.ts").unwrap(),
        ),
    ]
    .into_iter()
    .map(|(name, text)| (name.to_owned(), text.to_owned()))
    .collect();
    let images: BTreeMap<String, std::sync::Arc<Image>> = [
        ("textures/concrete-plain.png", 24, 1),
        ("textures/concrete-fine-sand.png", 20, 2),
        ("superspec-material:building-plaster-plain.png", 16, 3),
        ("superspec-material:rust.png", 18, 4),
    ]
    .into_iter()
    .map(|(name, size, salt)| (name.to_owned(), fixture_image(size, salt).into()))
    .collect();
    // A 0.4 m crate: its creases drive edge wear, rims and the round-over.
    let (positions, indices) = {
        let (min, max) = ([0., 0., 0.], [0.4, 0.3, 0.25]);
        let corner = |x: usize, y: usize, z: usize| {
            [
                [min[0], max[0]][x],
                [min[1], max[1]][y],
                [min[2], max[2]][z],
            ]
        };
        let faces: [[[usize; 3]; 4]; 6] = [
            [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
            [[0, 1, 0], [1, 1, 0], [1, 0, 0], [0, 0, 0]],
            [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]],
            [[1, 1, 0], [0, 1, 0], [0, 1, 1], [1, 1, 1]],
            [[0, 1, 0], [0, 0, 0], [0, 0, 1], [0, 1, 1]],
            [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]],
        ];
        let (mut positions, mut indices) = (vec![], vec![]);
        for quad in faces {
            let base = (positions.len() / 3) as u32;
            for [x, y, z] in quad {
                positions.extend(corner(x, y, z));
            }
            indices.extend([base, base + 1, base + 2, base, base + 2, base + 3]);
        }
        (positions, indices)
    };
    let features = program::receiver_features(&positions, &indices);
    let mut records = Vec::new();
    for (entry, parameters) in [
        (
            "@standard/concrete/weathered.material.ts",
            serde_json::json!({}),
        ),
        (
            "@standard/concrete/weathered.material.ts",
            serde_json::json!({ "ground": true, "plaster": true, "chipAmount": 0.6 }),
        ),
        (
            "@standard/metal/rusted-steel.material.ts",
            serde_json::json!({}),
        ),
    ] {
        let compiled = program::compile(&Sources {
            entry: entry.into(),
            modules: modules.clone(),
        })
        .unwrap_or_else(|e| panic!("{e:?}"));
        let inputs = Inputs {
            parameters: serde_json::from_value(parameters.clone()).unwrap(),
            seed: 7,
            images: images.clone(),
            ..Inputs::default()
        };
        let bake = compiled
            .bake(
                &BakeRequest {
                    width: 6,
                    height: 5,
                    domain: Domain {
                        u: [0.8, 0., 0.],
                        v: [0., 0., 0.6],
                        ..Domain::default()
                    },
                    inspection: None,
                },
                &inputs,
            )
            .unwrap_or_else(|e| panic!("{entry}: {e:?}"));
        let mut evaluator = compiled
            .evaluator_with_features(&inputs, &features)
            .unwrap();
        let samples: Vec<_> = [
            ([0.2, 0.15, 0.25], [0., 0., 1.]),
            ([0.395, 0.15, 0.25], [0., 0., 1.]),
            ([0.4, 0.01, 0.12], [1., 0., 0.]),
            ([0.21, 0.0, 0.003], [0., -1., 0.]),
        ]
        .into_iter()
        .map(|(world, normal)| {
            let sample = Sample {
                world,
                object: world,
                normal,
                footprint: 0.004,
                surface: [world[0], world[1]],
                bounds_min: [0., 0., 0.],
                bounds_max: [0.4, 0.3, 0.25],
                ..Sample::default()
            };
            serde_json::to_value(evaluator.evaluate_channels(&sample, None).unwrap()).unwrap()
        })
        .collect();
        records.push(serde_json::json!({
            "entry": entry,
            "parameters": parameters,
            "bake": { "baseColor": bake.base_color, "normal": bake.normal, "properties": bake.properties, "height": bake.height_meters },
            "samples": samples,
        }));
    }
    serde_json::to_vec(&records).unwrap()
}

#[test]
fn portable_kowloon_fixture_covers_the_same_native_and_wasm_ports() {
    let bytes = kowloon_program_result();
    let records: Vec<serde_json::Value> = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(records.len(), 3);
    for record in &records {
        assert_eq!(record["samples"].as_array().unwrap().len(), 4);
        assert_eq!(
            record["bake"]["baseColor"].as_array().unwrap().len(),
            6 * 5 * 4
        );
    }
    // The crate edge rusts or rounds differently from its face center.
    let steel = &records[2]["samples"];
    assert_ne!(steel[0], steel[1]);
    assert_eq!(kowloon_program_result(), bytes, "repeatable");
    if let Ok(path) = std::env::var("MATERIAL_KOWLOON_PARITY_OUTPUT") {
        std::fs::write(path, bytes).unwrap();
    }
}

#[test]
fn bake_evaluation_modes_match_full_evaluation() {
    let program = recipe(
        "const n = fbm(div(vec2(world.x, world.y), 0.1), seed(\"a\"), 3);\nconst unused = mul(n, 2.0);",
        "baseColor: vec3(n), roughness: n, height: mul(n, 0.01)",
    );
    let inputs = Inputs::default();
    let mut evaluator = program.evaluator(&inputs).unwrap();
    for i in 0..20 {
        let sample = sample_at([i as f64 * 0.137, i as f64 * 0.071, 0.], 0.002);
        let full = evaluator.evaluate(&sample).unwrap();
        let channels = evaluator.evaluate_channels(&sample, None).unwrap();
        let inspected = evaluator
            .evaluate_channels(&sample, Some("unused"))
            .unwrap();
        assert_eq!(channels.base_color, full.base_color);
        assert_eq!(channels.roughness, full.roughness);
        assert_eq!(channels.height, full.height);
        assert!(
            channels.fields.is_empty(),
            "no field is computed unless inspected"
        );
        assert_eq!(inspected.fields.len(), 1);
        assert_eq!(inspected.fields["unused"], full.fields["unused"]);
        assert_eq!(evaluator.evaluate_height(&sample).unwrap(), full.height);
    }
}

#[test]
fn two_dimensional_noise_ignores_padding_left_by_constructors() {
    // A splat fills the unused third slot with its value, and cos maps the padding to 1; neither
    // may change 2D noise, which depends only on the two components it names.
    for operation in ["noise", "cellular", "valueNoise"] {
        let splat = scalar(&format!("{operation}(vec2(1.5), 7)"));
        let explicit = scalar(&format!("{operation}(vec2(1.5, 1.5), 7)"));
        assert_eq!(splat, explicit, "{operation}");
        let cosine = scalar(&format!("{operation}(cos(vec2(0.3, 0.8)), 7)"));
        let written = scalar(&format!("{operation}(vec2(cos(0.3), cos(0.8)), 7)"));
        assert_eq!(cosine, written, "{operation}");
    }
    let splat = scalar("fbm(vec2(2.25), 3, 4)");
    assert_eq!(splat, scalar("fbm(vec2(2.25, 2.25), 3, 4)"));
}
