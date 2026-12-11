//! Timber grain charts and contact-wear sampling in board-local metres.
use crate::materialspec::noise::{smooth_step, value_noise};
use serde::Deserialize;
use superspec_geometry::{Matrix, V3, math::dot};
use superspec_types::color::srgb;

fn default_slots() -> Vec<String> {
    vec!["timber".into()]
}
fn textured() -> bool {
    true
}
fn one() -> f64 {
    1.
}
#[derive(Clone, Debug, Deserialize)]
pub struct FrontWear {
    pub width: f64,
    pub strength: f64,
    pub direction: Option<V3>,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(default = "default_slots")]
    pub slots: Vec<String>,
    pub grain_variant: Option<usize>,
    pub front_wear: Option<FrontWear>,
    pub face_grain_axis: Option<usize>,
    #[serde(default = "textured")]
    pub textured: bool,
    #[serde(default = "one")]
    pub timber_repeat: f64,
    #[serde(default = "one")]
    pub atlas_repeat: f64,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            slots: default_slots(),
            grain_variant: None,
            front_wear: None,
            face_grain_axis: None,
            textured: true,
            timber_repeat: 1.,
            atlas_repeat: 1.,
        }
    }
}
impl Settings {
    pub(crate) fn validate(&self) -> Result<(), String> {
        let settings = self;
        if settings.slots.len() > 64
            || [settings.timber_repeat, settings.atlas_repeat]
                .iter()
                .any(|v| !v.is_finite() || *v <= 0.)
            || settings.slots.iter().map(String::len).sum::<usize>() > 16384
            || settings
                .slots
                .iter()
                .any(|s| s.is_empty() || s.len() > 4096)
            || settings.grain_variant.is_some_and(|v| v > 3)
            || settings.face_grain_axis.is_some_and(|v| v > 2)
            || settings.front_wear.as_ref().is_some_and(|w| {
                !w.width.is_finite()
                    || !(0. ..=100.).contains(&w.width)
                    || !w.strength.is_finite()
                    || !(0. ..=1.2).contains(&w.strength)
                    || w.direction.is_some_and(|d| {
                        d.iter().any(|v| !v.is_finite()) || (dot(d, d).sqrt() - 1.).abs() > 1e-5
                    })
            })
        {
            return Err("Invalid timber finish or identity budget.".into());
        }
        Ok(())
    }
}

#[derive(Clone)]
pub(crate) struct Board {
    pub(crate) low: V3,
    pub(crate) high: V3,
    pub(crate) along: usize,
    pub(crate) seed: u32,
}
pub(crate) struct Chart {
    pub(crate) u: usize,
    pub(crate) v: usize,
    pub(crate) sign: f64,
    pub(crate) offset: f64,
    pub(crate) origin: f64,
    pub(crate) variant: usize,
    pub(crate) seed: u32,
    pub(crate) span: f64,
    pub(crate) vary_across: bool,
}
pub(crate) struct Wear {
    pub(crate) along: usize,
    pub(crate) across: usize,
    pub(crate) edges: Vec<f64>,
    pub(crate) width: f64,
    pub(crate) strength: f64,
}

/// Serializes the exact Three column-major matrix and dimensions used by the reference finish seed.
pub fn seed_key(part: &str, matrix: &Matrix, dimensions: &[f64]) -> Result<String, String> {
    if part.len() > 4096 || dimensions.len() > 32 || dimensions.iter().any(|v| !v.is_finite()) {
        return Err("Invalid timber seed dimensions.".into());
    }
    let mut key = part.to_owned();
    let mut buffer = ryu_js::Buffer::new();
    for (column, values) in matrix.0.iter().enumerate() {
        for value in values
            .iter()
            .copied()
            .chain(std::iter::once(if column == 3 { 1. } else { 0. }))
        {
            if !value.is_finite() {
                return Err("Invalid timber seed frame.".into());
            }
            key.push('/');
            key.push_str(buffer.format(value));
        }
    }
    for value in dimensions {
        key.push('/');
        key.push_str(buffer.format(*value));
    }
    Ok(key)
}
/// At most 65,536 repeat cells are materialized before mesh work/cancellation checks take over.
pub(crate) fn intervals(low: f64, high: f64, period: f64) -> Result<Vec<[f64; 3]>, String> {
    if !low.is_finite()
        || !high.is_finite()
        || !period.is_finite()
        || period <= 0.
        || low > high
        || low.abs() > 1e8
        || high.abs() > 1e8
        || (high - low) / period > 65535.
    {
        return Err("Timber repeat interval exceeds its finite work budget.".into());
    }
    let mut result = vec![];
    let mut cell = ((low + 1e-9) / period).floor();
    while cell * period < high - 1e-9 {
        if result.len() >= 65536 {
            return Err("Timber repeat cell budget exceeded.".into());
        }
        result.push([
            low.max(cell * period),
            high.min((cell + 1.) * period),
            cell * period,
        ]);
        cell += 1.;
    }
    Ok(result)
}
pub(crate) fn split_at(low: f64, high: f64, cuts: &[f64]) -> Vec<[f64; 2]> {
    let mut points = vec![low];
    points.extend(
        cuts.iter()
            .copied()
            .filter(|v| *v > low + 1e-8 && *v < high - 1e-8),
    );
    points.push(high);
    points.sort_by(f64::total_cmp);
    points
        .windows(2)
        .filter(|p| p[1] - p[0] > 1e-8)
        .map(|p| [p[0], p[1]])
        .collect()
}
pub(crate) fn chart(
    settings: &Settings,
    board: Option<&Board>,
    minimum: V3,
    extent: V3,
    axes: &[usize],
    hint: V3,
    seed_for_face: impl FnOnce() -> Result<u32, String>,
) -> Result<Chart, String> {
    let Some(board) = board else {
        let preferred = settings.face_grain_axis.unwrap_or(2);
        let along = if axes.contains(&preferred) {
            preferred
        } else {
            *axes
                .iter()
                .reduce(|a, b| if extent[*a] >= extent[*b] { a } else { b })
                .unwrap()
        };
        let across = *axes.iter().find(|i| **i != along).unwrap();
        let seed = seed_for_face()?;
        return Ok(Chart {
            u: across,
            v: along,
            sign: 1.,
            offset: -minimum[across],
            origin: minimum[along],
            variant: settings.grain_variant.unwrap_or(seed as usize % 4),
            seed,
            span: extent[along],
            vary_across: settings.grain_variant.is_none(),
        });
    };
    let cross: Vec<_> = (0..3).filter(|i| *i != board.along).collect();
    let (a, b) = (cross[0], cross[1]);
    if !axes.contains(&board.along) {
        return Ok(Chart {
            u: a,
            v: b,
            sign: 1.,
            offset: -board.low[a],
            origin: board.low[b],
            variant: 4 + settings.grain_variant.unwrap_or(board.seed as usize % 4),
            seed: board.seed,
            span: board.high[b] - board.low[b],
            vary_across: false,
        });
    }
    let width = board.high[a] - board.low[a];
    let depth = board.high[b] - board.low[b];
    let (u, sign, offset) = if hint[b] < -0.9 {
        (a, 1., -board.low[a])
    } else if hint[a] > 0.9 {
        (b, 1., width - board.low[b])
    } else if hint[b] > 0.9 {
        (a, -1., width + depth + board.high[a])
    } else {
        (b, -1., 2. * width + depth + board.high[b])
    };
    Ok(Chart {
        u,
        v: board.along,
        sign,
        offset,
        origin: board.low[board.along],
        variant: settings.grain_variant.unwrap_or(board.seed as usize % 4),
        seed: board.seed,
        span: board.high[board.along] - board.low[board.along],
        vary_across: false,
    })
}
pub(crate) fn wear(settings: &Settings, board: Option<&Board>, hint: V3) -> Option<Wear> {
    let board = board?;
    let size: V3 = std::array::from_fn(|i| board.high[i] - board.low[i]);
    if let Some(wear) = &settings.front_wear {
        let front = wear.direction.unwrap_or([0., -1., 0.]);
        let mut axis = 0;
        for i in 1..3 {
            if front[i].abs() > front[axis].abs() {
                axis = i;
            }
        }
        if board.along == axis || front[axis].abs() < 0.99 {
            return None;
        }
        let across = (0..3).find(|i| *i != board.along && *i != axis).unwrap();
        let width = wear.width.min(size[across] * 0.24).min(size[axis] * 0.4);
        if hint[axis] * front[axis] > 0.9 {
            return Some(Wear {
                along: board.along,
                across,
                edges: vec![board.low[across], board.high[across]],
                width,
                strength: wear.strength,
            });
        }
        if hint[across].abs() > 0.9 {
            return Some(Wear {
                along: board.along,
                across: axis,
                edges: vec![if front[axis] < 0. {
                    board.low[axis]
                } else {
                    board.high[axis]
                }],
                width,
                strength: wear.strength,
            });
        }
        return None;
    }
    if board.along == 0 && size[0] >= 0.15 && size[2] <= 0.06 {
        if hint[2] > 0.9 {
            return Some(Wear {
                along: 0,
                across: 1,
                edges: vec![board.low[1]],
                width: 0.008,
                strength: 1.,
            });
        }
        if hint[1] < -0.9 {
            return Some(Wear {
                along: 0,
                across: 2,
                edges: vec![board.high[2]],
                width: 0.008,
                strength: 1.,
            });
        }
    }
    if board.along == 2 && size[2] >= 0.3 && size[0] <= 0.06 {
        if hint[1] < -0.9 {
            return Some(Wear {
                along: 2,
                across: 0,
                edges: vec![board.low[0], board.high[0]],
                width: 0.003,
                strength: 0.45,
            });
        }
        if hint[0].abs() > 0.9 {
            return Some(Wear {
                along: 2,
                across: 1,
                edges: vec![board.low[1]],
                width: 0.003,
                strength: 0.45,
            });
        }
    }
    None
}
pub(crate) fn brightness(tint: V3) -> f64 {
    let reference = srgb("#7a5a3c");
    ((tint[0] / reference[0] + tint[1] / reference[1] + tint[2] / reference[2]) / 3.)
        .clamp(0.45, 1.4)
}

pub(crate) fn worn_color(w: &Wear, board: &Board, p: V3, brightness: f64, reduced: bool) -> V3 {
    let distance = w
        .edges
        .iter()
        .map(|edge| (p[w.across] - edge).abs())
        .fold(f64::INFINITY, f64::min);
    let along = p[w.along] - board.low[w.along];
    // The wear comes and goes along the board. A strip left whole has
    // only its ends to sample that at, so it lays the mean cover.
    let coverage = if !reduced {
        smooth_step(0.25, 0.7, value_noise(along * 7., 0., board.seed as f64))
    } else {
        0.5
    };
    let amount = w.strength * (1. - smooth_step(0., w.width, distance)) * coverage;
    [1., 1.1, 1.18].map(|strength| (brightness * (1. + amount * strength) / 2.).min(1.))
}
