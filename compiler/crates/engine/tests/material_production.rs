#![cfg(all(feature = "authoring", target_os = "windows", target_env = "msvc", target_arch = "x86_64"))]
use superspec_types::material::shader::MaterialBakeOutput;
use superspec_engine::materialspec::program::{production_map,Inputs};
use superspec_engine::materialspec::program::{Image, OutputSet, Sample, Sources, compile};
use std::path::Path;
use superspec_material_compute::{Image as GpuImage, Pass};


#[test]
#[ignore = "requires a native hardware GPU"]
fn native_gpu_courtyard_material_pixels_match_checked_reference() {
    let device = superspec_material_compute::device().unwrap();
    let theme: serde_json::Value = serde_json::from_str(include_str!(
        "../src/construction/standard/painterly.theme.json"
    ))
    .unwrap();
    for name in [
        "@standard/concrete/painterly.material.ts",
        "@standard/metal/brushed.material.ts",
        "@standard/window/seal.material.ts",
    ] {
        let source = superspec_catalog::material_module(name).unwrap();
        let p = compile(&Sources {
            entry: name.into(),
            modules: [(name.into(), source.into())].into(),
        })
        .unwrap();
        let mut inputs = Inputs {
            seed: 0x7bef_4261,
            ..Inputs::default()
        };
        if name.contains("/concrete/") {
            inputs.parameters = serde_json::from_value(
                theme["finishes"]["industrial-office-concrete"]["recipe"]["parameters"].clone(),
            )
            .unwrap();
        }
        for key in p
            .metadata()
            .required_inputs
            .iter()
            .filter_map(|input| input.strip_prefix("image:"))
        {
            let asset = superspec_catalog::asset(key).unwrap();
            let source = Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("src")
                .join(asset.source);
            let img = superspec_codec::image::decode(&std::fs::read(source).unwrap()).unwrap();
            inputs.images.insert(
                key.into(),
                Image {
                    width: img.width,
                    height: img.height,
                    rgba: img.rgba,
                }
                .into(),
            );
        }
        let points: Vec<_> = (0..64)
            .map(|i| {
                let uv = [(i % 8) as f64 / 8.0 + 0.007, (i / 8) as f64 / 8.0 + 0.021];
                let surface = [uv[0] * 8.0 - 3.7, uv[1] * 5.0 - 2.42];
                let world = [surface[0], surface[1], 0.];
                Sample {
                    uv,
                    surface,
                    world,
                    object: world,
                    footprint: [0.0019, 0.0091, 0.053][i % 3],
                    uv_footprint: Some(0.003),
                    ..Sample::default()
                }
            })
            .collect();
        let mut eval = p.evaluator(&inputs).unwrap();
        assert!(eval.rows_evaluate_together(), "{name} sample allowance");
        let selection = p.select_fields(&[]).unwrap();
        for out in [
            MaterialBakeOutput::BaseColor,
            MaterialBakeOutput::Properties,
        ] {
            let plan = production_map(&p, &inputs, out).unwrap();
            let k = &plan.kernel;
            let stride = k.sample_stride();
            let mut samples = vec![0.; stride * points.len()];
            for (into, point) in samples.chunks_exact_mut(stride).zip(&points) {
                k.write_sample(into, point);
            }
            let empty = superspec_engine::materialspec::program::FeatureSet::default();
            let settings = k.receiver_settings(&p, &inputs, 8, 8, || &empty).unwrap();
            let images = plan
                .images
                .iter()
                .map(|key| {
                    let image = &inputs.images[key];
                    GpuImage {
                        width: image.width as u32,
                        height: image.height as u32,
                        rgba: &image.rgba,
                        filtered: plan.filtered.contains(key),
                        content_key: Some(inputs.mips.native_source(image).0),
                    }
                })
                .collect::<Vec<_>>();
            let pass = Pass {
                source: &k.source,
                width: 8,
                height: 8,
                samples: &samples,
                settings: &settings,
                fields: &[],
                images: &images,
            };
            let (bytes, timing) = device
                .run_packed(&pass, &|| false)
                .unwrap_or_else(|e| panic!("{name} {out:?}: {e}"));
            let mut differences = Vec::new();
            for (point, pixel) in points.iter().zip(bytes.chunks_exact(4)) {
                let channels = if out == MaterialBakeOutput::BaseColor {
                    OutputSet::BASE_COLOR
                } else {
                    OutputSet::ROUGHNESS.union(OutputSet::METALNESS)
                };
                let result = eval
                    .evaluate_outputs(point, channels, &selection, &mut [])
                    .unwrap();
                let quantize = |v: f64| (v.clamp(0., 1.) * 255.).round() as u8;
                let expected = if out == MaterialBakeOutput::BaseColor {
                    result.base_color.map(|v| {
                        quantize(if v <= 0.0031308 {
                            12.92 * v
                        } else {
                            1.055 * v.powf(1. / 2.4) - 0.055
                        })
                    })
                } else {
                    [255, quantize(result.roughness), quantize(result.metalness)]
                };
                assert_eq!(pixel[3], 255, "{name} {out:?} evaluated sample");
                differences.extend(expected.into_iter().zip(pixel).map(|(a, b)| a.abs_diff(*b)));
            }
            let max = *differences.iter().max().unwrap();
            let mae = differences.iter().map(|v| *v as f64).sum::<f64>() / differences.len() as f64;
            eprintln!(
                "{name} {out:?}: {} WGSL bytes, max {max}, mean {mae:.3} byte error, compile {:.3}s, dispatch {:.6}s",
                k.source.len(),
                timing.compile_seconds,
                timing.dispatch_seconds
            );
            assert!(
                mae <= 1.0 && max <= 8,
                "{name} {out:?} max {max}, mean {mae}"
            );
        }
    }
}

#[test]
#[ignore = "requires a native hardware GPU"]
fn native_gpu_only_selected_branches_produce_domain_errors() {
    let source = r#"import { defineMaterial, gt, mul, noise, param, seed, select, smoothstep, uv, vec3 } from "@superspec/material/v1";
const inspect = param.bool({ default: false });
const value = noise(uv, seed("bands"));
const branch = select(inspect, select(gt(uv.x, 0.5), smoothstep(2, 1, value), value), value);
export default defineMaterial({ base: {baseColor: vec3(branch)} });"#;
    let entry = "branch.material.ts";
    let program = compile(&Sources {
        entry: entry.into(),
        modules: [(entry.into(), source.into())].into(),
    })
    .unwrap();
    let points = [0.25, 0.75].map(|x| Sample {
        uv: [x, 0.12],
        ..Sample::default()
    });
    let device = superspec_material_compute::device().unwrap();
    for inspect in [false, true] {
        let mut inputs = Inputs::default();
        inputs.parameters.insert("inspect".into(), inspect.into());
        let plan = production_map(&program, &inputs, MaterialBakeOutput::BaseColor).unwrap();
        let kernel = plan.kernel;
        assert_eq!(
            kernel.source.contains("ms_bad = true;"),
            inspect,
            "an unreachable invalid operation must not be compiled"
        );
        let stride = kernel.sample_stride();
        let mut samples = vec![0.; stride * 2];
        for (row, sample) in samples.chunks_exact_mut(stride).zip(&points) {
            kernel.write_sample(row, sample);
        }
        let settings = kernel.settings(&program, &inputs, 2, 1).unwrap();
        let (bytes, _) = device
            .run_packed(
                &Pass {
                    source: &kernel.source,
                    width: 2,
                    height: 1,
                    samples: &samples,
                    settings: &settings,
                    fields: &[],
                    images: &[],
                },
                &|| false,
            )
            .unwrap();
        let mut evaluator = program.evaluator(&inputs).unwrap();
        let fields = program.select_fields(&[]).unwrap();
        for (i, sample) in points.iter().enumerate() {
            let cpu = evaluator.evaluate_outputs(sample, OutputSet::BASE_COLOR, &fields, &mut []);
            if inspect && i == 1 {
                let error = cpu.unwrap_err();
                assert_eq!(error.source.module, entry);
                assert!(error.message.contains("Smoothstep"), "{error:?}");
                assert_eq!(
                    bytes[i * 4 + 3],
                    1,
                    "this sample must trigger checked CPU recovery"
                );
            } else {
                assert!(cpu.is_ok());
                assert_eq!(bytes[i * 4 + 3], 255, "a valid sample must publish");
            }
        }
    }
    // Keep numeric seed arithmetic on the checked evaluator when converting the
    // seed to f32 would discard the very bits that determine the fractional part.
    let source = r#"import { add, defineMaterial, div, fract, mul, noise, seed, uv, vec3 } from "@superspec/material/v1";
const phase = (key: ScalarInput): Scalar => fract(div(key,3));
export default defineMaterial({base:{baseColor:vec3(mul(0.5,add(phase(seed("bands")),noise(uv,seed("bands")))))}});"#;
    let source =
        format!("import type {{ ScalarInput, Scalar }} from \"@superspec/material/v1\";\n{source}");
    let p = compile(&Sources {
        entry: entry.into(),
        modules: [(entry.into(), source)].into(),
    })
    .unwrap();
    let numeric = f64::from(superspec_engine::materialspec::program::seed_value(0, "bands"));
    assert_ne!(numeric, f64::from(numeric as f32));
    assert!(production_map(&p, &Inputs::default(), MaterialBakeOutput::BaseColor).is_none());
}

#[test]
fn native_gpu_shipped_material_lowering() {
    use superspec_engine::materialspec::program::{Sources, compile};
    let mut failures = vec![];
    for name in [
        "@standard/concrete/painterly.material.ts",
        "@standard/concrete/gallery-painterly.material.ts",
        "@standard/metal/brushed.material.ts",
        "@standard/window/seal.material.ts",
    ] {
        let source = superspec_catalog::material_module(name).expect("shipped material");
        let p = compile(&Sources {
            entry: name.into(),
            modules: [(name.into(), source.into())].into(),
        })
        .unwrap();
        let mut inputs = Inputs::default();
        if name.contains("gallery-painterly") {
            inputs
                .parameters
                .insert("sharedPigment".into(), true.into());
        }
        for out in [
            MaterialBakeOutput::BaseColor,
            MaterialBakeOutput::Properties,
        ] {
            if production_map(&p, &inputs, out).is_none() {
                failures.push(format!("{name} {out:?}"));
            }
        }
    }
    assert!(failures.is_empty(), "{failures:?}");
}
