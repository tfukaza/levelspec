//! Planar material coordinates with a seed phase for repeating brushed finishes.
use superspec_geometry::{
    V3,
    math::{cross, dot, scale, sub},
};

/// Project a polygon onto a tangent frame oriented by its outward normal hint.
pub(crate) fn coordinates(points: &[V3], hint: V3, repeat: f64, phase: [f64; 2]) -> Vec<[f64; 2]> {
    let mut normal = [0.; 3];
    for i in 1..points.len().saturating_sub(1) {
        normal = cross(sub(points[i], points[0]), sub(points[i + 1], points[0]));
        if dot(normal, normal) > 1e-18 {
            break;
        }
    }
    if dot(normal, hint) < 0. {
        normal = scale(normal, -1.);
    }
    let normalize = |v| {
        let length = dot(v, v).sqrt();
        scale(v, 1. / if length == 0. { 1. } else { length })
    };
    normal = normalize(normal);
    let tangent = if normal[0].abs() < 0.9 {
        [1., 0., 0.]
    } else {
        [0., 1., 0.]
    };
    let tangent = normalize(sub(tangent, scale(normal, dot(tangent, normal))));
    let across = cross(normal, tangent);
    points
        .iter()
        .map(|p| {
            [
                dot(*p, tangent) * repeat + phase[0],
                dot(*p, across) * repeat + phase[1],
            ]
        })
        .collect()
}
