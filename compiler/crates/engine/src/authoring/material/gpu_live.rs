use super::super::{Atlas, Program, encode::live_varies};
use crate::materialspec::program::{Evaluator, FieldValue, OutputSet};
#[cfg(test)]
#[path = "gpu_live/tests.rs"]
mod tests;

pub(super) fn scalar(value: &FieldValue) -> f64 {
    match value {
        FieldValue::Scalar(v) => *v,
        FieldValue::Bool(v) => f64::from(*v),
        FieldValue::Vec2(v) => v[0],
        FieldValue::Vec3(v) => v[0],
    }
}

/// Two distinct full-precision covered samples certify that a native lane must
/// be a texture. Ambiguous lanes are handled by the canonical CPU row evaluator.
pub(super) fn confirmed_texture(
    program: &Program,
    evaluator: &mut Evaluator<'_>,
    atlas: &Atlas,
    name: &str,
    values: &[f64],
) -> bool {
    let mut low = (f64::INFINITY, 0);
    let mut high = (f64::NEG_INFINITY, 0);
    for (i, &v) in values.iter().enumerate() {
        if v < low.0 {
            low = (v, i);
        }
        if v > high.0 {
            high = (v, i);
        }
    }
    // f32 may collapse two distinct CPU values to the same byte-scale range.
    if !low.0.is_finite() || high.0 - low.0 <= 1e-6 * (1. + high.0.abs()) {
        return false;
    }
    let Ok(selection) = program.select_fields(&[name]) else {
        return false;
    };
    let mut reference = [0.; 2];
    for (value, index) in reference.iter_mut().zip([low.1, high.1]) {
        let (x, y) = (index % atlas.width, index / atlas.width);
        let Some(chart) = atlas
            .charts
            .iter()
            .find(|c| x >= c.x && y >= c.y && x < c.x + c.width && y < c.y + c.height)
        else {
            return false;
        };
        let (tri, u, v) = atlas.texel(chart, x - chart.x, y - chart.y);
        let Ok(sample) = atlas.sample(tri, u, v) else {
            return false;
        };
        let mut result = [FieldValue::Scalar(0.)];
        if evaluator
            .evaluate_outputs(&sample, OutputSet::NONE, &selection, &mut result)
            .is_err()
        {
            return false;
        }
        *value = scalar(&result[0]);
    }
    live_varies(
        reference[0].min(reference[1]),
        reference[0].max(reference[1]),
    )
}
