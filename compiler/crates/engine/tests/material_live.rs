//! Live and painted materials (roadmap stage 5, plan steps 1C and 1D): the painted shading model,
//! programs delivered beside their baked fallback, the sun from the lighting record, `shade_band`
//! with cast shadows folded in, instance, vertex and scene-field inputs, and what a bake may read.
//!
//! The expected values here are worked out from the documented formulas, not read back from the
//! evaluator. `MATERIAL_LIVE_GLSL_OUTPUT=<file>` makes `the_cpu_reference_fixture_is_written`
//! write the grid `tests/live-program-browser.mjs` evaluates with the generated GLSL.
use std::collections::BTreeMap;
use std::sync::Arc;
use superspec_engine::materialspec::program::{
    self, BakeRequest, Inputs, RenderBindings, Sample, SceneField, Shading, Sources,
};
use superspec_engine::{Session, authoring::Request};

fn compile(entry: &str, text: &str) -> Result<program::Program, Vec<program::ProgramDiagnostic>> {
    program::compile(&Sources {
        entry: entry.into(),
        modules: [(entry.to_owned(), text.to_owned())].into(),
    })
}

/// A painted ground: its paint mixes a shade and a lit color by the sun's shade band, bitten by
/// a world-anchored edge break. The base color, which the bake delivers as the fallback, is the
/// lit color and reads no render-only input.
const PAINTED: &str = r#"import { defineMaterial, param, vec3, mix, add, shadeBand, sunDirection, normal, edgeBreak } from "@superspec/material/v1";
const lit = param.vec3({ default: vec3(0.62, 0.55, 0.4), range: [0, 1] });
const shade = param.vec3({ default: vec3(0.18, 0.2, 0.32), range: [0, 1] });
const threshold = param.scalar({ default: 0.2, range: [-1, 1] });
const edge = edgeBreak({ size: 0.35, amount: 0.1 });
const factor = shadeBand(normal, sunDirection, add(threshold, edge.offset), 1.5, 0.05);
export default defineMaterial({
  shading: "painted",
  base: { baseColor: lit, roughness: 0.9 },
  paint: mix(shade, lit, factor),
});
"#;

/// A lit recipe: one flat base color.
const LIT: &str = r#"import { defineMaterial, vec3 } from "@superspec/material/v1";
export default defineMaterial({ base: { baseColor: vec3(0.5) } });
"#;

fn smooth(edge0: f64, edge1: f64, x: f64) -> f64 {
    let t = ((x - edge0) / (edge1 - edge0)).clamp(0., 1.);
    t * t * (3. - 2. * t)
}

fn bound(sun: [f64; 3]) -> Inputs {
    Inputs {
        render: Some(RenderBindings {
            sun_direction: sun,
            ..RenderBindings::default()
        }),
        ..Inputs::default()
    }
}

fn paint(program: &program::Program, inputs: &Inputs, sample: &Sample) -> [f64; 3] {
    match program.evaluate(inputs, sample).unwrap().fields["painted.color"] {
        program::FieldValue::Vec3(value) => value,
        ref other => panic!("{other:?}"),
    }
}

#[test]
fn a_painted_recipe_declares_its_shading_and_paint_and_its_shader_reads_the_sun() {
    let program = compile("painted.material.ts", PAINTED).unwrap_or_else(|e| panic!("{e:?}"));
    let metadata = program.metadata();
    assert_eq!(metadata.shading, Shading::Painted);
    assert_eq!(metadata.paint.as_deref(), Some("painted.color"));
    let json = serde_json::to_value(metadata).unwrap();
    assert_eq!(json["shading"], "painted");
    let shader = program.shader().unwrap();
    let painted = shader
        .painted
        .clone()
        .expect("a painted shader names its color");
    assert!(painted.starts_with("ms_f"), "{painted}");
    assert!(shader.source.contains(&format!("{painted} = ")));
    assert!(shader.source.contains("uniform vec3 msSunDirection;"));
    assert!(shader.source.contains("float ms_cast_shadow = 1.0;"));
    assert!(shader.source.contains("ms_shade_band("));
    let reads = shader.reads.painted.as_ref().unwrap();
    assert!(reads.sample.contains(&"sun") && reads.sample.contains(&"normal"));
    // The base color, which bakes, reads none of it.
    assert!(!shader.reads.outputs["base_color"].sample.contains(&"sun"));
    // A lit recipe's shader and metadata are as before.
    let lit = compile("lit.material.ts", LIT).unwrap();
    assert!(lit.shader().unwrap().painted.is_none());
    assert!(
        serde_json::to_value(lit.metadata())
            .unwrap()
            .get("shading")
            .is_none()
    );
    // paint needs painted shading, and shading is lit or painted.
    let errors = compile(
        "bad.material.ts",
        &PAINTED.replace("shading: \"painted\",", ""),
    )
    .err()
    .expect("paint without painted shading");
    assert!(errors[0].message.contains("painted"), "{errors:?}");
    let errors = compile(
        "bad.material.ts",
        &PAINTED.replace("\"painted\",", "\"toon\","),
    )
    .err()
    .expect("an unknown shading");
    assert_eq!(errors[0].source.location.line, 8, "{errors:?}");
}

#[test]
fn the_shade_boundary_follows_the_sun_on_the_cpu_and_cast_shadows_fold_in() {
    let program = compile("painted.material.ts", PAINTED).unwrap();
    let (lit, shade) = ([0.62, 0.55, 0.4], [0.18, 0.2, 0.32]);
    let mix = |t: f64| std::array::from_fn::<f64, 3, _>(|i| shade[i] + (lit[i] - shade[i]) * t);
    // A flat ground (normal +Z): the band reads the sun's height. The edge break is a bounded
    // offset (at most 0.1 either way), so a sun far above or below the threshold decides alone.
    let ground = Sample {
        world: [0.3, -0.2, 0.],
        footprint: 0.01,
        ..Sample::default()
    };
    let close = |found: [f64; 3], expected: [f64; 3]| {
        for (found, expected) in found.iter().zip(expected) {
            assert!((found - expected).abs() < 1e-12, "{found} {expected}");
        }
    };
    let high = [0., 0.6, 0.8];
    let low = [0., 0.8, -0.6];
    close(paint(&program, &bound(high), &ground), mix(1.));
    close(paint(&program, &bound(low), &ground), mix(0.));
    // Between, the factor is smoothstep(-0.05, 0.05, n.s - (0.2 + offset)): the offset is the
    // edge break's, so the sun that puts n.s at the threshold plus the offset gives one half.
    let offset = match program.evaluate(&bound(high), &ground).unwrap().fields["edge.offset"] {
        program::FieldValue::Scalar(value) => value,
        ref other => panic!("{other:?}"),
    };
    assert!(offset.abs() <= 0.1, "{offset}");
    let z = 0.2 + offset + 0.02;
    let sun = [0., (1. - z * z).sqrt(), z];
    let expected = mix(smooth(-0.05, 0.05, sun[2] - (0.2 + offset)));
    close(paint(&program, &bound(sun), &ground), expected);
    // The cast shadow is folded into the same factor by its minimum.
    let mut shadowed = bound(high);
    shadowed.render.as_mut().unwrap().cast_shadow = 0.25;
    close(paint(&program, &shadowed, &ground), mix(0.25));
    // A wall facing away from a sun overhead reads its own normal: n.s is zero, in shade.
    let wall = Sample {
        normal: [1., 0., 0.],
        ..ground.clone()
    };
    close(paint(&program, &bound(high), &wall), mix(0.));
    // Without bindings the paint is render-only: it says so where the sun is read.
    let error = program.evaluate(&Inputs::default(), &ground).unwrap_err();
    assert_eq!(error.code, "MS_INPUT");
    assert!(error.message.contains("the sun"), "{error}");
    assert_eq!(error.source.location.line, 6, "{error:?}");
}

#[test]
fn a_painted_material_bakes_its_fallback_and_carries_its_program() {
    let request = Request {
        entry: "painted.material.ts".into(),
        source: PAINTED.into(),
        resolution: 32,
        parameters: [("threshold".to_owned(), serde_json::json!(0.35))].into(),
        seed: 3,
        ..Request::default()
    };
    let mut session = Session::default();
    let built = session
        .build(&request, 1, &|name| Err(name.to_owned()), &|| false)
        .unwrap_or_else(|e| panic!("{e:?}"));
    let material = built.model.materials.values().next().unwrap();
    assert_eq!(
        material.shading,
        Some(superspec_types::material::Shading::Painted)
    );
    assert!(material.texture.is_some(), "the baked fallback");
    let program = material.program.as_ref().expect("the delivered program");
    assert!(program.valid());
    assert_eq!(program.mapping, "object");
    assert!(program.source.contains("void ms_evaluate()"));
    for needed in ["normal", "shadow", "sun", "world"] {
        assert!(
            program.requires.iter().any(|r| r == needed),
            "{needed}: {:?}",
            program.requires
        );
    }
    assert!(
        program
            .inputs
            .iter()
            .any(|input| input.symbol == "msSunDirection" && input.kind == "uniform")
    );
    // Uniforms carry the request's values: the parameter it set, the defaults of the others and
    // the edge break's named seed under the request's seed.
    let compiled = compile("painted.material.ts", PAINTED).unwrap();
    let shader = compiled.shader().unwrap();
    let uniform = |name: &str| {
        let symbol = &shader
            .parameters
            .iter()
            .find(|parameter| parameter.name == name)
            .unwrap()
            .uniform;
        program
            .uniforms
            .iter()
            .find(|uniform| &uniform.uniform == symbol)
            .unwrap()
            .value
            .clone()
    };
    assert_eq!(uniform("threshold"), [0.35]);
    assert_eq!(uniform("lit"), [0.62, 0.55, 0.4]);
    let seed = &shader.seeds[0];
    let seeded = program
        .uniforms
        .iter()
        .find(|uniform| uniform.uniform == seed.uniform)
        .unwrap();
    assert_eq!(seeded.kind, "uint");
    assert_eq!(
        seeded.value,
        [f64::from(program::seed_value(3, &seed.name))]
    );
    let wgsl = material
        .published_wgsl()
        .expect("the same paint linked for WebGPU");
    assert!(wgsl.valid());
    assert_eq!(
        serde_json::to_value(&wgsl.values).unwrap(),
        serde_json::json!({ "threshold": 0.35, "lit": [0.62, 0.55, 0.4], "shade": [0.18, 0.2, 0.32] })
    );
    assert_eq!(wgsl.seeds[&seed.name], program::seed_value(3, &seed.name));
    let portable = serde_json::to_vec(wgsl).unwrap();
    assert_eq!(
        serde_json::from_slice::<superspec_types::material::shader::PublishedWgsl>(&portable)
            .unwrap(),
        *wgsl
    );
    let own_uv = Request {
        source: PAINTED
            .replace("mix(shade, lit, factor),", "vec3(uv.x),")
            .replace("param, vec3,", "param, uv, vec3,"),
        ..request
    };
    let built = session
        .build(&own_uv, 2, &|name| Err(name.to_owned()), &|| false)
        .unwrap();
    let material = built.model.materials.values().next().unwrap();
    let program = material.program.as_ref().unwrap();
    assert!(program.valid() && material.published_wgsl().unwrap().needs_authored_uv());
    let receiver = built.model.material_receivers.values().next().unwrap();
    let uv = receiver.authored_uvs.as_ref().unwrap();
    let mesh = built.model.meshes.values().next().unwrap();
    assert_eq!(uv.len(), mesh.positions.len() * 2);
    for (i, point) in mesh.positions.iter().enumerate() {
        assert_eq!(&uv[i * 2..i * 2 + 2], &[point[0] as f32, point[2] as f32]);
    }
    assert_ne!(
        uv,
        &mesh
            .uvs
            .iter()
            .flatten()
            .map(|&v| v as f32)
            .collect::<Vec<_>>()
    );
    // A lit material carries neither; its identity is computed as before.
    let lit = Request {
        entry: "lit.material.ts".into(),
        source: LIT.into(),
        resolution: 32,
        ..Request::default()
    };
    let built = session
        .build(&lit, 3, &|name| Err(name.to_owned()), &|| false)
        .unwrap();
    let material = built.model.materials.values().next().unwrap();
    assert!(
        material.shading.is_none()
            && material.program.is_none()
            && material.published_wgsl().is_none()
    );
    let json = serde_json::to_value(material).unwrap();
    assert!(json.get("shading").is_none() && json.get("program").is_none());

    let baked = Request {
        source: PAINTED.replace(
            "shading: \"painted\",",
            "shading: \"painted\", delivery: \"baked\",",
        ),
        ..lit.clone()
    };
    let built = session
        .build(&baked, 4, &|name| Err(name.to_owned()), &|| false)
        .unwrap();
    let material = built.model.materials.values().next().unwrap();
    assert!(
        material.texture.is_some()
            && material.program.is_none()
            && material.published_wgsl().is_none()
    );

    let atlas_only = Request {
        source: r#"import { defineMaterial, external, vec3 } from "@superspec/material/v1";
export default defineMaterial({ delivery: "linked", base: { baseColor: vec3(0.5), height: external("relief", 0.01) } });"#.into(),
        ..lit
    };
    let built = session
        .build(&atlas_only, 5, &|name| Err(name.to_owned()), &|| false)
        .unwrap();
    let material = built.model.materials.values().next().unwrap();
    assert!(material.texture.is_some() && material.published_wgsl().is_none());
}

#[test]
fn a_bake_that_needs_the_sun_is_a_source_linked_diagnostic() {
    // The base color is baked; reading the sun there cannot be.
    let source = PAINTED.replace(
        "base: { baseColor: lit, roughness: 0.9 },",
        "base: { baseColor: mix(shade, lit, factor), roughness: 0.9 },",
    );
    let request = Request {
        entry: "sunny.material.ts".into(),
        source,
        resolution: 16,
        ..Request::default()
    };
    let errors = Session::default()
        .build(&request, 1, &|name| Err(name.to_owned()), &|| false)
        .err()
        .expect("the base color reads the sun");
    assert_eq!(errors[0].code, "MS_INPUT");
    assert!(errors[0].message.contains("the sun"), "{errors:?}");
    assert_eq!(errors[0].line, 6, "{errors:?}");
}

/// A recipe with one toned base color, `{color}` times the given factor, and `{roughness}` added
/// to its roughness.
fn toned(imports: &str, color: &str, roughness: &str) -> String {
    format!(
        r#"import {{ add, defineMaterial, div, fbm, mul, seed, surface, vec3{imports} }} from "@superspec/material/v1";
const tone = add(0.4, mul(0.2, fbm(div(surface, 0.3), seed("tone"), 3)));
export default defineMaterial({{
  base: {{
    baseColor: mul(vec3(tone, mul(0.5, tone), 0.3), {color}),
    roughness: add(add(0.6, mul(0.2, tone)), {roughness}),
    height: mul(0.002, tone),
  }},
}});
"#
    )
}

/// The plain recipe: no instance terms (its factors are identities).
fn plain() -> String {
    toned("", "1", "0")
}

#[test]
fn with_default_bindings_a_program_that_reads_instance_inputs_bakes_as_before() {
    // Tint white, random zero, the root at the origin, every named attribute at the value its
    // call is typed by: the instance terms leave the bake exactly as the program without them.
    let instanced = toned(
        ", instanceAttribute, instanceRandom, instanceRoot, instanceTint, length, sub, vertexAttribute",
        r#"mul(mul(instanceTint, sub(1, mul(0.3, instanceRandom))), instanceAttribute("tint", vec3(1)))"#,
        r#"add(mul(0.1, length(instanceRoot)), mul(0.05, vertexAttribute("heightRatio", 0)))"#,
    );
    let plain = compile("plain.material.ts", &plain()).unwrap();
    let instanced = compile("instanced.material.ts", &instanced).unwrap();
    let request = BakeRequest {
        width: 24,
        height: 16,
        domain: Default::default(),
        inspection: None,
    };
    let before = plain.bake(&request, &Inputs::default()).unwrap();
    let defaults = Inputs {
        render: Some(RenderBindings::default()),
        ..Inputs::default()
    };
    let after = instanced.bake(&request, &defaults).unwrap();
    assert_eq!(after.base_color, before.base_color);
    assert_eq!(after.properties, before.properties);
    assert_eq!(after.normal, before.normal);
    assert_eq!(after.emissive, before.emissive);
    // An authoring bake binds nothing: the instanced program's channels are render-only there.
    let error = instanced
        .bake(&request, &Inputs::default())
        .err()
        .expect("render-only without bindings");
    assert_eq!(error.code, "MS_INPUT");
    // And the plain program's dependencies, the bake key, read nothing render-only.
    let table = plain.dependency_table();
    assert!(table.outputs.values().all(|read| {
        !read
            .sample
            .names()
            .iter()
            .any(|name| ["time", "instance", "vertex", "sun", "field"].contains(name))
    }));
}

#[test]
fn render_bindings_reach_each_input_on_the_cpu() {
    let program = compile(
        "inputs.material.ts",
        r#"import { abs, add, defineMaterial, instanceAttribute, instanceRandom, instanceRoot, instanceTint, mul, placedWorld, sunDirection, time, vec3, vertexAttribute } from "@superspec/material/v1";
const root = instanceRoot;
const tint = instanceTint;
const random = instanceRandom;
const placed = placedWorld;
const ratio = vertexAttribute("heightRatio", 0);
const pivot = instanceAttribute("pivot", vec3(0));
const clock = time;
const sun = sunDirection;
export default defineMaterial({
  base: {
    baseColor: vec3(0.5),
    emissive: add(mul(abs(add(add(add(add(root, tint), placed), pivot), sun)), 0), mul(vec3(add(add(random, ratio), clock)), 0)),
  },
});
"#,
    )
    .unwrap();
    let mut bindings = RenderBindings {
        time: 2.5,
        sun_direction: [0., 0., 1.],
        instance_root: [1., 2., 3.],
        instance_tint: [0.5, 0.25, 1.],
        instance_random: 0.75,
        placed_world: Some([4., 5., 6.]),
        ..RenderBindings::default()
    };
    bindings
        .vertex_attributes
        .insert("heightRatio".into(), vec![0.4]);
    bindings
        .instance_attributes
        .insert("pivot".into(), vec![0., 1., 0.]);
    let inputs = Inputs {
        render: Some(bindings),
        ..Inputs::default()
    };
    let fields = program
        .evaluate(&inputs, &Sample::default())
        .unwrap()
        .fields;
    use program::FieldValue::{Scalar, Vec3};
    assert_eq!(fields["root"], Vec3([1., 2., 3.]));
    assert_eq!(fields["tint"], Vec3([0.5, 0.25, 1.]));
    assert_eq!(fields["random"], Scalar(0.75));
    assert_eq!(fields["placed"], Vec3([4., 5., 6.]));
    assert_eq!(fields["ratio"], Scalar(0.4));
    assert_eq!(fields["pivot"], Vec3([0., 1., 0.]));
    assert_eq!(fields["clock"], Scalar(2.5));
    assert_eq!(fields["sun"], Vec3([0., 0., 1.]));
    // Unplaced, the drawn point is the sample's own; a missing attribute is its typed value.
    let fields = program
        .evaluate(
            &Inputs {
                render: Some(RenderBindings::default()),
                ..Inputs::default()
            },
            &Sample {
                world: [7., 8., 9.],
                ..Sample::default()
            },
        )
        .unwrap()
        .fields;
    assert_eq!(fields["placed"], Vec3([7., 8., 9.]));
    assert_eq!(fields["ratio"], Scalar(0.));
    assert_eq!(fields["tint"], Vec3([1., 1., 1.]));
    // The default sun is the lighting record's.
    let sun = superspec_types::lighting::Light::default().direction;
    assert_eq!(fields["sun"], Vec3(sun));
    // The shader lists what the renderer must bind.
    let shader = program.shader().unwrap();
    let listed: Vec<(&str, &str)> = shader
        .render_inputs
        .iter()
        .map(|input| (input.symbol.as_str(), input.kind))
        .collect();
    for expected in [
        ("msInstanceRoot", "derived"),
        ("msInstanceTint", "derived"),
        ("msInstanceRandom", "derived"),
        ("msPlacedWorld", "derived"),
        ("msInstance_pivot", "instance"),
        ("msVertex_heightRatio", "vertex"),
        ("msSunDirection", "uniform"),
        ("msTime", "uniform"),
    ] {
        assert!(listed.contains(&expected), "{expected:?} in {listed:?}");
    }
}

/// A 3 by 2 field over [0, 3] x [10, 12]: texel centers at x 0.5, 1.5, 2.5 and y 10.5, 11.5.
fn field() -> SceneField {
    SceneField {
        width: 3,
        height: 2,
        components: 4,
        min: [0., 10.],
        max: [3., 12.],
        values: vec![
            0., 0., 0., 1., 1., 0., 0., 1., 2., 0., 0., 1., // lower row: x = 0, 1, 2
            0., 4., 0., 1., 1., 4., 0., 1., 2., 4., 1., 1., // upper row
        ],
    }
}

#[test]
fn scene_fields_are_sampled_between_texel_centers_and_a_missing_one_is_reported_where_it_is_read() {
    const BLADE: &str = r#"import { defineMaterial, instanceRoot, mul, sampleField, vec3 } from "@superspec/material/v1";
const ground = sampleField("ground.color", instanceRoot.xy);
export default defineMaterial({
  base: {
    baseColor: vec3(0.5),
    emissive: mul(ground, 0),
  },
});
"#;
    let program = compile("blade.material.ts", BLADE).unwrap();
    // Where the field is read: line 2, at the call.
    let read_at = (
        2,
        BLADE.lines().nth(1).unwrap().find("sampleField").unwrap() + 1,
    );
    let mut bindings = RenderBindings::default();
    bindings
        .fields
        .insert("ground.color".into(), Arc::new(field()));
    let at = |root: [f64; 3], bindings: &RenderBindings| {
        let mut bindings = bindings.clone();
        bindings.instance_root = root;
        let fields = program
            .evaluate(
                &Inputs {
                    render: Some(bindings),
                    ..Inputs::default()
                },
                &Sample::default(),
            )
            .unwrap()
            .fields;
        match fields["ground"] {
            program::FieldValue::Vec3(value) => value,
            ref other => panic!("{other:?}"),
        }
    };
    // At a texel center the texel; halfway between centers the mean; outside, the edge.
    assert_eq!(at([1.5, 10.5, 0.], &bindings), [1., 0., 0.]);
    assert_eq!(at([1., 11., 0.], &bindings), [0.5, 2., 0.]);
    assert_eq!(at([2.5, 11.5, 0.], &bindings), [2., 4., 1.]);
    assert_eq!(at([-5., 9., 0.], &bindings), [0., 0., 0.]);
    assert_eq!(at([2.25, 11.25, 0.], &bindings), [1.75, 3., 0.75 * 0.75]);
    // A renderer without the field: the diagnostic names it where it is read.
    let error = program
        .evaluate(
            &Inputs {
                render: Some(RenderBindings::default()),
                ..Inputs::default()
            },
            &Sample::default(),
        )
        .unwrap_err();
    assert_eq!(error.code, "MS_INPUT");
    assert!(error.message.contains("ground.color"), "{error}");
    assert_eq!(
        (
            error.source.location.line,
            error.source.location.column as usize
        ),
        read_at,
        "{error:?}"
    );
    // A bake has no scene: the same place, as a render-only input.
    let error = program
        .evaluate(&Inputs::default(), &Sample::default())
        .unwrap_err();
    assert!(error.message.contains("render-only"), "{error}");
    assert_eq!(error.source.location.line, 2);
    // A field the scene does not have at all is refused where it is written.
    let errors = compile(
        "blade.material.ts",
        r#"import { defineMaterial, sampleField, vec3, world } from "@superspec/material/v1";
const ground = sampleField("ground.height", world.xy);
export default defineMaterial({ base: { baseColor: vec3(0.5) } });
"#,
    )
    .err()
    .unwrap();
    assert!(errors[0].message.contains("ground.color"), "{errors:?}");
    assert_eq!(errors[0].source.location.line, 2);
    // The shader binds each field as a texture and its rectangle.
    let shader = program.shader().unwrap();
    assert!(shader.source.contains("uniform highp sampler2D msField0;"));
    assert!(
        shader
            .source
            .contains("ms_sample_field(msField0, msFieldRect0, ")
    );
    let field_inputs: Vec<(&str, Option<&str>)> = shader
        .render_inputs
        .iter()
        .filter(|input| input.kind == "field")
        .map(|input| (input.symbol.as_str(), input.name.as_deref()))
        .collect();
    assert_eq!(
        field_inputs,
        [
            ("msField0", Some("ground.color")),
            ("msFieldRect0", Some("ground.color"))
        ]
    );
}

/// Painted programs whose color is one render input each, for the renderer's test that it binds
/// every input (`tests/live-program-browser.mjs`): by input name, the painted program's shader.
fn probes() -> serde_json::Value {
    let mut probes = serde_json::Map::new();
    for (name, paint) in [
        ("root", "instanceRoot"),
        ("tint", "instanceTint"),
        ("random", "vec3(instanceRandom)"),
        ("placed", "placedWorld"),
        ("height", "vec3(vertexAttribute(\"heightRatio\", 0))"),
        ("fallback", "vec3(vertexAttribute(\"bend\", 0.7))"),
        ("field", "sampleField(\"ground.color\", instanceRoot.xy)"),
        ("sun", "sunDirection"),
    ] {
        let source = format!(
            "import {{ defineMaterial, vec3, sampleField, instanceRoot, instanceTint, instanceRandom, placedWorld, vertexAttribute, sunDirection }} from \"@superspec/material/v1\";
export default defineMaterial({{ shading: \"painted\", base: {{ baseColor: vec3(0.5) }}, paint: {paint} }});
"
        );
        let program = compile(&format!("{name}.material.ts"), &source)
            .unwrap_or_else(|e| panic!("{name}: {e:?}"));
        probes.insert(
            name.into(),
            serde_json::to_value(program.shader().unwrap()).unwrap(),
        );
    }
    probes.into()
}

/// A program that reads every render input but the sun: the browser compares its GLSL with these
/// values too.
const INPUTS: &str = r#"import { add, defineMaterial, instanceRandom, instanceRoot, instanceTint, mul, placedWorld, sampleField, vec3, vertexAttribute } from "@superspec/material/v1";
const ground = sampleField("ground.color", instanceRoot.xy);
const mixed = add(add(mul(ground, instanceTint), vec3(instanceRandom, vertexAttribute("heightRatio", 0), 0)), mul(0.01, placedWorld));
export default defineMaterial({
  base: {
    baseColor: vec3(0.5),
    emissive: mixed,
  },
});
"#;

/// 48 samples across the shade boundary, each with its own bindings: a sun from below the horizon
/// to high, cast shadows on every third, and instance, vertex and field inputs that vary.
fn reference_grid() -> (Vec<Sample>, Vec<RenderBindings>) {
    let mut grid = Vec::new();
    let mut bindings_of = Vec::new();
    for j in 0..6 {
        for i in 0..8 {
            let azimuth = i as f64 * 0.7;
            let height = -0.2 + j as f64 * 0.2;
            let horizontal = (1. - height * height).sqrt();
            let sun = [
                horizontal * azimuth.cos(),
                horizontal * azimuth.sin(),
                height,
            ];
            let normal = {
                let n = [0.3 * (i as f64 - 3.5) / 3.5, 0.2, 1.];
                let length = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
                n.map(|v| v / length)
            };
            // No footprint: the shader draws each sample over a 2x2 block of pixels, whose screen
            // derivatives are zero, so neither side filters.
            let sample = Sample {
                world: [i as f64 * 0.37 - 1., j as f64 * 0.29 + 0.5, 0.1 * i as f64],
                normal,
                footprint: 0.,
                ..Sample::default()
            };
            let mut bindings = RenderBindings {
                sun_direction: sun,
                cast_shadow: if (i + j) % 3 == 0 { 0.4 } else { 1. },
                instance_root: [0.3 * i as f64, 10. + 0.35 * j as f64, 0.],
                instance_tint: [0.5 + 0.05 * i as f64, 1., 0.8],
                instance_random: 0.1 * j as f64,
                placed_world: Some([i as f64, j as f64, 1.]),
                ..RenderBindings::default()
            };
            bindings
                .vertex_attributes
                .insert("heightRatio".into(), vec![0.125 * i as f64]);
            bindings
                .fields
                .insert("ground.color".into(), Arc::new(field()));
            grid.push(sample);
            bindings_of.push(bindings);
        }
    }
    (grid, bindings_of)
}

/// A field of `program` at each sample of the grid, with that sample's bindings.
fn evaluate_grid(
    program: &program::Program,
    field: &str,
    grid: &[Sample],
    bindings_of: &[RenderBindings],
) -> Vec<[f64; 3]> {
    grid.iter()
        .zip(bindings_of)
        .map(|(sample, bindings)| {
            let inputs = Inputs {
                render: Some(bindings.clone()),
                ..Inputs::default()
            };
            match program.evaluate(&inputs, sample).unwrap().fields[field] {
                program::FieldValue::Vec3(value) => value,
                ref other => panic!("{other:?}"),
            }
        })
        .collect()
}

/// A lit UV material for the Three WebGPU test. The CPU evaluates the same
/// pixel-center UVs the plane feeds to the linked GPU shader.
fn wgsl_reference() -> serde_json::Value {
    let entry = "uv.material.ts";
    let source = r#"import { defineMaterial, param, uv, vec2, vec3, add, mul, mix, select, pow, normalize, scale, offset, rotate, repeat, warp, seed, hash, valueNoise, noise, fbm, cellular, triplanarWeights, adjustNormal } from "@superspec/material/v1";
import type { Scalar } from "@superspec/material/v1";
const gain = param.scalar({ default: 0.5, range: [0, 1] });
const direction = param.vec2({ default: vec2(3, 4) });
const tinted = param.vec3({ default: vec3(0.2, 0.3, 0.4), range: [0, 1] });
const metallic = param.bool({ default: false });
const modulate = (x: Scalar): Scalar => mul(x, gain);
const tile = repeat(warp(rotate(scale(uv, normalize(direction)), 0.35), offset(vec2(-0.2), 0.07)), 1);
const point = offset(scale(uv, 3), vec2(-1.2, -2.3));
const depth = vec3(point, -0.41);
const key = seed("grain");
const aliased = key;
const speckle = (keyInput: Scalar): Scalar => hash(point, add(keyInput, 17));
const weights = triplanarWeights(vec3(mul(uv.x, -0.7), mul(uv.y, 0.5), 0.8), add(gain, 0.25));
const bentNormal = adjustNormal(vec3(2, 0, 0), vec3(0, 0, 3), gain);
const parallelNormal = adjustNormal(vec3(0, 2, 0), vec3(0, 5, 0), 0.45);
const opposedNormal = adjustNormal(vec3(0, 0, 7), vec3(0, 0, -5), 0.55);
const clampedNormal = adjustNormal(vec3(0, 4, 0), vec3(3, 0, 0), add(1.5, gain));
const reliefControls = mul(add(add(bentNormal, parallelNormal), add(opposedNormal, clampedNormal)), 0.05);
export default defineMaterial({ base: {
  baseColor: vec3(modulate(uv.x), modulate(uv.y), mix(speckle(4), speckle(aliased), 0.85)),
  roughness: mix(0.2, 0.65, mul(fbm(point, key, 3), mix(0.5, 1, tile.x))),
  metalness: select(metallic, mix(0.25, 0.9, cellular(depth, key)), 0.25),
  emissive: add(
    mul(pow(tinted, 2), mul(0.2, vec3(valueNoise(point, key), valueNoise(depth, key), noise(depth, key)))),
    add(mul(weights, 0.1), reliefControls)),
} });
"#;
    let program = compile(entry, source).unwrap();
    let size = 32;
    let pixels = [[3, 4], [10, 25], [19, 14], [25, 8]];
    let frames = [(0.5, 17), (0.8, 53)].map(|(gain, seed)| {
        let mut parameters = BTreeMap::from([("gain".into(), serde_json::json!(gain))]);
        if gain > 0.5 {
            parameters.insert("direction".into(), serde_json::json!([4, 3]));
            parameters.insert("tinted".into(), serde_json::json!([0.3, 0.6, 0.2]));
            parameters.insert("metallic".into(), serde_json::json!(true));
        }
        let inputs = Inputs {
            parameters,
            seed,
            ..Inputs::default()
        };
        let key = program::seed_value(seed, "grain");
        assert!(key > (1 << 24) && (key as f32) as u32 != key, "fixture must distinguish u32 from f32");
        let channels = pixels.map(|[x, y]| {
            let u = (x as f64 + 0.5) / size as f64;
            let v = 1.0 - (y as f64 + 0.5) / size as f64;
            let sample = Sample {
                uv: [u, v],
                uv_footprint: Some(1. / size as f64),
                ..Sample::default()
            };
            let output = program.evaluate(&inputs, &sample).unwrap();
            for (found, expected) in
                output
                    .base_color
                    .into_iter()
                .zip([u * gain, v * gain])
            {
                assert!((found - expected).abs() < 1e-12, "{found} {expected}");
            }
            serde_json::json!({
                "baseColor": output.base_color,
                "properties": [output.roughness, output.metalness],
                "emissive": output.emissive,
            })
        });
        serde_json::json!({ "parameters": inputs.parameters, "channels": channels, "seed": seed, "keys": { "grain": key } })
    });
    let shader = program.wgsl_shader().unwrap();
    serde_json::json!({ "entry": entry, "source": source, "size": size, "pixels": pixels, "frames": frames, "shader": shader })
}

#[test]
fn wgsl_linked_lighting_uses_checked_argument_outputs() {
    let entry = "diffuse.material.ts";
    let source = r#"import { defineMaterial, modulateDiffuse, mul, param, uv, vec3 } from "@superspec/material/v1";
const gain = param.scalar({ default: 0.2, range: [0, 1] });
export default defineMaterial({
  base: { baseColor: vec3(0.5), height: mul(uv.y, 0.01) },
  live: [modulateDiffuse({ factor: gain, mask: uv.x })],
});"#;
    let shader = compile(entry, source).unwrap().wgsl_shader().unwrap();
    let operations = shader.entry.live.as_ref().unwrap();
    assert_eq!(operations.len(), 1);
    let operation = &operations[0];
    assert_eq!(operation.id, "modulateDiffuse");
    assert_eq!(operation.stage, "lighting-composition");
    assert_eq!(operation.version, 2);
    assert_ne!(operation.arguments["factor"], operation.arguments["mask"]);
    assert!(shader.entry.source.contains("(ms_uv).x"));
    assert!(
        serde_json::to_value(&shader.entry).unwrap()["inputs"]
            .as_array()
            .unwrap()
            .iter()
            .any(|input| input["name"] == "gain")
    );
    assert!(shader.relief.as_ref().unwrap().live.is_none());

    let composed = source
        .replace("modulateDiffuse,", "edgeGlint, lightFloor, modulateDiffuse, specularBands,")
        .replace(
            "mask: uv.x })]",
            "mask: uv.x }), lightFloor({ color: vec3(gain, 0.1, 0.2) }), edgeGlint({ specular: gain, mask: uv.y }), specularBands({ amount: gain })]",
        );
    let shader = compile(entry, &composed).unwrap().wgsl_shader().unwrap();
    let operations = shader.entry.live.unwrap();
    assert_eq!(operations[0].id, "modulateDiffuse");
    assert_eq!(operations[1].id, "lightFloor");
    assert_eq!(operations[1].arguments.len(), 6);
    assert_eq!(operations[2].id, "edgeGlint");
    assert_eq!(operations[2].stage, "shading-normal");
    assert_eq!(operations[2].arguments.len(), 6);
    assert_ne!(
        operations[2].arguments["specular"],
        operations[2].arguments["mask"]
    );
    assert_ne!(
        operations[2].arguments["mask"],
        operations[0].arguments["mask"]
    );
    assert_eq!(operations[3].id, "specularBands");
    assert_eq!(operations[3].stage, "lighting-composition");
    assert_eq!(operations[3].version, 2);
    assert!(operations[3].arguments.contains_key("amount"));

    let screen_filter = source.replace("modulateDiffuse,", "kuwahara,").replace(
        "modulateDiffuse({ factor: gain, mask: uv.x })",
        "kuwahara({})",
    );
    let shader = compile(entry, &screen_filter)
        .unwrap()
        .wgsl_shader()
        .unwrap();
    let screen_operation = &shader.entry.live.unwrap()[0];
    assert_eq!(screen_operation.stage, "post-lighting");
    assert!(screen_operation.arguments.is_empty());

    let unsupported = source
        .replace(
            "export default defineMaterial({",
            "export default defineMaterial({\n  shading: \"painted\", paint: vec3(0.5),",
        )
        .replace("modulateDiffuse,", "bandLuminance,")
        .replace(
            "modulateDiffuse({ factor: gain, mask: uv.x })",
            "bandLuminance({ spacing: 0.25, softness: 0.05 })",
        );
    let diagnostic = compile(entry, &unsupported)
        .unwrap()
        .wgsl_shader()
        .unwrap_err();
    assert_eq!(diagnostic.code, "MS_WGSL_UNAVAILABLE");
    assert_eq!(diagnostic.source.module, entry);
    assert_eq!(diagnostic.source.location.line, 6);
    assert!(diagnostic.message.contains("bandLuminance"));
}

#[test]
fn wgsl_linked_environment_preserves_authored_stages_and_scalar_fields() {
    let source = r#"import { bandLuminance, defineMaterial, filterEnvironment, mul, param, uv, vec3 } from "@superspec/material/v1";
const spread = param.scalar({ default: 0.4, range: [0, 1] });
export default defineMaterial({
  delivery: "linked",
  base: { baseColor: vec3(0.5), roughness: 0.4, metalness: 1 },
  live: [filterEnvironment({ roughness: 0.2, spread: mul(spread, uv.x) }), bandLuminance({ spacing: 0.25, softness: 0.05, mask: uv.y })],
});"#;
    let program = compile("linked-environment.material.ts", source).unwrap();
    let entry = program.wgsl_shader().unwrap().entry;
    let operations = entry.live.as_ref().unwrap();
    assert_eq!(operations.len(), 2);
    assert_eq!(operations[0].id, "filterEnvironment");
    assert_eq!(operations[0].stage, "environment-reflection");
    assert_eq!(operations[1].id, "bandLuminance");
    assert_eq!(operations[1].stage, "reflection-response");
    assert_ne!(
        operations[0].arguments["spread"],
        operations[1].arguments["mask"]
    );
    assert!(entry.source.contains("(ms_uv).x") && entry.source.contains("(ms_uv).y"));
    let shader = serde_json::to_value(entry).unwrap();
    let inputs = shader["inputs"].as_array().unwrap();
    assert!(inputs.iter().any(|input| input["name"] == "spread"));
    assert!(inputs.iter().all(|input| input["kind"] != "render"));
}

#[test]
fn edge_glint_renderer_defaults_are_optional_scalar_fields_with_unchanged_programs() {
    let entry = "linked-glint.material.ts";
    let source = r#"import { defineMaterial, edgeGlint, param, uv, vec3 } from "@superspec/material/v1";
const bounceAmount = param.scalar({ default: 0.0, range: [0, 3] });
export default defineMaterial({
  delivery: "linked",
  base: { baseColor: vec3(0.5), roughness: 0.4, metalness: 1 },
  live: [edgeGlint({ mask: uv.x })],
});"#;
    let zero = source.replace(
        "mask: uv.x",
        "mask: uv.x, brightness: 1, bounce: 0, coverage: 0",
    );
    let shaped = source.replace(
        "mask: uv.x",
        "mask: uv.x, brightness: uv.y, bounce: bounceAmount, coverage: 0.5",
    );
    let bind = |text: &str| compile(entry, text).unwrap().wgsl_shader().unwrap().entry;
    let baseline = bind(source);
    let zero = bind(&zero);
    assert_eq!(
        serde_json::to_value(&baseline).unwrap(),
        serde_json::to_value(&zero).unwrap()
    );
    let changed = bind(&shaped);
    let original_arguments = &baseline.live.as_ref().unwrap()[0].arguments;
    let shaped_arguments = &changed.live.as_ref().unwrap()[0].arguments;
    for name in ["brightness", "bounce", "coverage"] {
        assert!(!original_arguments.contains_key(name));
        assert!(shaped_arguments[name].starts_with("ms_live"));
    }
    assert!(
        compile(
            entry,
            &source.replace("mask: uv.x", "mask: uv.x, halo: 0.5")
        )
        .is_err(),
        "edgeGlint no longer takes the unused shaping arguments"
    );
    assert!(
        bind(&source.replace("mask: uv.x", "mask: uv.x, brightness: 0"))
            .live
            .unwrap()[0]
            .arguments
            .contains_key("brightness")
    );
    assert!(changed.source.contains("(ms_uv).y"));
    assert!(changed.inputs.iter().any(
        |input| matches!(input, program::WgslInput::Parameter { name, .. } if name == "bounceAmount")
    ));
}

#[test]
fn satin_links_after_retaining_the_authored_pbr_channels() {
    use superspec_types::material::shader::WgslChannel::{Metalness, Roughness};

    let source = r#"import { defineMaterial, mul, satin, uv, vec3 } from "@superspec/material/v1";
export default defineMaterial({
  delivery: "linked",
  base: { baseColor: vec3(0.5), roughness: mul(0.4, uv.x), metalness: uv.y },
  live: [satin({ amount: uv.x })],
});"#;
    let program = compile("linked-satin.material.ts", source).unwrap();
    let wgsl = program.wgsl_shader().unwrap().entry;
    let live = &wgsl.live.as_ref().unwrap()[0];
    assert_eq!(live.id, "satin");
    assert_eq!(live.stage, "surface-response");
    assert_eq!(live.version, 2);
    assert_eq!(live.arguments.len(), 1);
    assert!(live.arguments["amount"].starts_with("ms_live"));
    assert!(wgsl.source.contains("(ms_uv).x") && wgsl.source.contains("(ms_uv).y"));
    assert!(wgsl.outputs.iter().any(|channel| channel.name == Roughness));
    assert!(wgsl.outputs.iter().any(|channel| channel.name == Metalness));
}

#[test]
fn wgsl_linked_specular_keeps_host_shadow_outside_its_field_contract() {
    let source = r#"import { defineMaterial, grazingFalloff, param, scaleSpecular, uv, vec3 } from "@superspec/material/v1";
const gain = param.scalar({ default: 0.4, range: [-1, 3] });
export default defineMaterial({
  delivery: "linked",
  base: { baseColor: vec3(0.5), roughness: 0.4, metalness: 1 },
  live: [scaleSpecular({ factor: gain, mask: uv.y }), grazingFalloff({ from: 0.3, to: 0.06, mask: uv.y })],
});"#;
    let program = compile("linked-specular.material.ts", source).unwrap();
    let entry = program.wgsl_shader().unwrap().entry;
    let operations = entry.live.as_ref().unwrap();
    assert_eq!(operations.len(), 2);
    let scale = &operations[0];
    let grazing = &operations[1];
    assert_eq!(
        (scale.id.as_str(), scale.stage.as_str()),
        ("scaleSpecular", "lighting-composition")
    );
    assert_eq!(
        (grazing.id.as_str(), grazing.stage.as_str()),
        ("grazingFalloff", "shading-normal")
    );
    for name in ["factor", "mask"] {
        assert!(scale.arguments.contains_key(name), "scaleSpecular binds {name}");
    }
    for name in ["from", "to", "mask"] {
        assert!(grazing.arguments.contains_key(name), "grazingFalloff binds {name}");
    }
    assert_ne!(scale.arguments["factor"], scale.arguments["mask"]);
    assert_ne!(grazing.arguments["from"], grazing.arguments["to"]);
    assert!(entry.source.contains("(ms_uv).y"));
    let shader = serde_json::to_value(entry).unwrap();
    let inputs = shader["inputs"].as_array().unwrap();
    assert!(inputs.iter().any(|input| input["name"] == "gain"));
    assert!(inputs.iter().all(|input| input["kind"] != "render"));
}

#[test]
fn wgsl_linked_reflection_keeps_its_probe_field_host_owned() {
    let source = r#"import { defineMaterial, mix, mul, param, reflectionProbe, uv, vec3 } from "@superspec/material/v1";
const gain = param.scalar({ default: 0.7, range: [0, 2] });
const spread = param.scalar({ default: 1.5, range: [0, 2] });
export default defineMaterial({
  delivery: "linked",
  base: { baseColor: vec3(0.35), roughness: 0.3, metalness: 0.8 },
  live: [reflectionProbe({ brightness: mul(gain, uv.x), filterStrength: spread, verticalScale: mix(0.5, 2, uv.y) })],
});"#;
    let program = compile("linked-reflection.material.ts", source).unwrap();
    let entry = program.wgsl_shader().unwrap().entry;
    let operation = &entry.live.as_ref().unwrap()[0];
    assert_eq!(operation.id, "reflectionProbe");
    assert_eq!(operation.stage, "environment-reflection");
    let members = operation
        .arguments
        .values()
        .collect::<std::collections::BTreeSet<_>>();
    assert_eq!(members.len(), 3);
    assert!(entry.source.contains("(ms_uv).x") && entry.source.contains("(ms_uv).y"));
    let shader = serde_json::to_value(entry).unwrap();
    let inputs = shader["inputs"].as_array().unwrap();
    assert!(inputs.iter().any(|input| input["name"] == "gain"));
    assert!(inputs.iter().any(|input| input["name"] == "spread"));
    assert!(inputs.iter().all(|input| input["kind"] != "render"));
}

#[test]
fn wgsl_receiver_features_request_one_bound_segment_table_only_when_used() {
    use superspec_types::material::shader::{WgslInput, WgslReceiverInput};
    let source = r#"import { add, creaseAdjacentNormal, creaseDistance, defineMaterial, featureDistance, featureTangent, vec3 } from "@superspec/material/v1";
const a = creaseDistance("exposed", 35, 0.5);
const b = creaseDistance("exposed", 35, 0.5);
const lip = featureDistance("lip", 0.5);
const axis = featureTangent("lip", 0.5);
const otherSide = creaseAdjacentNormal("convex", 35, 0.5);
export default defineMaterial({
  base: { baseColor: vec3(add(a, b), add(lip, axis.x), otherSide.y) },
});"#;
    let program = compile("feature-table.material.ts", source).unwrap();
    let glsl = program.shader().unwrap();
    assert_eq!(glsl.named_features, ["lip"]);
    assert!(glsl.features);

    let entry = program.wgsl_shader().unwrap().entry;
    assert_eq!(
        entry
            .inputs
            .iter()
            .filter(|input| matches!(input, WgslInput::Features { .. }))
            .count(),
        1
    );
    for name in [WgslReceiverInput::World, WgslReceiverInput::Normal] {
        assert!(entry.inputs.iter().any(
            |input| matches!(input, WgslInput::Receiver { name: actual, .. } if *actual == name)
        ));
    }
    assert_eq!(
        entry.source.matches("ms_material_crease_distance(").count(),
        2
    );
    assert!(entry.source.contains("ms_world, 3i,"));
    assert!(entry.source.contains("ms_world, 8i,"));
    assert!(entry.source.contains("ms_material_crease_tangent("));
    assert!(entry.source.contains("ms_material_crease_adjacent("));
    assert_eq!(
        entry
            .libraries
            .iter()
            .filter(|library| library.source.contains("ms_material_feature_range"))
            .count(),
        1
    );
    let ordinary = compile("lit.material.ts", LIT)
        .unwrap()
        .wgsl_shader()
        .unwrap()
        .entry;
    assert!(
        !ordinary
            .inputs
            .iter()
            .any(|input| matches!(input, WgslInput::Features { .. }))
    );
    assert!(
        ordinary
            .libraries
            .iter()
            .all(|library| !library.source.contains("ms_material_feature_range"))
    );
}

fn wgsl_image_reference() -> serde_json::Value {
    let entry = "image.material.ts";
    let name = "source.png";
    let source = r#"import { defineMaterial, sampleColor, sampleData, sampleAlpha, uv } from "@superspec/material/v1";
export default defineMaterial({ base: {
  baseColor: sampleColor("source.png", uv),
  emissive: sampleData("source.png", uv),
  roughness: sampleAlpha("source.png", uv),
} });
"#;
    // Distinct RGB and alpha in each corner expose row orientation and color conversion.
    let rgba = vec![
        31, 142, 226, 124, 196, 68, 21, 248, 107, 16, 192, 71, 221, 104, 18, 182,
    ];
    let png = superspec_codec::image::encode(&superspec_codec::image::Image {
        width: 2,
        height: 2,
        rgba: rgba.clone(),
        mime: "image/png",
    })
    .unwrap();
    let inputs = Inputs {
        images: [(
            name.into(),
            std::sync::Arc::new(program::Image {
                width: 2,
                height: 2,
                rgba,
            }),
        )]
        .into(),
        ..Inputs::default()
    };
    let material = compile(entry, source).unwrap();
    let size = 32;
    let pixels = [[6, 4], [22, 5], [5, 25], [24, 26]];
    let channels = pixels.map(|[x, y]| {
        let sample = Sample {
            uv: [
                (x as f64 + 0.5) / size as f64,
                1.0 - (y as f64 + 0.5) / size as f64,
            ],
            ..Sample::default()
        };
        let output = material.evaluate(&inputs, &sample).unwrap();
        serde_json::json!({
            "color": output.base_color,
            "data": [output.emissive[0], output.emissive[1], output.emissive[2], output.roughness],
        })
    });
    let shader = material.wgsl_shader().unwrap();
    let varied_entry = "varied-image.material.ts";
    let varied_source = r#"import { add, defineMaterial, mul, param, seed, uv, variedColor, vec2 } from "@superspec/material/v1";
const imageFrequency = param.scalar({ default: 1.8, range: [0.1, 128] });
const correction = param.scalar({ default: 0.75, range: [0, 1] });
const point = add(mul(uv, imageFrequency), vec2(-1.25, -0.75));
export default defineMaterial({ base: {
  baseColor: variedColor("source.png", point, seed("oxide-x"), 6.283185, correction),
} });
"#;
    let varied_program = compile(varied_entry, varied_source).unwrap();
    let seed = 0xFEDC_BA98;
    let key = program::seed_value(seed, "oxide-x");
    assert_ne!(key, (key as f32) as u32);
    let varied_frames = [(1.8, 0.), (1.8, 0.75), (128., 0.75)].map(|(scale, correction)| {
        let inputs = Inputs {
            seed,
            parameters: BTreeMap::from([
                ("imageFrequency".into(), serde_json::json!(scale)),
                ("correction".into(), serde_json::json!(correction)),
            ]),
            ..inputs.clone()
        };
        let colors = pixels.map(|[x, y]| {
            let sample = Sample {
                uv: [
                    (x as f64 + 0.5) / size as f64,
                    1.0 - (y as f64 + 0.5) / size as f64,
                ],
                uv_footprint: Some(1. / size as f64),
                ..Sample::default()
            };
            varied_program
                .evaluate(&inputs, &sample)
                .unwrap()
                .base_color
        });
        serde_json::json!({ "parameters": inputs.parameters, "colors": colors })
    });
    serde_json::json!({ "entry": entry, "source": source, "name": name, "png": png, "size": size, "pixels": pixels,
        "channels": channels, "shader": shader, "varied": { "entry": varied_entry, "source": varied_source, "seed": seed,
            "keys": { "oxide-x": key }, "frames": varied_frames, "shader": varied_program.wgsl_shader().unwrap() } })
}

#[test]
fn checked_properties_supply_the_cpu_defaults_for_missing_channels() {
    use superspec_types::material::shader::MaterialBakeOutput;
    let mut session = Session::default();
    let request = Request {
        entry: "compute-properties.material.ts".into(),
        source: r#"import { defineMaterial, vec3 } from "@superspec/material/v1";
export default defineMaterial({ base: { baseColor: vec3(0.5) } });"#
            .into(),
        resolution: 16,
        ..Request::default()
    };
    let upload = session
        .prepare_compute_bake(
            &request,
            MaterialBakeOutput::Properties,
            1,
            &|name| Err(format!("Unexpected asset {name}.")),
            &|| false,
        )
        .unwrap();
    assert_eq!(upload.output, MaterialBakeOutput::Properties);
    assert!(
        upload.source.contains("vec4<f32>(1.0, 1.0, 0.0, 1.0)"),
        "{}",
        upload.source
    );
    assert!(!upload.source.contains("MsMaterialResult_"));
    assert!(upload.fields.is_empty());
    assert_eq!(upload.samples.len(), upload.width * upload.height * 4);
}

#[test]
fn checked_properties_resolve_a_lattice_before_narrowing_receiver_coordinates() {
    use superspec_types::material::shader::{MaterialBakeFieldFormat, MaterialBakeOutput};
    let request = Request {
        entry: "compute-lattice.material.ts".into(),
        source: r#"import { defineMaterial, floor, fract, hash, seed, vec2, vec3, world } from "@superspec/material/v1";
const cell = floor(world.x);
const grain = hash(vec2(cell, fract(world.z)), seed("grain"));
export default defineMaterial({ base: { baseColor: vec3(0.5), roughness: grain } });"#.into(),
        resolution: 16,
        ..Request::default()
    };
    let mut session = Session::default();
    let assets = |name: &str| Err(format!("Unexpected fixture asset {name}."));
    let staged = session
        .prepare_compute_bake(&request, MaterialBakeOutput::Roughness, 1, &assets, &|| {
            false
        })
        .unwrap();
    assert_eq!(staged.field_formats, [MaterialBakeFieldFormat::R32Float]);
    assert!(!staged.source.contains("ms_world"));
    assert!(staged.source.contains("textureLoad"));
    let cpu = session
        .bake_fields(&request, 2, &["grain".into()], &assets, &|| false)
        .unwrap();
    assert!(
        staged.fields[0]
            .iter()
            .copied()
            .eq(cpu.fields[0].iter().step_by(4).copied())
    );
}

#[test]
fn compute_bakes_keep_filtered_images_and_footprint_feathering() {
    use superspec_types::material::shader::{MaterialBakeFieldFormat, MaterialBakeOutput};
    let png: Arc<[u8]> = superspec_codec::image::encode(&superspec_codec::image::Image {
        width: 2,
        height: 2,
        rgba: vec![
            31, 142, 226, 255, 196, 68, 21, 255, 107, 16, 192, 255, 221, 104, 18, 255,
        ],
        mime: "image/png",
    })
    .unwrap()
    .into();
    let request = Request {
        entry: "compute-feather.material.ts".into(),
        source: r#"import { defineMaterial, seed, softThreshold, uv, variedColor, type Scalar, type Vec2, type Vec3 } from "@superspec/material/v1";
const imageFilter = (at: Vec2): Vec3 => variedColor("source.png", at, seed("pigment"), 0.32, 1);
const pigment = (at: Vec2): Vec3 => imageFilter(at);
const edge = (value: Scalar): Scalar => softThreshold(value, 0.21, 0.08);
const pigmented = pigment(uv);
const feathered = edge(pigmented.x);
export default defineMaterial({ base: { baseColor: pigmented, roughness: feathered } });"#.into(),
        resolution: 32,
        ..Request::default()
    };
    let assets = |name: &str| {
        (name == "source.png")
            .then(|| png.clone())
            .ok_or_else(|| format!("Unexpected fixture asset {name}."))
    };
    let mut session = Session::default();
    let color = session
        .prepare_compute_bake(&request, MaterialBakeOutput::BaseColor, 1, &assets, &|| {
            false
        })
        .unwrap();
    let roughness = session
        .prepare_compute_bake(&request, MaterialBakeOutput::Roughness, 2, &assets, &|| {
            false
        })
        .unwrap();
    let cpu = session
        .bake_fields(
            &request,
            3,
            &["pigmented".into(), "feathered".into()],
            &assets,
            &|| false,
        )
        .unwrap();
    assert_eq!(color.field_formats, [MaterialBakeFieldFormat::Rgba32Float]);
    assert_eq!(roughness.field_formats, [MaterialBakeFieldFormat::R32Float]);
    assert_eq!(color.fields[0], cpu.fields[0]);
    assert!(
        roughness.fields[0]
            .iter()
            .copied()
            .eq(cpu.fields[1].iter().step_by(4).copied())
    );
    assert!(
        roughness.fields[0]
            .iter()
            .any(|&value| value > 0. && value < 1.)
    );
}

fn compute_color_reference() -> serde_json::Value {
    let source = r#"import { add, defineMaterial, external, ge, hash, mix, param, seed, select, uv, valueNoise, vec2, vec3, world } from "@superspec/material/v1";
const gain = param.scalar({ default: 0.36, range: [0, 1] });
const ink = external("ink", vec3(mix(0.1, 0.4, uv.x), mix(0.15, 0.48, uv.y), 0.2));
const pigmentVariation = valueNoise(vec2(world.x, world.z), seed("texture"));
const grain = hash(vec2(add(world.x, 0.137), add(world.z, 0.283)), seed("pigment"));
const finalColor = mix(ink, vec3(uv.x, uv.y, mix(grain, pigmentVariation, 0.4)), gain);
const mineral = external("mineral", vec2(0.625, 0.125));
const finalRoughness = mix(mineral.y, mineral.x, uv.x);
const finalMetalness = select(ge(pigmentVariation, 0.5), 0.25, 0.68);
export default defineMaterial({ base: { baseColor: finalColor, roughness: finalRoughness, metalness: finalMetalness } });"#;
    let mut session = Session::default();
    let assets = |name: &str| Err(format!("Unexpected fixture asset {name}."));
    let mut shader = String::new();
    let frames = [0.36, 0.67].into_iter().enumerate().map(|(index, gain)| {
        let request = Request {
            entry: "compute-color.material.ts".into(),
            source: source.into(),
            resolution: 136,
            domain: [2.75, 1.9],
            seed: 73,
            parameters: [("gain".into(), serde_json::json!(gain))].into(),
            ..Request::default()
        };
        let start = std::time::Instant::now();
        let upload = session.prepare_color_bake(&request, index as u64 * 2 + 1, &assets, &|| false).unwrap();
        let prep = start.elapsed().as_secs_f64() * 1000.;
            assert_eq!(upload.fields.len(), 2);
        assert!(upload.fields[0].windows(4).any(|rgba| rgba[0] > 0.3));
        assert!(upload.settings.contains(&program::seed_value(73, "pigment")));
        if shader.is_empty() {
            shader.clone_from(&upload.source);
        }
        assert_eq!(shader, upload.source);
        let start = std::time::Instant::now();
        let reference = session.bake_fields(&request, index as u64 * 2 + 2, &["finalColor".into()], &assets, &|| false).unwrap();
        let cpu = start.elapsed().as_secs_f64() * 1000.;
        assert_eq!([reference.width, reference.height], [upload.width, upload.height]);
        serde_json::json!({
            "request": request, "width": upload.width, "height": upload.height, "fields": upload.fields.len(),
            "samples": upload.samples.len(), "settings": upload.settings, "values": reference.fields[0],
            "nativePrepareMs": prep, "nativeColorMs": cpu,
        })
    }).collect::<Vec<_>>();
    serde_json::json!({ "shader": shader, "frames": frames })
}

/// The grid the browser evaluates with the generated GLSL (`tests/live-program-browser.mjs`):
/// the painted recipe and a program that reads every other render input, each sample with its
/// bindings and the CPU's values.
#[test]
fn the_cpu_reference_fixture_is_written() {
    let painted = compile("painted.material.ts", PAINTED).unwrap();
    let inputs_program = compile("inputs.material.ts", INPUTS).unwrap();
    let (grid, bindings_of) = reference_grid();
    let painted_values = evaluate_grid(&painted, "painted.color", &grid, &bindings_of);
    let input_values = evaluate_grid(&inputs_program, "mixed", &grid, &bindings_of);
    // The fixture's own sanity: the grid crosses the boundary and holds cast shadows.
    assert!(painted_values.iter().any(|v| v[0] > 0.6) && painted_values.iter().any(|v| v[0] < 0.2));
    let shader = painted.shader().unwrap();
    let defaults: BTreeMap<String, serde_json::Value> = painted
        .metadata()
        .parameters
        .iter()
        .map(|parameter| (parameter.name.clone(), parameter.default.clone()))
        .collect();
    let fixture = serde_json::json!({
        "field": field(),
        "programs": [
            {
                "name": "painted",
                "shader": shader,
                "parameters": defaults,
                "seeds": shader.seeds.iter().map(|seed| program::seed_value(0, &seed.name)).collect::<Vec<_>>(),
                "values": painted_values,
                "symbol": shader.painted,
            },
            {
                "name": "inputs",
                "shader": inputs_program.shader().unwrap(),
                "parameters": {},
                "seeds": [],
                "values": input_values,
                "symbol": "ms_emissive",
            },
        ],
        "samples": grid,
        "bindings": bindings_of.iter().map(|bindings| serde_json::json!({
            "sun": bindings.sun_direction, "cast": bindings.cast_shadow, "root": bindings.instance_root,
            "tint": bindings.instance_tint, "random": bindings.instance_random, "placed": bindings.placed_world,
            "heightRatio": bindings.vertex_attributes["heightRatio"][0],
        })).collect::<Vec<_>>(),
        "probes": probes(),
        "wgsl": wgsl_reference(),
        "wgslImage": wgsl_image_reference(),
    });
    if let Ok(path) = std::env::var("MATERIAL_LIVE_GLSL_OUTPUT") {
        write_fixture(&path, &serde_json::to_vec(&fixture).unwrap());
    }
    if let Ok(path) = std::env::var("MATERIAL_COMPUTE_OUTPUT") {
        write_fixture(
            &path,
            &serde_json::to_vec(&compute_color_reference()).unwrap(),
        );
    }
}

fn write_fixture(path: &str, bytes: &[u8]) {
    let path = std::path::Path::new(path);
    if let Some(parent) = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
    {
        std::fs::create_dir_all(parent).unwrap();
    }
    std::fs::write(path, bytes).unwrap();
}

/// What native and Wasm must agree on byte for byte (`tests/material-program-browser.mjs`): the
/// CPU's live values on the reference grid as exact bits, the painted material's delivered program
/// and baked fallback (its identity hashes every map), and a bake with default bindings.
pub fn live_program_result() -> Vec<u8> {
    let painted = compile("painted.material.ts", PAINTED).unwrap();
    let inputs_program = compile("inputs.material.ts", INPUTS).unwrap();
    let (grid, bindings_of) = reference_grid();
    let bits = |values: Vec<[f64; 3]>| -> Vec<[u64; 3]> {
        values
            .into_iter()
            .map(|value| value.map(f64::to_bits))
            .collect()
    };
    let request = Request {
        entry: "painted.material.ts".into(),
        source: PAINTED.into(),
        resolution: 16,
        seed: 3,
        ..Request::default()
    };
    let built = Session::default()
        .build(&request, 1, &|name| Err(name.to_owned()), &|| false)
        .unwrap();
    let material = built.model.materials.values().next().unwrap();
    let instanced = compile(
        "instanced.material.ts",
        &toned(
            ", instanceRandom, instanceTint, sub",
            "mul(instanceTint, sub(1, mul(0.3, instanceRandom)))",
            "0",
        ),
    )
    .unwrap();
    let baked = instanced
        .bake(
            &BakeRequest {
                width: 12,
                height: 8,
                domain: Default::default(),
                inspection: None,
            },
            &Inputs {
                render: Some(RenderBindings::default()),
                ..Inputs::default()
            },
        )
        .unwrap();
    serde_json::to_vec(&serde_json::json!({
        "painted": bits(evaluate_grid(&painted, "painted.color", &grid, &bindings_of)),
        "inputs": bits(evaluate_grid(&inputs_program, "mixed", &grid, &bindings_of)),
        "material": material,
        "defaultBindings": [baked.base_color, baked.properties, baked.normal],
    }))
    .unwrap()
}

#[test]
fn portable_live_fixture_covers_the_same_native_and_wasm_evaluator() {
    let bytes = live_program_result();
    let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(json["painted"].as_array().unwrap().len(), 48);
    assert_eq!(json["material"]["shading"], "painted");
    if let Ok(path) = std::env::var("MATERIAL_LIVE_PARITY_OUTPUT") {
        write_fixture(&path, &bytes);
    }
}
