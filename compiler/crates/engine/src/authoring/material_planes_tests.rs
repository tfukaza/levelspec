//! Bakes that read planes bound to a program's external inputs: the planes enter map keys by
//! content, reach every evaluator (serial, threaded, other sessions' shares, field bakes), and a
//! failed or cancelled bake leaves nothing behind.
use super::*;
use crate::authoring::{Profile, Request};
use std::cell::Cell;
use superspec_codec::image;

/// The fallbacks are the values the constant planes of these tests hold, so a bake with planes
/// can be compared with a bake that reads no plane at all.
fn source(shade: f64, rough: f64, lift: f64) -> String {
    format!(
        r#"import {{ defineMaterial, external, mul, noise, param, seed, surface, vec3 }} from "@superspec/material/v1";
const tint = param.scalar({{ default: 0.5, range: [0, 1] }});
const shade = external("shade", {shade:?});
const grain = noise(mul(surface, 12), seed("g"));
export default defineMaterial({{
  base: {{
    baseColor: vec3(mul(tint, shade)),
    roughness: external("rough", {rough:?}),
    metalness: 0,
    height: mul(mul(0.002, grain), external("lift", {lift:?})),
  }},
}});"#
    )
}

fn request(source: String, resolution: usize) -> Request {
    Request {
        entry: "main.material.ts".into(),
        source,
        resolution,
        ..Request::default()
    }
}

/// Assets by name, each one allocation for as long as the host keeps it.
#[derive(Default)]
struct Assets(BTreeMap<String, Arc<[u8]>>);

impl Assets {
    fn get(&self, name: &str) -> Result<Arc<[u8]>, String> {
        self.0
            .get(name)
            .cloned()
            .ok_or_else(|| format!("{name} is unavailable"))
    }
    fn plane(&mut self, name: &str, atlas: &Atlas, value: impl Fn(usize) -> f32) {
        let values: Vec<f32> = (0..atlas.width * atlas.height).map(value).collect();
        let bytes = program::Plane::encode_external(atlas.width, atlas.height, 1, &values).unwrap();
        self.0.insert(name.to_owned(), bytes.into());
    }
}

fn swatch_atlas(request: &Request) -> Atlas {
    Atlas::for_request(receiver::swatch(request.domain), request).unwrap()
}

/// Binds the swatch's external inputs to assets of the same names with a suffix.
fn bind(request: &mut Request, names: &[&str], suffix: &str) {
    let bound = request.planes.entry("studio/swatch".into()).or_default();
    for name in names {
        bound.insert((*name).to_owned(), format!("{name}{suffix}").into());
    }
}

fn build(
    session: &mut Session,
    revision: u64,
    request: &Request,
    assets: &Assets,
) -> (Output, Vec<Groups>) {
    BAKED.with(|baked| baked.borrow_mut().clear());
    let output = session
        .build(request, revision, &|name| assets.get(name), &|| false)
        .unwrap_or_else(|e| panic!("{e:?}"));
    (
        output,
        BAKED.with(|baked| std::mem::take(&mut *baked.borrow_mut())),
    )
}

fn fresh(request: &Request, assets: &Assets) -> Output {
    build(&mut Session::default(), 1, request, assets).0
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
}

/// Decoded pixels of every map of the one material, by role.
fn pixels(output: &Output) -> BTreeMap<&'static str, Vec<u8>> {
    let material = output.model.materials.values().next().unwrap();
    [
        ("color", &material.texture),
        ("normal", &material.normal_texture),
        ("properties", &material.metallic_roughness_texture),
    ]
    .into_iter()
    .map(|(role, id)| {
        let bytes = &output.model.images[id.as_ref().unwrap()].bytes;
        (role, image::decode(bytes).unwrap().rgba)
    })
    .collect()
}

/// Each group baked, however the bakes were split.
fn baked_once(baked: &[Groups]) -> Groups {
    let mut all = Groups::NONE;
    for groups in baked {
        for group in groups.iter() {
            assert!(!all.contains(group), "{group:?} was baked twice: {baked:?}");
            all = all.with(group);
        }
    }
    all
}

fn groups(list: &[Group]) -> Groups {
    list.iter()
        .fold(Groups::NONE, |set, group| set.with(*group))
}

#[test]
fn constant_planes_bake_what_the_same_constants_bake_without_planes() {
    let mut with = request(source(0.5, 0.25, 1.), 48);
    let atlas = swatch_atlas(&with);
    let mut assets = Assets::default();
    assets.plane("shade.plane", &atlas, |_| 0.75);
    assets.plane("rough.plane", &atlas, |_| 0.625);
    assets.plane("lift.plane", &atlas, |_| 0.5);
    bind(&mut with, &["shade", "rough", "lift"], ".plane");
    // A name the program does not read is never fetched.
    bind(&mut with, &["occlusion"], ".missing");
    let mut session = Session::default();
    let (planes, baked) = build(&mut session, 1, &with, &assets);
    assert_eq!(baked_once(&baked), Groups::MAPS);
    let constants = request(source(0.75, 0.625, 0.5), 48);
    assert_same(&planes, &fresh(&constants, &assets), "planes of constants");
    // Unbound, the inputs read their fallbacks.
    let unbound = request(source(0.5, 0.25, 1.), 48);
    let (fallback, _) = build(&mut session, 2, &unbound, &assets);
    assert_ne!(
        fallback.model.materials.keys().collect::<Vec<_>>(),
        planes.model.materials.keys().collect::<Vec<_>>()
    );
    assert_same(
        &fallback,
        &fresh(&request(source(0.5, 0.25, 1.), 48), &Assets::default()),
        "fallbacks",
    );
}

#[test]
fn each_texel_reads_its_own_value_of_a_plane() {
    let mut with = request(source(0.5, 0.25, 1.), 64);
    let atlas = swatch_atlas(&with);
    let mut assets = Assets::default();
    // Exact bytes: texel t holds (t mod 251) / 255.
    let level = |texel: usize| (texel % 251) as u8;
    assets.plane("rough.plane", &atlas, |texel| {
        f32::from(level(texel)) / 255.
    });
    bind(&mut with, &["rough"], ".plane");
    let output = fresh(&with, &assets);
    let properties = &pixels(&output)["properties"];
    let (mut own, mut total) = (0, 0);
    for chart in &atlas.charts {
        for y in 0..chart.height {
            for x in 0..chart.width {
                let texel = (chart.y + y) * atlas.width + chart.x + x;
                let roughness = properties[texel * 4 + 1];
                total += 1;
                if roughness == level(texel) {
                    own += 1;
                } else {
                    // A texel that samples the point of the texel before it repeats that texel.
                    assert!(
                        x > 0,
                        "texel {x},{y} of a chart's first column reads its own"
                    );
                    assert_eq!(roughness, properties[(texel - 1) * 4 + 1], "texel {x},{y}");
                    assert_eq!(
                        atlas.texel(chart, x, y),
                        atlas.texel(chart, x - 1, y),
                        "texel {x},{y} repeats only an equal sample"
                    );
                }
            }
        }
    }
    assert!(
        total >= 64 * 32 && own * 10 >= total * 8,
        "{own} of {total}"
    );
}

#[test]
fn a_plane_edit_bakes_only_the_maps_that_read_it() {
    let mut request = request(source(0.5, 0.25, 1.), 48);
    let atlas = swatch_atlas(&request);
    let mut assets = Assets::default();
    let ramp = |scale: f32| move |texel: usize| (texel % 97) as f32 / 97. * scale;
    assets.plane("shade.a", &atlas, ramp(1.));
    assets.plane("rough.a", &atlas, ramp(0.5));
    assets.plane("lift.a", &atlas, ramp(0.25));
    bind(&mut request, &["shade", "rough", "lift"], ".a");
    let mut session = Session::default();
    let (first, baked) = build(&mut session, 1, &request, &assets);
    // The three maps read three different planes, so no bake evaluates two of them; each map
    // is still baked once and equals a fresh bake.
    assert_eq!(baked_once(&baked), Groups::MAPS);
    assert_same(&first, &fresh(&request, &assets), "first bake");
    use Group::*;
    let mut revision = 1;
    for (name, expected) in [("rough", Properties), ("shade", Color), ("lift", Normal)] {
        assets.plane(&format!("{name}.b"), &atlas, ramp(0.125));
        let mut edited = request.clone();
        bind(&mut edited, &[name], ".b");
        revision += 1;
        let (output, baked) = build(&mut session, revision, &edited, &assets);
        assert_eq!(baked, [groups(&[expected])], "a new {name} plane");
        assert_same(&output, &fresh(&edited, &assets), name);
        // Equal content under another asset name and allocation is the same plane.
        let copy: Arc<[u8]> = assets.0[&format!("{name}.b")].to_vec().into();
        assets.0.insert(format!("{name}.c"), copy);
        bind(&mut edited, &[name], ".c");
        revision += 1;
        let (again, baked) = build(&mut session, revision, &edited, &assets);
        assert!(baked.is_empty(), "equal content bakes nothing: {baked:?}");
        assert_same(&again, &output, "equal content");
        // Unbinding reads the fallback: again only that map.
        let mut unbound = request.clone();
        unbound
            .planes
            .get_mut("studio/swatch")
            .unwrap()
            .remove(name);
        revision += 1;
        let (output, baked) = build(&mut session, revision, &unbound, &assets);
        assert_eq!(baked, [groups(&[expected])], "{name} unbound");
        assert_same(&output, &fresh(&unbound, &assets), "unbound");
        revision += 1;
        let (back, baked) = build(&mut session, revision, &request, &assets);
        assert!(baked.is_empty(), "{baked:?}");
        assert_same(&back, &first, "back to the first planes");
    }
}

#[test]
fn threads_blocks_and_other_sessions_bake_the_same_texels_from_planes() {
    let mut preview = request(source(0.5, 0.25, 1.), 96);
    let atlas = swatch_atlas(&preview);
    let mut assets = Assets::default();
    // Planes that differ at every texel, the relief's among them: a block, thread or share that
    // read a neighbor row's plane values at other texels would bake another normal.
    let varied =
        |salt: usize| move |texel: usize| ((texel * 2_654_435_761 + salt) % 1009) as f32 / 1009.;
    assets.plane("shade.plane", &atlas, varied(1));
    assets.plane("rough.plane", &atlas, varied(2));
    assets.plane("lift.plane", &atlas, varied(3));
    bind(&mut preview, &["shade", "rough", "lift"], ".plane");
    let local = fresh(&preview, &assets);
    let expected = pixels(&local);
    // Production splits rows across threads (and compresses harder: same pixels, other bytes).
    let production = Request {
        profile: Profile::Production,
        ..preview.clone()
    };
    assert_eq!(pixels(&fresh(&production, &assets)), expected, "threads");
    // Other sessions evaluate the rows, with the planes the pending bake names.
    for shares in [1, 3, 7] {
        let mut session = Session::default();
        session.distribute_bakes(true);
        let stopped = session
            .build(&preview, 1, &|name| assets.get(name), &|| false)
            .err()
            .unwrap();
        assert_eq!(stopped[0].code, "BAKE_PENDING");
        let pending = session.take_pending_bake().expect("a pending bake");
        assert_eq!(pending.planes, ["lift.plane", "rough.plane", "shade.plane"]);
        let pending: PendingBake =
            serde_json::from_str(&serde_json::to_string(&pending).unwrap()).unwrap();
        assert_eq!(pending.planes.len(), 3, "the description carries them");
        for index in 0..shares {
            let share = Session::default()
                .bake_share(&pending, index, shares, &|name| assets.get(name), &|| false)
                .unwrap_or_else(|e| panic!("{e:?}"));
            session.provide_bake_share(&share).unwrap();
        }
        let (distributed, baked) = build(&mut session, 2, &preview, &assets);
        assert_eq!(
            baked,
            [Groups::MAPS],
            "provided rows serve every map at once"
        );
        assert_same(&distributed, &local, &format!("{shares} shares"));
    }
    // A session without the plane cannot bake a share of it.
    let mut session = Session::default();
    session.distribute_bakes(true);
    let _ = session.build(&preview, 1, &|name| assets.get(name), &|| false);
    let pending = session.take_pending_bake().unwrap();
    let errors = Session::default()
        .bake_share(&pending, 0, 2, &|name| Assets::default().get(name), &|| {
            false
        })
        .err()
        .expect("a share without its planes fails");
    assert!(errors[0].message.contains("lift.plane"), "{errors:?}");
}

#[test]
fn bad_planes_and_cancellation_publish_nothing_and_later_builds_recover() {
    let mut request = request(source(0.5, 0.25, 1.), 32);
    let atlas = swatch_atlas(&request);
    let mut assets = Assets::default();
    assets.plane("shade.plane", &atlas, |texel| (texel % 13) as f32 / 13.);
    assets.plane("rough.plane", &atlas, |texel| (texel % 7) as f32 / 7.);
    assets.plane("lift.plane", &atlas, |texel| (texel % 5) as f32 / 5.);
    bind(&mut request, &["shade", "rough", "lift"], ".plane");
    let expected = fresh(&request, &assets);
    let mut session = Session::default();
    let mut revision = 0;
    let mut fails = |session: &mut Session, request: &Request, assets: &Assets, fragment: &str| {
        revision += 1;
        let errors = session
            .build(request, revision, &|name| assets.get(name), &|| false)
            .err()
            .expect("a bad plane fails the build");
        assert!(errors[0].message.contains(fragment), "{errors:?}");
    };
    // Bytes for another atlas, bytes that are no plane, two components for a scalar, a value that
    // is not finite, and an asset the host does not have.
    let mut bad = Assets(assets.0.clone());
    let other = swatch_atlas(&Request {
        resolution: 64,
        ..request.clone()
    });
    bad.plane("shade.plane", &other, |_| 0.5);
    fails(&mut session, &request, &bad, "'shade' covers");
    bad.0
        .insert("shade.plane".into(), (*b"not a plane at all").into());
    fails(
        &mut session,
        &request,
        &bad,
        "'shade' is not an encoded plane",
    );
    let pairs = vec![0.5f32; atlas.width * atlas.height * 2];
    let bytes = program::Plane::encode_external(atlas.width, atlas.height, 2, &pairs).unwrap();
    bad.0.insert("shade.plane".into(), bytes.into());
    fails(
        &mut session,
        &request,
        &bad,
        "'shade' holds 2 components where the program reads 1",
    );
    bad.plane("shade.plane", &atlas, |texel| {
        if texel == 9 { f32::INFINITY } else { 0.5 }
    });
    fails(
        &mut session,
        &request,
        &bad,
        "'shade' holds a non-finite value",
    );
    bad.0.remove("shade.plane");
    fails(&mut session, &request, &bad, "shade.plane is unavailable");
    // Cancelling at every poll in turn never leaves a partial result behind.
    let mut cancelled_builds = 0;
    for limit in 0..40 {
        revision += 1;
        let polls = Cell::new(0);
        let outcome = session.build(&request, revision, &|name| assets.get(name), &|| {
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
    let (recovered, _) = build(&mut session, revision, &request, &assets);
    assert_same(&recovered, &expected, "after failures and cancellations");
}

/// What handing planes to other sessions costs against baking where the planes already are:
/// `cargo test --release -p superspec-engine --lib bench_planes_under_distribution -- --ignored
/// --nocapture`. A share pays for its planes once (digest and decode); the rows it evaluates are
/// the same work wherever they run.
#[test]
#[ignore = "times layered planes under distributed evaluation in release"]
fn bench_planes_under_distribution() {
    let heavy = r#"import { add, cellular, clamp, defineMaterial, external, fbm, mul, param, seed, sub, surface, vec3 } from "@superspec/material/v1";
const tint = param.scalar({ default: 0.5, range: [0, 1] });
const occlusion = external("occlusion", 1);
const heavy = add(fbm(mul(surface, 12), seed("g"), 5), mul(cellular(mul(surface, 30), seed("c")), 0.5));
const lift = fbm(mul(surface, 40), seed("h"), 4);
export default defineMaterial({
  base: {
    baseColor: vec3(mul(clamp(mul(heavy, tint), 0, 1), occlusion)),
    roughness: clamp(add(mul(heavy, 0.5), mul(sub(1, occlusion), 0.3)), 0, 1),
    metalness: 0,
    height: mul(mul(0.002, lift), external("lift", 1)),
  },
});"#;
    for resolution in [256, 512] {
        let mut request = request(heavy.into(), resolution);
        let atlas = swatch_atlas(&request);
        let mut assets = Assets::default();
        assets.plane("occlusion.plane", &atlas, |texel| {
            (texel % 1009) as f32 / 1009.
        });
        assets.plane("lift.plane", &atlas, |texel| (texel % 499) as f32 / 499.);
        bind(&mut request, &["occlusion", "lift"], ".plane");
        let plane_bytes: usize = assets.0.values().map(|bytes| bytes.len()).sum();
        for run in 0..3 {
            let start = std::time::Instant::now();
            let local = fresh(&request, &assets);
            let local_seconds = start.elapsed().as_secs_f64();
            // The planes alone: a cold digest of the bytes (a new allocation) and the decode.
            let copies: Vec<Arc<[u8]>> = assets
                .0
                .values()
                .map(|bytes| bytes.to_vec().into())
                .collect();
            let start = std::time::Instant::now();
            for bytes in &copies {
                std::hint::black_box(image_digest(bytes));
                let plane =
                    program::Plane::decode_external("occlusion", bytes, atlas.width, atlas.height);
                std::hint::black_box(plane.unwrap());
            }
            let plane_seconds = start.elapsed().as_secs_f64();
            let mut line = format!(
                "{{\"resolution\":{resolution},\"run\":{run},\"plane_bytes\":{plane_bytes},\"local_s\":{local_seconds:.4},\"planes_digest_decode_s\":{plane_seconds:.5}"
            );
            for shares in [4, 8] {
                let mut session = Session::default();
                session.distribute_bakes(true);
                let _ = session.build(&request, 1, &|name| assets.get(name), &|| false);
                let pending = session.take_pending_bake().expect("a pending bake");
                let mut slowest = 0f64;
                let mut total = 0f64;
                for index in 0..shares {
                    // A helper is another session that has only the bytes it was sent.
                    let sent = Assets(
                        assets
                            .0
                            .iter()
                            .map(|(name, bytes)| (name.clone(), bytes.to_vec().into()))
                            .collect(),
                    );
                    let start = std::time::Instant::now();
                    let share = Session::default()
                        .bake_share(&pending, index, shares, &|name| sent.get(name), &|| false)
                        .unwrap_or_else(|e| panic!("{e:?}"));
                    let seconds = start.elapsed().as_secs_f64();
                    slowest = slowest.max(seconds);
                    total += seconds;
                    session.provide_bake_share(&share).unwrap();
                }
                let start = std::time::Instant::now();
                let (merged, _) = build(&mut session, 2, &request, &assets);
                let merge = start.elapsed().as_secs_f64();
                assert_same(&merged, &local, "distributed");
                line += &format!(
                    ",\"shares{shares}_slowest_s\":{slowest:.4},\"shares{shares}_sum_s\":{total:.4},\"shares{shares}_merge_encode_s\":{merge:.4}"
                );
            }
            eprintln!("{line}}}");
        }
    }
}

#[test]
fn a_field_bake_reads_planes_and_keeps_fields_by_their_content() {
    let mut request = request(source(0.5, 0.25, 1.), 32);
    let atlas = swatch_atlas(&request);
    let mut assets = Assets::default();
    let level = |texel: usize| (texel % 61) as f32 / 64.;
    assets.plane("shade.plane", &atlas, level);
    bind(&mut request, &["shade"], ".plane");
    let mut session = Session::default();
    let bake = |session: &mut Session, revision: u64, request: &Request, assets: &Assets| {
        FIELDS_BAKED.with(|baked| baked.borrow_mut().clear());
        let names = ["shade".to_owned(), "grain".to_owned()];
        let baked = session
            .bake_fields(request, revision, &names, &|name| assets.get(name), &|| {
                false
            })
            .unwrap_or_else(|e| panic!("{e:?}"));
        let evaluated: usize = FIELDS_BAKED.with(|baked| baked.borrow().iter().sum());
        (baked, evaluated)
    };
    let (first, evaluated) = bake(&mut session, 1, &request, &assets);
    assert_eq!(evaluated, 2);
    let mut own = 0;
    for chart in &atlas.charts {
        for y in 0..chart.height {
            for x in 0..chart.width {
                let texel = (chart.y + y) * atlas.width + chart.x + x;
                let value = first.fields[0][texel * 4];
                if value == level(texel) {
                    own += 1;
                } else {
                    assert_eq!(value, first.fields[0][(texel - 1) * 4], "texel {x},{y}");
                }
            }
        }
    }
    assert!(own >= 32 * 16, "{own} texels read their own value");
    let (again, evaluated) = bake(&mut session, 2, &request, &assets);
    assert_eq!(evaluated, 0, "both fields were kept");
    assert_eq!(again.fields, first.fields);
    // Another plane changes the field that reads it, and only that one.
    assets.plane("shade.other", &atlas, |texel| 1. - level(texel));
    let mut edited = request.clone();
    bind(&mut edited, &["shade"], ".other");
    let (changed, evaluated) = bake(&mut session, 3, &edited, &assets);
    assert_eq!(evaluated, 1, "only the field over the plane");
    assert_ne!(changed.fields[0], first.fields[0]);
    assert_eq!(changed.fields[1], first.fields[1]);
    let errors = session
        .bake_fields(
            &edited,
            4,
            &["shade".to_owned()],
            &|name| Assets::default().get(name),
            &|| false,
        )
        .err()
        .expect("a field bake without its plane fails");
    assert!(errors[0].message.contains("shade.other"), "{errors:?}");
}

// A base material and a layer over it, and the same appearance written as one program.
const BASE: &str = r#"import { add, clamp, defineMaterial, fbm, mul, noise, param, seed, surface, vec3 } from "@superspec/material/v1";
const grit = param.scalar({ default: 0.5, range: [0, 1] });
const grain = fbm(mul(surface, 9), seed("g"), 3);
const speck = mul(noise(mul(surface, 40), seed("s")), grit);
const tone = vec3(add(0.2, mul(0.6, grain)), 0.3, add(0.1, mul(speck, 0.5)));
export default defineMaterial({
  base: {
    baseColor: tone,
    roughness: clamp(add(0.3, speck), 0, 1),
  },
});"#;
const LAYER: &str = r#"import { clamp, defineMaterial, external, mix, mul, param, softThreshold, sub, vec3 } from "@superspec/material/v1";
const wet = param.scalar({ default: 0.4, range: [0, 1] });
const grain = external("base.grain", 0);
const stain = softThreshold(grain, 0.5, 0.1);
export default defineMaterial({
  base: {
    baseColor: mix(external("base.color", vec3(0)), vec3(0.05), mul(stain, wet)),
    roughness: clamp(mul(external("base.rough", 1), sub(1, mul(stain, wet))), 0, 1),
    metalness: 0,
  },
});"#;
const WHOLE: &str = r#"import { add, clamp, defineMaterial, fbm, mix, mul, noise, param, seed, softThreshold, sub, surface, vec3 } from "@superspec/material/v1";
const grit = param.scalar({ default: 0.5, range: [0, 1] });
const wet = param.scalar({ default: 0.4, range: [0, 1] });
const grain = fbm(mul(surface, 9), seed("g"), 3);
const speck = mul(noise(mul(surface, 40), seed("s")), grit);
const tone = vec3(add(0.2, mul(0.6, grain)), 0.3, add(0.1, mul(speck, 0.5)));
const stain = softThreshold(grain, 0.5, 0.1);
export default defineMaterial({
  base: {
    baseColor: mix(tone, vec3(0.05), mul(stain, wet)),
    roughness: clamp(mul(clamp(add(0.3, speck), 0, 1), sub(1, mul(stain, wet))), 0, 1),
    metalness: 0,
  },
});"#;

/// The layer over the base, with the base's and the layer's parameters.
fn layered(grit: f64, wet: f64, resolution: usize) -> Request {
    let mut request = request(LAYER.into(), resolution);
    request.seed = 7;
    request.parameters.insert("wet".into(), wet.into());
    request
        .modules
        .insert("base.material.ts".into(), BASE.into());
    request.materials.insert(
        "base".into(),
        program::MaterialRequest {
            entry: "base.material.ts".into(),
            parameters: [("grit".to_owned(), grit.into())].into(),
            seed: 7,
            ..Default::default()
        },
    );
    let bound = request.planes.entry("studio/swatch".into()).or_default();
    for (input, value) in [
        ("base.grain", "grain"),
        ("base.color", "base_color"),
        ("base.rough", "roughness"),
    ] {
        let source = crate::authoring::PlaneSource::Material {
            material: "base".into(),
            value: value.into(),
        };
        bound.insert(input.into(), source);
    }
    request
}

fn whole(grit: f64, wet: f64, resolution: usize) -> Request {
    let mut request = request(WHOLE.into(), resolution);
    request.seed = 7;
    request.parameters.insert("grit".into(), grit.into());
    request.parameters.insert("wet".into(), wet.into());
    request
}

/// A build with the values each plane bake evaluated.
fn layered_build(
    session: &mut Session,
    revision: u64,
    request: &Request,
) -> (Output, Vec<Groups>, Vec<Vec<String>>) {
    PLANE_BAKES.with(|bakes| bakes.borrow_mut().clear());
    let (output, baked) = build(session, revision, request, &Assets::default());
    let planes = PLANE_BAKES.with(|bakes| std::mem::take(&mut *bakes.borrow_mut()));
    (output, baked, planes)
}

#[test]
fn a_layer_over_planes_baked_from_a_base_equals_the_two_written_as_one_program() {
    for (grit, wet) in [(0.5, 0.4), (0.9, 1.0), (0.0, 0.0)] {
        let mut session = Session::default();
        let (output, baked, planes) = layered_build(&mut session, 1, &layered(grit, wet, 64));
        assert_eq!(baked_once(&baked), Groups::MAPS);
        // The three values are baked in one pass over the base.
        assert_eq!(planes.len(), 1, "{planes:?}");
        assert_eq!(planes[0].len(), 3);
        let expected = fresh(&whole(grit, wet, 64), &Assets::default());
        assert_same(&output, &expected, &format!("grit {grit}, wet {wet}"));
    }
    // Production threads read the same planes.
    let production = Request {
        profile: Profile::Production,
        ..layered(0.5, 0.4, 96)
    };
    let expected = Request {
        profile: Profile::Production,
        ..whole(0.5, 0.4, 96)
    };
    assert_same(
        &fresh(&production, &Assets::default()),
        &fresh(&expected, &Assets::default()),
        "production",
    );
}

#[test]
fn a_relief_over_a_height_baked_from_a_base_is_the_relief_of_one_program() {
    let base = r#"import { cellular, defineMaterial, fbm, mul, seed, surface, vec3 } from "@superspec/material/v1";
const bumps = fbm(mul(surface, 30), seed("r"), 3);
const pits = cellular(mul(surface, 18), seed("p"));
export default defineMaterial({
  base: {
    baseColor: vec3(0.4),
    height: mul(0.002, bumps),
  },
});"#;
    let layer = r#"import { defineMaterial, external, mul, param, softThreshold, sub, vec3 } from "@superspec/material/v1";
const depth = param.scalar({ default: 0.5, range: [0, 1] });
const pits = external("base.pits", 0);
export default defineMaterial({
  base: {
    baseColor: vec3(0.4),
    roughness: pits,
    metalness: 0,
    height: sub(external("base.height", 0), mul(mul(0.001, depth), softThreshold(pits, 0.3, 0.05))),
  },
});"#;
    let one = r#"import { cellular, defineMaterial, fbm, mul, param, seed, softThreshold, sub, surface, vec3 } from "@superspec/material/v1";
const depth = param.scalar({ default: 0.5, range: [0, 1] });
const bumps = fbm(mul(surface, 30), seed("r"), 3);
const pits = cellular(mul(surface, 18), seed("p"));
export default defineMaterial({
  base: {
    baseColor: vec3(0.4),
    roughness: pits,
    metalness: 0,
    height: sub(mul(0.002, bumps), mul(mul(0.001, depth), softThreshold(pits, 0.3, 0.05))),
  },
});"#;
    let layered = |profile: Profile, resolution: usize| {
        let mut request = request(layer.into(), resolution);
        request.profile = profile;
        request
            .modules
            .insert("base.material.ts".into(), base.into());
        request.materials.insert(
            "base".into(),
            program::MaterialRequest {
                entry: "base.material.ts".into(),
                parameters: BTreeMap::new(),
                seed: 0,
                ..Default::default()
            },
        );
        let bound = request.planes.entry("studio/swatch".into()).or_default();
        for (input, value) in [("base.pits", "pits"), ("base.height", "height")] {
            let source = crate::authoring::PlaneSource::Material {
                material: "base".into(),
                value: value.into(),
            };
            bound.insert(input.into(), source);
        }
        request
    };
    let whole = |profile: Profile, resolution: usize| {
        let mut request = request(one.into(), resolution);
        request.profile = profile;
        request
    };
    for (profile, resolution) in [
        (Profile::Preview, 48),
        (Profile::Preview, 80),
        (Profile::Production, 96),
    ] {
        let over = fresh(&layered(profile, resolution), &Assets::default());
        let expected = fresh(&whole(profile, resolution), &Assets::default());
        // Every map, the relief normal among them, at chart edges and gutters too.
        assert_same(&over, &expected, &format!("{profile:?} at {resolution}"));
        let normal = &pixels(&over)["normal"];
        assert!(
            normal
                .chunks_exact(4)
                .any(|texel| texel[0] != 128 || texel[1] != 128),
            "the relief is not flat"
        );
    }
}

#[test]
fn an_edit_bakes_only_the_planes_and_maps_it_can_change() {
    let mut session = Session::default();
    let (first, _, _) = layered_build(&mut session, 1, &layered(0.5, 0.4, 48));
    // The layer's own parameter: both maps read it, no plane does.
    let (output, baked, planes) = layered_build(&mut session, 2, &layered(0.5, 0.8, 48));
    // (They read different planes, so each is evaluated by its own producer.)
    assert_eq!(
        baked_once(&baked),
        groups(&[Group::Color, Group::Properties])
    );
    assert!(planes.is_empty(), "the base's planes were kept: {planes:?}");
    assert_same(
        &output,
        &fresh(&whole(0.5, 0.8, 48), &Assets::default()),
        "wet",
    );
    // The base's grit: its color and roughness read it, its grain does not.
    let (output, baked, planes) = layered_build(&mut session, 3, &layered(0.2, 0.8, 48));
    assert_eq!(
        baked_once(&baked),
        groups(&[Group::Color, Group::Properties])
    );
    let mut values: Vec<String> = planes.concat();
    values.sort();
    assert_eq!(values, ["base_color", "roughness"], "{planes:?}");
    assert_same(
        &output,
        &fresh(&whole(0.2, 0.8, 48), &Assets::default()),
        "grit",
    );
    // Back to what was built first: nothing is baked.
    let (back, baked, planes) = layered_build(&mut session, 4, &layered(0.5, 0.4, 48));
    assert!(
        baked.is_empty() && planes.is_empty(),
        "{baked:?} {planes:?}"
    );
    assert_same(&back, &first, "the first request again");
    // Another seed of the base alone changes everything it seeds.
    let mut reseeded = layered(0.5, 0.4, 48);
    reseeded.materials.get_mut("base").unwrap().seed = 8;
    let (output, _, planes) = layered_build(&mut session, 5, &reseeded);
    assert_eq!(planes.concat().len(), 3);
    assert_ne!(
        output.model.materials.keys().collect::<Vec<_>>(),
        first.model.materials.keys().collect::<Vec<_>>()
    );
}

#[test]
fn planes_baked_from_a_material_stay_local_fail_clearly_and_recover() {
    // A distributing session bakes such a request itself.
    let request = layered(0.5, 0.4, 96);
    let expected = fresh(&whole(0.5, 0.4, 96), &Assets::default());
    let mut session = Session::default();
    session.distribute_bakes(true);
    let (output, _, _) = layered_build(&mut session, 1, &request);
    assert_same(&output, &expected, "a distributing session");
    assert!(session.take_pending_bake().is_none());
    let mut revision = 1;
    let mut fails = |session: &mut Session, request: &Request, fragment: &str| {
        revision += 1;
        let errors = session
            .build(
                request,
                revision,
                &|name| Assets::default().get(name),
                &|| false,
            )
            .err()
            .expect("a bad plane source fails the build");
        assert!(errors[0].message.contains(fragment), "{errors:?}");
    };
    let rebind = |input: &str, material: &str, value: &str| {
        let mut request = request.clone();
        let source = crate::authoring::PlaneSource::Material {
            material: material.into(),
            value: value.into(),
        };
        let bound = request.planes.get_mut("studio/swatch").unwrap();
        bound.insert(input.into(), source);
        request
    };
    fails(
        &mut session,
        &rebind("base.grain", "other", "grain"),
        "'other', which the request does not list",
    );
    fails(
        &mut session,
        &rebind("base.grain", "base", "nothing"),
        "no field 'nothing'",
    );
    fails(
        &mut session,
        &rebind("base.grain", "base", "receiver_normal"),
        "no field 'receiver_normal'",
    );
    fails(
        &mut session,
        &rebind("base.grain", "base", "tone"),
        "'base.grain' holds 3 components where the program reads 1",
    );
    let mut missing = request.clone();
    missing.modules.clear();
    fails(
        &mut session,
        &missing,
        "Missing source module base.material.ts",
    );
    let mut invalid = request.clone();
    invalid
        .materials
        .get_mut("base")
        .unwrap()
        .parameters
        .insert("grit".into(), 5.into());
    fails(&mut session, &invalid, "grit");
    // Cancelling at every poll in turn leaves nothing partial behind.
    let edited = layered(0.7, 0.6, 96);
    let expected = fresh(&whole(0.7, 0.6, 96), &Assets::default());
    let mut cancelled_builds = 0;
    for limit in 0..30 {
        revision += 1;
        let polls = Cell::new(0);
        let outcome = session.build(
            &edited,
            revision,
            &|name| Assets::default().get(name),
            &|| {
                polls.set(polls.get() + 1);
                polls.get() > limit
            },
        );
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
    assert!(cancelled_builds > 0);
    revision += 1;
    let (recovered, _) = build(&mut session, revision, &edited, &Assets::default());
    assert_same(&recovered, &expected, "after failures and cancellations");
}

const GRAINED: &str = r#"import { clamp, defineMaterial, fbm, mul, param, seed, surface, vec3 } from "@superspec/material/v1";
const tint = param.scalar({ default: 0.5, range: [0, 1] });
const zoom = param.scalar({ default: 12, range: [1, 40] });
const heavy = fbm(mul(surface, zoom), seed("g"), 4);
export default defineMaterial({
  base: {
    baseColor: vec3(clamp(mul(heavy, tint), 0, 1)),
    roughness: clamp(heavy, 0, 1),
    metalness: 0,
  },
});"#;

/// An upright wall `width` by `height` meters with its lower left corner at `corner`.
fn wall(id: &str, corner: [f64; 3], width: f64, height: f64) -> crate::authoring::Receiver {
    let [x, y, z] = corner;
    crate::authoring::Receiver {
        vertex_attributes: Default::default(),
        id: id.into(),
        object_id: id.into(),
        positions: vec![
            x,
            y,
            z,
            x + width,
            y,
            z,
            x + width,
            y,
            z + height,
            x,
            y,
            z + height,
        ],
        normals: [0., -1., 0.].repeat(4),
        uvs: vec![0., 0., 1., 0., 1., 1., 0., 1.],
        indices: vec![0, 1, 2, 0, 2, 3],
        object_to_world: None,
        contacts: Vec::new(),
    }
}

#[test]
fn opposing_shading_normals_use_the_face_at_a_cancelled_sample() {
    let mut triangle = wall("triangle", [0.; 3], 1., 1.);
    triangle.indices = vec![0, 1, 3];
    triangle.normals = vec![1., 0., 0., -1., 0., 0., 0., -1., 0., 1., 0., 0.];
    let atlas = Atlas::for_request(triangle, &Request::default()).unwrap();
    assert_eq!(atlas.sample(0, 0.5, 0.).unwrap().normal, [0., -1., 0.]);
    assert_eq!(atlas.sample(0, 0.25, 0.).unwrap().normal, [1., 0., 0.]);
}

/// The grained material on walls at 64 texels a meter, in world coordinates so that walls
/// share one domain.
fn grained(walls: Vec<crate::authoring::Receiver>, zoom: f64) -> Request {
    let mut request = request(GRAINED.into(), 512);
    request.mapping = crate::authoring::Mapping::World;
    request.texel_density = Some(64.);
    request.parameters.insert("zoom".into(), zoom.into());
    request.receivers = walls;
    request
}

/// A build with, for each intrinsic plane it filled, the receiver's lattice texels and how
/// many of them the raster already held.
fn intrinsic_build(
    session: &mut Session,
    revision: u64,
    request: &Request,
) -> (Output, Vec<(usize, usize)>) {
    INTRINSIC.with(|log| log.borrow_mut().clear());
    let (output, _) = build(session, revision, request, &Assets::default());
    (
        output,
        INTRINSIC.with(|log| std::mem::take(&mut *log.borrow_mut())),
    )
}

#[test]
fn an_intrinsic_field_is_baked_once_for_every_receiver_and_size_that_samples_the_same_points() {
    let fresh_of = |request: &Request| fresh(request, &Assets::default());
    let mut session = Session::default();
    // A wall one meter wide: 64 by 32 texels of surface, every one on the lattice.
    // The first layout to bake the field only leaves a mark: most fields never see a second.
    let first = grained(vec![wall("a", [0., 0., 0.], 1., 0.5)], 12.);
    let (output, log) = intrinsic_build(&mut session, 1, &first);
    assert!(log.is_empty(), "{log:?}");
    assert_same(&output, &fresh_of(&first), "the first wall");
    // The wall made two meters wide is a second layout: its values are kept by position.
    let wider = grained(vec![wall("a", [0., 0., 0.], 2., 0.5)], 12.);
    let (output, log) = intrinsic_build(&mut session, 2, &wider);
    assert_eq!(log.len(), 1, "one intrinsic field: {log:?}");
    let (points, found) = log[0];
    assert!(points >= 128 * 32, "{points} texels on the lattice");
    assert_eq!(found, 0, "nothing was kept yet");
    assert_same(&output, &fresh_of(&wider), "the resized wall");
    // Made four meters wide: the old half is read, the new half computed, and the maps are the
    // bytes a session that shares nothing bakes.
    let widest = grained(vec![wall("a", [0., 0., 0.], 4., 0.5)], 12.);
    let (output, log) = intrinsic_build(&mut session, 3, &widest);
    let (wide_points, found) = log[0];
    assert!(wide_points > points && found >= 128 * 32, "{log:?}");
    assert!(found < wide_points, "the new half was not kept: {log:?}");
    assert_same(&output, &fresh_of(&widest), "the wall resized again");
    // Another receiver over the same stretch of the domain, a meter behind: everything is read.
    let behind = grained(vec![wall("b", [0.5, 1., 0.], 1., 0.5)], 12.);
    let (output, log) = intrinsic_build(&mut session, 13, &behind);
    assert_eq!(log[0].1, log[0].0, "every lattice texel was kept: {log:?}");
    assert!(log[0].0 >= 64 * 32);
    assert_same(&output, &fresh_of(&behind), "another receiver");
    // Two receivers of one build share what the first computes.
    let pair = grained(
        vec![
            wall("c", [8., 0., 0.], 1., 0.5),
            wall("d", [8., 2., 0.], 1., 0.5),
        ],
        12.,
    );
    let (output, log) = intrinsic_build(&mut session, 14, &pair);
    assert_eq!(log.len(), 2);
    assert_eq!((log[0].1, log[1].1), (0, log[1].0), "{log:?}");
    assert_same(&output, &fresh_of(&pair), "two receivers of one build");
    // A parameter the field reads makes another raster; one it does not read changes nothing
    // the field's plane or raster hold.
    let zoomed = grained(vec![wall("a", [0., 0., 0.], 1., 0.5)], 20.);
    let (output, log) = intrinsic_build(&mut session, 15, &zoomed);
    assert!(
        log.is_empty(),
        "another zoom is another raster, not yet shared: {log:?}"
    );
    assert_same(&output, &fresh_of(&zoomed), "zoomed");
    let mut tinted = first.clone();
    tinted.parameters.insert("tint".into(), 0.9.into());
    let (output, log) = intrinsic_build(&mut session, 16, &tinted);
    assert!(
        log.is_empty(),
        "the kept plane of the layout serves: {log:?}"
    );
    assert_same(&output, &fresh_of(&tinted), "tinted");
    // A wall whose texels fall beside the lattice shares nothing and bakes the same bytes.
    let odd = grained(vec![wall("e", [0.013, 0., 0.007], 0.3, 0.21)], 12.);
    let (output, log) = intrinsic_build(&mut session, 17, &odd);
    assert_eq!(log[0].1, 0, "{log:?}");
    assert_same(&output, &fresh_of(&odd), "beside the lattice");
    // A cancelled build keeps nothing: the next one finds what the last finished build left.
    let far = grained(vec![wall("f", [16., 0., 0.], 1., 0.5)], 12.);
    let polls = Cell::new(0);
    let cancelled = session.build(&far, 18, &|name| Assets::default().get(name), &|| {
        polls.set(polls.get() + 1);
        polls.get() > 4
    });
    assert!(cancelled.is_err());
    let (output, log) = intrinsic_build(&mut session, 19, &far);
    assert_eq!(log[0].1, 0, "the cancelled build kept nothing: {log:?}");
    assert_same(&output, &fresh_of(&far), "after a cancelled build");
}

/// The front face of the washroom wall item at a width, as a receiver, with the wall part's
/// pattern anchor.
fn item_wall(width: f64) -> (crate::authoring::Receiver, crate::authoring::Anchor) {
    use crate::geometry_recipes::definition as item;
    let text = include_str!("../../../../../node_modules/superspec/crates/asset-kernels/src/geometry_recipes/definition/fixtures/washroom-wall.geometry.json");
    let definition = item::parse("washroom-wall.geometry.json", text).unwrap();
    let values: item::Values = [("width".to_owned(), serde_json::json!(width))].into();
    let generated = item::generate(
        &definition,
        &values,
        &|name| Err(format!("Missing {name}")),
        &|| false,
    )
    .unwrap_or_else(|e| panic!("{e:?}"));
    let anchor = &generated.geometry.anchors[0];
    assert_eq!(anchor.part, "wall");
    // The concrete face that looks along the anchor's normal.
    let (mut positions, mut normals, mut uvs, mut indices) = (vec![], vec![], vec![], vec![]);
    for mesh in &generated.geometry.meshes {
        let facing = mesh.normals.iter().all(|normal| {
            (0..3)
                .map(|axis| normal[axis] * anchor.normal[axis])
                .sum::<f64>()
                > 0.999
        });
        if mesh.material_slot != "concrete" || !facing || mesh.positions.is_empty() {
            continue;
        }
        let base = (positions.len() / 3) as u32;
        positions.extend(mesh.positions.iter().flatten());
        normals.extend(mesh.normals.iter().flatten());
        uvs.extend(mesh.uvs.iter().flatten());
        indices.extend(mesh.indices.iter().map(|index| base + index));
    }
    assert!(
        indices.len() >= 6 * 3,
        "the face around the window: {} indices",
        indices.len()
    );
    let receiver = crate::authoring::Receiver {
        vertex_attributes: Default::default(),
        id: "wall/front".into(),
        object_id: "wall".into(),
        positions,
        normals,
        uvs,
        indices,
        object_to_world: None,
        contacts: Vec::new(),
    };
    let anchor = crate::authoring::Anchor {
        origin: anchor.origin,
        u: anchor.u,
        v: anchor.v,
    };
    (receiver, anchor)
}

/// The grained material on the item wall, anchored, at 64 texels a meter.
fn anchored_wall(width: f64) -> Request {
    let (receiver, anchor) = item_wall(width);
    let mut request = request(GRAINED.into(), 512);
    request.mapping = crate::authoring::Mapping::Anchored;
    request.texel_density = Some(64.);
    request.anchors.insert(receiver.id.clone(), anchor);
    request.receivers = vec![receiver];
    request
}

/// The baked color of every lattice point a build's texels sample, with how many texels of
/// the atlas are lattice points and how many are not.
fn lattice_colors(
    request: &Request,
    output: &Output,
) -> (BTreeMap<LatticePoint, [u8; 3]>, usize, usize) {
    let atlas = Atlas::for_request(request.receivers[0].clone(), request).unwrap();
    let color = &pixels(output)["color"];
    let mut colors = BTreeMap::new();
    let (mut on, mut off) = (0, 0);
    for chart in &atlas.charts {
        for y in 0..chart.height {
            for x in 0..chart.width {
                let (triangle, u, v) = atlas.texel(chart, x, y);
                let sample = atlas.sample(triangle, u, v).unwrap();
                let Some(point) = IntrinsicRaster::point(&sample) else {
                    off += 1;
                    continue;
                };
                on += 1;
                let at = ((chart.y + y) * atlas.width + chart.x + x) * 4;
                let rgb = [color[at], color[at + 1], color[at + 2]];
                // Two charts that sample one point bake one color.
                assert_eq!(*colors.entry(point).or_insert(rgb), rgb, "{point:?}");
            }
        }
    }
    (colors, on, off)
}

#[test]
fn resizing_an_anchored_wall_keeps_its_pattern_and_reuses_the_intrinsic_bake() {
    let mut session = Session::default();
    let mut kept: Option<(f64, BTreeMap<LatticePoint, [u8; 3]>)> = None;
    for (revision, width) in [2.7, 3.1, 3.5, 2.2].into_iter().enumerate() {
        let request = anchored_wall(width);
        let (output, log) = intrinsic_build(&mut session, revision as u64 + 1, &request);
        // The maps are the bytes a session that shares nothing bakes.
        assert_same(
            &output,
            &fresh(&request, &Assets::default()),
            &format!("width {width}"),
        );
        let (colors, on, off) = lattice_colors(&request, &output);
        assert_eq!(
            off, 0,
            "every texel of the anchored face is a lattice point"
        );
        // The wall's face is on the lattice whatever its width: 64 texels a meter.
        assert!(
            on as f64 >= width * 2.6 * 64. * 64. * 0.8,
            "{on} texels at width {width}"
        );
        // The face around the window is one chart, its bounding rectangle: no texel is spent
        // on the empty half of a triangle's own rectangle.
        let atlas = Atlas::for_request(request.receivers[0].clone(), &request).unwrap();
        assert_eq!(atlas.charts.len(), 1, "one flat face, one chart");
        assert!(
            atlas.charts[0].others.len() >= 5,
            "{:?}",
            atlas.charts[0].others
        );
        assert!(
            on as f64 <= width * 2.6 * 64. * 64. * 1.1,
            "{on} texels at width {width}"
        );
        // Each triangle is drawn where its texture coordinates say: the texel under its
        // centroid samples that triangle, at the centroid to within a texel.
        let chart = &atlas.charts[0];
        for triangle in chart.triangles() {
            let corner = |k: usize| {
                (
                    atlas.mesh.positions[triangle * 3 + k],
                    atlas.mesh.uvs[triangle * 3 + k],
                )
            };
            let middle = |axis: usize| (0..3).map(|k| corner(k).0[axis]).sum::<f64>() / 3.;
            let u = (0..3).map(|k| corner(k).1[0]).sum::<f64>() / 3.;
            let v = (0..3).map(|k| corner(k).1[1]).sum::<f64>() / 3.;
            let x = (u * atlas.width as f64) as usize - chart.x;
            let y = ((1. - v) * atlas.height as f64) as usize - chart.y;
            let (owner, s, t) = atlas.texel(chart, x, y);
            assert_eq!(owner, triangle, "the texel at {x}, {y}");
            let sample = atlas.sample(owner, s, t).unwrap();
            // The UV footprint is how far the mesh UVs move over one texel of the face.
            let [ds, dt] = atlas.steps(owner);
            let moved = |other: program::Sample| {
                ((other.uv[0] - sample.uv[0]).powi(2) + (other.uv[1] - sample.uv[1]).powi(2)).sqrt()
            };
            let expected = moved(atlas.sample(owner, s + ds, t).unwrap())
                .max(moved(atlas.sample(owner, s, t + dt).unwrap()));
            let footprint = sample.uv_footprint.unwrap();
            assert!(
                (footprint - expected).abs() <= 1e-9 * expected.max(1.),
                "triangle {triangle}: {footprint} for {expected}"
            );
            for axis in 0..3 {
                assert!(
                    (sample.world[axis] - middle(axis)).abs() <= 1. / 64.,
                    "triangle {triangle}: {:?}",
                    sample.world
                );
            }
        }
        if let Some((before, previous)) = &kept {
            // The region both sizes cover: the same lattice points, the same bytes.
            let shared: Vec<_> = colors
                .keys()
                .filter(|point| previous.contains_key(point))
                .collect();
            let least = before.min(width) * 2.6 * 64. * 64. * 0.7;
            assert!(
                shared.len() as f64 >= least,
                "{} shared points",
                shared.len()
            );
            for point in shared {
                assert_eq!(
                    colors[point], previous[point],
                    "{point:?} from {before} to {width}"
                );
            }
        }
        // The first layout leaves a mark and the second fills the raster; from the third on
        // the region already baked is read from it, not computed.
        match revision {
            0 => assert!(log.is_empty(), "{log:?}"),
            1 => assert_eq!(log[0].1, 0, "{log:?}"),
            _ => {
                let (points, found) = log[0];
                let least = (if width > 3.2 { 3.1 } else { width }) * 2.6 * 64. * 64. * 0.7;
                assert!(
                    found as f64 >= least && found <= points,
                    "{log:?} at width {width}"
                );
            }
        }
        kept = Some((width, colors));
    }
    // Unanchored, the same wall is laid out as it always was, off the lattice.
    let mut plain = anchored_wall(2.7);
    plain.mapping = crate::authoring::Mapping::Object;
    let (_, on, off) = lattice_colors(&plain, &fresh(&plain, &Assets::default()));
    assert!(off > on, "{on} on the lattice, {off} off it");
}

/// How much of the washroom's surface samples its footprint's lattice exactly, which is what
/// shares intrinsic values between receivers today:
/// `WASHROOM_PROJECT=<studio.json> cargo test --release -p superspec-engine --lib
/// report_washroom_lattice -- --ignored --nocapture`.
#[test]
#[ignore = "reports lattice coverage for a supplied WASHROOM_PROJECT"]
fn report_washroom_lattice() {
    let path = std::env::var("WASHROOM_PROJECT").expect("WASHROOM_PROJECT names a bundled project");
    let mut value: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let decode = |text: &str| -> Arc<[u8]> {
        let mut bytes = Vec::with_capacity(text.len() / 4 * 3);
        let (mut bits, mut count) = (0u32, 0);
        for c in text.bytes().filter(|c| *c != b'=') {
            let six = match c {
                b'A'..=b'Z' => c - b'A',
                b'a'..=b'z' => c - b'a' + 26,
                b'0'..=b'9' => c - b'0' + 52,
                b'+' => 62,
                _ => 63,
            };
            bits = bits << 6 | u32::from(six);
            count += 6;
            if count >= 8 {
                count -= 8;
                bytes.push((bits >> count) as u8);
            }
        }
        bytes.into()
    };
    let assets: BTreeMap<String, Arc<[u8]>> = value["assets"]
        .as_object()
        .unwrap()
        .iter()
        .map(|(name, text)| (name.clone(), decode(text.as_str().unwrap())))
        .collect();
    value.as_object_mut().unwrap().remove("assets");
    let project: crate::authoring::Project = serde_json::from_value(value).unwrap();
    let layouts = Session::default()
        .project_layouts(
            &project,
            1,
            &|name| assets.get(name).cloned().ok_or_else(|| name.to_owned()),
            &|| false,
        )
        .unwrap_or_else(|e| panic!("{e:?}"));
    let mut by_material: BTreeMap<String, [usize; 4]> = BTreeMap::new();
    for receiver in &layouts.receivers {
        let counts = by_material.entry(receiver.material.clone()).or_default();
        for (index, chart) in receiver.surface.chunks_exact(10).enumerate() {
            let record = &layouts.records[receiver.offset..];
            // Texels of the chart, from the record of a triangle that lies in it.
            let texels = (0..receiver.triangles)
                .map(|triangle| &record[triangle * layouts.record..][..4])
                .find(|rect| f64::from(rect[0]) == chart[0] && f64::from(rect[1]) == chart[1])
                .map_or(0, |rect| (rect[2] * rect[3]) as usize);
            let _ = index;
            counts[0] += 1;
            counts[1] += texels;
            if chart[9] == 1. {
                counts[2] += 1;
                counts[3] += texels;
            }
        }
    }
    for (material, [charts, texels, on_charts, on_texels]) in by_material {
        eprintln!(
            "{{\"material\":\"{material}\",\"charts\":{charts},\"texels\":{texels},\"latticeCharts\":{on_charts},\"latticeTexels\":{on_texels}}}"
        );
    }
}

const GRIMED: &str = r#"import { defineMaterial, div, featureDistance, param, vec3 } from "@superspec/material/v1";
const reach = param.scalar({ default: 0.2, range: [0.01, 1] });
export default defineMaterial({
  base: {
    baseColor: vec3(0.5),
    roughness: div(featureDistance("sill", reach), reach),
    metalness: 0,
  },
});"#;

fn sill(height: f64) -> Vec<program::NamedFeature> {
    vec![program::NamedFeature {
        name: "sill".into(),
        points: vec![
            [0.1, 0., height],
            [0.5, 0., height],
            [0.9, 0., height + 0.1],
        ],
        closed: false,
        zone: None,
    }]
}

fn grimed(height: Option<f64>, resolution: usize) -> Request {
    let mut request = request(GRIMED.into(), resolution);
    if let Some(height) = height {
        request
            .features
            .insert("studio/swatch".into(), sill(height));
    }
    request
}

#[test]
fn grime_follows_a_named_feature_where_its_owner_puts_it() {
    let segment = |p: [f64; 3], a: [f64; 3], b: [f64; 3]| {
        let ab: [f64; 3] = std::array::from_fn(|i| b[i] - a[i]);
        let ap: [f64; 3] = std::array::from_fn(|i| p[i] - a[i]);
        let t = (superspec_geometry::math::dot(ab, ap) / superspec_geometry::math::dot(ab, ab))
            .clamp(0., 1.);
        let gap: [f64; 3] = std::array::from_fn(|i| ap[i] - ab[i] * t);
        superspec_geometry::math::dot(gap, gap).sqrt()
    };
    let mut session = Session::default();
    let mut revision = 0;
    let mut previous = None;
    for height in [0.3, 0.6] {
        let request = grimed(Some(height), 64);
        revision += 1;
        let (output, baked) = build(&mut session, revision, &request, &Assets::default());
        // The features are part of the layout: a moved sill bakes the receiver again.
        assert_eq!(baked, [Groups::MAPS], "sill at {height}");
        let atlas = swatch_atlas(&request);
        assert_eq!(atlas.named.largest(), 2);
        let properties = &pixels(&output)["properties"];
        let points = &sill(height)[0].points;
        let (mut near, mut total) = (0, 0);
        for chart in &atlas.charts {
            for y in 0..chart.height {
                for x in 0..chart.width {
                    let (triangle, u, v) = atlas.texel(chart, x, y);
                    let world = atlas.sample(triangle, u, v).unwrap().world;
                    let distance = segment(world, points[0], points[1])
                        .min(segment(world, points[1], points[2]))
                        .min(0.2);
                    let texel = (chart.y + y) * atlas.width + chart.x + x;
                    let expected = (distance / 0.2 * 255.).round() as i32;
                    let baked = i32::from(properties[texel * 4 + 1]);
                    assert!(
                        (baked - expected).abs() <= 1,
                        "texel {x},{y}: {baked} for {expected}"
                    );
                    near += usize::from(distance < 0.2);
                    total += 1;
                }
            }
        }
        assert!(
            near * 5 > total && near < total,
            "{near} of {total} texels are near the sill"
        );
        if let Some(previous) = previous.replace(properties.clone()) {
            assert_ne!(&previous, properties, "the grime moved with the sill");
        }
        revision += 1;
        let (_, baked) = build(&mut session, revision, &request, &Assets::default());
        assert!(baked.is_empty(), "equal features bake nothing: {baked:?}");
    }
    // Without the feature the query reports its limit everywhere.
    let bare = fresh(&grimed(None, 64), &Assets::default());
    let atlas = swatch_atlas(&grimed(None, 64));
    let properties = &pixels(&bare)["properties"];
    let chart = &atlas.charts[0];
    assert_eq!(
        properties[((chart.y + 5) * atlas.width + chart.x + 5) * 4 + 1],
        255
    );
    // A set that is too large, or badly named, fails the build with the reason.
    let mut request = grimed(Some(0.3), 64);
    request.features.get_mut("studio/swatch").unwrap()[0].name = "a sill".into();
    let errors = session
        .build(&request, 99, &|name| Assets::default().get(name), &|| false)
        .err()
        .expect("a bad feature name fails");
    assert!(errors[0].message.contains("'a sill'"), "{errors:?}");
    // Threads and other sessions read the same features.
    let production = Request {
        profile: Profile::Production,
        ..grimed(Some(0.3), 96)
    };
    let preview = grimed(Some(0.3), 96);
    let local = fresh(&preview, &Assets::default());
    assert_eq!(
        pixels(&fresh(&production, &Assets::default())),
        pixels(&local)
    );
    let mut distributing = Session::default();
    distributing.distribute_bakes(true);
    let _ = distributing.build(&preview, 1, &|name| Assets::default().get(name), &|| false);
    let pending = distributing.take_pending_bake().expect("a pending bake");
    for index in 0..3 {
        let share = Session::default()
            .bake_share(
                &pending,
                index,
                3,
                &|name| Assets::default().get(name),
                &|| false,
            )
            .unwrap_or_else(|e| panic!("{e:?}"));
        distributing.provide_bake_share(&share).unwrap();
    }
    let (distributed, _) = build(&mut distributing, 2, &preview, &Assets::default());
    assert_same(&distributed, &local, "shares");
}

#[test]
fn an_item_s_features_become_named_receiver_features_in_world_meters() {
    use crate::geometry_recipes::definition::Feature;
    let feature = |name: &str, points: Vec<[f64; 3]>, closed: bool| Feature {
        name: name.into(),
        part: "wall".into(),
        source: None,
        face: "front".into(),
        points,
        closed,
        normal: [0., -1., 0.],
        width: 0.,
        reach: Default::default(),
        within: 0.,
        zone: None,
    };
    let features = [
        feature("sill", vec![[0., 0., 1.], [1., 0., 1.]], false),
        feature(
            "opening-edge",
            vec![[0., 0., 0.], [1., 0., 0.], [1., 0., 1.]],
            true,
        ),
    ];
    // A quarter turn about Z and a move: x goes to y.
    let transform = [
        0., 1., 0., 0., -1., 0., 0., 0., 0., 0., 1., 0., 10., 20., 30., 1.,
    ];
    let named = crate::authoring::item_features(&features, &transform);
    assert_eq!(named.len(), 2);
    assert_eq!((named[0].name.as_str(), named[0].closed), ("sill", false));
    assert_eq!(named[0].points, [[10., 20., 31.], [10., 21., 31.]]);
    assert_eq!(
        (named[1].name.as_str(), named[1].closed),
        ("opening-edge", true)
    );
    let indexed = program::NamedFeatures::new(&named).unwrap();
    assert_eq!(indexed.get("opening-edge").unwrap().features().len(), 3);
    assert_eq!(indexed.get("sill").unwrap().features().len(), 1);
}

/// Bakes over a receiver with thousands of named features across several names:
/// `cargo test --release -p superspec-engine --lib bench_named_features -- --ignored --nocapture`.
#[test]
#[ignore = "times named feature sampling in release"]
fn bench_named_features() {
    let text = r#"import { add, clamp, defineMaterial, div, fbm, featureDistance, mul, seed, sub, surface, vec3 } from "@superspec/material/v1";
const sill = featureDistance("sill", 0.05);
const joint = featureDistance("joint", 0.03);
const base = featureDistance("base", 0.1);
const top = featureDistance("top", 0.1);
const grain = fbm(mul(surface, 20), seed("g"), 4);
export default defineMaterial({
  base: {
    baseColor: vec3(div(sill, 0.05), div(joint, 0.03), grain),
    roughness: clamp(add(mul(div(base, 0.1), 0.5), mul(div(top, 0.1), 0.5)), 0, 1),
    metalness: 0,
    height: mul(mul(0.001, grain), sub(1, div(joint, 0.03))),
  },
});"#;
    let mut state = 0x9E37_79B9_7F4A_7C15u64;
    let mut next = move || {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        (state >> 11) as f64 / (1u64 << 53) as f64
    };
    for per_name in [0usize, 250, 1000, 4000] {
        let mut named = Vec::new();
        for name in [
            "sill",
            "joint",
            "base",
            "top",
            "opening-edge",
            "end",
            "bracket-contact",
        ] {
            for _ in 0..per_name {
                let start = [next(), 0., next()];
                named.push(program::NamedFeature {
                    name: name.into(),
                    points: vec![start, [start[0] + 0.01, 0., start[2] + 0.004]],
                    closed: false,
                    zone: None,
                });
            }
        }
        for resolution in [256, 512] {
            let mut request = request(text.into(), resolution);
            request
                .features
                .insert("studio/swatch".into(), named.clone());
            let atlas = swatch_atlas(&request);
            let mut seconds = Vec::new();
            for _ in 0..3 {
                let start = std::time::Instant::now();
                std::hint::black_box(fresh(&request, &Assets::default()));
                seconds.push(start.elapsed().as_secs_f64());
            }
            let start = std::time::Instant::now();
            std::hint::black_box(program::NamedFeatures::new(&named).unwrap());
            let index = start.elapsed().as_secs_f64();
            let texels = (atlas.width * atlas.height) as f64;
            let low = seconds.iter().copied().fold(f64::INFINITY, f64::min);
            let high = seconds.iter().copied().fold(0., f64::max);
            eprintln!(
                "{{\"segments\":{},\"names\":7,\"resolution\":{resolution},\"cold_s\":[{low:.4},{high:.4}],\"ns_per_texel\":{:.0},\"index_s\":{index:.5}}}",
                named.len(),
                low * 1e9 / texels
            );
        }
    }
}

#[test]
fn a_field_bake_of_a_layer_reads_the_base_s_planes() {
    let names = ["stain".to_owned()];
    let layer = Session::default()
        .bake_fields(
            &layered(0.5, 0.4, 48),
            1,
            &names,
            &|name| Assets::default().get(name),
            &|| false,
        )
        .unwrap_or_else(|e| panic!("{e:?}"));
    let one = Session::default()
        .bake_fields(
            &whole(0.5, 0.4, 48),
            1,
            &names,
            &|name| Assets::default().get(name),
            &|| false,
        )
        .unwrap_or_else(|e| panic!("{e:?}"));
    assert_eq!((layer.width, layer.height), (one.width, one.height));
    assert_eq!(layer.fields, one.fields);
    assert!(
        layer.fields[0].iter().any(|value| *value > 0.)
            && layer.fields[0].iter().any(|value| *value < 1.)
    );
}
