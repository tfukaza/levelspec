//! The crease signal a shared tile's mesh carries, and the response curves that read it.
//!
//! A shared tile is baked on a flat surface with no creases, so live inputs that follow a
//! receiver's edges, such as an edge glint's mask, cannot live in the tile. Instead each tiled
//! mesh carries, per triangle corner, the distance in the face's plane to up to three crease
//! lines (`_CREASE`). Distance to a straight line is linear over a triangle, so the renderer's
//! interpolation gives the exact distance at every fragment. Each live input that changes near
//! a crease becomes a curve over that distance, baked once per tile by evaluating the recipe
//! across a synthetic crease. No selector, band width or recipe name appears here: which creases
//! count, and how far each input reaches, come from the same evaluation.

use crate::materialspec::program::{
    Feature, FeatureKind, FieldSelection, FieldValue, Inputs, OutputSet, Program, Sample,
};
use superspec_geometry::math::{cross, dot, sub};
use superspec_model::attributes::VertexAttribute;
use superspec_types::material::{CREASE_DISTANCE, LiveArgument, MAX_CURVE_VALUES, NO_CREASE};

type V3 = [f64; 3];

/// Values per curve: the most the argument form allows.
const STEPS: usize = MAX_CURVE_VALUES;
/// Positions along the synthetic crease that each value is averaged over, so inputs that vary
/// along an edge (width runs, breakup) contribute their mean.
const ALONG: [f64; 8] = [0.05, 0.42, 0.79, 1.16, 1.53, 1.90, 2.27, 2.64];
/// Sample size in meters: fine enough to keep a millimetre band's shape. The renderer's
/// screen-space widening handles footprints larger than this.
const FOOTPRINT: f64 = 0.0005;
/// The farthest a crease input is looked for.
const FARTHEST: f64 = 1.;
const PROBES: usize = 256;
/// Crease angles probed to find the softest crease of each kind that changes an input.
const ANGLES: [f64; 14] = [5., 10., 15., 20., 25., 30., 35., 40., 45., 60., 75., 90., 120., 150.];

/// Which creases change a tile's live inputs, and how far from them.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct CreaseResponse {
    /// Per kind, the softest crease angle in degrees that counts.
    pub(crate) kinds: Vec<(FeatureKind, f64)>,
    /// Meters from a crease past which no input changes.
    pub(crate) reach: f64,
}

impl CreaseResponse {
    fn counts(&self, feature: &Feature) -> bool {
        self.kinds
            .iter()
            .any(|(kind, angle)| feature.kind == *kind && feature.angle + 1e-9 >= *angle)
    }
}

/// A crease along x through the origin. The sampled face is z = 0 at positive y, facing up; the
/// other face bends down (convex) or up (concave) by `angle` degrees, or is absent (boundary).
fn synthetic(kind: FeatureKind, angle: f64) -> Feature {
    let (sin, cos) = angle.to_radians().sin_cos();
    let other = match kind {
        FeatureKind::Concave => [0., sin, cos],
        _ => [0., -sin, cos],
    };
    let bisector = [0., other[1], 1. + other[2]];
    let length = dot(bisector, bisector).sqrt();
    Feature {
        start: [-10., 0., 0.],
        end: [10., 0., 0.],
        kind,
        angle: if kind == FeatureKind::Boundary { 180. } else { angle },
        normal: (kind != FeatureKind::Boundary && length > 1e-9)
            .then(|| bisector.map(|axis| axis / length)),
    }
}

/// The selected fields at distance `d` from the crease, averaged along it.
fn evaluate(
    program: &Program,
    inputs: &Inputs,
    features: &[Feature],
    selection: &FieldSelection,
    count: usize,
    d: f64,
) -> Result<Vec<f64>, String> {
    let mut evaluator = program
        .evaluator_with_features(inputs, features)
        .map_err(|error| error.message)?;
    let mut sum = vec![0.; count];
    let mut values = vec![FieldValue::Scalar(0.); count];
    for x in ALONG {
        let world = [x, d, 0.];
        let sample = Sample {
            uv: [x, d],
            surface: [x, d],
            object: world,
            world,
            normal: [0., 0., 1.],
            footprint: FOOTPRINT,
            bounds_min: [-10., 0., -1.],
            bounds_max: [10., 10., 0.],
            ..Sample::default()
        };
        evaluator
            .evaluate_outputs(&sample, OutputSet::NONE, selection, &mut values)
            .map_err(|error| error.message)?;
        for (total, value) in sum.iter_mut().zip(&values) {
            let FieldValue::Scalar(value) = value else {
                return Err("A live argument must be scalar.".into());
            };
            *total += if value.is_finite() { *value } else { 0. };
        }
    }
    Ok(sum.into_iter().map(|total| total / ALONG.len() as f64).collect())
}

fn differs(a: &[f64], b: &[f64]) -> bool {
    a.iter()
        .zip(b)
        .any(|(a, b)| (a - b).abs() > 1e-5 * (1. + a.abs().max(b.abs())))
}

fn probe(i: usize) -> f64 {
    FARTHEST * (i as f64 / (PROBES - 1) as f64).powi(2)
}

/// Which creases change one field: the softest convex and concave angle, and open boundaries.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Kinds {
    convex: Option<f64>,
    concave: Option<f64>,
    boundary: bool,
}

impl Kinds {
    fn none(&self) -> bool {
        self.convex.is_none() && self.concave.is_none() && !self.boundary
    }
    fn list(&self) -> Vec<(FeatureKind, f64)> {
        let mut kinds = Vec::new();
        kinds.extend(self.convex.map(|angle| (FeatureKind::Convex, angle)));
        kinds.extend(self.concave.map(|angle| (FeatureKind::Concave, angle)));
        if self.boundary {
            kinds.push((FeatureKind::Boundary, 180.));
        }
        kinds
    }
    /// The crease a curve is read from: a right-angled convex edge where one counts.
    fn reference(&self) -> Feature {
        if self.convex.is_some() {
            synthetic(FeatureKind::Convex, 90f64.max(self.convex.unwrap_or(0.)))
        } else if self.boundary {
            synthetic(FeatureKind::Boundary, 180.)
        } else {
            synthetic(FeatureKind::Concave, 90f64.max(self.concave.unwrap_or(0.)))
        }
    }
}

/// The live fields as constants, or as curves over the crease distance where a crease changes
/// them, with the creases the mesh signal follows. One signal follows one set of creases, so
/// the fields that respond to the set most fields share become curves, each with its own reach;
/// the others keep their value far from any crease. Constants are those far values.
pub(crate) fn live_curves(
    program: &Program,
    inputs: &Inputs,
    fields: &[&str],
    selection: &FieldSelection,
) -> Result<(Vec<LiveArgument>, Option<CreaseResponse>), String> {
    let count = fields.len();
    let mut plain_cache = std::collections::BTreeMap::new();
    let mut plain = |d: f64| -> Result<Vec<f64>, String> {
        if let Some(values) = plain_cache.get(&d.to_bits()) {
            return Ok(Vec::clone(values));
        }
        let values = evaluate(program, inputs, &[], selection, count, d)?;
        plain_cache.insert(d.to_bits(), values.clone());
        Ok(values)
    };
    let far = plain(0.)?;
    let changed = |a: &[f64], b: &[f64], field: usize| differs(&a[field..=field], &b[field..=field]);
    // Which fields a crease changes within a centimetre of it.
    const NEAR: [f64; 5] = [0., 0.001, 0.003, 0.006, 0.01];
    let mut responds = |feature: Feature| -> Result<Vec<bool>, String> {
        let features = [feature];
        let mut any = vec![false; count];
        for d in NEAR {
            let with = evaluate(program, inputs, &features, selection, count, d)?;
            let without = plain(d)?;
            for (field, any) in any.iter_mut().enumerate() {
                *any |= changed(&with, &without, field);
            }
        }
        Ok(any)
    };
    let mut kinds = vec![
        Kinds {
            convex: None,
            concave: None,
            boundary: false,
        };
        count
    ];
    for (kind, angles) in [
        (FeatureKind::Convex, &ANGLES[..]),
        (FeatureKind::Concave, &ANGLES[..]),
        (FeatureKind::Boundary, &[180.][..]),
    ] {
        // Softest first: the first angle a field responds to is its threshold.
        for &angle in angles {
            let found = responds(synthetic(kind, angle))?;
            for (field, found) in found.into_iter().enumerate() {
                let entry = &mut kinds[field];
                let slot = match kind {
                    FeatureKind::Convex => &mut entry.convex,
                    FeatureKind::Concave => &mut entry.concave,
                    _ => {
                        entry.boundary |= found;
                        continue;
                    }
                };
                if found && slot.is_none() {
                    *slot = Some(angle);
                }
            }
        }
    }
    // The crease set most responding fields share.
    let mut groups: Vec<(Kinds, usize)> = Vec::new();
    for set in kinds.iter().filter(|set| !set.none()) {
        match groups.iter_mut().find(|(other, _)| other == set) {
            Some((_, members)) => *members += 1,
            None => groups.push((*set, 1)),
        }
    }
    let constants = |far: &[f64]| far.iter().map(|value| LiveArgument::Constant { value: *value }).collect();
    let Some((set, _)) = groups.into_iter().max_by_key(|(_, members)| *members) else {
        return Ok((constants(&far), None));
    };
    let features = [set.reference()];
    let mut probes = Vec::with_capacity(PROBES);
    for i in 0..PROBES {
        let d = probe(i);
        probes.push((
            d,
            evaluate(program, inputs, &features, selection, count, d)?,
            plain(d)?,
        ));
    }
    let mut arguments = constants(&far);
    let mut widest = 0f64;
    for field in (0..count).filter(|field| kinds[*field] == set) {
        let last = probes
            .iter()
            .rposition(|(_, with, without)| changed(with, without, field));
        let Some(last) = last else { continue };
        let reach = probes[(last + 1).min(PROBES - 1)].0.max(1e-4);
        let mut values = Vec::with_capacity(STEPS);
        for step in 0..STEPS {
            let d = reach * step as f64 / (STEPS - 1) as f64;
            values.push(evaluate(program, inputs, &features, selection, count, d)?[field]);
        }
        widest = widest.max(reach);
        arguments[field] = LiveArgument::Curve {
            signal: CREASE_DISTANCE.into(),
            reach,
            values,
        };
    }
    if widest == 0. {
        return Ok((arguments, None));
    }
    Ok((
        arguments,
        Some(CreaseResponse {
            kinds: set.list(),
            reach: widest,
        }),
    ))
}

/// Whether a contact runs along the crease, burying it.
fn buried(feature: &Feature, contacts: &[&Feature]) -> bool {
    let along = sub(feature.end, feature.start);
    let length = dot(along, along).sqrt();
    if length < 1e-9 {
        return true;
    }
    let direction = along.map(|axis| axis / length);
    let offset = |p: V3| {
        let relative = sub(p, feature.start);
        let t = dot(relative, direction);
        let off = sub(relative, direction.map(|axis| axis * t));
        (t, dot(off, off).sqrt())
    };
    contacts.iter().any(|contact| {
        let (a, a_off) = offset(contact.start);
        let (b, b_off) = offset(contact.end);
        let overlap = a.max(b).min(length) - a.min(b).max(0.);
        a_off < 0.01 && b_off < 0.01 && overlap > 0.5 * length
    })
}

/// Per corner of each triangle of `positions` (three corners per triangle, as tile meshes are
/// laid out), the in-plane distance to up to three crease lines that count. A line is used only
/// by a triangle it does not cross and that lies beside its segment.
pub(crate) fn crease_attribute(
    positions: &[V3],
    features: &[Feature],
    response: &CreaseResponse,
) -> VertexAttribute {
    let contacts: Vec<&Feature> = features
        .iter()
        .filter(|feature| feature.kind == FeatureKind::Contact)
        .collect();
    let creases: Vec<&Feature> = features
        .iter()
        .filter(|feature| response.counts(feature) && !buried(feature, &contacts))
        .collect();
    let reach = response.reach;
    let mut values = Vec::with_capacity(positions.len() * 3);
    for corners in positions.chunks_exact(3) {
        let face = cross(sub(corners[1], corners[0]), sub(corners[2], corners[0]));
        let area = dot(face, face).sqrt();
        let mut chosen: Vec<(f64, [f64; 3])> = Vec::new();
        if area > 1e-12 {
            let normal = face.map(|axis| axis / area);
            for crease in &creases {
                let in_plane = [crease.start, crease.end]
                    .iter()
                    .all(|end| dot(sub(*end, corners[0]), normal).abs() < 1e-4);
                if !in_plane {
                    continue;
                }
                let along = sub(crease.end, crease.start);
                let length = dot(along, along).sqrt();
                if length < 1e-9 {
                    continue;
                }
                let direction = along.map(|axis| axis / length);
                // In the face's plane, across the line toward the face.
                let across = cross(normal, direction);
                let mut distances: [f64; 3] =
                    std::array::from_fn(|i| dot(sub(corners[i], crease.start), across));
                if distances.iter().sum::<f64>() < 0. {
                    distances = distances.map(|d| -d);
                }
                if distances.iter().any(|d| *d < -1e-6) {
                    continue;
                }
                let nearest = distances.iter().copied().fold(f64::INFINITY, f64::min);
                if nearest > reach {
                    continue;
                }
                let spans = corners.iter().map(|corner| dot(sub(*corner, crease.start), direction));
                let (low, high) = spans.fold((f64::INFINITY, f64::NEG_INFINITY), |(low, high), t| {
                    (low.min(t), high.max(t))
                });
                if high < -1e-6 || low > length + 1e-6 {
                    continue;
                }
                chosen.push((nearest, distances.map(|d| d.max(0.))));
            }
        }
        chosen.sort_by(|a, b| a.0.total_cmp(&b.0));
        for corner in 0..3 {
            for slot in 0..3 {
                values.push(
                    chosen
                        .get(slot)
                        .map_or(NO_CREASE, |(_, distances)| distances[corner] as f32),
                );
            }
        }
    }
    VertexAttribute {
        components: 3,
        values: values.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn response() -> CreaseResponse {
        CreaseResponse {
            kinds: vec![(FeatureKind::Convex, 35.)],
            reach: 0.1,
        }
    }

    fn crease(start: V3, end: V3, kind: FeatureKind, angle: f64) -> Feature {
        Feature {
            start,
            end,
            kind,
            angle,
            normal: None,
        }
    }

    // The unit square's top face, as two triangles, with a convex crease along y = 0.
    fn square() -> Vec<V3> {
        vec![
            [0., 0., 0.],
            [1., 0., 0.],
            [1., 1., 0.],
            [0., 0., 0.],
            [1., 1., 0.],
            [0., 1., 0.],
        ]
    }

    fn nearest(attribute: &VertexAttribute, corner: usize) -> f32 {
        attribute.row(corner).iter().copied().fold(f32::INFINITY, f32::min)
    }

    #[test]
    fn corners_hold_their_distance_to_a_crease_that_counts() {
        let edge = crease([0., 0., 0.], [1., 0., 0.], FeatureKind::Convex, 90.);
        let attribute = crease_attribute(&square(), &[edge], &response());
        assert_eq!(attribute.components, 3);
        // Both triangles touch the crease's line: corners on it read zero, those a meter away
        // read one, and the interpolated value is the true distance.
        for (corner, position) in square().iter().enumerate() {
            assert!((nearest(&attribute, corner) - position[1] as f32).abs() < 1e-6);
        }
    }

    #[test]
    fn soft_buried_and_far_creases_leave_no_signal() {
        let soft = crease([0., 0., 0.], [1., 0., 0.], FeatureKind::Convex, 20.);
        let edge = crease([0., 0., 0.], [1., 0., 0.], FeatureKind::Convex, 90.);
        let contact = crease([0., 0., 0.], [1., 0., 0.], FeatureKind::Contact, 0.);
        // Out of the face's plane: a crease of some other face.
        let other = crease([0., 0., 1.], [1., 0., 1.], FeatureKind::Convex, 90.);
        for features in [vec![soft], vec![edge, contact], vec![other]] {
            let attribute = crease_attribute(&square(), &features, &response());
            assert!((0..6).all(|corner| nearest(&attribute, corner) == NO_CREASE));
        }
    }

    #[test]
    fn a_crease_line_beside_the_triangle_but_past_its_segment_is_not_used() {
        // The crease runs from x = 2 to 3 on the line y = 0: the square lies beside the line
        // but not beside the segment.
        let edge = crease([2., 0., 0.], [3., 0., 0.], FeatureKind::Convex, 90.);
        let attribute = crease_attribute(&square(), &[edge], &response());
        assert!((0..6).all(|corner| nearest(&attribute, corner) == NO_CREASE));
    }

}
