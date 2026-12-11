//! Parameters that only scale a recipe's base colour, roughness or metalness, or that only feed
//! its live operations, leave the baked tile. Receivers that differ only in them share one tile.
//! The scale becomes the material's glTF factors, and the live operations are made from the
//! requested inputs. Whether a parameter qualifies is measured, not declared: the recipe is
//! evaluated across one tile period with the parameter at a neutral value near its range's top
//! and at the requested value. Height, emission, opacity and normals must be unchanged. Each of
//! base colour, roughness and metalness must equal the neutral one times one factor of at most
//! one (glTF's range), within a step of the delivered 8 bits.

use crate::materialspec::program::{Inputs, Outputs, Program, Sample, Type};

/// Samples per side of the grid laid over one tile period.
const GRID: usize = 9;
/// The largest difference allowed, in 8-bit steps (sRGB for base colour, linear otherwise).
const TOLERANCE: f64 = 1.;
/// Neutral values tried, as fractions of the parameter's range top. Few rungs keep values that
/// differ slightly on the same one.
const RUNGS: [f64; 4] = [1., 0.8, 0.64, 0.5];

/// Factors on base colour (linear RGB), roughness and metalness.
pub(crate) type Factors = [f64; 5];

/// The inputs to bake the shared tile with, and the factors that restore the requested values,
/// if any parameter was moved.
pub(crate) fn factor_parameters(
    program: &Program,
    inputs: &Inputs,
    period: [f64; 2],
) -> (Inputs, Option<Factors>) {
    let samples = samples(period);
    let mut current = inputs.clone();
    let Some(mut reference) = outputs(program, &current, &samples) else {
        return (current, None);
    };
    let mut factors = [1.; 5];
    let mut moved = false;
    for parameter in &program.metadata().parameters {
        let Some(top) = parameter.max.filter(|max| max.is_finite() && *max > 0.) else {
            continue;
        };
        let value = current
            .parameters
            .get(&parameter.name)
            .unwrap_or(&parameter.default)
            .clone();
        let width = match parameter.kind {
            Type::Scalar => 1,
            Type::Vec3 => 3,
            _ => continue,
        };
        let Some(numbers) = numbers(&value, width) else {
            continue;
        };
        if numbers.iter().any(|number| !(0. ..=top).contains(number)) {
            continue;
        }
        for rung in RUNGS.map(|rung| rung * top) {
            if numbers.iter().all(|number| *number == rung) {
                break;
            }
            let neutral_value = if width == 1 {
                serde_json::json!(rung)
            } else {
                serde_json::json!([rung, rung, rung])
            };
            let mut neutral = current.clone();
            neutral
                .parameters
                .insert(parameter.name.clone(), neutral_value);
            let Some(base) = outputs(program, &neutral, &samples) else {
                continue;
            };
            if let Some(scale) = scale(&reference, &base) {
                current = neutral;
                reference = base;
                factors = std::array::from_fn(|channel| factors[channel] * scale[channel]);
                moved = true;
                break;
            }
        }
    }
    (current, moved.then_some(factors))
}

fn numbers(value: &serde_json::Value, width: usize) -> Option<Vec<f64>> {
    let values = match value.as_array() {
        Some(values) => values.iter().collect::<Vec<_>>(),
        None => vec![value],
    };
    if values.len() != width {
        return None;
    }
    values
        .into_iter()
        .map(|value| value.as_f64().filter(|value| value.is_finite()))
        .collect()
}

fn samples(period: [f64; 2]) -> Vec<Sample> {
    let footprint = period[0].min(period[1]) / 256.;
    let mut samples = Vec::with_capacity(GRID * GRID);
    for row in 0..GRID {
        for column in 0..GRID {
            let at = [
                period[0] * (column as f64 + 0.37) / GRID as f64,
                period[1] * (row as f64 + 0.61) / GRID as f64,
            ];
            let world = [at[0], at[1], 0.];
            samples.push(Sample {
                uv: [at[0] / period[0], at[1] / period[1]],
                surface: at,
                object: world,
                world,
                normal: [0., 0., 1.],
                footprint,
                bounds_min: [0., 0., -1.],
                bounds_max: [period[0], period[1], 0.],
                ..Sample::default()
            });
        }
    }
    samples
}

fn outputs(program: &Program, inputs: &Inputs, samples: &[Sample]) -> Option<Vec<Outputs>> {
    let mut evaluator = program.evaluator(inputs).ok()?;
    samples
        .iter()
        .map(|sample| evaluator.evaluate(sample).ok())
        .collect()
}

fn srgb(linear: f64) -> f64 {
    let linear = linear.clamp(0., 1.);
    255. * if linear <= 0.003_130_8 {
        linear * 12.92
    } else {
        1.055 * linear.powf(1. / 2.4) - 0.055
    }
}

/// The factors that turn `base` into `requested` on every sample, if there are such factors of
/// at most one and nothing else differs.
fn scale(requested: &[Outputs], base: &[Outputs]) -> Option<Factors> {
    let same = |x: f64, y: f64| (x - y).abs() <= 1e-6 * (1. + x.abs().max(y.abs()));
    for (a, b) in requested.iter().zip(base) {
        if !same(a.height, b.height)
            || !same(a.opacity, b.opacity)
            || (0..3).any(|channel| !same(a.emissive[channel], b.emissive[channel]))
            || a.receiver_normal != b.receiver_normal
            || a.normal_offset != b.normal_offset
        {
            return None;
        }
    }
    let channel = |outputs: &Outputs, at: usize| match at {
        0..3 => outputs.base_color[at],
        3 => outputs.roughness,
        _ => outputs.metalness,
    };
    let mut factors = [1.; 5];
    for (at, factor) in factors.iter_mut().enumerate() {
        let (cross, square) = requested.iter().zip(base).fold((0., 0.), |(c, s), (a, b)| {
            let (a, b) = (channel(a, at), channel(b, at));
            (c + a * b, s + b * b)
        });
        *factor = if square > 1e-12 { cross / square } else { 1. };
        if !factor.is_finite() || *factor < 0. || *factor > 1. + 1e-9 {
            return None;
        }
        *factor = factor.min(1.);
        let encode = |value: f64| {
            if at < 3 {
                srgb(value)
            } else {
                255. * value.clamp(0., 1.)
            }
        };
        if requested.iter().zip(base).any(|(a, b)| {
            (encode(channel(a, at)) - encode(channel(b, at) * *factor)).abs() > TOLERANCE
        }) {
            return None;
        }
    }
    Some(factors)
}
