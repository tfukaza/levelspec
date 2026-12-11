//! Evaluating the samples of a row together returns, bit for bit, what evaluating each alone
//! returns, stays lazy where per-sample evaluation is lazy, and gives way to per-sample evaluation
//! for anything that could fail or exceed a limit.
use std::{path::PathBuf, sync::Arc};
use superspec_engine::materialspec::program::{
    self, Edge, Evaluator, FieldSelection, FieldValue, Image, Inputs, OutputSet, Outputs, Program,
    Sample, Sources,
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

fn image(name: &str) -> Arc<Image> {
    let path = match name.strip_prefix("superspec-material:") {
        Some(catalog) => PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("src/materialspec/assets/images")
            .join(catalog),
        None => examples().join(name),
    };
    let decoded = superspec_codec::image::decode(&std::fs::read(path).unwrap()).unwrap();
    Arc::new(Image {
        width: decoded.width,
        height: decoded.height,
        rgba: decoded.rgba,
    })
}

fn compile(entry: &str, modules: &[(&str, String)]) -> Program {
    program::compile(&Sources {
        entry: entry.into(),
        modules: modules
            .iter()
            .map(|(name, text)| ((*name).to_owned(), text.clone()))
            .collect(),
    })
    .unwrap_or_else(|e| panic!("{e:?}"))
}

fn source(text: &str) -> Program {
    compile("main.material.ts", &[("main.material.ts", text.to_owned())])
}

/// The SDK names the recipes written and generated here use.
const IMPORTS: &str = "import { abs, add, and, clamp, cos, creaseDistance, defineMaterial, div, dot, floor, footprint, fract, ge, gt, le, length, lt, max, min, mix, mul, noise, not, or, param, pow, seed, select, sin, smoothstep, sqrt, sub, surface, uv, valueNoise, vec2, vec3, world, type Scalar } from \"@superspec/material/v1\";\n";

/// A sum of `terms` in balanced pairs, so long sums stay shallow.
fn sum(terms: &[String]) -> String {
    match terms {
        [one] => one.clone(),
        _ => {
            let (a, b) = terms.split_at(terms.len() / 2);
            format!("add({}, {})", sum(a), sum(b))
        }
    }
}

/// Deterministic samples that differ in every input a program can read: positions, normals of
/// the three dominant axes, footprints, UVs and bounds.
fn samples(count: usize) -> Vec<Sample> {
    let mut state = 0x2545_F491_4F6C_DD1Du64;
    let mut next = move || {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        (state >> 11) as f64 / (1u64 << 53) as f64
    };
    (0..count)
        .map(|i| {
            let normal = [[0., 0., 1.], [0., -1., 0.], [1., 0., 0.], [0.6, 0., 0.8]][i % 4];
            let world = [next() * 1.2 - 0.6, next() * 0.22 - 0.11, next() * 1.1];
            Sample {
                uv: [next(), next()],
                surface: [world[0], world[2]],
                object: world,
                world,
                normal,
                footprint: 0.001 + next() * 0.01,
                uv_footprint: Some(0.002 + next() * 0.01),
                gravity: [0., 0., -1.],
                bounds_min: [-0.6, -0.11, 0.],
                bounds_max: [0.6, 0.11, 1.1],
            }
        })
        .collect()
}

fn bits(outputs: &Outputs) -> Vec<u64> {
    let mut all: Vec<f64> = outputs.base_color.to_vec();
    all.extend([
        outputs.roughness,
        outputs.metalness,
        outputs.height,
        outputs.opacity,
    ]);
    all.extend(outputs.emissive);
    all.extend(outputs.receiver_normal.unwrap_or([f64::NAN; 3]));
    all.extend(outputs.normal_offset.unwrap_or([f64::NAN; 3]));
    all.into_iter().map(f64::to_bits).collect()
}

fn field_bits(values: &[FieldValue]) -> Vec<u64> {
    values
        .iter()
        .flat_map(|value| match value {
            FieldValue::Scalar(v) => vec![*v],
            FieldValue::Vec2(v) => v.to_vec(),
            FieldValue::Vec3(v) => v.to_vec(),
            FieldValue::Bool(v) => vec![f64::from(u8::from(*v))],
        })
        .map(f64::to_bits)
        .collect()
}

/// Every output and every field of `program`, for `samples`, together and one at a time.
fn assert_same(
    program: &Program,
    inputs: &Inputs,
    features: &[program::Feature],
    samples: &[Sample],
    outputs: OutputSet,
    together: bool,
) {
    let names: Vec<&str> = program
        .metadata()
        .fields
        .iter()
        .map(|f| f.name.as_str())
        .collect();
    let selection = program.select_fields(&names).unwrap();
    let mut row: Evaluator = program.evaluator_with_features(inputs, features).unwrap();
    let mut alone: Evaluator = program.evaluator_with_features(inputs, features).unwrap();
    let mut row_fields = Vec::new();
    let found = row.evaluate_row_together(samples, outputs, &selection, &mut row_fields);
    assert_eq!(found.is_some(), together, "evaluated together");
    let row_results = match found {
        Some(found) => found,
        None => row
            .evaluate_row(samples, outputs, &selection, &mut row_fields)
            .unwrap_or_else(|e| panic!("{e}")),
    };
    let slots = selection.len();
    for (i, sample) in samples.iter().enumerate() {
        let mut values = vec![FieldValue::Scalar(0.); slots];
        // Fresh allowance per sample: a row has one allowance, and the comparison is of values.
        alone.replenish(64_000_000);
        let expected = alone
            .evaluate_outputs(sample, outputs, &selection, &mut values)
            .unwrap_or_else(|e| panic!("sample {i}: {e}"));
        assert_eq!(
            bits(&row_results[i]),
            bits(&expected),
            "outputs of sample {i}"
        );
        assert_eq!(
            field_bits(&row_fields[i * slots..(i + 1) * slots]),
            field_bits(&values),
            "fields of sample {i}"
        );
    }
}

fn kowloon_features() -> Vec<program::Feature> {
    // A box's creases, as a receiver bake would derive them.
    let (min, max) = ([-0.6, -0.11, 0.], [0.6, 0.11, 1.1]);
    let positions: Vec<f64> = (0..8)
        .flat_map(|corner| {
            [
                [min[0], max[0]][corner & 1],
                [min[1], max[1]][(corner >> 1) & 1],
                [min[2], max[2]][(corner >> 2) & 1],
            ]
        })
        .collect();
    let indices: Vec<u32> = vec![
        0, 1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5, 0, 4, 5, 0, 5, 1, 2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4,
        1, 5, 7, 1, 7, 3,
    ];
    program::receiver_features(&positions, &indices)
}

#[test]
fn rows_match_per_sample_evaluation_on_the_example_programs() {
    let noise = read("@standard/modules/noise.material.ts");
    let studies: Vec<(&str, Program, Vec<&str>)> = vec![
        (
            "kowloon-concrete",
            compile(
                "@standard/concrete/weathered.material.ts",
                &[
                    ("@standard/modules/noise.material.ts", noise.clone()),
                    (
                        "@standard/concrete/weathered.material.ts",
                        read("@standard/concrete/weathered.material.ts"),
                    ),
                ],
            ),
            vec![
                "textures/concrete-plain.png",
                "textures/concrete-fine-sand.png",
                "superspec-material:building-plaster-plain.png",
            ],
        ),
        (
            "kowloon-rusted-steel",
            compile(
                "@standard/metal/rusted-steel.material.ts",
                &[
                    ("@standard/modules/noise.material.ts", noise),
                    (
                        "@standard/metal/rusted-steel.material.ts",
                        read("@standard/metal/rusted-steel.material.ts"),
                    ),
                ],
            ),
            vec!["superspec-material:rust.png"],
        ),
        (
            "tiled-courtyard",
            compile(
                "main.material.ts",
                &[(
                    "main.material.ts",
                    read("@standard/tile/courtyard.material.ts"),
                )],
            ),
            vec![],
        ),
        (
            "painted-metal",
            compile(
                "main.material.ts",
                &[
                    (
                        "main.material.ts",
                        read("@standard/metal/painted.material.ts"),
                    ),
                    (
                        "@standard/modules/common.material.ts",
                        read("@standard/modules/common.material.ts"),
                    ),
                ],
            ),
            vec![],
        ),
    ];
    for (name, program, images) in studies {
        let inputs = Inputs {
            seed: 7,
            images: images.iter().map(|n| ((*n).to_owned(), image(n))).collect(),
            edges: vec![Edge {
                start: [-0.5, 0., 1.],
                end: [0.5, 0., 1.],
            }],
            ..Inputs::default()
        };
        let features = kowloon_features();
        // More than one row's worth, and a partial last row.
        let samples = samples(150);
        eprintln!("{name}");
        assert_same(&program, &inputs, &features, &samples, OutputSet::ALL, true);
        let with_features = Inputs {
            features: features.clone(),
            ..inputs.clone()
        };
        for count in [1, 40, 64, 150] {
            assert!(agree(
                &program,
                &with_features,
                &ordered(count),
                OutputSet::ALL,
                name
            ));
        }
        // An allowance one short of what the row takes declines, and one sample at a time fails.
        let row = ordered(70);
        let selection = FieldSelection::default();
        let mut unused = Vec::new();
        let mut full = program.evaluator(&with_features).unwrap();
        full.evaluate_row_together(&row, OutputSet::ALL, &selection, &mut unused)
            .unwrap();
        let taken = 64_000_000 - full.allowance();
        let mut exact = program
            .evaluator_with_budget(&with_features, taken)
            .unwrap();
        assert!(
            exact
                .evaluate_row_together(&row, OutputSet::ALL, &selection, &mut unused)
                .is_some()
        );
        assert_eq!(exact.allowance(), 0);
        let mut short = program
            .evaluator_with_budget(&with_features, taken - 1)
            .unwrap();
        assert!(
            short
                .evaluate_row_together(&row, OutputSet::ALL, &selection, &mut unused)
                .is_none()
        );
        assert_eq!(
            short
                .evaluate_row(&row, OutputSet::ALL, &selection, &mut unused)
                .unwrap_err()
                .code,
            "MS_LIMIT"
        );
        // A subset of outputs, as a map's bake asks for.
        assert_same(
            &program,
            &inputs,
            &features,
            &samples[..70],
            OutputSet::ROUGHNESS.union(OutputSet::HEIGHT),
            true,
        );
    }
}

#[test]
fn branches_fields_and_helpers_stay_lazy_per_sample() {
    // The untaken branch divides by zero or takes the root of a negative number; a field read in
    // only some samples is computed for just those, and read again by others later.
    let program = source(
        r#"import { add, and, clamp, defineMaterial, div, gt, lt, mul, noise, or, param, seed, select, sqrt, sub, uv, vec2, vec3, world, type Scalar, type Vec2 } from "@superspec/material/v1";
const flip = param.bool({ default: false });
const same = (x: Scalar): Scalar => x;
const shifted = (p: Vec2): Vec2 => add(p, vec2(same(p.x), 1));
const guarded = select(gt(world.x, 0.1), sqrt(world.x), 0);
const inverse = select(gt(world.x, 0.05), div(1, sub(world.x, 0.05)), 0.5);
const heavy = noise(mul(world, 3), seed("h"));
const unused = select(flip, div(1, mul(world.x, 0)), 1);
const both = select(or(and(gt(uv.x, 0.3), lt(world.z, 1)), gt(uv.y, 0.9)), heavy, 0.2);
export default defineMaterial({
  base: {
    baseColor: vec3(guarded, clamp(inverse, 0, 1), both),
    roughness: mul(select(gt(uv.x, 0.6), heavy, 0.3), unused),
    metalness: select(and(lt(world.x, 0), gt(uv.x, 0.2)), 1, 0),
    height: mul(shifted(uv).x, 0.001),
  },
});
"#,
    );
    let samples = samples(200);
    assert_same(
        &program,
        &Inputs::default(),
        &[],
        &samples,
        OutputSet::ALL,
        true,
    );
    // A parameter changes which branches every sample takes.
    let mut inputs = Inputs::default();
    inputs
        .parameters
        .insert("flip".into(), serde_json::json!(false));
    assert_same(&program, &inputs, &[], &samples[..65], OutputSet::ALL, true);
}

#[test]
fn a_failing_sample_makes_the_row_evaluate_alone_and_report_the_same_error() {
    let program = source(&format!(
        "{IMPORTS}export default defineMaterial({{ base: {{ baseColor: vec3(clamp(mul(abs(div(1, sub(world.x, 0.5))), 0.05), 0, 1), 0, 0), roughness: 0.5 }} }});\n"
    ));
    let mut samples = samples(100);
    for sample in &mut samples {
        sample.world[0] = 0.2;
    }
    samples[37].world[0] = 0.5;
    // Input validation in this vector block sees the later footprint error first.
    // Scalar replay still reports the earlier divide-by-zero at the authored expression.
    samples[40].footprint = -1.;
    samples[80].world[0] = 0.5;
    let inputs = Inputs::default();
    let selection = FieldSelection::default();
    let mut row = program.evaluator(&inputs).unwrap();
    let mut values = Vec::new();
    assert!(
        row.evaluate_row_together(&samples, OutputSet::ALL, &selection, &mut values)
            .is_none(),
        "the row declines"
    );
    let together = row
        .evaluate_row(&samples, OutputSet::ALL, &selection, &mut values)
        .unwrap_err();
    // Evaluating one sample at a time stops at the first failing sample with its diagnostic.
    let mut alone = program.evaluator(&inputs).unwrap();
    let mut expected = None;
    for sample in &samples {
        if let Err(error) = alone.evaluate_outputs(sample, OutputSet::ALL, &selection, &mut []) {
            expected = Some(error);
            break;
        }
    }
    let expected = expected.expect("one sample fails");
    assert_eq!(together.to_string(), expected.to_string());
    assert_eq!(together.code, expected.code);
    // The evaluator recovers: the same rows without the failing samples evaluate.
    let mut fine = samples.clone();
    fine.retain(|s| s.world[0] != 0.5 && s.footprint >= 0.);
    assert!(
        row.evaluate_row_together(&fine, OutputSet::ALL, &selection, &mut values)
            .is_some()
    );
    // Invalid samples decline too, with the usual diagnostic.
    let mut bad = fine;
    bad[10].footprint = -1.;
    assert!(
        row.evaluate_row_together(&bad, OutputSet::ALL, &selection, &mut values)
            .is_none()
    );
    let error = row
        .evaluate_row(&bad, OutputSet::ALL, &selection, &mut values)
        .unwrap_err();
    assert_eq!(error.code, "MS_INPUT");
}

#[test]
fn programs_whose_bounds_could_reach_a_limit_are_evaluated_one_sample_at_a_time() {
    // The expensive branch is never taken by these samples, but its cost is bounded statically.
    // Each helper adds ten calls of the one below it.
    let helpers: String = ["x", "l1(x)", "l2(x)", "l3(x)"]
        .iter()
        .enumerate()
        .map(|(level, term)| {
            format!(
                "const l{} = (x: Scalar): Scalar => {};\n",
                level + 1,
                sum(&vec![(*term).to_owned(); 10])
            )
        })
        .collect();
    let program = source(&format!(
        "{IMPORTS}{helpers}export default defineMaterial({{ base: {{ baseColor: vec3(select(gt(world.x, 100), l4(world.x), 0.25)), roughness: 0.5 }} }});\n"
    ));
    let samples = samples(80);
    assert_same(
        &program,
        &Inputs::default(),
        &[],
        &samples,
        OutputSet::ALL,
        false,
    );
    // And a program whose allowance for the row cannot be bounded is evaluated alone as well.
    let inputs = Inputs::default();
    let mut evaluator = program.evaluator_with_budget(&inputs, 10).unwrap();
    let selection = FieldSelection::default();
    let mut values = Vec::new();
    assert!(
        evaluator
            .evaluate_row_together(&samples, OutputSet::ALL, &selection, &mut values)
            .is_none()
    );
}

/// A small deterministic generator of scalar expressions over the sample inputs, parameters,
/// earlier fields and helpers, with lazy branches, comparisons, vectors and noise.
struct Generator(u64);

impl Generator {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
    fn number(&mut self) -> String {
        format!("{:.3}", (self.below(2000) as f64 - 700.) / 400.)
    }
    fn leaf(&mut self, fields: usize) -> String {
        match self.below(9) {
            0 => self.number(),
            1 => "uv.x".into(),
            2 => "uv.y".into(),
            3 => "world.x".into(),
            4 => "world.z".into(),
            5 => "mul(surface.x, 3)".into(),
            6 => ["p0", "p1"][self.below(2) as usize].into(),
            7 if fields > 0 => format!("f{}", self.below(fields as u64)),
            _ => "footprint".into(),
        }
    }
    fn condition(&mut self, depth: u32, fields: usize) -> String {
        let (a, b) = (self.scalar(depth, fields), self.scalar(depth, fields));
        let operator = ["lt", "gt", "le", "ge"][self.below(4) as usize];
        let first = format!("{operator}({a}, {b})");
        match self.below(5) {
            0 => {
                let (c, d) = (self.scalar(depth, fields), self.scalar(depth, fields));
                format!("and({first}, gt({c}, {d}))")
            }
            1 => {
                let (c, d) = (self.scalar(depth, fields), self.scalar(depth, fields));
                format!("or({first}, lt({c}, {d}))")
            }
            2 => format!("not({first})"),
            _ => first,
        }
    }
    fn scalar(&mut self, depth: u32, fields: usize) -> String {
        if depth == 0 {
            return self.leaf(fields);
        }
        let d = depth - 1;
        match self.below(25) {
            0 | 1 => format!(
                "add({}, {})",
                self.scalar(d, fields),
                self.scalar(d, fields)
            ),
            2 => format!(
                "sub({}, {})",
                self.scalar(d, fields),
                self.scalar(d, fields)
            ),
            3 | 4 => format!(
                "mul({}, {})",
                self.scalar(d, fields),
                self.scalar(d, fields)
            ),
            5 => format!(
                "div({}, add(abs({}), 0.25))",
                self.scalar(d, fields),
                self.scalar(d, fields)
            ),
            6 => format!(
                "min({}, {})",
                self.scalar(d, fields),
                self.scalar(d, fields)
            ),
            7 => format!(
                "max({}, {})",
                self.scalar(d, fields),
                self.scalar(d, fields)
            ),
            8 => format!("clamp({}, -2, 3)", self.scalar(d, fields)),
            9 => format!("smoothstep(0.1, 0.9, {})", self.scalar(d, fields)),
            10 => format!(
                "mix({}, {}, {})",
                self.scalar(d, fields),
                self.scalar(d, fields),
                self.scalar(d, fields)
            ),
            11 => format!("sin({})", self.scalar(d, fields)),
            12 => format!("cos({})", self.scalar(d, fields)),
            13 => format!("fract({})", self.scalar(d, fields)),
            14 => format!("floor({})", self.scalar(d, fields)),
            15 => format!("sqrt(abs({}))", self.scalar(d, fields)),
            16 => format!("pow(add(abs({}), 0.01), 1.7)", self.scalar(d, fields)),
            17 => format!(
                "valueNoise(vec2({}, {}), seed(\"k{}\"))",
                self.scalar(d, fields),
                self.scalar(d, fields),
                self.below(3)
            ),
            18 => format!(
                "select({}, {}, {})",
                self.condition(d, fields),
                self.scalar(d, fields),
                self.scalar(d, fields)
            ),
            19 => format!(
                "h{}({}, {})",
                self.below(2),
                self.scalar(d, fields),
                self.scalar(d, fields)
            ),
            22 => format!("sqrt({})", self.scalar(d, fields)),
            23 => format!("div(1, {})", self.scalar(d, fields)),
            20 => format!(
                "length(mul(vec2({}, {}), {}))",
                self.scalar(d, fields),
                self.scalar(d, fields),
                self.number()
            ),
            _ => format!(
                "dot(vec2({}, {}), vec2({}, {}))",
                self.scalar(d, fields),
                self.scalar(d, fields),
                self.scalar(d, fields),
                self.scalar(d, fields)
            ),
        }
    }
    fn program(&mut self) -> String {
        let mut text = format!(
            "{IMPORTS}const p0 = param.scalar({{ default: 0.3, range: [-1, 2] }});
const p1 = param.scalar({{ default: 0.7, range: [-1, 2] }});
const h0 = (x: Scalar, y: Scalar): Scalar => add(mul(x, y), sin(x));
const h1 = (x: Scalar, y: Scalar): Scalar => select(gt(x, y), sub(x, y), mul(h0(y, x), 0.5));
",
        );
        let fields = 4;
        for i in 0..fields {
            let expression = self.scalar(3, i);
            text += &format!("const f{i} = {expression};\n");
        }
        let mut channels = Vec::new();
        for (name, scale) in [
            ("roughness", "0.2"),
            ("metalness", "0.1"),
            ("height", "0.001"),
        ] {
            let expression = self.scalar(4, fields);
            channels.push(match name {
                "height" => format!("height: mul({expression}, {scale})"),
                _ => format!("{name}: clamp(add(mul({expression}, {scale}), 0.5), 0, 1)"),
            });
        }
        let (r, g, b) = (
            self.scalar(3, fields),
            self.scalar(3, fields),
            self.scalar(4, fields),
        );
        channels.push(format!(
            "baseColor: vec3(clamp(add(mul({r}, 0.2), 0.5), 0, 1), clamp(add(mul({g}, 0.2), 0.5), 0, 1), clamp(add(mul({b}, 0.2), 0.5), 0, 1))"
        ));
        text += &format!(
            "export default defineMaterial({{ base: {{ {} }} }});\n",
            channels.join(", ")
        );
        text
    }
}

#[test]
fn generated_programs_give_the_same_results_together_and_alone() {
    let mut generator = Generator(0x9E37_79B9_7F4A_7C15);
    let (mut agreed, mut failed, mut together) = (0, 0, 0);
    for case in 0..400 {
        let text = generator.program();
        let program = match program::compile(&Sources {
            entry: "main.material.ts".into(),
            modules: [("main.material.ts".to_owned(), text.clone())].into(),
        }) {
            Ok(program) => program,
            Err(errors) => panic!("case {case}: {errors:?}\n{text}"),
        };
        let inputs = Inputs {
            seed: case,
            ..Inputs::default()
        };
        let selection = program.select_fields(&["f1", "f3"]).unwrap();
        let samples = samples(70);
        let mut row = program.evaluator(&inputs).unwrap();
        let mut row_fields = Vec::new();
        let attempted =
            row.evaluate_row_together(&samples, OutputSet::ALL, &selection, &mut row_fields);
        together += usize::from(attempted.is_some());
        let result = row.evaluate_row(&samples, OutputSet::ALL, &selection, &mut row_fields);
        let mut alone = program.evaluator(&inputs).unwrap();
        let mut expected = Vec::new();
        let mut expected_fields = Vec::new();
        let mut failure = None;
        for sample in &samples {
            let mut values = vec![FieldValue::Scalar(0.); selection.len()];
            match alone.evaluate_outputs(sample, OutputSet::ALL, &selection, &mut values) {
                Ok(outputs) => {
                    expected.push(outputs);
                    expected_fields.extend(values);
                }
                Err(error) => {
                    failure = Some(error);
                    break;
                }
            }
        }
        match (result, failure) {
            (Ok(found), None) => {
                agreed += 1;
                assert_eq!(found.len(), expected.len(), "case {case}\n{text}");
                for (i, (a, b)) in found.iter().zip(&expected).enumerate() {
                    assert_eq!(bits(a), bits(b), "case {case} sample {i}\n{text}");
                }
                assert_eq!(
                    field_bits(&row_fields),
                    field_bits(&expected_fields),
                    "case {case}\n{text}"
                );
            }
            (Err(a), Some(b)) => {
                failed += 1;
                assert_eq!(a.to_string(), b.to_string(), "case {case}\n{text}");
                assert!(
                    attempted.is_none(),
                    "a failing row must decline: case {case}"
                );
            }
            (Ok(_), Some(b)) => {
                panic!("case {case}: together succeeded, alone failed with {b}\n{text}")
            }
            (Err(a), None) => {
                panic!("case {case}: together failed with {a}, alone succeeded\n{text}")
            }
        }
    }
    eprintln!("agreed {agreed}, both failed {failed}, evaluated together {together}");
    assert!(
        agreed > 100,
        "too few generated programs evaluate: {agreed}"
    );
    assert!(together > 100, "too few rows evaluate together: {together}");
}

/// A pleated sheet under the samples: thousands of fold creases and boundary edges.
fn pleated_features() -> Vec<program::Feature> {
    const FOLDS: usize = 1300;
    let mut positions = Vec::new();
    let mut indices: Vec<u32> = Vec::new();
    for i in 0..=FOLDS {
        let x = -0.6 + 1.2 * i as f64 / FOLDS as f64;
        let z = if i % 2 == 0 { 0.3 } else { 0.3005 };
        positions.extend([x, -0.11, z, x, 0.11, z]);
        if i > 0 {
            let at = (2 * i) as u32;
            indices.extend([at - 2, at, at + 1, at - 2, at + 1, at - 1]);
        }
    }
    program::receiver_features(&positions, &indices)
}

/// `count` feature queries reaching `reach` meters and a little further each.
fn querying(count: usize, reach: f64) -> Program {
    let terms: Vec<String> = (0..count)
        .map(|i| {
            format!(
                "creaseDistance(\"any\", 0.0, {:.6})",
                reach + i as f64 * 0.0002
            )
        })
        .collect();
    // Sums of eight, so no expression nests deeply.
    let sums: Vec<String> = terms
        .chunks(8)
        .enumerate()
        .map(|(i, group)| format!("const near{i} = {};\n", sum(group)))
        .collect();
    let names: Vec<String> = (0..sums.len()).map(|i| format!("near{i}")).collect();
    source(&format!(
        "{IMPORTS}{}export default defineMaterial({{ base: {{ baseColor: vec3(0.5), height: {} }} }});\n",
        sums.concat(),
        sum(&names)
    ))
}

/// A receiver with thousands of features is evaluated a row at a time as long as each sample's
/// queries visit few of them, which nearby queries do; a sample whose queries visit so many that
/// it nears its step limit makes its row give way to one sample at a time, with the same values
/// or the same error either way.
#[test]
fn rows_evaluate_together_on_receivers_with_thousands_of_features() {
    let features = pleated_features();
    assert!(
        (3000..=program::MAX_FEATURES).contains(&features.len()),
        "{} features",
        features.len()
    );
    let inputs = Inputs {
        seed: 3,
        features: features.clone(),
        ..Inputs::default()
    };
    // Queries of nearby creases: far more queries than could each visit every feature.
    for count in [1, 16, 70, 200] {
        let program = querying(count, 0.002);
        for samples in [ordered(150), samples(150)] {
            let what = format!("{count} nearby queries");
            assert!(
                agree(&program, &inputs, &samples, OutputSet::ALL, &what),
                "{what}: evaluated together"
            );
        }
    }
    // Queries that reach every feature. Few enough stay inside a sample's budget and are still
    // evaluated together; more decline; more still fail one at a time with the same error.
    let mut together = Vec::new();
    let mut failed = Vec::new();
    for count in [8, 40, 60, 62, 63, 64, 65, 66, 67, 68, 70, 90] {
        let program = querying(count, 5.);
        let row = ordered(12);
        together.push(agree(
            &program,
            &inputs,
            &row,
            OutputSet::ALL,
            &format!("{count} far queries"),
        ));
        failed.push(
            program
                .evaluator(&inputs)
                .unwrap()
                .evaluate_row(
                    &row,
                    OutputSet::ALL,
                    &FieldSelection::default(),
                    &mut vec![],
                )
                .is_err(),
        );
    }
    assert!(together[0] && together[1], "{together:?}");
    assert!(!together[11] && failed[11], "{together:?} {failed:?}");
    // Once a row declines or fails, every row with more queries does.
    assert!(
        together.windows(2).all(|pair| pair[0] || !pair[1]),
        "{together:?}"
    );
    assert!(
        failed.windows(2).all(|pair| !pair[0] || pair[1]),
        "{failed:?}"
    );
    assert!(
        together.iter().zip(&failed).any(|(t, f)| !t && !f),
        "some row declines and still succeeds one sample at a time: {together:?} {failed:?}"
    );
}

/// Timing of rows on a receiver with thousands of features, together and one sample at a time:
/// `cargo test --release --test material_lanes bench_feature_heavy_rows -- --ignored --nocapture`.
#[test]
#[ignore = "times feature-heavy raster rows in release"]
fn bench_feature_heavy_rows() {
    let features = pleated_features();
    let concrete = compile(
        "@standard/concrete/weathered.material.ts",
        &[
            (
                "@standard/modules/noise.material.ts",
                read("@standard/modules/noise.material.ts"),
            ),
            (
                "@standard/concrete/weathered.material.ts",
                read("@standard/concrete/weathered.material.ts"),
            ),
        ],
    );
    let concrete_images = [
        "textures/concrete-plain.png",
        "textures/concrete-fine-sand.png",
        "superspec-material:building-plaster-plain.png",
    ];
    let cases = [
        ("kowloon-concrete", concrete, &concrete_images[..]),
        ("16 nearby queries", querying(16, 0.002), &[][..]),
        ("200 nearby queries", querying(200, 0.002), &[][..]),
    ];
    for (name, program, images) in cases {
        let inputs = Inputs {
            seed: 7,
            images: images.iter().map(|n| ((*n).to_owned(), image(n))).collect(),
            features: features.clone(),
            ..Inputs::default()
        };
        // Rows across the sheet at several heights, close to its creases.
        let rows: Vec<Vec<Sample>> = (0..64)
            .map(|y| {
                let mut row = ordered(64);
                for sample in &mut row {
                    sample.world[2] = 0.3 + 0.0001 * y as f64;
                    sample.world[1] = -0.1 + 0.003 * y as f64;
                    sample.object = sample.world;
                    sample.surface = [sample.world[0], sample.world[1]];
                }
                row
            })
            .collect();
        let selection = FieldSelection::default();
        let mut unused = Vec::new();
        let mut together = 0;
        for row in &rows {
            let mut evaluator = program.evaluator(&inputs).unwrap();
            together += usize::from(
                evaluator
                    .evaluate_row_together(row, OutputSet::ALL, &selection, &mut unused)
                    .is_some(),
            );
        }
        let mut times = [Vec::new(), Vec::new()];
        for _ in 0..5 {
            let mut evaluator = program.evaluator(&inputs).unwrap();
            let started = std::time::Instant::now();
            for row in &rows {
                evaluator.replenish(64_000_000);
                evaluator
                    .evaluate_row(row, OutputSet::ALL, &selection, &mut unused)
                    .unwrap_or_else(|e| panic!("{e}"));
            }
            times[0].push(started.elapsed().as_secs_f64());
            let mut evaluator = program.evaluator(&inputs).unwrap();
            let started = std::time::Instant::now();
            for row in &rows {
                evaluator.replenish(64_000_000);
                for sample in row {
                    evaluator
                        .evaluate_outputs(sample, OutputSet::ALL, &selection, &mut [])
                        .unwrap();
                }
            }
            times[1].push(started.elapsed().as_secs_f64());
        }
        let range = |times: &[f64]| {
            let texels = (rows.len() * rows[0].len()) as f64;
            let low = times.iter().copied().fold(f64::INFINITY, f64::min);
            let high = times.iter().copied().fold(0., f64::max);
            format!(
                "{:.0}-{:.0} ns/sample",
                low * 1e9 / texels,
                high * 1e9 / texels
            )
        };
        eprintln!(
            "{name}: {} features, {together}/{} rows together; rows {}; one at a time {}",
            features.len(),
            rows.len(),
            range(&times[0]),
            range(&times[1]),
        );
    }
}

/// Samples in order along a chart row: `uv.x`, `world.x` and `surface.x` rise with the index.
fn ordered(count: usize) -> Vec<Sample> {
    (0..count)
        .map(|i| {
            let x = (i as f64 + 0.5) / count as f64;
            let world = [x * 1.2 - 0.6, 0.05, 0.3 + 0.4 * x];
            Sample {
                uv: [x, 0.25 + 0.5 * x],
                surface: [world[0], world[2]],
                object: world,
                world,
                normal: [0., 0., 1.],
                footprint: 0.004,
                uv_footprint: Some(0.004),
                gravity: [0., 0., -1.],
                bounds_min: [-0.6, -0.11, 0.],
                bounds_max: [0.6, 0.11, 1.1],
            }
        })
        .collect()
}

/// Evaluates the row both ways and requires equal results, or the same error. Returns whether
/// the row was evaluated together.
fn agree(
    program: &Program,
    inputs: &Inputs,
    samples: &[Sample],
    outputs: OutputSet,
    what: &str,
) -> bool {
    let names: Vec<&str> = program
        .metadata()
        .fields
        .iter()
        .map(|f| f.name.as_str())
        .collect();
    let selection = program.select_fields(&names).unwrap();
    let slots = selection.len();
    let mut row_fields = Vec::new();
    let attempted = program
        .evaluator(inputs)
        .unwrap()
        .evaluate_row_together(samples, outputs, &selection, &mut row_fields)
        .is_some();
    let mut row = program.evaluator(inputs).unwrap();
    let result = row.evaluate_row(samples, outputs, &selection, &mut row_fields);
    let mut alone = program.evaluator(inputs).unwrap();
    let mut expected = Vec::new();
    let mut expected_fields = Vec::new();
    let mut failure = None;
    for sample in samples {
        let mut values = vec![FieldValue::Scalar(0.); slots];
        match alone.evaluate_outputs(sample, outputs, &selection, &mut values) {
            Ok(found) => {
                expected.push(found);
                expected_fields.extend(values);
            }
            Err(error) => {
                failure = Some(error);
                break;
            }
        }
    }
    match (result, failure) {
        (Ok(found), None) => {
            for (i, (a, b)) in found.iter().zip(&expected).enumerate() {
                assert_eq!(bits(a), bits(b), "{what}: outputs of sample {i}");
            }
            assert_eq!(
                field_bits(&row_fields),
                field_bits(&expected_fields),
                "{what}: fields"
            );
            // Both ways take the same from the batch allowance, so where it runs out is the same.
            assert_eq!(row.allowance(), alone.allowance(), "{what}: allowance left");
        }
        (Err(a), Some(b)) => {
            assert_eq!(a.to_string(), b.to_string(), "{what}");
            assert!(!attempted, "{what}: a failing row must decline");
        }
        (Ok(_), Some(b)) => panic!("{what}: together succeeded, alone failed with {b}"),
        (Err(a), None) => panic!("{what}: together failed with {a}, alone succeeded"),
    }
    attempted
}

const SUBSETS: [OutputSet; 5] = [
    OutputSet::ALL,
    OutputSet::ROUGHNESS,
    OutputSet::HEIGHT,
    OutputSet::BASE_COLOR,
    OutputSet::BASE_COLOR.union(OutputSet::HEIGHT),
];

#[test]
fn a_field_some_samples_read_first_is_not_taken_for_the_same_everywhere() {
    // `f` steps at uv.x = 0.5. Color reads it only below 0.25, where every sample takes one
    // branch; roughness and height read it everywhere afterwards.
    let program = source(&format!(
        "{IMPORTS}const f = select(lt(uv.x, 0.5), 1.0, 2.0);
const g = select(and(lt(uv.x, 0.75), gt(uv.x, 0.1)), f, 3.0);
export default defineMaterial({{
  base: {{
    baseColor: vec3(mul(select(lt(uv.x, 0.25), f, 0.0), 0.1), mul(select(gt(uv.x, 0.9), g, 0.0), 0.1), 0.2),
    roughness: mul(f, 0.25),
    metalness: mul(g, 0.1),
    height: add(mul(f, 0.001), mul(g, 0.002)),
  }},
}});
"
    ));
    let inputs = Inputs::default();
    for count in [1, 3, 8, 63, 64, 65, 128, 200] {
        let samples = ordered(count);
        for outputs in SUBSETS {
            assert!(agree(
                &program,
                &inputs,
                &samples,
                outputs,
                &format!("{count} samples")
            ));
        }
        // The value of one output does not depend on which others were evaluated with it.
        let mut evaluator = program.evaluator(&inputs).unwrap();
        let selection = FieldSelection::default();
        let mut unused = Vec::new();
        let all = evaluator
            .evaluate_row(&samples, OutputSet::ALL, &selection, &mut unused)
            .unwrap();
        let only = evaluator
            .evaluate_row(&samples, OutputSet::HEIGHT, &selection, &mut unused)
            .unwrap();
        for (i, (a, b)) in all.iter().zip(&only).enumerate() {
            assert_eq!(
                a.height.to_bits(),
                b.height.to_bits(),
                "height of sample {i} of {count}"
            );
            assert_eq!(a.roughness, if samples[i].uv[0] < 0.5 { 0.25 } else { 0.5 });
        }
    }
}

#[test]
fn kept_planes_hold_each_sample_s_own_value_and_only_change_what_is_computed() {
    let program = source(&format!(
        "{IMPORTS}const f = select(lt(uv.x, 0.5), 1.0, 2.0);
const n = mul(noise(vec2(mul(uv.x, 9), mul(uv.y, 7)), seed(\"n\")), f);
export default defineMaterial({{
  base: {{
    baseColor: vec3(mul(select(lt(uv.x, 0.25), f, 0.0), 0.1), mul(select(lt(uv.x, 0.6), n, 0.0), 0.1), 0.2),
    roughness: add(mul(f, 0.25), mul(n, 0.1)),
  }},
}});
"
    ));
    let inputs = Inputs::default();
    let index = |name: &str| {
        program
            .metadata()
            .fields
            .iter()
            .position(|f| f.name == name)
            .unwrap()
    };
    let selection = FieldSelection::default();
    for count in [5, 64, 150] {
        let samples = ordered(count);
        let texels: Vec<usize> = (0..count).map(|i| i * 2 + 1).collect();
        let mut evaluator = program.evaluator(&inputs).unwrap();
        let mut unused = Vec::new();
        // Color reads each field for only some samples; the planes keep exactly those.
        let mut planes = vec![
            program::FieldPlane::new(index("f"), 1, count * 2 + 1),
            program::FieldPlane::new(index("n"), 1, count * 2 + 1),
        ];
        evaluator
            .evaluate_row_with_planes(
                &samples,
                &texels,
                OutputSet::BASE_COLOR,
                &selection,
                &mut unused,
                &[],
                &mut planes,
            )
            .unwrap();
        // Reading them back, every output equals the one computed without planes.
        let kept: Vec<&program::FieldPlane> = planes.iter().collect();
        for outputs in [OutputSet::ROUGHNESS, OutputSet::ALL, OutputSet::BASE_COLOR] {
            let with = evaluator
                .evaluate_row_with_planes(
                    &samples,
                    &texels,
                    outputs,
                    &selection,
                    &mut unused,
                    &kept,
                    &mut [],
                )
                .unwrap();
            let mut alone = program.evaluator(&inputs).unwrap();
            for (i, sample) in samples.iter().enumerate() {
                let expected = alone
                    .evaluate_outputs(sample, outputs, &selection, &mut [])
                    .unwrap();
                assert_eq!(bits(&with[i]), bits(&expected), "sample {i} of {count}");
            }
        }
    }
}

impl Generator {
    /// A value in [0, 1.5]: a number, a parameter, an earlier field or arithmetic that stays bounded.
    fn step_value(&mut self, fields: usize, depth: u32) -> String {
        match self.below(if depth == 0 { 4 } else { 8 }) {
            0 | 1 if fields > 0 => format!("f{}", self.below(fields as u64)),
            0..=2 => format!("{:.2}", self.below(100) as f64 / 100.),
            3 => "p0".into(),
            4 => format!(
                "min({}, {})",
                self.step_value(fields, depth - 1),
                self.step_value(fields, depth - 1)
            ),
            5 => format!(
                "add(mul({}, 0.5), mul({}, 0.5))",
                self.step_value(fields, depth - 1),
                self.step_value(fields, depth - 1)
            ),
            _ => self.step(fields, depth - 1),
        }
    }
    fn threshold(&mut self) -> String {
        let axis = ["uv.x", "uv.x", "uv.x", "uv.y", "world.x"][self.below(5) as usize];
        let operator = ["lt", "gt", "le", "ge"][self.below(4) as usize];
        let limit = (self.below(17) as f64 - 2.) / 12.;
        match self.below(6) {
            0 => format!(
                "and({operator}({axis}, {limit:.3}), gt(uv.x, {:.3}))",
                self.below(10) as f64 / 10.
            ),
            1 => format!(
                "or({operator}({axis}, {limit:.3}), gt(uv.x, {:.3}))",
                self.below(10) as f64 / 10.
            ),
            2 => format!("not({operator}({axis}, {limit:.3}))"),
            _ => format!("{operator}({axis}, {limit:.3})"),
        }
    }
    /// A `select` on a threshold of the sample, over values that may be shared fields or selects.
    fn step(&mut self, fields: usize, depth: u32) -> String {
        format!(
            "select({}, {}, {})",
            self.threshold(),
            self.step_value(fields, depth),
            self.step_value(fields, depth)
        )
    }
    fn stepped_program(&mut self) -> String {
        let mut text = format!(
            "{IMPORTS}const p0 = param.scalar({{ default: 0.3, range: [-1, 2] }});\nconst pick = (x: Scalar, y: Scalar): Scalar => select(gt(x, y), x, mul(y, 0.5));\n",
        );
        let fields = 5;
        for i in 0..fields {
            let body = if self.below(4) == 0 && i > 0 {
                format!("pick({}, {})", self.step_value(i, 1), self.step_value(i, 1))
            } else {
                self.step(i, 2)
            };
            text += &format!("const f{i} = {body};\n");
        }
        let r = self.step(fields, 1);
        let g = self.step(fields, 2);
        let base_color =
            format!("vec3(clamp(mul({r}, 0.5), 0, 1), clamp(mul({g}, 0.5), 0, 1), 0.2)");
        let roughness = format!("clamp(mul({}, 0.5), 0, 1)", self.step(fields, 1));
        let metalness = format!("clamp(mul({}, 0.5), 0, 1)", self.step_value(fields, 2));
        let height = format!("mul({}, 0.001)", self.step(fields, 2));
        text += &format!(
            "export default defineMaterial({{ base: {{ baseColor: {base_color}, roughness: {roughness}, metalness: {metalness}, height: {height} }} }});\n"
        );
        text
    }
}

#[test]
fn generated_steps_over_shared_fields_agree_on_ordered_rows_of_every_size() {
    let mut generator = Generator(0x1234_5678_9ABC_DEF1);
    let mut together = 0;
    for case in 0..300 {
        let text = generator.stepped_program();
        let program = program::compile(&Sources {
            entry: "main.material.ts".into(),
            modules: [("main.material.ts".to_owned(), text.clone())].into(),
        })
        .unwrap_or_else(|e| panic!("case {case}: {e:?}\n{text}"));
        let inputs = Inputs::default();
        for count in [1, 6, 33, 64, 65, 190] {
            let samples = ordered(count);
            for outputs in SUBSETS {
                together += usize::from(agree(
                    &program,
                    &inputs,
                    &samples,
                    outputs,
                    &format!("case {case}, {count} samples\n{text}"),
                ));
            }
        }
        // Unordered samples of the earlier generator too.
        agree(
            &program,
            &inputs,
            &samples(70),
            OutputSet::ALL,
            &format!("case {case} unordered\n{text}"),
        );
    }
    assert!(together > 8000, "rows must evaluate together: {together}");
}
