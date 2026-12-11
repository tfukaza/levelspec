//! A pour can continue around the inside of a traffic bend while its equipment keeps a straight datum.
use super::*;
use superspec_geometry::clipping::union_profiles;

pub(super) struct Shoulder {
    area: Plot,
    // Tangential survey station; the last 2.6 metres before this nose carry clearance paint.
    extent: f64,
    direction: f64,
    depths: (f64, f64),
}

impl Shoulder {
    pub(super) fn hatch(&self, f: Front, paint: &mut Lines) {
        let (near, far) = self.depths;
        let strip = 2.6;
        let inner = self.extent - self.direction * strip;
        let mut depth = (near / 0.82).floor() * 0.82 - strip;
        while depth < far {
            paint.stroke(
                &self.area,
                f.at(inner, depth),
                f.at(self.extent, depth + strip),
                0.14,
            );
            depth += 0.82;
        }
    }
}

pub(super) fn fit(
    floor: &Floor<'_>,
    f: Front,
    from: f64,
    to: f64,
    road: Option<&Road>,
    mut plot: Plot,
) -> (Plot, Vec<Shoulder>) {
    let mut shoulders = Vec::new();
    let Some(road) = road.filter(|r| r.points().len() > 2) else {
        return (plot, shoulders);
    };
    let uv = |p| {
        [
            dot(sub(p, f.start), f.axis),
            dot(sub(p, f.start), normal(f.axis)),
        ]
    };
    let edges: Vec<_> = [&road.left, &road.right]
        .into_iter()
        .flat_map(|line| line.windows(2).map(|p| (uv(p[0]), uv(p[1]))))
        .collect();
    let [low, high] = plot[0]
        .iter()
        .copied()
        .map(uv)
        .fold([f64::INFINITY, f64::NEG_INFINITY], |[lo, hi], p| {
            [lo.min(p[1]), hi.max(p[1])]
        });
    let reach = (floor.source.number("path-width", 6.) * 2.2).clamp(4., 15.);
    let steps = ((high - low) / 0.64).ceil().clamp(2., 96.) as usize;
    for (dir, end) in [(-1., from), (1., to)] {
        // Only connect to the side of a curve that turns back around the work row.
        // An unrelated remote lane, or the straight along its front, cannot trigger a new pour.
        let base = end - dir * 1.5;
        let curb: Vec<_> = edges
            .iter()
            .filter(|(p, q)| {
                let a = dir * (p[0] - base);
                let b = dir * (q[0] - base);
                a.max(b) > 0.
                    && a.min(b) < reach + 1.5
                    && p[1].max(q[1]) > low
                    && p[1].min(q[1]) < high
            })
            .collect();
        if !curb
            .iter()
            .any(|(p, q)| (q[1] - p[1]).abs() > 0.85 * (q[0] - p[0]).abs())
        {
            continue;
        }
        let mut stations: Vec<_> = (0..=steps)
            .map(|i| low + (high - low) * i as f64 / steps as f64)
            .collect();
        stations.extend(
            curb.iter()
                .flat_map(|(p, q)| [*p, *q])
                .filter(|p| (p[0] - end).abs() < reach + 1. && p[1] > low && p[1] < high)
                .map(|p| p[1]),
        );
        stations.sort_by(f64::total_cmp);
        stations.dedup_by(|a, b| (*a - *b).abs() < 0.006);
        let mut turns = 0;
        let mut outline = Vec::new();
        let mut max_depth = 0.0f64;
        for &y in &stations {
            let mut nearest = reach + 1.5;
            let mut returning = false;
            for (p, q) in &curb {
                if (p[1] > y) == (q[1] > y) {
                    continue;
                }
                let dy = q[1] - p[1];
                let dx = q[0] - p[0];
                let x = p[0] + (y - p[1]) * dx / dy;
                let distance = dir * (x - base);
                if distance > 0. && distance < nearest {
                    nearest = distance;
                    returning = dy.abs() > 0.85 * dx.abs();
                }
            }
            if (nearest - (reach + 1.5)).abs() < 1e-6 {
                nearest = 0.;
            }
            turns += usize::from(returning && nearest > 1.6);
            max_depth = max_depth.max(nearest);
            outline.push(f.at(base + dir * (nearest + 0.02), y));
        }
        if turns < 3 || max_depth < 2.8 {
            continue;
        }
        outline.extend([f.at(base, high), f.at(base, low)]);
        if area(&outline) < 0. {
            outline.reverse();
        }
        for extension in floor.cuts(&outline) {
            let overlap: f64 = intersect_profile(&plot, &extension[0])
                .iter()
                .map(surface_area)
                .sum();
            if overlap < 1. {
                continue;
            }
            let merged = union_profiles(&plot, &extension);
            if merged.len() != 1 {
                continue;
            }
            let added = surface_area(&merged[0]) - surface_area(&plot);
            if added < 2.5 || added > surface_area(&plot) * 0.75 {
                continue;
            }
            for region in difference_profile(&extension, &plot)
                .into_iter()
                .filter(|p| surface_area(p) > 3.)
            {
                let extent = dir
                    * region[0]
                        .iter()
                        .map(|&p| dir * uv(p)[0])
                        .fold(f64::NEG_INFINITY, f64::max);
                shoulders.push(Shoulder {
                    area: region,
                    extent,
                    direction: dir,
                    depths: (low, high),
                });
            }
            plot = merged.into_iter().next().unwrap();
            break;
        }
    }
    (plot, shoulders)
}
