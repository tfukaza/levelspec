//! Export axis-aligned game brushes from the canonical authored collision mesh.

use crate::itemspec::definition::{ItemGeometry, ItemMesh};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use superspec_geometry::V3;

// Window planes retain their 10-micrometre survey grid. The bearing uses finer
// stations and delivers 0.1 mm bounds, in the same coordinates as the boxes.
const WINDOW_SCALE: f64 = 100_000.;
const BEARING_SCALE: f64 = 1_000_000.;
const MAX_SURVEY_TESTS: usize = 24_000_000;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Brush {
    min_x: f64,
    max_x: f64,
    min_y: f64,
    max_y: f64,
    min_z: f64,
    max_z: f64,
}

impl Brush {
    fn from_z_up(lo: V3, hi: V3) -> Self {
        Self {
            min_x: lo[0],
            max_x: hi[0],
            min_y: lo[2],
            max_y: hi[2],
            min_z: -hi[1],
            max_z: -lo[1],
        }
    }
}

fn snap(value: f64, scale: f64) -> f64 {
    (value * scale).round_ties_even() / scale
}

fn bounds(points: impl Iterator<Item = V3>) -> Result<[V3; 2], String> {
    let mut low = [f64::INFINITY; 3];
    let mut high = [f64::NEG_INFINITY; 3];
    for point in points {
        for axis in 0..3 {
            low[axis] = low[axis].min(point[axis]);
            high[axis] = high[axis].max(point[axis]);
        }
    }
    if low.into_iter().chain(high).all(f64::is_finite) {
        Ok([low, high])
    } else {
        Err("Missing or invalid masonry collision positions.".into())
    }
}

// The native collision GLB keeps Z-up positions in its accessors and declares
// its wire orientation at the scene root. Undo ItemSpec's local axis remap to
// read the exporter-authored accessors independently of their parent node.
fn raw_position([x, y, z]: V3) -> V3 {
    [x, z, -y]
}

struct WindowFace {
    x: i64,
    yz: [[f64; 2]; 3],
}

fn cross([ax, ay]: [f64; 2], [bx, by]: [f64; 2], [px, py]: [f64; 2]) -> f64 {
    (bx - ax) * (py - ay) - (by - ay) * (px - ax)
}

fn window(parts: &[&ItemMesh], cancelled: &dyn Fn() -> bool) -> Result<Vec<Brush>, String> {
    let mut ends_y = BTreeSet::new();
    let mut ends_z = BTreeSet::new();
    let mut faces = Vec::new();
    for part in parts {
        if part
            .positions
            .iter()
            .flatten()
            .any(|v| (v * WINDOW_SCALE).abs() >= i64::MAX as f64)
        {
            return Err("Arcade window positions exceed the integer survey grid.".into());
        }
        let points: Vec<_> = part
            .positions
            .iter()
            .map(|&point| {
                raw_position(point).map(|value| (value * WINDOW_SCALE).round_ties_even() as i64)
            })
            .collect();
        for &[a, b, c] in part.indices.as_chunks::<3>().0 {
            let [a, b, c] = [a, b, c].map(|i| points[i as usize]);
            if !(0..3).any(|axis| a[axis] == b[axis] && a[axis] == c[axis]) {
                return Err("Arcade window collision contains an oblique face.".into());
            }
            if a[0] == b[0] && a[0] == c[0] {
                let yz = [a, b, c].map(|[_, y, z]| {
                    ends_y.insert(y);
                    ends_z.insert(z);
                    [y as f64 / WINDOW_SCALE, z as f64 / WINDOW_SCALE]
                });
                faces.push(WindowFace { x: a[0], yz });
            }
        }
    }
    let stations = |set: BTreeSet<i64>| {
        set.into_iter()
            .map(|v| v as f64 / WINDOW_SCALE)
            .collect::<Vec<_>>()
    };
    let ends_y = stations(ends_y);
    let ends_z = stations(ends_z);
    if ends_y
        .len()
        .saturating_mul(ends_z.len())
        .saturating_mul(faces.len())
        > MAX_SURVEY_TESTS
    {
        return Err("Arcade window collision exceeds its brush survey allowance.".into());
    }
    let mut brushes: Vec<Brush> = Vec::new();
    for slab in ends_z.windows(2) {
        if cancelled() {
            return Err("Masonry brush survey cancelled.".into());
        }
        let [z0, z1] = [slab[0], slab[1]];
        let mut row: BTreeMap<[i64; 2], usize> = BTreeMap::new();
        for cell in ends_y.windows(2) {
            let [y0, y1] = [cell[0], cell[1]];
            // Probe inside each exact vertex interval, away from the triangle diagonals.
            let point = [y0 + (y1 - y0) * 0.381966, z0 + (z1 - z0) * 0.533687];
            let mut crossings = BTreeMap::<i64, i32>::new();
            for &WindowFace { x, yz: [a, b, c] } in &faces {
                let signs = [cross(a, b, point), cross(b, c, point), cross(c, a, point)];
                if signs.iter().all(|&s| s > 0.) || signs.iter().all(|&s| s < 0.) {
                    *crossings.entry(x).or_default() += if signs[0] > 0. { 1 } else { -1 };
                }
            }
            let mut winding = 0;
            let mut start = 0;
            let mut active = BTreeMap::new();
            for (x, change) in crossings.into_iter().filter(|&(_, change)| change != 0) {
                if winding == 0 {
                    start = x;
                }
                winding += change;
                if winding == 0 {
                    let key = [start, x];
                    let index = row.get(&key).copied().unwrap_or_else(|| {
                        let index = brushes.len();
                        brushes.push(Brush::from_z_up(
                            [start as f64 / WINDOW_SCALE, y0, z0],
                            [x as f64 / WINDOW_SCALE, y1, z1],
                        ));
                        index
                    });
                    brushes[index].min_z = -y1;
                    active.insert(key, index);
                }
            }
            if winding != 0 {
                return Err("Arcade window collision is not a closed solid.".into());
            }
            row = active;
        }
    }
    if brushes.is_empty() {
        return Err("No occupied cells in the arcade window collision.".into());
    }
    Ok(brushes)
}

fn bearing(parts: &[&ItemMesh], cancelled: &dyn Fn() -> bool) -> Result<Vec<Brush>, String> {
    let mut points = Vec::new();
    let mut edges = Vec::new();
    for part in parts {
        let offset = points.len();
        points.extend(part.positions.iter().copied().map(raw_position));
        for &[a, b, c] in part.indices.as_chunks::<3>().0 {
            let [a, b, c] = [a, b, c].map(|index| offset + index as usize);
            edges.extend([[a, b], [b, c], [c, a]]);
        }
    }
    let [lo, hi] = bounds(points.iter().copied())?;
    let axis = usize::from(hi[1] - lo[1] > hi[0] - lo[0]);
    let mut stations: Vec<_> = points
        .iter()
        .map(|p| snap(p[axis], BEARING_SCALE))
        .collect();
    stations.sort_unstable_by(f64::total_cmp);
    stations.dedup();
    let max_slices = MAX_SURVEY_TESTS / (points.len() + edges.len());
    let mut cuts = Vec::new();
    // Use the actual profile corners, with additional cuts at at most 30 mm.
    for strip in stations.windows(2) {
        let [start, end] = [strip[0], strip[1]];
        let pieces = ((end - start) / 0.030).ceil() as usize;
        if cuts.len().saturating_add(pieces) > max_slices {
            return Err("Bearing collision exceeds its brush survey allowance.".into());
        }
        cuts.extend((0..pieces).map(|i| start + (end - start) * i as f64 / pieces as f64));
    }
    cuts.push(*stations.last().ok_or("Missing bearing profile stations.")?);
    let mut brushes = Vec::new();
    let mut samples = Vec::new();
    for strip in cuts.windows(2) {
        if cancelled() {
            return Err("Masonry brush survey cancelled.".into());
        }
        let [start, end] = [strip[0], strip[1]];
        samples.clear();
        samples.extend(
            points
                .iter()
                .copied()
                .filter(|p| (start - 0.000001..=end + 0.000001).contains(&p[axis])),
        );
        for &[a, b] in &edges {
            let [a, b] = [points[a], points[b]];
            let delta = b[axis] - a[axis];
            if delta.abs() >= 1e-9 {
                for cut in [start, end] {
                    let t = (cut - a[axis]) / delta;
                    if (0. ..=1.).contains(&t) {
                        samples.push(std::array::from_fn(|axis| {
                            a[axis] + (b[axis] - a[axis]) * t
                        }));
                    }
                }
            }
        }
        if samples.is_empty() {
            continue;
        }
        let [lo, hi] = bounds(samples.iter().copied())?;
        let [mut lo, mut hi] = [lo, hi].map(|point| point.map(|v| snap(v, 10_000.)));
        lo[axis] = snap(start, 10_000.);
        hi[axis] = snap(end, 10_000.);
        if (0..3).all(|i| lo[i] < hi[i]) {
            brushes.push(Brush::from_z_up(lo, hi));
        }
    }
    Ok(brushes)
}

pub(crate) fn export(
    geometry: &ItemGeometry,
    cancelled: &dyn Fn() -> bool,
) -> Result<String, String> {
    let mut brushes = Vec::new();
    for node in &geometry.nodes {
        let Some(owner) = node
            .extras
            .as_ref()
            .and_then(|extras| extras["objectId"].as_str())
            .filter(|owner| owner.starts_with("masonry-"))
        else {
            continue;
        };
        if cancelled() {
            return Err("Masonry brush survey cancelled.".into());
        }
        let parts: Vec<_> = node
            .meshes
            .iter()
            .map(|&index| &geometry.meshes[index])
            .collect();
        let result = if owner.starts_with("masonry-bearing-") {
            bearing(&parts, cancelled)
        } else if owner.starts_with("masonry-arcade-window-") {
            window(&parts, cancelled)
        } else if let [part] = parts.as_slice() {
            bounds(part.positions.iter().copied().map(raw_position)).map(|[lo, hi]| {
                let [lo, hi] = [lo, hi].map(|point| point.map(|v| snap(v, 1000.)));
                vec![Brush::from_z_up(lo, hi)]
            })
        } else {
            Err("An orthogonal masonry box must have one collision primitive.".into())
        };
        brushes.extend(result.map_err(|error| format!("{owner}: {error}"))?);
    }
    if brushes.is_empty() {
        return Err("No native masonry colliders.".into());
    }
    serde_json::to_string(&brushes).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests;
