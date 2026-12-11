use super::{Bounds, GrowthPath, PathPoint, Site, UP};
use superspec_geometry::{V3, math::scale};

fn mix(a: PathPoint, b: PathPoint, t: f64) -> PathPoint {
    let interpolate = |a: V3, b: V3| std::array::from_fn(|i| a[i] + (b[i] - a[i]) * t);
    PathPoint {
        p: interpolate(a.p, b.p),
        n: interpolate(a.n, b.n),
    }
}

/// Round bends while retaining the tangent points on both coping edges.
fn round<const N: usize>(points: [PathPoint; N]) -> Vec<PathPoint> {
    let mut result = Vec::with_capacity((N - 2) * 3 + 2);
    result.push(points[0]);
    for window in points.windows(3) {
        let [prev, at, after] = [window[0], window[1], window[2]];
        let a = mix(at, prev, 0.24);
        let b = mix(at, after, 0.24);
        result.extend([a, mix(mix(a, at, 0.5), mix(at, b, 0.5), 0.5), b]);
    }
    result.push(points[N - 1]);
    result
}

pub(super) fn over_coping(body: &Bounds, cap: &Bounds, bed: &Bounds, axis: usize) -> Option<Site> {
    let side = if body.midpoint(axis) < bed.midpoint(axis) {
        -1.
    } else {
        1.
    };
    let (outer, inner, soil, body_face) = if side < 0. {
        (cap.lo[axis], cap.hi[axis], bed.lo[axis], body.lo[axis])
    } else {
        (cap.hi[axis], cap.lo[axis], bed.hi[axis], body.hi[axis])
    };
    let soil_setback = (inner - soil) * side;
    if !(-0.035..=0.33).contains(&soil_setback)
        || cap.lo[2] - bed.lo[2] > 0.72
        || cap.lo[2] <= bed.lo[2]
        || (body.hi[2] - cap.lo[2]).abs() > 0.01
    {
        return None;
    }
    let other = 1 - axis;
    let span = cap.span(other);
    let mut n = [0.; 3];
    n[axis] = side;
    let inside = scale(n, -1.);
    let stations = if span > 2. {
        &[(0.26, 1., 0.59), (0.69, -1., 0.47)][..]
    } else {
        &[(0.4, 1., 0.46)][..]
    };
    let mut paths = Vec::new();
    for &(fraction, d, length) in stations {
        let t = cap.lo[other] + span * fraction;
        if t < bed.lo[other] + 0.2 || t > bed.hi[other] - 0.2 {
            continue;
        }
        let h = cap.hi[2];
        let base = bed.lo[2];
        let point = |across, sweep: f64, z, n| {
            let mut p = [0., 0., z];
            p[axis] = across;
            p[other] = t + sweep * d;
            PathPoint { p, n }
        };
        let face = |across, sweep, below, normal| point(across, sweep, h - below, normal);
        let wall = |across, sweep, below| face(across, sweep, below, n);
        let trunk = round([
            point(soil - 0.15 * side, -0.12, base + 0.004, UP),
            point(soil - 0.035 * side, -0.1, base + 0.025, inside),
            point(soil - 0.012 * side, -0.06, base + 0.14, inside),
            point(soil + 0.006 * side, -0.05, base + 0.147, UP),
            point(inner - 0.012 * side, 0.045, base + 0.147, inside),
            face(inner - 0.01 * side, 0.1, 0.12, inside),
            face(inner - 0.011 * side, 0.135, 0.007, inside),
            face(inner - 0.006 * side, 0.14, -0.006, UP),
            face(inner + 0.014 * side, 0.15, -0.006, UP),
            face((inner + outer) / 2., 0.245, -0.0065, UP),
            face(outer - 0.045 * side, 0.3, -0.006, UP),
            face(outer - 0.001 * side, 0.308, -0.006, UP),
            wall(outer + 0.007 * side, 0.312, 0.002),
            wall(outer + 0.008 * side, 0.315, 0.025),
            wall(outer + 0.006 * side, 0.3, h - cap.lo[2] - 0.002),
            wall(outer + 0.007 * side, 0.296, h - cap.lo[2] + 0.012),
            wall(body_face + 0.012 * side, 0.26, h - cap.lo[2] + 0.025),
            wall(body_face + 0.01 * side, 0.236, 0.155),
            wall(body_face + 0.008 * side, 0.215, 0.235),
            wall(body_face + 0.012 * side, 0.224, 0.3),
            wall(body_face + 0.016 * side, 0.27, length * 0.74),
            wall(body_face + 0.025 * side, 0.29, length * 0.86),
            wall(body_face + 0.033 * side, 0.262, length),
        ]);
        let anchor = |i: usize| trunk[1 + (i - 1) * 3 + 1];
        let lateral = GrowthPath::shoot(
            0.0044,
            0.75,
            "shoot",
            round([
                anchor(17),
                wall(body_face + 0.012 * side, 0.13, 0.164),
                wall(body_face + 0.01 * side, 0.046, 0.186),
                wall(body_face + 0.011 * side, -0.018, 0.238),
                wall(body_face + 0.014 * side, -0.032, 0.3),
                wall(body_face + 0.02 * side, -0.066, 0.352),
                wall(body_face + 0.027 * side, -0.051, 0.406),
            ]),
        );
        let lip = GrowthPath::shoot(
            0.0041,
            0.68,
            "shoot",
            round([
                anchor(10),
                face(outer - 0.035 * side, 0.42, -0.005, UP),
                face(outer - 0.006 * side, 0.51, -0.005, UP),
                face(outer + 0.007 * side, 0.538, -0.004, UP),
                wall(outer + 0.009 * side, 0.551, 0.022),
                wall(outer + 0.008 * side, 0.572, h - cap.lo[2] + 0.009),
                wall(body_face + 0.012 * side, 0.577, h - cap.lo[2] + 0.027),
                wall(body_face + 0.018 * side, 0.594, 0.17),
                wall(body_face + 0.024 * side, 0.574, 0.238),
            ]),
        );
        // Basal shoots share this root and reach the skylight from inside the bed.
        let root = trunk[0];
        let crown = |offset, height, reach: f64| {
            let soil_point = |inset, sweep, z| point(soil - side * inset, sweep, z, n);
            let tip = h + height;
            let z0 = base + 0.004;
            GrowthPath::shoot(
                0.0058,
                0.84,
                "crown",
                round([
                    root,
                    soil_point(0.148, -0.12 + offset * 0.12, z0 + 0.08),
                    soil_point(0.11, -0.12 + offset * 0.36, z0 + (tip - z0) * 0.4),
                    soil_point(0.083, -0.12 + offset * 0.61, z0 + (tip - z0) * 0.67),
                    soil_point(reach * 0.7, -0.12 + offset * 0.83, tip - 0.055),
                    soil_point(reach, -0.12 + offset, tip),
                ]),
            )
        };
        paths.extend([
            GrowthPath::shoot(0.007, 0.95, "root", trunk),
            lateral,
            lip,
            crown(-0.19, 0.084, 0.15),
            crown(0.125, 0.116, 0.028),
            crown(0.285, 0.045, 0.085),
        ]);
    }
    if paths.is_empty() {
        return None;
    }
    Some(Site {
        id: format!("trailing-{}", body.id.as_ref()?),
        seed: if axis == 0 { 145 } else { 293 },
        paths,
        outward: Some(n),
        axis: Some(axis),
        coping: Some(cap.clone()),
        body: Some(body.clone()),
    })
}
