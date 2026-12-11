#[cfg(test)]
mod tests {
    use superspec_engine::materialspec::program::{self, Sources, compile, Shader, LiveArgument};

    #[test]
    fn physical_atlas_uses_named_zone_and_value_noise_fields() {
        let entry = "material.material.ts".to_owned();
        let source = r#"import { defineMaterial, mul, seed, surface, valueNoise, vec3, zoneCoord, zoneExtent, zoneSpan } from "@superspec/material/v1";
const coordinate = zoneCoord("sill");
const extent = zoneExtent("sill");
const span = zoneSpan("sill");
const variation = valueNoise(mul(surface, 5), seed("grain"));
export default defineMaterial({
  base: { baseColor: vec3(mul(extent.x, variation), coordinate.z, span.z) }
});"#;
        let compile_source = |source: &str| {
            compile(&Sources {
                entry: entry.clone(),
                modules: [(entry.clone(), source.to_owned())].into(),
            })
            .unwrap()
        };
        let program = compile_source(source);
        let regular = program.shader_plan().unwrap();
        assert!(regular.cpu_fields.is_empty());
        assert_eq!(regular.zones, ["sill"]);
        let atlas = program.atlas_shader_plan().unwrap();
        let mut fields = atlas
            .cpu_fields
            .iter()
            .map(|field| field.name.as_str())
            .collect::<Vec<_>>();
        fields.sort_unstable();
        assert_eq!(fields, ["coordinate", "extent", "span", "variation"]);
        assert_eq!(atlas.cpu_outputs, ["base_color"]);
        assert!(atlas.zones.is_empty());
        assert!(atlas.seeds.is_empty());
        assert!(atlas.source.contains("texelFetch(ms_cpu"));
        let unnamed = source.replace(
            "mul(extent.x, variation)",
            "valueNoise(mul(surface, 5), seed(\"grain\"))",
        );
        let unnamed = compile_source(&unnamed);
        assert!(unnamed.shader_plan().is_ok());
        let atlas = unnamed.atlas_shader_plan().unwrap();
        assert_eq!(atlas.cpu_fields.len(), 1);
        assert_eq!(atlas.cpu_fields[0].name, "base.base_color");
        let through_helpers = source
            .replace("vec3, zoneCoord", "vec3, type Vec2, type Scalar, zoneCoord")
            .replace(
                r#"const variation = valueNoise(mul(surface, 5), seed("grain"));"#,
                r#"function lattice(point: Vec2): Scalar { return valueNoise(mul(point, 5), seed("grain")); }
function filtered(point: Vec2): Scalar { return lattice(point); }
const variation = filtered(surface);"#,
            );
        let atlas = compile_source(&through_helpers)
            .atlas_shader_plan()
            .unwrap();
        assert!(
            atlas
                .cpu_fields
                .iter()
                .any(|field| field.name == "variation")
        );
        assert!(atlas.seeds.is_empty());
    }

    #[test]
    fn physical_atlas_keeps_source_image_levels_and_staged_fields_on_the_receiver() {
        let entry = "material.material.ts".to_owned();
        let source = r#"import { defineMaterial, mul, sampleAlpha, sampleColor, sampleData, seed, surface, valueNoise } from "@superspec/material/v1";
const stipple = sampleAlpha("stipple.png", surface);
const grain = valueNoise(surface, seed("grain"));
const pigment = sampleColor("pigment.png", surface);
const data = sampleData("stipple.png", surface);
export default defineMaterial({ base: { baseColor: mul(pigment, mul(stipple, grain)), roughness: data.x } });"#;
        let program = compile(&Sources {
            entry: entry.clone(),
            modules: [(entry, source.into())].into(),
        })
        .unwrap();
        let standard = program.shader_plan().unwrap();
        assert!(standard.reads.outputs["base_color"].intrinsic);
        assert!(standard.source.contains("texture(ms_image"));
        assert!(!standard.source.contains("textureLod(ms_image"));
        let checked = program.atlas_shader_plan().unwrap();
        let color = &checked.reads.outputs["base_color"];
        assert_eq!(color.cpu_fields, ["grain"]);
        assert!(!color.intrinsic);
        assert!(checked.reads.outputs["roughness"].intrinsic);
        assert_eq!(checked.images.len(), 2);
        assert!(!checked.source.contains("texture(ms_image"));
        assert!(checked.source.contains("textureLod(ms_image"));
        assert!(checked.source.contains(", 0.0).rgb"));
        assert!(checked.source.contains(", 0.0).a"));
    }

    #[test]
    fn empty_zone_layer_requires_a_direct_passthrough_on_every_channel() {
        fn plan(source: &str) -> Shader {
            let entry = "layer.material.ts".to_string();
            compile(&Sources {
                entry: entry.clone(),
                modules: [(entry, source.to_string())].into(),
            })
            .unwrap()
            .shader_plan()
            .unwrap()
        }
        for source in [
            superspec_catalog::text("@standard/layers/streaks/grime.material.ts").unwrap(),
            superspec_catalog::text("@standard/layers/rust/run.material.ts").unwrap(),
        ] {
            assert!(plan(source).passthrough_without_zones);
        }
        let gated = r#"import {defineLayer, zoneExtent, param, select, gt, vec3} from "@superspec/material/v1";
const hit = zoneExtent("drain");
export default defineLayer({coverage: select(gt(hit.x, 0), 0.6, 0), roughness: 0.8, normalOffset: vec3(0, 0, 1)});"#;
        assert!(plan(gated).passthrough_without_zones);
        for variant in [
            gated.replace("0.6, 0)", "0.6, 0.1)"),
            gated.replace("gt(hit.x, 0)", "gt(hit.x, -1)"),
        ] {
            assert!(!plan(&variant).passthrough_without_zones);
        }
    }

    fn examples(entry: &str) -> Shader {
        let source = superspec_catalog::text(entry).unwrap_or_else(|| panic!("no recipe {entry}"));
        let modules =
            superspec_catalog::with_library_imports([(entry.to_owned(), source.to_owned())].into());
        let program = compile(&Sources {
            entry: entry.into(),
            modules,
        })
        .unwrap_or_else(|errors| panic!("{errors:?}"));
        program.shader().unwrap()
    }

    fn plan_of(source: &str) -> Result<Shader, String> {
        compile(&Sources {
            entry: "main.material.ts".into(),
            modules: [("main.material.ts".to_owned(), source.to_owned())].into(),
        })
        .unwrap_or_else(|errors| panic!("{errors:?}"))
        .shader_plan()
    }

    /// The chipped concrete's only CPU-only node is `runoff`; the plan bakes that one field on the
    /// CPU and leaves the rest, including everything that reads it, in the shader.
    #[test]
    fn chipped_concrete_plan_places_only_runoff_on_the_cpu() {
        let program = compile(&Sources {
            entry: "chipped.material.ts".into(),
            modules: [
                (
                    "chipped.material.ts",
                    superspec_catalog::text("@standard/concrete/chipped.material.ts").unwrap(),
                ),
                (
                    "@standard/modules/common.material.ts",
                    superspec_catalog::text("@standard/modules/common.material.ts").unwrap(),
                ),
            ]
            .map(|(name, text)| (name.to_owned(), text.to_owned()))
            .into(),
        })
        .unwrap();
        let plan = program.shader_plan().unwrap();
        let names: Vec<_> = plan
            .cpu_fields
            .iter()
            .map(|field| field.name.as_str())
            .collect();
        assert_eq!(names, ["runoffMask"]);
        let field = &plan.cpu_fields[0];
        assert!(
            field.edges && field.parameters.is_empty() && !field.seed,
            "runoff reads edges, not parameters or seeds"
        );
        assert!(plan.source.contains("uniform highp sampler2D ms_cpu0;"));
        assert!(plan.source.contains("texelFetch(ms_cpu0, ms_texel, 0).x"));
        // The downstream color math stays on the GPU, still reading its parameters and seeds.
        assert!(plan.parameters.iter().any(|p| p.name == "tint") && !plan.seeds.is_empty());
        assert!(plan.outputs.contains(&"base_color".to_owned()));
        // Only the color rests on the CPU field; roughness, metalness and height are the GPU's alone.
        assert_eq!(plan.cpu_outputs, ["base_color"]);
        // The unpartitioned shader approximates runoff as zero, as scene previews always have.
        assert!(program.shader().unwrap().cpu_fields.is_empty());
    }

    /// Data flows from the CPU to the GPU only: what only a CPU field reads is evaluated with it
    /// and never appears in the shader; what the shader also reads stays in both.
    #[test]
    fn plan_closes_over_everything_upstream_of_a_cpu_field() {
        let plan = plan_of(
            r#"import { add, defineMaterial, mul, noise, param, runoff, seed, surface, vec3 } from "@superspec/material/v1";
const reach = param.scalar({ default: 0.5 });
const shade = param.scalar({ default: 0.5 });
const upstream = mul(noise(surface, seed("only-cpu")), reach);
const shared = noise(mul(surface, 3), seed("both"));
const flow = mul(mul(runoff(0.1, 0.5), upstream), shared);
const downstream = add(mul(flow, shade), mul(shared, 0.1));
export default defineMaterial({
  base: { baseColor: vec3(downstream), roughness: shared, metalness: 0 },
});"#,
        )
        .unwrap();
        let field = &plan.cpu_fields[0];
        assert_eq!(field.name, "flow");
        // The CPU field carries all it reads, upstream included: its seeds and parameters.
        assert!(field.edges && field.seed);
        assert_eq!(field.parameters, ["reach"]);
        // The shader has neither the upstream-only seed nor the upstream-only parameter's field.
        let seeds: Vec<_> = plan.seeds.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(
            seeds,
            ["both"],
            "the upstream-only noise is not in the shader"
        );
        assert!(plan.source.contains("ms_cpu0")); // Downstream of the CPU field the math stays on the GPU.
        assert!(plan.parameters.iter().any(|p| p.name == "shade"));
    }

    /// A program with a height output also gets a height-only entry point that computes just the
    /// fields the height reaches; a program without one gets none.
    #[test]
    fn height_entry_point_computes_only_what_the_height_reaches() {
        let source = |height: &str| {
            format!(
                r#"import {{ add, defineMaterial, mul, noise, seed, surface, vec3, type Scalar }} from "@superspec/material/v1";
const lifted = (x: Scalar): Scalar => mul(x, relief);
const tone = noise(mul(surface, 3), seed("tone"));
const relief = noise(mul(surface, 9), seed("relief"));
const bump = add(lifted(0.5), 0.1);
export default defineMaterial({{
  base: {{ baseColor: vec3(tone), roughness: 0.5, metalness: 0, {height} }},
}});"#
            )
        };
        let shader = plan_of(&source("height: mul(bump, 0.01)")).unwrap();
        for form in forms(&shader.source) {
            let entry = function(form, "ms_evaluate_height").expect("a height entry point");
            // The height channel, `bump` and, through the helper's body, `relief`; not `tone`, which
            // only the color reads, nor the other channels.
            assert_eq!(entry.matches("  ms_f").count(), 3, "{entry}");
            assert!(entry.contains("ms_height = "));
            // The whole program also computes `tone` and the color, roughness and metalness channels.
            let whole = function(form, "ms_evaluate").unwrap();
            assert_eq!(whole.matches("  ms_f").count(), 3 + 4);
        }
        assert!(
            !plan_of(&source(""))
                .unwrap()
                .source
                .contains("ms_evaluate_height")
        );
    }

    /// The two forms of the entry points: with `MS_INLINE_NOISE` defined, and without.
    fn forms(source: &str) -> [&str; 2] {
        let (_, rest) = source.split_once("#ifdef MS_INLINE_NOISE\n").unwrap();
        let (inline, rest) = rest.split_once("#else\n").unwrap();
        let (looped, rest) = rest.split_once("#endif\n").unwrap();
        assert_eq!(rest, "", "nothing follows the entry points");
        [inline, looped]
    }

    /// The body of an entry point.
    fn function<'a>(source: &'a str, name: &str) -> Option<&'a str> {
        let (_, rest) = source.split_once(&format!("void {name}() {{\n"))?;
        Some(rest.split_once("\n}\n")?.0)
    }

    /// Without the define every lattice noise is a slot: a statement sets its arguments and one
    /// loop per round evaluates the round's slots. A noise whose position reads another noise
    /// waits for the next round, a call made twice is one slot, and helpers are expanded so that
    /// the noises inside them are slots too. With the define each noise is where it is used.
    #[test]
    fn noises_are_slots_evaluated_round_by_round() {
        let shader = plan_of(
            r#"import { add, defineMaterial, fbm, mul, noise, seed, surface, valueNoise, vec3, type Scalar, type Vec2 } from "@superspec/material/v1";
const grain = (p: Vec2): Scalar => mul(noise(mul(p, 5), seed("grain")), noise(mul(p, 11), seed("grain")));
const a = grain(surface);
const b = add(grain(surface), noise(mul(surface, 2), seed("wide")));
const warped = valueNoise(add(mul(surface, 3), a), seed("warp"));
const c = fbm(surface, seed("fbm"), 4);
export default defineMaterial({
  base: { baseColor: vec3(add(add(add(a, b), warped), c)), roughness: 1, metalness: 0 },
});"#,
        )
        .unwrap();
        assert!(!shader.source.contains('@'), "every slot has its place");
        let [inline, looped] = forms(&shader.source);
        let body = function(looped, "ms_evaluate").unwrap();
        // The helper's two noises (once, though it is called twice), the wide one and the fbm: one loop.
        assert_eq!(body.matches("ms_g2k0[").count() - 1, 4 + 1, "{body}");
        assert!(body.contains("vec2 ms_g2p0[4]; uint ms_g2k0[4]; float ms_g2s0[4]; float ms_g2r0[4]; float ms_g2c0[4];"));
        assert!(body.contains("for (int i = 0; i < 4 + ms_loop; i++) ms_g2r0[i] = ms_octaves(vec3(ms_g2p0[i], 0.0), 2, ms_g2k0[i], int(ms_g2c0[i]), false, ms_g2s0[i]);"));
        assert!(
            body.contains("ms_g2c0[3] = 4.0;"),
            "the fbm keeps its octaves: {body}"
        );
        // The warped noise reads `a`, which reads slots of the first round: it is filled after their loop.
        let (first, second) = body.split_once("for (int i = 0; i < 4 + ms_loop").unwrap();
        assert!(!first.contains("ms_v2p1[0] =") && second.contains("ms_v2p1[0] ="));
        // A round of fewer than three slots is evaluated line by line.
        assert!(second.contains(
            "  ms_v2r1[0] = ms_fade_value(ms_value2(ms_v2p1[0], ms_v2k1[0]), ms_v2s1[0]);"
        ));
        assert!(!looped.contains("ms_noise(") && !looped.contains("ms_value_noise("));
        let body = function(inline, "ms_evaluate").unwrap();
        assert!(!body.contains("for (") && !body.contains("ms_g2"));
        assert!(body.contains("ms_noise(") && body.contains("ms_value_noise("));
        // Both forms set the same fields from the same uniforms: the four values and the color,
        // roughness and metalness channels.
        for form in [inline, looped] {
            assert_eq!(
                function(form, "ms_evaluate")
                    .unwrap()
                    .matches("  ms_f")
                    .count(),
                4 + 3
            );
        }
        assert_eq!(shader.seeds.len(), 4);
    }

    /// The parts of a bake: each sets its outputs (defaults where the program has none) from only
    /// the statements they reach, with slots numbered from zero for it.
    #[test]
    fn parts_hold_only_what_their_outputs_reach() {
        let shader = plan_of(
            r#"import { add, defineMaterial, mul, noise, seed, surface, valueNoise, vec3 } from "@superspec/material/v1";
const tone = add(add(noise(mul(surface, 3), seed("tone")), noise(mul(surface, 5), seed("tone"))), noise(mul(surface, 7), seed("tone")));
const relief = valueNoise(mul(surface, 9), seed("relief"));
export default defineMaterial({
  base: { baseColor: vec3(tone), roughness: 0.5, metalness: 0, height: mul(relief, 0.01) },
});"#,
        )
        .unwrap();
        let names: Vec<_> = shader
            .entries
            .iter()
            .map(|entry| entry.function.as_str())
            .collect();
        assert_eq!(
            names,
            [
                "ms_evaluate_height",
                "ms_evaluate_base",
                "ms_evaluate_properties",
                "ms_evaluate_relief"
            ]
        );
        let part = |name: &str| {
            let entry = shader
                .entries
                .iter()
                .find(|entry| entry.function == name)
                .unwrap();
            function(&entry.source, name).unwrap().to_owned()
        };
        // The height is in the source itself, in both forms.
        assert!(shader.entries[0].source.is_empty());
        let base = part("ms_evaluate_base");
        assert!(
            base.contains("ms_base_color = vec3(0.0); ms_opacity = 1.0;")
                && base.contains("ms_g2r0[i]")
        );
        assert!(
            !base.contains("ms_v2") && !base.contains("ms_height"),
            "{base}"
        );
        let properties = part("ms_evaluate_properties");
        // Only the constant channels: no slot of either noise.
        assert!(
            properties.contains(" = 0.5;")
                && properties.contains("ms_roughness = ")
                && !properties.contains("ms_g2")
                && !properties.contains("ms_v2"),
            "{properties}"
        );
        let relief = part("ms_evaluate_relief");
        assert!(relief.contains("ms_height = 0.0; ms_receiver_normal = ms_normal;"));
        assert!(
            relief.contains("ms_v2r0[0] = ") && !relief.contains("ms_g2"),
            "{relief}"
        );
        assert_eq!(shader.entries[3].outputs, ["height", "receiver_normal"]);
    }

    /// What a host needs besides the text: the uniforms the source declares, how many are
    /// samplers, an identity that follows the source, and each live argument as a number, an
    /// expression of parameters or a value that varies.
    #[test]
    fn the_record_states_uniforms_identity_and_live_argument_classes() {
        
        let steel = examples("@standard/metal/rusted-steel.material.ts");
        let declared = |name: &str| {
            steel
                .uniforms
                .iter()
                .find(|uniform| uniform.name == name)
                .map(|uniform| uniform.kind.as_str())
        };
        assert_eq!(declared("ms_loop"), Some("int"));
        assert_eq!(declared("ms_features"), Some("sampler2D"));
        assert_eq!(declared(&steel.seeds[0].uniform), Some("uint"));
        assert_eq!(
            steel.uniforms.len(),
            steel.source.matches("\nuniform ").count()
                + usize::from(steel.source.starts_with("uniform "))
        );
        assert_eq!(steel.samplers, steel.images.len() + 1);
        assert_eq!(steel.id.len(), 16);
        assert_eq!(
            steel.id,
            examples("@standard/metal/rusted-steel.material.ts").id
        );
        assert_ne!(
            steel.id,
            examples("@standard/concrete/weathered.material.ts").id
        );
        let (mut constants, mut parameters, mut varying) = (0, 0, 0);
        for operation in &steel.live {
            assert_eq!(operation.classes.len(), operation.arguments.len());
            for (name, class) in &operation.classes {
                match class {
                    LiveArgument::Constant { constant } => {
                        constants += 1;
                        assert!(constant.is_finite());
                    }
                    LiveArgument::Parameters {
                        parameters: read,
                        glsl,
                    } => {
                        parameters += 1;
                        assert!(!glsl.contains("ms_f"), "{glsl} reads no field");
                        assert!(read.iter().all(|uniform| glsl.contains(uniform.as_str())));
                    }
                    LiveArgument::Varying {
                        varying: symbol,
                        canonical,
                    } => {
                        varying += 1;
                        assert_eq!(symbol, &operation.arguments[name]);
                        assert!(canonical.is_some());
                    }
                }
            }
        }
        // The study's lighting has fixed widths, strengths that follow parameters and masks that vary.
        assert!(
            constants > 0 && parameters > 0 && varying > 0,
            "{constants} {parameters} {varying}"
        );
    }

    #[test]
    fn live_aliases_follow_emission_and_keep_legacy_conversions_and_depth() {
        let mut source = String::from(
            r#"import { defineMaterial, external, gt, seed, vec3, world, type Scalar } from "@superspec/material/v1";
const identity = (value: Scalar): Scalar => value;
const signal = world.x;
const viaHelper = identity(signal);
const sampled = external("sample", viaHelper);
const afterSample = sampled;
const flag = gt(world.x, 0);
const namedSeed = seed("grain");
const vector = world;
"#,
        );
        source.push_str("const alias0 = signal;\n");
        for index in 1..=9 {
            source.push_str(&format!("const alias{index} = alias{};\n", index - 1));
        }
        source.push_str("export default defineMaterial({ base: { baseColor: vec3(signal), roughness: 1, metalness: 0 } });");
        let entry = "main.material.ts".to_string();
        let program = compile(&Sources {
            entry: entry.clone(),
            modules: [(entry, source)].into(),
        })
        .unwrap();
        // Layered slots can supply non-scalar fields via this admission path.
        let program = program
            .with_live(vec![program::LiveOperation {
                id: "test".into(),
                version: 1,
                stage: "test".into(),
                requires: vec![],
                source: program.metadata().fields[0].source.clone(),
                inputs: [
                    "sampled",
                    "afterSample",
                    "alias9",
                    "flag",
                    "namedSeed",
                    "vector",
                ]
                .into_iter()
                .map(|name| (name.to_owned(), name.to_owned()))
                .collect(),
            }])
            .unwrap();
        let symbol = |field: &str| {
            let index = program
                .metadata()
                .fields
                .iter()
                .position(|known| known.name == field)
                .unwrap();
            format!("ms_f{index}")
        };
        let preview = program.shader().unwrap();
        let plan = program.shader_plan().unwrap();
        let check = |shader: &Shader, name: &str, expected: String| {
            let live = &shader.live[0];
            let LiveArgument::Varying { varying, canonical } = &live.classes[name] else {
                panic!("{name} should vary");
            };
            assert_eq!(varying, &live.arguments[name]);
            assert_eq!(canonical.as_deref(), Some(expected.as_str()), "{name}");
        };
        for name in ["sampled", "afterSample"] {
            check(&preview, name, symbol("signal"));
            check(&plan, name, symbol("sampled"));
        }
        assert_eq!(plan.cpu_fields[0].name, "sampled");
        for shader in [&preview, &plan] {
            check(shader, "alias9", symbol("alias1"));
            check(shader, "flag", format!("float({})", symbol("flag")));
            check(
                shader,
                "namedSeed",
                format!("float({})", symbol("namedSeed")),
            );
            check(shader, "vector", format!("{}.x", symbol("vector")));
        }
    }

    /// What the rule cannot place is refused with a reason, not approximated.
    #[test]
    fn plan_refuses_runoff_it_cannot_partition() {
        // A recipe's channel is a field of its own, so runoff in a channel is baked on the CPU as
        // that field.
        let in_channel = plan_of(
            r#"import { defineMaterial, runoff, vec3 } from "@superspec/material/v1";
export default defineMaterial({ base: { baseColor: vec3(runoff(0.1, 0.5)), roughness: 1, metalness: 0 } });"#,
        )
        .unwrap();
        let names: Vec<_> = in_channel
            .cpu_fields
            .iter()
            .map(|field| field.name.as_str())
            .collect();
        assert_eq!(names, ["base.base_color"]);
        assert_eq!(in_channel.cpu_outputs, ["base_color"]);
        let in_helper = plan_of(
            r#"import { defineMaterial, mul, runoff, vec3, type Scalar } from "@superspec/material/v1";
const wet = (x: Scalar): Scalar => mul(x, runoff(0.1, 0.5));
const value = wet(0.5);
export default defineMaterial({ base: { baseColor: vec3(value), roughness: 1, metalness: 0 } });"#,
        );
        // A helper's body is not a field the CPU could bake, so a CPU-only operation inside one is refused.
        assert!(in_helper.unwrap_err().contains("helper function"));
    }

    /// Every shipped recipe emits a shader whose seeds stay integers and whose uniforms are listed.
    #[test]
    fn shipped_recipes_emit_preview_shaders() {
        for entry in [
            "@standard/concrete/chipped.material.ts",
            "@standard/metal/painted.material.ts",
            "@standard/tile/courtyard.material.ts",
            "@standard/concrete/weathered.material.ts",
            "@standard/metal/rusted-steel.material.ts",
        ] {
            let shader = examples(entry);
            assert!(shader.source.contains("void ms_evaluate()"), "{entry}");
            assert!(shader.outputs.contains(&"base_color".to_owned()), "{entry}");
            assert_eq!(
                shader.source.matches('{').count(),
                shader.source.matches('}').count(),
                "{entry}: balanced braces"
            );
            assert_eq!(
                shader.source.matches('(').count(),
                shader.source.matches(')').count(),
                "{entry}: balanced parentheses"
            );
            for uniform in shader
                .parameters
                .iter()
                .map(|p| &p.uniform)
                .chain(shader.seeds.iter().map(|s| &s.uniform))
            {
                assert!(
                    shader.source.contains(&format!(" {uniform};")),
                    "{entry}: {uniform}"
                );
            }
        }
        let concrete = examples("@standard/concrete/weathered.material.ts");
        // Helper keys are seeds at every call, so they never pass through a float.
        // (The one match is the runtime's own definition.)
        assert_eq!(
            concrete.source.matches("ms_seed_of(").count(),
            1,
            "seeds stay exact"
        );
        if let Ok(path) = std::env::var("GLSL_DUMP") {
            std::fs::write(path, &concrete.source).unwrap();
        }
        assert!(concrete.features && concrete.images.len() >= 2);
        let steel = examples("@standard/metal/rusted-steel.material.ts");
        assert_eq!(
            steel
                .live
                .iter()
                .map(|op| op.id.as_str())
                .collect::<Vec<_>>(),
            [
                "modulateDiffuse",
                "grazingFalloff",
                "scaleSpecular",
                "filterEnvironment",
                "bandLuminance",
                "edgeGlint",
            ]
        );
        assert!(steel.live.iter().all(|operation| {
            operation
                .arguments
                .values()
                .all(|symbol| symbol.contains("ms_f"))
        }));
    }
}
