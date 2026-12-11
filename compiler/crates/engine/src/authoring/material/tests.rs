use super::*;
use crate::{authoring::Request, materialspec::program::FieldValue};
use serde_json::json;
use std::cell::Cell;
use superspec_types::limits::MAX_BAKED_FIELDS;

thread_local! {
    /// The groups each bake evaluated on this thread, for tests of what an edit rebakes.
    pub(super) static BAKED: std::cell::RefCell<Vec<Groups>> = const { std::cell::RefCell::new(Vec::new()) };
    /// Fields each field bake on this thread had to evaluate (the others were kept).
    pub(super) static FIELDS_BAKED: std::cell::RefCell<Vec<usize>> = const { std::cell::RefCell::new(Vec::new()) };
    /// For each intrinsic field a bake filled a plane of on this thread: the receiver's texels
    /// on the lattice, and how many of them the field's raster already held.
    pub(super) static INTRINSIC: std::cell::RefCell<Vec<(usize, usize)>> = const { std::cell::RefCell::new(Vec::new()) };
    /// The values each bake of another material's planes evaluated on this thread.
    pub(super) static PLANE_BAKES: std::cell::RefCell<Vec<Vec<String>>> = const { std::cell::RefCell::new(Vec::new()) };
    /// Each output plane bake on this thread: the material's entry, its outputs, and the points
    /// read from intrinsic rasters and evaluated.
    pub(super) static LAYER_BAKES: std::cell::RefCell<Vec<(String, Vec<String>, usize, usize)>> = const { std::cell::RefCell::new(Vec::new()) };
    /// Field planes (read, kept) of each bake that evaluated rows on this thread.
    pub(super) static PLANES: std::cell::RefCell<Vec<(usize, usize)>> = const { std::cell::RefCell::new(Vec::new()) };
}

const SOURCE: &str = r#"import { add, defineMaterial, mul, noise, param, seed, surface, vec3 } from "@superspec/material/v1";
const tint = param.scalar({ default: 0.5, range: [0, 1] });
const shine = param.scalar({ default: 0.2, range: [0, 1] });
const bump = param.scalar({ default: 0.003, range: [0, 0.01] });
const glow = param.scalar({ default: 0, range: [0, 4] });
const grain = noise(mul(surface, 12), seed("g"));
export default defineMaterial({
  base: {
    baseColor: vec3(mul(tint, add(0.4, mul(0.6, grain)))),
    roughness: add(shine, mul(0.3, grain)),
    metalness: 0,
    height: mul(bump, grain),
    emissive: vec3(mul(glow, 0.2)),
  },
});"#;

pub(super) fn request(parameters: serde_json::Value, seed: u32, resolution: usize) -> Request {
    Request {
        entry: "main.material.ts".into(),
        source: SOURCE.into(),
        parameters: serde_json::from_value(parameters).unwrap(),
        seed,
        resolution,
        ..Request::default()
    }
}

pub(super) fn no_assets(name: &str) -> Result<Arc<[u8]>, String> {
    Err(format!("{name} is unavailable"))
}

#[test]
fn glossy_normal_encoding_retains_slope_and_only_rebakes_the_normal() {
    let mut fixture = request(json!({}), 7, 64);
    fixture.source = r#"import { defineMaterial, mul, surface, vec3 } from "@superspec/material/v1";
export default defineMaterial({ base: { baseColor: vec3(0.3), roughness: 0.08, height: mul(surface.x, 0.0035) } });"#.into();
    let mut session = Session::default();
    let result = session.build(&fixture, 1, &no_assets, &|| false).unwrap();
    let plain = result.model.materials.values().next().unwrap();
    BAKED.with(|baked| baked.borrow_mut().clear());
    fixture.source = fixture.source.replace("{ base:", "{ normalMapScale: 0.125, base:");
    let result = session.build(&fixture, 2, &no_assets, &|| false).unwrap();
    let precise = result.model.materials.values().next().unwrap();
    assert_eq!(precise.normal_scale, Some(0.125));
    assert_eq!(plain.texture, precise.texture);
    assert_eq!(plain.metallic_roughness_texture, precise.metallic_roughness_texture);
    assert_ne!(plain.normal_texture, precise.normal_texture);
    assert_eq!(BAKED.with(|baked| baked.take()), [Groups::of(Group::Normal)]);

    let image = &result.model.images[precise.normal_texture.as_ref().unwrap()];
    let pixels = superspec_codec::image::decode(&image.bytes).unwrap().rgba;
    let mut slopes: Vec<_> = pixels
        .chunks_exact(4)
        .filter(|texel| texel[3] == 255)
        .map(|texel| {
            let decode = |value| f64::from(value) / 127.5 - 1.;
            let tangent = decode(texel[0]).hypot(decode(texel[1]));
            tangent * 0.125 / decode(texel[2])
        })
        .collect();
    assert!(slopes.len() > 100);
    slopes.sort_by(f64::total_cmp);
    let slope = slopes[slopes.len() / 2];
    assert!((slope - 0.0035).abs() < 0.001, "decoded slope {slope}");
}

#[cfg(all(
    feature = "authoring",
    target_arch = "x86_64",
    target_env = "msvc",
    target_os = "windows"
))]
#[test]
#[ignore = "requires a native hardware GPU"]
fn native_gpu_publication_evaluates_image_and_filtered_noise_groups() {
    use crate::authoring::Profile;
    let mut fixture = request(json!({}), 0xface_ac6e, 256);
    fixture.profile = Profile::Production;
    fixture.source=fixture.source
        .replace("add, defineMaterial", "diffuseTransmission, sampleColor, mix, uv, add, defineMaterial")
        .replace("  base: {", "  live: [diffuseTransmission({strength: 0.7, red: 1, green: 0.6, blue: 0.2, mask: grain})],\n  base: {")
        .replace("vec3(mul(glow, 0.2))","vec3(mul(grain, 5))")
        .replace("vec3(mul(tint, add(0.4, mul(0.6, grain))))","mix(sampleColor(\"pigment.png\", uv), vec3(tint), grain)");
    let bytes: Arc<[u8]> = superspec_codec::image::encode_small_cancellable(
        &superspec_codec::image::Image {
            width: 2,
            height: 2,
            rgba: vec![
                200, 80, 45, 255, 30, 132, 62, 120, 42, 92, 205, 36, 144, 108, 56, 255,
            ],
            mime: "image/png",
        },
        &|| false,
    )
    .unwrap()
    .into();
    let assets = |_: &str| Ok(bytes.clone());
    let mut gpu_session = Session::default();
    gpu_session.measure_material_bake(None);
    let gpu = gpu_session.build(&fixture, 1, &assets, &|| false).unwrap();
    let stats = gpu_session.material_bake_stats();
    assert!(stats.gpu_groups >= 4, "{stats:?}");
    let mut cpu_session = Session::default();
    cpu_session.set_material_bake_cpu_only(true);
    let cpu = cpu_session.build(&fixture, 1, &assets, &|| false).unwrap();
    let gpu_mat = gpu
        .model
        .materials
        .values()
        .find(|m| m.texture.is_some())
        .unwrap();
    let cpu_mat = cpu
        .model
        .materials
        .values()
        .find(|m| m.texture.is_some())
        .unwrap();
    for (a, b) in [
        (&gpu_mat.texture, &cpu_mat.texture),
        (
            &gpu_mat.metallic_roughness_texture,
            &cpu_mat.metallic_roughness_texture,
        ),
        (&gpu_mat.emissive_texture, &cpu_mat.emissive_texture),
    ] {
        let g =
            superspec_codec::image::decode(&gpu.model.images[a.as_ref().unwrap()].bytes).unwrap();
        let c =
            superspec_codec::image::decode(&cpu.model.images[b.as_ref().unwrap()].bytes).unwrap();
        assert_eq!((g.width, g.height), (c.width, c.height));
        for (i, (x, y)) in g.rgba.into_iter().zip(c.rgba).enumerate() {
            if i % 4 == 3 {
                assert_eq!(x, y, "coverage at byte {i}");
            } else {
                assert!(x.abs_diff(y) <= 1, "channel {i}, GPU {x}, CPU {y}");
            }
        }
    }
    assert!((gpu_mat.emissive_strength.unwrap() - cpu_mat.emissive_strength.unwrap()).abs() < 1e-5);
    assert_eq!(gpu_mat.live.len(), cpu_mat.live.len());
    // A checked map with a reachable arithmetic error keeps the CPU's source diagnostic.
    fixture.source = fixture.source.replace(
        "roughness: add(shine, mul(0.3, grain))",
        "roughness: add(1.2, grain)",
    );
    let errors = gpu_session
        .build(&fixture, 2, &assets, &|| false)
        .err()
        .expect("out-of-range output");
    assert!(
        errors
            .iter()
            .any(|d| d.source_name == fixture.entry && d.message.contains("roughness"))
    );
}

#[cfg(all(
    feature = "authoring",
    target_arch = "x86_64",
    target_env = "msvc",
    target_os = "windows"
))]
#[test]
#[ignore = "requires a native hardware GPU"]
fn native_gpu_crease_and_lazy_selection_preserve_chart_coverage() {
    let mut fixture = request(json!({}), 971, 256);
    fixture.profile = crate::authoring::Profile::Production;
    fixture.source=r#"import { defineMaterial, creaseDistance, select, gt, uv, vec3 } from "@superspec/material/v1";
const distance = creaseDistance("boundary", 0, 0.4);
export default defineMaterial({base:{
    baseColor: vec3(select(select(gt(uv.x, 0.49123), true, false), distance, 0.91)),
    roughness: 0.4,
}});"#.into();
    let mut native = Session::default();
    native.measure_material_bake(None);
    let build = |session: &mut Session| {
        let result = session.build(&fixture, 1, &no_assets, &|| false).unwrap();
        let material = result
            .model
            .materials
            .values()
            .find(|m| m.texture.is_some())
            .unwrap();
        let decode =
            |key: &String| superspec_codec::image::decode(&result.model.images[key].bytes).unwrap();
        (
            decode(material.texture.as_ref().unwrap()),
            decode(material.normal_texture.as_ref().unwrap()),
        )
    };
    let (gpu, gpu_normal) = build(&mut native);
    let stats = native.material_bake_stats();
    assert!(stats.gpu_maps_by_group.contains_key("color"), "{stats:?}");
    let mut cpu_session = Session::default();
    cpu_session.set_material_bake_cpu_only(true);
    let (cpu, cpu_normal) = build(&mut cpu_session);
    assert_eq!(
        gpu_normal.rgba, cpu_normal.rgba,
        "default normal dither and chart gutters"
    );
    assert_eq!((gpu.width, gpu.height), (cpu.width, cpu.height));
    let colors: std::collections::BTreeSet<_> = cpu
        .rgba
        .chunks_exact(4)
        .filter(|p| p[3] == 255)
        .map(|p| p[0])
        .collect();
    assert!(
        colors.len() > 8,
        "fixture must see boundaries and both branches"
    );
    for (a, b) in gpu.rgba.chunks_exact(4).zip(cpu.rgba.chunks_exact(4)) {
        assert_eq!(a[3], b[3]);
        assert!(
            a[..3].iter().zip(&b[..3]).all(|(x, y)| x.abs_diff(*y) <= 1),
            "{a:?} vs {b:?}"
        );
    }
}

fn groups(list: &[Group]) -> Groups {
    list.iter()
        .fold(Groups::NONE, |set, group| set.with(*group))
}

/// The build's output and the groups each bake it ran evaluated.
fn build(session: &mut Session, revision: u64, request: &Request) -> (Output, Vec<Groups>) {
    BAKED.with(|baked| baked.borrow_mut().clear());
    let output = session
        .build(request, revision, &no_assets, &|| false)
        .unwrap_or_else(|e| panic!("{e:?}"));
    (
        output,
        BAKED.with(|baked| std::mem::take(&mut *baked.borrow_mut())),
    )
}

/// A build in a session that has never seen the request: every map is baked.
fn fresh(request: &Request) -> Output {
    build(&mut Session::default(), 1, request).0
}

#[test]
fn ordinary_recipes_share_only_the_maps_with_equivalent_expressions() {
    let mut session = Session::default();
    let mut cloth = request(json!({ "glow": 1.0 }), 19, 32);
    cloth.entry = "woven-cloth.material.ts".into();
    build(&mut session, 1, &cloth);

    let mut ink = cloth.clone();
    ink.entry = "printed-ink.material.ts".into();
    ink.source = cloth
        .source
        .replace(
            "const grain =",
            "const printStrength = param.scalar({ default: 0.5 });\nconst grain =",
        )
        .replace("mul(glow, 0.2)", "mul(glow, printStrength)");
    let (result, baked) = build(&mut session, 2, &ink);
    assert_eq!(baked, [groups(&[Group::Emissive])]);
    assert_same(&result, &fresh(&ink), "new emission on the shared cloth");

    ink.source = ink.source.replace("mul(surface, 12)", "mul(surface, 8)");
    let (result, baked) = build(&mut session, 3, &ink);
    assert_eq!(
        baked,
        [groups(&[Group::Color, Group::Normal, Group::Properties])]
    );
    assert_same(
        &result,
        &fresh(&ink),
        "edited weave in every consuming channel",
    );
}

#[test]
fn editing_translucency_rebuilds_only_the_live_arguments() {
    let mut leaf = request(json!({}), 0, 32);
    leaf.entry = "leaf.material.ts".into();
    leaf.source = leaf.source
        .replace("add, defineMaterial", "diffuseTransmission, add, defineMaterial")
        .replace("  base: {", "  live: [diffuseTransmission({ strength: 0.7, red: 1, green: 0.6, blue: 0.2, mask: grain })],\n  base: {");
    let mut session = Session::default();
    build(&mut session, 1, &leaf);
    let mut paper = leaf.clone();
    paper.entry = "translucent-paper.material.ts".into();
    paper.source = paper.source.replace("mask: grain", "mask: mul(grain, 0.5)");
    let (changed, baked) = build(&mut session, 2, &paper);
    assert_eq!(baked, [groups(&[Group::Live])]);
    assert_same(&changed, &fresh(&paper), "changed transmission mask");
}

#[test]
fn replacing_an_emission_image_reuses_the_other_maps_and_validates_the_asset() {
    let mut request = request(json!({}), 0, 16);
    request.source = request
        .source
        .replace(
            "add, defineMaterial",
            "sampleColor, uv, add, defineMaterial",
        )
        .replace("vec3(mul(glow, 0.2))", "sampleColor(\"pattern.png\", uv)");
    let bake = |session: &mut Session, revision, color: u8| {
        let bytes = superspec_codec::image::encode_small_cancellable(
            &superspec_codec::image::Image {
                width: 1,
                height: 1,
                rgba: vec![color, 0, 0, 255],
                mime: "image/png",
            },
            &|| false,
        )
        .unwrap();
        let bytes: Arc<[u8]> = bytes.into();
        BAKED.with(|log| log.borrow_mut().clear());
        let output = session
            .build(&request, revision, &|_| Ok(bytes.clone()), &|| false)
            .unwrap();
        (output, BAKED.with(|log| log.take()))
    };
    let mut session = Session::default();
    bake(&mut session, 1, 127);
    let (edited, work) = bake(&mut session, 2, 255);
    assert_eq!(work, [groups(&[Group::Emissive])]);
    assert_same(
        &edited,
        &bake(&mut Session::default(), 1, 255).0,
        "replaced emission image",
    );
    assert!(
        session
            .build(&request, 3, &|_| Ok(Arc::from([0u8])), &|| false)
            .is_err()
    );
}

#[cfg(not(target_arch = "wasm32"))]
#[test]
fn unavailable_artifacts_report_the_authored_material_source() {
    let mut session = Session::default();
    let policy = crate::runtime::store::Retention {
        name: "poison-fixture",
        bytes: 1,
        entries: 1,
    };
    let key = [0; 32];
    session
        .runtime
        .retain(policy, key, Artifact::Source, 1, false)
        .unwrap();
    let inconsistent = crate::runtime::store::Retention { bytes: 2, ..policy };
    assert!(
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _ = session.runtime.lookup(inconsistent, &key);
        }))
        .is_err()
    );

    let request = request(json!({}), 1, 32);
    let errors = session
        .build(&request, 1, &no_assets, &|| false)
        .err()
        .expect("cache diagnostic");
    assert_eq!(errors.len(), 1);
    assert_eq!(errors[0].source_name, request.entry);
    assert_eq!(errors[0].message, "Build artifact store is unavailable.");
}

fn assert_same(a: &Output, b: &Output, what: &str) {
    assert_eq!(
        a.model.materials.keys().collect::<Vec<_>>(),
        b.model.materials.keys().collect::<Vec<_>>(),
        "{what}: material identities hash every map"
    );
    assert_eq!(a.model.images.len(), b.model.images.len(), "{what}");
    for (id, image) in &a.model.images {
        assert_eq!(&*image.bytes, &*b.model.images[id].bytes, "{what}: {id}");
    }
    assert_eq!(a.metadata["atlases"], b.metadata["atlases"], "{what}");
}

#[test]
fn layered_publication_preserves_receiver_order_and_maps_above_the_interactive_graph_limit() {
    let mut wide = request(json!({ "tint": 0.6 }), 12, 16);
    wide.profile = crate::authoring::Profile::Production;
    let coat = "coat.material.ts";
    wide.modules.insert(
        coat.into(),
        r#"import { defineLayer, vec3 } from "@superspec/material/v1";
export default defineLayer({ coverage: 0.25, baseColor: vec3(0.7, 0.2, 0.12), roughness: 0.8, metalness: 0.2, height: 0.001 });"#
            .into(),
    );
    wide.layers = vec![
        crate::authoring::Layer {
            entry: coat.into(),
            ..Default::default()
        };
        8
    ];
    wide.receivers = (0..256)
        .map(|index| {
            let mut receiver = receiver::swatch([1. + (index % 2) as f64, 1.]);
            receiver.id = format!("receiver/{index}");
            receiver.object_id = receiver.id.clone();
            receiver
        })
        .collect();

    let diagnostics = Session::default()
        .build(&wide, 1, &no_assets, &|| false)
        .err()
        .unwrap();
    assert_eq!(diagnostics[0].source_name, wide.entry);
    assert_eq!(
        diagnostics[0].message,
        "Build graph exceeds its node/target allowance."
    );

    let mut small = wide.clone();
    small.receivers.truncate(2);
    let reference = fresh(&small);
    let mut publication = Session::default();
    publication.distribute_bakes(true);
    let output = publication
        .build_request(&wide, 1, &no_assets, &|| false, true)
        .unwrap_or_else(|errors| panic!("{errors:?}"));
    assert!(publication.take_pending_bake().is_none());
    assert_eq!(output.model.instances.len(), wide.receivers.len());
    assert_eq!(output.model.images.len(), reference.model.images.len());
    for (name, image) in &output.model.images {
        assert_eq!(image.bytes, reference.model.images[name].bytes);
    }
    let atlases = output.metadata["atlases"].as_array().unwrap();
    assert_eq!(atlases.len(), wide.receivers.len());
    for (index, (instance, receiver)) in output
        .model
        .instances
        .iter()
        .zip(&wide.receivers)
        .enumerate()
    {
        let expected = index % 2;
        assert_eq!(instance.id, receiver.id);
        assert_eq!(
            instance.material,
            reference.model.instances[expected].material
        );
        let mut expected_atlas = reference.metadata["atlases"][expected].clone();
        expected_atlas["id"] = receiver.id.clone().into();
        assert_eq!(atlases[index], expected_atlas);
    }
}

#[test]
fn publication_preserves_receiver_order_above_the_interactive_receiver_limit() {
    let mut wide = request(json!({ "tint": 0.6 }), 12, 16);
    wide.profile = crate::authoring::Profile::Production;
    wide.receivers = (0..257)
        .map(|index| {
            let mut receiver = receiver::swatch([1., 1.]);
            receiver.id = format!("receiver/{index}");
            receiver.object_id = receiver.id.clone();
            receiver
        })
        .collect();

    let mut single = wide.clone();
    single.receivers.truncate(1);
    let reference = fresh(&single);
    let mut session = Session::default();
    let errors = session
        .build(&wide, 1, &no_assets, &|| false)
        .err()
        .unwrap();
    assert_eq!(errors[0].source_name, wide.entry);
    assert_eq!(
        errors[0].message,
        "Selected receivers exceed the authoring triangle allowance."
    );

    let output = session
        .build_request(&wide, 2, &no_assets, &|| false, true)
        .unwrap_or_else(|errors| panic!("{errors:?}"));
    assert_eq!(output.model.instances.len(), 257);
    assert_eq!(output.model.images.len(), reference.model.images.len());
    for (name, image) in &output.model.images {
        assert_eq!(image.bytes, reference.model.images[name].bytes);
    }
    let atlases = output.metadata["atlases"].as_array().unwrap();
    assert_eq!(atlases.len(), 257);
    for (index, instance) in output.model.instances.iter().enumerate() {
        assert_eq!(instance.id, wide.receivers[index].id);
        assert_eq!(instance.material, reference.model.instances[0].material);
        let mut atlas = reference.metadata["atlases"][0].clone();
        atlas["id"] = instance.id.clone().into();
        assert_eq!(atlases[index], atlas);
    }
}

#[test]
#[cfg(not(target_arch = "wasm32"))]
fn cold_receiver_batches_keep_each_layout_and_reuse_identical_jobs() {
    use crate::authoring::Profile;
    if Profile::Production.threads() < 2 {
        return;
    }
    let mut request = request(json!({ "tint": 0.6 }), 12, 32);
    request.profile = Profile::Production;
    let mut first = receiver::swatch([1., 1.]);
    first.id = "original".into();
    let mut placed = first.clone();
    placed.id = "rotated".into();
    for point in placed.positions.chunks_exact_mut(3) {
        [point[0], point[1]] = [4. - point[1], point[0]];
    }
    for normal in placed.normals.chunks_exact_mut(3) {
        [normal[0], normal[1]] = [-normal[1], normal[0]];
    }
    let mut duplicate = first.clone();
    duplicate.id = "duplicate".into();
    request.receivers = vec![first, placed, duplicate];
    let mut session = Session::default();
    session.measure_material_bake(None);
    let output = session.build(&request, 1, &no_assets, &|| false).unwrap();
    let stats = serde_json::to_value(session.material_bake_stats()).unwrap();
    assert_eq!(stats["batchedReceivers"], 2);
    assert_eq!(stats["groupsEvaluated"], 10);
    for (index, receiver) in request.receivers.iter().enumerate() {
        let single = fresh(&Request {
            receivers: vec![receiver.clone()],
            ..request.clone()
        });
        assert_eq!(output.model.instances[index].id, receiver.id);
        assert_eq!(
            output.model.instances[index].material,
            single.model.instances[0].material
        );
        for (id, image) in &single.model.images {
            assert_eq!(output.model.images[id].bytes, image.bytes);
        }
        assert_eq!(
            output.metadata["atlases"][index],
            single.metadata["atlases"][0]
        );
    }
    let warm = session.build(&request, 2, &no_assets, &|| false).unwrap();
    assert_same(&warm, &output, "warm batch");
    assert_eq!(
        serde_json::to_value(session.material_bake_stats()).unwrap()["groupsEvaluated"],
        10
    );
}

#[test]
#[cfg(not(target_arch = "wasm32"))]
fn native_row_workers_reuse_evaluators_across_ordered_batches() {
    let request = request(json!({ "glow": 0.8 }), 9, 192);
    let program = Session::default().program(&request).unwrap();
    let inputs = Inputs {
        parameters: request.parameters.clone(),
        seed: request.seed,
        ..Inputs::default()
    };
    let atlas = Atlas::new(
        receiver::swatch(request.domain),
        request.resolution,
        request.mapping,
        request.domain,
        request.gravity,
        request.profile,
        request.texel_density,
    )
    .unwrap();
    assert!(atlas_rows(&atlas).len() > 2 * BLOCK_ROWS);
    let bake = |threads, stopped: &dyn Fn() -> bool| {
        bake::bake_groups(
            &program,
            &inputs,
            &atlas,
            None,
            threads,
            false,
            [Groups::MAPS; 2],
            None,
            None,
            &[],
            &mut 0,
            &mut Rasters::new(),
            &super::artifacts::BakeRun::default(),
            stopped,
        )
        .map(|(maps, _)| {
            maps.into_iter()
                .map(|(group, result)| {
                    let images = result
                        .images()
                        .into_iter()
                        .map(|image| (image.id.clone(), image.resource.bytes.clone()))
                        .collect::<Vec<_>>();
                    (group, images)
                })
                .collect::<Vec<_>>()
        })
    };
    let serial = bake(1, &|| false).unwrap();
    let polls = Cell::new(0);
    let stopped = bake(2, &|| {
        polls.set(polls.get() + 1);
        polls.get() == 2
    })
    .unwrap_err();
    assert!(stopped.message.contains("Material authoring cancelled."));
    for workers in [2, 3, 8] {
        assert_eq!(
            bake(workers, &|| false).unwrap(),
            serial,
            "workers={workers}"
        );
    }
}

#[test]
fn a_normal_only_bake_matches_and_reuses_the_ordinary_map() {
    let request = request(json!({}), 8, 32);
    let baseline = fresh(&request);
    let mut session = Session::default();
    BAKED.with(|baked| baked.borrow_mut().clear());
    let normal = session
        .bake_normal_map(&request, 1, &no_assets, &|| false)
        .unwrap();
    let normal_id = baseline
        .model
        .materials
        .values()
        .next()
        .unwrap()
        .normal_texture
        .as_ref()
        .unwrap();
    assert_eq!(normal.bytes, baseline.model.images[normal_id].bytes);
    assert_eq!(
        BAKED.with(|baked| std::mem::take(&mut *baked.borrow_mut())),
        [Groups::of(Group::Normal)]
    );
    let (full, groups) = build(&mut session, 2, &request);
    assert_eq!(groups, [Groups::MAPS.without(Group::Normal)]);
    assert_same(&full, &baseline, "full bake after selecting relief");
}

#[test]
fn an_edit_bakes_only_the_maps_it_can_change_and_equals_a_fresh_bake() {
    let mut session = Session::default();
    let base = request(json!({}), 0, 32);
    let (first, baked) = build(&mut session, 1, &base);
    assert_eq!(
        baked,
        [Groups::MAPS],
        "a first bake evaluates every map once"
    );
    assert_same(&first, &fresh(&base), "first bake");
    use Group::*;
    let edits = [
        (json!({ "tint": 0.8 }), 0, vec![Color]),
        (json!({ "shine": 0.6 }), 0, vec![Properties]),
        (json!({ "bump": 0.006 }), 0, vec![Normal]),
        (json!({ "glow": 1.5 }), 0, vec![Emissive]),
        // Everything the program seeds follows the seed; emission does not.
        (json!({}), 5, vec![Color, Normal, Properties]),
        (
            json!({ "tint": 0.2, "bump": 0.001 }),
            0,
            vec![Color, Normal],
        ),
    ];
    let mut revision = 1;
    for (parameters, seed, expected) in edits {
        revision += 1;
        let edited = request(parameters.clone(), seed, 32);
        let (output, baked) = build(&mut session, revision, &edited);
        assert_eq!(baked, [groups(&expected)], "{parameters} seed {seed}");
        assert_same(
            &output,
            &fresh(&edited),
            &format!("{parameters} seed {seed}"),
        );
        // The same request again, and the unedited one, are served from retained maps.
        revision += 1;
        let (again, baked) = build(&mut session, revision, &edited);
        assert!(
            baked.is_empty(),
            "an equal request bakes nothing: {baked:?}"
        );
        assert_same(&again, &output, "repeat");
        revision += 1;
        let (back, baked) = build(&mut session, revision, &base);
        assert!(
            baked.is_empty(),
            "returning to retained maps bakes nothing: {baked:?}"
        );
        assert_same(&back, &first, "back to the base");
    }
}

#[test]
fn explicitly_naming_a_default_keeps_every_map() {
    let mut session = Session::default();
    let (first, _) = build(&mut session, 1, &request(json!({}), 0, 32));
    let (named, baked) = build(
        &mut session,
        2,
        &request(json!({ "tint": 0.5, "shine": 0.2 }), 0, 32),
    );
    assert!(baked.is_empty(), "{baked:?}");
    assert_same(&named, &first, "defaults named explicitly");
}

#[test]
fn failures_and_cancellation_publish_nothing_and_later_builds_recover() {
    let mut session = Session::default();
    let base = request(json!({}), 0, 32);
    let (first, _) = build(&mut session, 1, &base);
    let mut revision = 1;
    // Invalid requests fail with their diagnostic, even though every map they would need is
    // retained for some other request.
    for (parameters, fragment) in [
        (json!({ "tint": 5 }), "tint"),
        (json!({ "nope": 1 }), "nope"),
    ] {
        revision += 1;
        let errors = session
            .build(&request(parameters, 0, 32), revision, &no_assets, &|| false)
            .err()
            .expect("an invalid parameter fails");
        assert_eq!(errors[0].code, "MS_PARAMETER", "{errors:?}");
        assert!(errors[0].message.contains(fragment), "{errors:?}");
    }
    // Cancelling at every poll in turn never leaves a partial result behind.
    let edited = request(json!({ "tint": 0.9, "bump": 0.008 }), 3, 32);
    let expected = fresh(&edited);
    let mut cancelled_builds = 0;
    for limit in 0..40 {
        revision += 1;
        let polls = Cell::new(0);
        let outcome = session.build(&edited, revision, &no_assets, &|| {
            polls.set(polls.get() + 1);
            polls.get() > limit
        });
        match outcome {
            Ok(output) => assert_same(&output, &expected, "finished before the cancellation"),
            Err(errors) => {
                cancelled_builds += 1;
                assert!(
                    errors[0].message.contains("cancel")
                        || errors[0].message.contains("superseded"),
                    "{errors:?}"
                );
            }
        }
    }
    assert!(cancelled_builds > 0, "some polls must cancel the build");
    revision += 1;
    let (recovered, _) = build(&mut session, revision, &edited);
    assert_same(&recovered, &expected, "after cancellations");
    revision += 1;
    let (unchanged, baked) = build(&mut session, revision, &base);
    assert!(
        baked.is_empty(),
        "the base maps survived every failure: {baked:?}"
    );
    assert_same(&unchanged, &first, "base after failures");
}

#[test]
fn a_distributed_edit_asks_other_sessions_only_for_the_maps_it_changes() {
    let mut session = Session::default();
    session.distribute_bakes(true);
    let evaluate = |session: &mut Session, pending: &PendingBake| -> Vec<usize> {
        let sizes = (0..3)
            .map(|index| {
                let share = Session::default()
                    .bake_share(pending, index, 3, &no_assets, &|| false)
                    .unwrap_or_else(|e| panic!("{e:?}"));
                session.provide_bake_share(&share).unwrap();
                share.len()
            })
            .collect();
        assert!(session.take_pending_bake().is_none());
        sizes
    };
    let base = request(json!({}), 0, 96);
    let stopped = session
        .build(&base, 1, &no_assets, &|| false)
        .err()
        .unwrap();
    assert_eq!(stopped[0].code, "BAKE_PENDING");
    let pending = session.take_pending_bake().expect("a pending bake");
    let serialized: PendingBake =
        serde_json::from_str(&serde_json::to_string(&pending).unwrap()).unwrap();
    assert_eq!(serialized.groups, [Groups::MAPS.0]);
    let full: usize = evaluate(&mut session, &pending).iter().sum();
    let (distributed, baked) = build(&mut session, 2, &base);
    assert_eq!(baked, [Groups::MAPS]);
    assert_same(&distributed, &fresh(&base), "distributed first bake");
    // A color-only edit reports only the color map, and the rows that come back carry only it.
    let edited = request(json!({ "tint": 0.9 }), 0, 96);
    let stopped = session
        .build(&edited, 3, &no_assets, &|| false)
        .err()
        .unwrap();
    assert_eq!(stopped[0].code, "BAKE_PENDING");
    let pending = session.take_pending_bake().expect("a pending edit");
    assert_eq!(pending.groups, [Groups::of(Group::Color).0]);
    let partial: usize = evaluate(&mut session, &pending).iter().sum();
    assert!(
        partial * 2 < full,
        "color rows are a fraction of all rows: {partial} vs {full}"
    );
    let (output, baked) = build(&mut session, 4, &edited);
    assert_eq!(baked, [groups(&[Group::Color])]);
    assert_same(&output, &fresh(&edited), "distributed color edit");
}

const HEAVY: &str = r#"import { add, clamp, cos, defineMaterial, fbm, mul, noise, param, seed, sin, surface, vec3 } from "@superspec/material/v1";
const tint = param.scalar({ default: 0.5, range: [0, 1] });
const shine = param.scalar({ default: 0.2, range: [0, 1] });
const zoom = param.scalar({ default: 12, range: [1, 40] });
const heavy = add(add(fbm(mul(surface, zoom), seed("g"), 3), mul(noise(mul(surface, 5), seed("h")), 0.5)), mul(mul(sin(mul(surface.x, 9)), cos(mul(surface.y, 7))), 0.1));
const shade = clamp(mul(heavy, tint), 0, 1);
export default defineMaterial({
  base: {
    baseColor: vec3(shade, mul(shade, 0.5), 0.2),
    roughness: clamp(mul(heavy, shine), 0, 1),
    metalness: 0,
  },
});"#;

fn heavy_request(parameters: serde_json::Value, seed: u32) -> Request {
    Request {
        source: HEAVY.into(),
        ..request(parameters, seed, 48)
    }
}

/// The (read, kept) planes of the bakes a build ran.
fn planes_of(
    session: &mut Session,
    revision: u64,
    request: &Request,
) -> (Output, Vec<(usize, usize)>) {
    PLANES.with(|planes| planes.borrow_mut().clear());
    let (output, _) = build(session, revision, request);
    (
        output,
        PLANES.with(|planes| std::mem::take(&mut *planes.borrow_mut())),
    )
}

#[test]
fn an_edit_reads_the_expensive_fields_it_cannot_change_and_equals_a_fresh_bake() {
    let mut session = Session::default();
    let base = heavy_request(json!({}), 0);
    let (first, planes) = planes_of(&mut session, 1, &base);
    assert_eq!(
        planes,
        [(0, 1)],
        "the costly field is kept by the first bake"
    );
    assert_same(&first, &fresh(&base), "first bake");
    // The field reads only the seed and `zoom`: edits of other parameters read its plane, and
    // an edit of `zoom` or the seed computes and keeps it again.
    let edits = [
        (json!({ "tint": 0.9 }), 0, (1, 0)),
        (json!({ "shine": 0.7 }), 0, (1, 0)),
        (json!({ "tint": 0.3, "shine": 0.4 }), 0, (1, 0)),
        (json!({ "zoom": 20 }), 0, (0, 1)),
        (json!({}), 4, (0, 1)),
    ];
    let mut revision = 1;
    for (parameters, seed, expected) in edits {
        revision += 1;
        let edited = heavy_request(parameters.clone(), seed);
        let (output, planes) = planes_of(&mut session, revision, &edited);
        assert_eq!(planes, [expected], "{parameters} seed {seed}");
        assert_same(
            &output,
            &fresh(&edited),
            &format!("{parameters} seed {seed}"),
        );
    }
    // Cancelling at every poll never publishes a partial plane: later builds still equal fresh ones.
    let target = heavy_request(json!({ "tint": 0.65, "zoom": 17 }), 2);
    let expected = fresh(&target);
    for limit in 0..30 {
        revision += 1;
        let polls = Cell::new(0);
        let _ = session.build(&target, revision, &no_assets, &|| {
            polls.set(polls.get() + 1);
            polls.get() > limit
        });
    }
    revision += 1;
    let (recovered, _) = planes_of(&mut session, revision, &target);
    assert_same(&recovered, &expected, "after cancellations");
    revision += 1;
    let (edited, planes) = planes_of(
        &mut session,
        revision,
        &heavy_request(json!({ "tint": 0.1, "zoom": 17 }), 2),
    );
    assert_eq!(planes, [(1, 0)], "the plane of the finished build is read");
    assert_same(
        &edited,
        &fresh(&heavy_request(json!({ "tint": 0.1, "zoom": 17 }), 2)),
        "after recovery",
    );
    // A cleared session keeps nothing, planes included.
    session.clear().unwrap();
    revision += 1;
    let (_, planes) = planes_of(&mut session, revision, &target);
    assert_eq!(planes, [(0, 1)]);
}

#[test]
fn production_variants_reuse_a_field_inside_a_changed_property() {
    let mut first = heavy_request(json!({}), 42);
    first.profile = crate::authoring::Profile::Production;
    first.mapping = crate::authoring::Mapping::World;
    first.texel_density = Some(32.);
    first.resolution = 128;
    let mut narrow = receiver::swatch([0.75, 1.]);
    narrow.id = "narrow".into();
    first.receivers = vec![receiver::swatch([1., 1.]), narrow];
    for reads_normal in [false, true] {
        let mut first = first.clone();
        if reads_normal {
            first.source = first
                .source
                .replace("noise, param", "noise, normal, param")
                .replace("mul(surface.x, 9)", "mul(add(surface.x, normal.x), 9)");
        }
        let mut session = Session::default();
        session.measure_material_bake(None);
        INTRINSIC.with(|log| log.borrow_mut().clear());
        let (cold, _) = planes_of(&mut session, 1, &first);
        if !reads_normal {
            let reuse = INTRINSIC.with(|log| log.take());
            assert!(reuse.iter().any(|&(_, found)| found > 0), "{reuse:?}");
        } else if first.profile.threads() > 1 {
            let stats = serde_json::to_value(session.material_bake_stats()).unwrap();
            assert_eq!(stats["batchedReceivers"], 2);
        }
        // A single receiver has neither batch lookahead nor a previous receiver's raster.
        for (i, receiver) in first.receivers.iter().enumerate() {
            let single = fresh(&Request {
                receivers: vec![receiver.clone()],
                ..first.clone()
            });
            assert_eq!(
                cold.model.instances[i].material,
                single.model.instances[0].material
            );
            for (key, image) in &single.model.images {
                assert_eq!(cold.model.images[key].bytes, image.bytes);
            }
        }
        let mut second = first.clone();
        second.entry = "glazed-fabric.material.ts".into();
        second.source = second
            .source
            .replace("mul(heavy, tint)", "mul(heavy, mul(tint, 0.75))");
        let (changed, reused) = planes_of(&mut session, 2, &second);
        assert_eq!(reused, [(1, 0), (1, 0)]);
        assert_same(
            &changed,
            &fresh(&second),
            "production field shared between finishes",
        );
    }
}

#[test]
fn a_partial_rebake_is_held_to_the_limits_of_the_outputs_it_evaluates() {
    // Each of color and roughness fits one sample's 16,384 steps; evaluating both would not.
    const SOURCE: &str = r#"import { add, defineMaterial, mul, param, select, surface, vec3, type Scalar } from "@superspec/material/v1";
const a = param.bool({ default: false });
const b = param.bool({ default: true });
const l1 = (x: Scalar): Scalar => add(add(add(add(add(add(add(add(add(x, x), x), x), x), x), x), x), x), x);
const l2 = (x: Scalar): Scalar => add(add(add(add(add(add(add(add(add(l1(x), l1(x)), l1(x)), l1(x)), l1(x)), l1(x)), l1(x)), l1(x)), l1(x)), l1(x));
const l3 = (x: Scalar): Scalar => add(add(add(add(add(add(add(add(add(l2(x), l2(x)), l2(x)), l2(x)), l2(x)), l2(x)), l2(x)), l2(x)), l2(x)), l2(x));
const heavy = (x: Scalar): Scalar => add(add(add(l3(x), l3(x)), l3(x)), l3(x));
export default defineMaterial({
  base: {
    baseColor: vec3(select(a, mul(heavy(surface.x), 0.00001), 0.25)),
    roughness: select(b, mul(heavy(surface.y), 0.00001), 0.5),
    metalness: 0,
  },
});"#;
    let with = |parameters: serde_json::Value| Request {
        source: SOURCE.into(),
        ..request(parameters, 0, 32)
    };
    let mut session = Session::default();
    build(&mut session, 1, &with(json!({ "a": false, "b": true })));
    // Only color is dirty: roughness (which reads `b` alone) is kept, so the rebake evaluates
    // only color and succeeds.
    let both = with(json!({ "a": true, "b": true }));
    let (output, baked) = build(&mut session, 2, &both);
    assert_eq!(baked, [groups(&[Group::Color])]);
    assert!(!output.model.materials.is_empty());
    // The same request on a session that holds neither map evaluates both outputs in each
    // sample, which exceeds the step budget: limits apply to what a build evaluates.
    let errors = Session::default()
        .build(&both, 1, &no_assets, &|| false)
        .err()
        .expect("evaluating both outputs exceeds the step budget");
    assert_eq!(errors[0].code, "MS_LIMIT", "{errors:?}");
    // Errors do not depend on what is retained: a build that bakes a failing map reports that
    // map's error whether or not other maps are kept.
    let mut other = Session::default();
    build(&mut other, 1, &with(json!({ "a": false, "b": true })));
    let bad = with(json!({ "a": true, "b": true, "nope": 1 }));
    for session in [&mut session, &mut other, &mut Session::default()] {
        let errors = session
            .build(&bad, 9, &no_assets, &|| false)
            .err()
            .expect("an unknown parameter fails");
        assert_eq!(errors[0].code, "MS_PARAMETER", "{errors:?}");
    }
}

#[test]
fn an_invalid_layered_source_reports_its_parameter_after_raster_reuse() {
    let coat = "coat.material.ts";
    let mut valid = request(json!({ "tint": 0.6 }), 12, 32);
    valid.modules.insert(
        coat.into(),
        r#"import { defineLayer, vec3 } from "@superspec/material/v1";
export default defineLayer({ coverage: 0.25, baseColor: vec3(0.7, 0.2, 0.12) });"#
            .into(),
    );
    valid.layers.push(crate::authoring::Layer {
        entry: coat.into(),
        ..Default::default()
    });
    let mut warm = Session::default();
    let (original, _) = build(&mut warm, 1, &valid);
    let mut invalid = valid.clone();
    invalid.parameters.insert("tint".into(), json!(2));
    for session in [&mut warm, &mut Session::default()] {
        let errors = session
            .build(&invalid, 2, &no_assets, &|| false)
            .err()
            .expect("invalid source must be reported");
        assert_eq!(errors[0].code, "MS_PARAMETER");
        assert_eq!(errors[0].source_name, valid.entry);
        assert!(errors[0].message.contains("Parameter 'tint' requires"));
    }
    let (recovered, _) = build(&mut warm, 3, &valid);
    assert_same(&recovered, &original, "after a rejected layered input");
}

fn quad(id: &str, width: f64, height: f64) -> crate::authoring::Receiver {
    crate::authoring::Receiver {
        vertex_attributes: Default::default(),
        id: id.into(),
        object_id: id.into(),
        positions: vec![0., 0., 0., width, 0., 0., width, 0., height, 0., 0., height],
        normals: vec![0., -1., 0., 0., -1., 0., 0., -1., 0., 0., -1., 0.],
        uvs: vec![0., 0., 1., 0., 1., 1., 0., 1.],
        indices: vec![0, 1, 2, 0, 2, 3],
        object_to_world: None,
        contacts: Vec::new(),
    }
}

#[test]
fn kept_planes_share_one_budget_per_run_sized_by_the_atlases() {
    // Four square 512 px atlases: a plane of each is 8 MiB, and a run adds 24 MiB at most.
    let request = Request {
        source: HEAVY.into(),
        receivers: vec![
            quad("a", 1., 1.),
            quad("b", 2., 2.),
            quad("c", 3., 3.),
            quad("d", 4., 4.),
        ],
        ..request(json!({}), 0, 512)
    };
    let mut session = Session::default();
    let (_, planes) = planes_of(&mut session, 1, &request);
    assert_eq!(planes.iter().map(|p| p.1).sum::<usize>(), 3, "{planes:?}");
    let (entries, bytes) = session.runtime.retained(FIELD_PLANES).unwrap();
    assert_eq!(entries, 3);
    assert!(bytes <= FIELD_CAPTURE_BYTES + 3 * 64, "{bytes}");
}

#[test]
fn a_program_whose_rows_cannot_be_evaluated_together_keeps_no_planes() {
    // The untaken branch makes the cost bound too large for rows; nothing would fill a plane.
    let source = r#"import { add, clamp, cos, defineMaterial, fbm, gt, mul, noise, param, seed, select, sin, surface, vec3, type Scalar } from "@superspec/material/v1";
const l1 = (x: Scalar): Scalar => add(add(add(add(add(add(add(add(add(x, x), x), x), x), x), x), x), x), x);
const l2 = (x: Scalar): Scalar => add(add(add(add(add(add(add(add(add(l1(x), l1(x)), l1(x)), l1(x)), l1(x)), l1(x)), l1(x)), l1(x)), l1(x)), l1(x));
const l3 = (x: Scalar): Scalar => add(add(add(add(add(add(add(add(add(l2(x), l2(x)), l2(x)), l2(x)), l2(x)), l2(x)), l2(x)), l2(x)), l2(x)), l2(x));
const l4 = (x: Scalar): Scalar => add(add(add(add(add(add(add(add(add(l3(x), l3(x)), l3(x)), l3(x)), l3(x)), l3(x)), l3(x)), l3(x)), l3(x)), l3(x));
const tint = param.scalar({ default: 0.5, range: [0, 1] });
const heavy = add(add(fbm(mul(surface, 12), seed("g"), 3), mul(noise(mul(surface, 5), seed("h")), 0.5)), mul(mul(sin(mul(surface.x, 9)), cos(mul(surface.y, 7))), 0.1));
export default defineMaterial({
  base: {
    baseColor: vec3(clamp(mul(heavy, tint), 0, 1), select(gt(surface.x, 100), l4(surface.x), 0.25), 0.2),
    roughness: 0.5,
  },
});"#;
    let with = |tint: f64| Request {
        source: source.into(),
        ..request(json!({ "tint": tint }), 0, 32)
    };
    let mut session = Session::default();
    for (revision, tint) in [(1, 0.5), (2, 0.7), (3, 0.9)] {
        let (output, planes) = planes_of(&mut session, revision, &with(tint));
        assert_eq!(planes, [(0, 0)], "tint {tint}");
        assert_same(&output, &fresh(&with(tint)), "unbounded rows");
    }
    assert_eq!(session.runtime.retained(FIELD_PLANES).unwrap().0, 0);
}

#[test]
fn a_plane_some_samples_did_not_fill_is_completed_by_a_later_bake() {
    // Color reads `heavy` on half the swatch; roughness reads it everywhere once `wide` is set.
    let source = r#"import { add, clamp, cos, defineMaterial, fbm, lt, mul, noise, param, seed, select, sin, surface, vec3 } from "@superspec/material/v1";
const wide = param.bool({ default: false });
const shine = param.scalar({ default: 0.2, range: [0, 1] });
const heavy = add(add(fbm(mul(surface, 12), seed("g"), 3), mul(noise(mul(surface, 5), seed("h")), 0.5)), mul(mul(sin(mul(surface.x, 9)), cos(mul(surface.y, 7))), 0.1));
export default defineMaterial({
  base: {
    baseColor: vec3(clamp(select(lt(surface.x, 0.5), heavy, 0.3), 0, 1), 0.4, 0.2),
    roughness: clamp(mul(select(wide, heavy, 0.5), shine), 0, 1),
  },
});"#;
    let with = |parameters: serde_json::Value| Request {
        source: source.into(),
        ..request(parameters, 0, 48)
    };
    let mut session = Session::default();
    let (_, planes) = planes_of(&mut session, 1, &with(json!({})));
    assert_eq!(planes, [(0, 1)]);
    // The half-filled plane is read and a copy completed with the other half.
    let wide = with(json!({ "wide": true }));
    let (output, planes) = planes_of(&mut session, 2, &wide);
    assert_eq!(planes, [(1, 1)]);
    assert_same(&output, &fresh(&wide), "completing bake");
    // The completed plane replaced it: the next edit only reads.
    let edited = with(json!({ "wide": true, "shine": 0.6 }));
    let (output, planes) = planes_of(&mut session, 3, &edited);
    assert_eq!(planes, [(1, 0)]);
    assert_same(&output, &fresh(&edited), "after completion");
    assert_eq!(session.runtime.retained(FIELD_PLANES).unwrap().0, 1);
}

#[test]
fn a_field_bake_is_bounded() {
    let mut session = Session::default();
    let names: Vec<String> = (0..MAX_BAKED_FIELDS + 1)
        .map(|_| "heavy".to_owned())
        .collect();
    let errors = session
        .bake_fields(&heavy_request(json!({}), 0), 1, &names, &no_assets, &|| {
            false
        })
        .err()
        .expect("too many fields");
    assert!(errors[0].message.contains("at most"), "{errors:?}");
    let baked = session
        .bake_fields(
            &heavy_request(json!({}), 0),
            2,
            &names[..2],
            &no_assets,
            &|| false,
        )
        .unwrap_or_else(|e| panic!("{e:?}"));
    assert_eq!(baked.fields.len(), 2);
}

/// The fields a field bake evaluated, with its result.
fn fields_of(
    session: &mut Session,
    revision: u64,
    request: &Request,
    names: &[&str],
) -> (FieldBake, usize) {
    FIELDS_BAKED.with(|baked| baked.borrow_mut().clear());
    let names: Vec<String> = names.iter().map(|name| (*name).to_owned()).collect();
    let baked = session
        .bake_fields(request, revision, &names, &no_assets, &|| false)
        .unwrap_or_else(|e| panic!("{e:?}"));
    let evaluated = FIELDS_BAKED.with(|baked| baked.borrow().iter().sum());
    (baked, evaluated)
}

#[test]
fn compute_roles_reuse_the_fields_returned_to_legacy_callers() {
    use superspec_types::material::shader::{MaterialBakeFieldFormat, MaterialBakeOutput};

    let request = Request {
        source: r#"import { defineMaterial, noise, seed, vec2, vec3, world } from "@superspec/material/v1";
const tint = vec2(noise(world, seed("a")), noise(world, seed("b")));
const grain = noise(world, seed("c"));
export default defineMaterial({ base: { baseColor: vec3(tint.x, tint.y, grain), roughness: grain, metalness: tint.x } });"#.into(),
        ..request(json!({}), 0, 32)
    };
    let mut session = Session::default();
    let color = session
        .prepare_compute_bake(
            &request,
            MaterialBakeOutput::BaseColor,
            1,
            &no_assets,
            &|| false,
        )
        .unwrap();
    assert_eq!(
        color.field_formats,
        [
            MaterialBakeFieldFormat::Rg32Float,
            MaterialBakeFieldFormat::R32Float
        ]
    );
    let (legacy, evaluated) = fields_of(&mut session, 2, &request, &["tint", "grain"]);
    assert_eq!(evaluated, 0);
    for (packed, (legacy, format)) in color
        .fields
        .iter()
        .zip(legacy.fields.iter().zip(&color.field_formats))
    {
        let components = format.components();
        assert_eq!(packed.len(), color.width * color.height * components);
        assert_eq!(legacy.len(), color.width * color.height * 4);
        for (packed, rgba) in packed.chunks_exact(components).zip(legacy.chunks_exact(4)) {
            assert_eq!(packed, &rgba[..components]);
            assert!(rgba[components..].iter().all(|value| value.to_bits() == 0));
        }
    }
    let properties = session
        .prepare_compute_bake(
            &request,
            MaterialBakeOutput::Properties,
            3,
            &no_assets,
            &|| false,
        )
        .unwrap();
    let legacy_color = session
        .prepare_color_bake(&request, 4, &no_assets, &|| false)
        .unwrap();
    assert_eq!(FIELDS_BAKED.with(|baked| baked.borrow().clone()), [0, 0, 0]);
    assert_eq!(properties.field_formats, color.field_formats);
    assert_eq!(properties.fields, color.fields);
    assert_eq!(
        legacy_color.field_formats,
        [MaterialBakeFieldFormat::Rgba32Float; 2]
    );
    assert_eq!(legacy_color.fields, legacy.fields);
}

#[test]
fn a_field_bake_evaluates_only_the_fields_an_edit_can_change() {
    let mut session = Session::default();
    let base = heavy_request(json!({}), 0);
    let (first, evaluated) = fields_of(&mut session, 1, &base, &["heavy", "shade"]);
    assert_eq!(evaluated, 2);
    // Each field equals what the per-sample evaluator computes at the texel's sample.
    let atlas = Atlas::new(
        receiver::swatch(base.domain),
        base.resolution,
        base.mapping,
        base.domain,
        base.gravity,
        base.profile,
        base.texel_density,
    )
    .unwrap();
    let program = session.program(&base).unwrap();
    let inputs = Inputs::default();
    let selection = program.select_fields(&["heavy", "shade"]).unwrap();
    let mut evaluator = program.evaluator(&inputs).unwrap();
    let mut checked = 0;
    for chart in &atlas.charts {
        for y in 0..chart.height {
            for x in 0..chart.width {
                let (triangle, u, v) = atlas.texel(chart, x, y);
                let sample = atlas.sample(triangle, u, v).unwrap();
                let mut values = [FieldValue::Scalar(0.), FieldValue::Scalar(0.)];
                evaluator.replenish(64_000_000);
                evaluator
                    .evaluate_outputs(&sample, program::OutputSet::NONE, &selection, &mut values)
                    .unwrap();
                let at = ((chart.y + y) * atlas.width + chart.x + x) * 4;
                for (field, value) in first.fields.iter().zip(&values) {
                    let FieldValue::Scalar(value) = value else {
                        panic!("a scalar field")
                    };
                    assert_eq!(field[at].to_bits(), (*value as f32).to_bits());
                    assert_eq!(field[at + 1..at + 4], [0.; 3]);
                }
                checked += 1;
            }
        }
    }
    assert!(checked >= 48 * 48 / 2, "{checked} texels");
    // `heavy` reads the seed and `zoom`; `shade` also reads `tint`; nothing reads `shine`.
    for (revision, (parameters, seed, expected)) in [
        (json!({}), 0, 0),
        (json!({ "shine": 0.7 }), 0, 0),
        (json!({ "tint": 0.9 }), 0, 1),
        (json!({ "zoom": 20 }), 0, 2),
        (json!({ "zoom": 20 }), 5, 2),
        (json!({ "zoom": 20, "shine": 0.1 }), 5, 0),
    ]
    .into_iter()
    .enumerate()
    {
        let edited = heavy_request(parameters, seed);
        let (kept, evaluated) = fields_of(
            &mut session,
            revision as u64 + 2,
            &edited,
            &["heavy", "shade"],
        );
        assert_eq!(evaluated, expected, "edit {revision}");
        let (fresh, _) = fields_of(&mut Session::default(), 1, &edited, &["heavy", "shade"]);
        assert_eq!((kept.width, kept.height), (fresh.width, fresh.height));
        for (a, b) in kept.fields.iter().zip(&fresh.fields) {
            assert!(
                a.iter().zip(b).all(|(a, b)| a.to_bits() == b.to_bits()),
                "edit {revision}"
            );
        }
    }
    // A field named twice is evaluated once and returned twice; in another order it is kept.
    let other = heavy_request(json!({ "zoom": 30 }), 0);
    let (twice, evaluated) = fields_of(&mut session, 20, &other, &["heavy", "heavy"]);
    assert_eq!(evaluated, 2, "both slots lacked it");
    assert_eq!(twice.fields[0], twice.fields[1]);
    let (again, evaluated) = fields_of(&mut session, 21, &other, &["shade", "heavy"]);
    assert_eq!(evaluated, 1);
    assert_eq!(again.fields[1], twice.fields[0]);
    // An invalid parameter fails whatever is kept, and a failed bake keeps nothing.
    let invalid = heavy_request(json!({ "shine": 7 }), 0);
    let names = ["heavy".to_owned()];
    assert!(
        session
            .bake_fields(&invalid, 30, &names, &no_assets, &|| false)
            .is_err()
    );
    let cancelled = heavy_request(json!({ "zoom": 3 }), 0);
    assert!(
        session
            .bake_fields(&cancelled, 31, &names, &no_assets, &|| true)
            .is_err()
    );
    let (_, evaluated) = fields_of(&mut session, 32, &cancelled, &["heavy"]);
    assert_eq!(evaluated, 1, "the cancelled bake kept nothing");
    // A build of the same request shares the atlas and program with the field bake, and its
    // maps are what a fresh session builds.
    let (output, _) = build(&mut session, 33, &cancelled);
    assert_same(&output, &fresh(&cancelled), "build after field bakes");
}
