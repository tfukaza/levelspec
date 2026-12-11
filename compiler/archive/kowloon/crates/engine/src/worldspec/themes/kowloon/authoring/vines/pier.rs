use super::{Bounds, GrowthPath, PathPoint, Site};
use superspec_geometry::{V3, math::sin};

fn line(points: impl IntoIterator<Item = V3>, n: V3) -> Vec<PathPoint> {
    points.into_iter().map(|p| PathPoint { p, n }).collect()
}

fn fork<const N: usize>(origin: V3, points: [V3; N]) -> impl Iterator<Item = V3> {
    std::iter::once(origin).chain(points)
}

fn growth(post: &LocalBounds<'_>, beam: &LocalBounds<'_>) -> Site {
    let x = post.hi[0] + 0.017;
    let y = post.lo[1];
    let z = post.lo[2];
    let top = beam.hi[2] - 0.18;
    let bx = beam.hi[0] + 0.015;
    let east = [1., 0., 0.];
    let mut climb = vec![
        [x + 0.087, y + 0.28, z + 0.012],
        [x + 0.018, y + 0.25, z + 0.045],
        [x, y + 0.22, z + 0.12],
    ];
    let offsets = [
        0.32, 0.38, 0.29, 0.18, 0.22, 0.35, 0.29, 0.12, 0.17, 0.24, 0.18, 0.1, 0.04,
    ];
    for (i, offset) in offsets.iter().enumerate() {
        climb.push([
            x + 0.005 * sin((i * 2) as f64),
            y + offset,
            z + 0.15 + ((top - z - 0.15) * (i + 1) as f64) / offsets.len() as f64,
        ]);
    }
    climb.extend([[x, y - 0.018, top + 0.015], [bx, y - 0.06, top + 0.025]]);
    let reach = 3.35_f64.min(y - beam.lo[1] - 0.2);
    for i in 1..=15 {
        let i = f64::from(i);
        climb.push([
            bx,
            y - 0.06 - (reach * i) / 15.,
            top + 0.073 * sin(i * 0.64) - 0.026 * sin(i * 1.6),
        ]);
    }
    let paths = vec![
        GrowthPath::new(0.017, 1., line(climb.iter().copied(), east)),
        GrowthPath::new(
            0.011,
            0.72,
            line(
                [
                    climb[0],
                    [x + 0.021, y + 0.31, z + 0.038],
                    [x, y + 0.34, z + 0.09],
                    [x, y + 0.31, z + 0.21],
                    [x, y + 0.23, z + 0.3],
                    [x, y + 0.14, z + 0.37],
                    [x, y + 0.08, z + 0.47],
                    [x, y + 0.1, z + 0.56],
                    [x, y + 0.055, z + 0.64],
                    [x, y + 0.028, z + 0.69],
                ],
                east,
            ),
        ),
        GrowthPath::new(
            0.008,
            0.48,
            line(
                [
                    climb[1],
                    [x + 0.044, y + 0.18, z + 0.019],
                    [x + 0.038, y + 0.1, z + 0.011],
                    [x + 0.072, y + 0.02, z + 0.01],
                    [x + 0.084, y - 0.02, z + 0.008],
                ],
                [0., 0., 1.],
            ),
        ),
        GrowthPath::new(
            0.006,
            0.55,
            line(
                [
                    climb[4],
                    [x, y + 0.38, z + 0.55],
                    [x, y + 0.42, z + 0.62],
                    [x, y + 0.4, z + 0.73],
                    [x, y + 0.34, z + 0.82],
                    [x, y + 0.35, z + 0.9],
                ],
                east,
            ),
        ),
        GrowthPath::new(
            0.008,
            0.64,
            line(
                [
                    climb[9],
                    [x, y + 0.17, top - 0.86],
                    [x, y + 0.09, top - 0.73],
                    [x, y - 0.013, top - 0.67],
                ],
                east,
            )
            .into_iter()
            .chain(line(
                [
                    [x - 0.055, y - 0.016, top - 0.58],
                    [x - 0.14, y - 0.016, top - 0.49],
                    [x - 0.16, y - 0.017, top - 0.34],
                    [x - 0.21, y - 0.016, top - 0.27],
                    [x - 0.29, y - 0.016, top - 0.21],
                    [x - 0.31, y - 0.015, top - 0.13],
                ],
                [0., -1., 0.],
            ))
            .collect(),
        ),
        GrowthPath::new(
            0.006,
            0.69,
            line(
                [
                    climb[10],
                    [x, y + 0.1, top - 0.59],
                    [x, y + 0.14, top - 0.42],
                    [x, y + 0.28, top - 0.34],
                    [x, y + 0.32, top - 0.26],
                    [x, y + 0.3, top - 0.18],
                    [x, y + 0.36, top - 0.1],
                    [x, y + 0.42, top - 0.062],
                ],
                east,
            ),
        ),
        GrowthPath::new(
            0.004,
            0.5,
            line(
                [
                    climb[17],
                    [bx, y - 0.18, top - 0.056],
                    [bx, y - 0.27, top - 0.106],
                    [bx, y - 0.34, top - 0.17],
                    [bx, y - 0.34, top - 0.29],
                    [bx + 0.011, y - 0.39, top - 0.39],
                    [bx + 0.014, y - 0.37, top - 0.5],
                    [bx + 0.023, y - 0.4, top - 0.55],
                    [bx + 0.022, y - 0.422, top - 0.58],
                ],
                east,
            ),
        ),
        GrowthPath::new(
            0.004,
            0.55,
            line(
                [
                    climb[27],
                    [bx, y - 2.53, top - 0.11],
                    [bx, y - 2.64, top - 0.19],
                    [bx, y - 2.68, top - 0.32],
                    [bx + 0.021, y - 2.67, top - 0.45],
                    [bx + 0.03, y - 2.72, top - 0.53],
                ],
                east,
            ),
        ),
        GrowthPath::new(
            0.009,
            1.,
            line(
                fork(
                    climb[6],
                    [
                        [x, y + 0.14, z + 1.24],
                        [x, y + 0.09, z + 1.44],
                        [x, y + 0.05, z + 1.62],
                        [x, y + 0.09, z + 1.86],
                    ],
                ),
                east,
            ),
        ),
        GrowthPath::new(
            0.008,
            1.,
            line(
                fork(
                    climb[19],
                    [
                        [bx, y - 0.58, top - 0.12],
                        [bx, y - 0.78, top - 0.18],
                        [bx, y - 0.98, top - 0.22],
                        [bx + 0.036, y - 1.08, top - 0.43],
                        [bx + 0.058, y - 1.06, top - 0.65],
                    ],
                ),
                east,
            ),
        ),
        GrowthPath::new(
            0.007,
            1.,
            line(
                fork(
                    climb[24],
                    [
                        [bx, y - 1.74, top - 0.1],
                        [bx, y - 1.92, top - 0.19],
                        [bx, y - 2.19, top - 0.17],
                        [bx, y - 2.42, top - 0.23],
                    ],
                ),
                east,
            ),
        ),
    ];
    Site {
        id: format!("climbing-{}", post.id.unwrap_or("null")),
        seed: 718,
        paths,
        outward: None,
        axis: None,
        coping: None,
        body: None,
    }
}

struct BearingFrame {
    along: usize,
    side: f64,
    end: f64,
}

struct LocalBounds<'a> {
    id: Option<&'a str>,
    lo: V3,
    hi: V3,
}

impl BearingFrame {
    fn local(&self, p: V3) -> V3 {
        [
            p[1 - self.along] * self.side,
            p[self.along] * self.end,
            p[2],
        ]
    }

    fn world(&self, p: V3) -> V3 {
        let mut q = [0., 0., p[2]];
        q[1 - self.along] = p[0] * self.side;
        q[self.along] = p[1] * self.end;
        q
    }

    fn bounds<'a>(&self, bounds: &'a Bounds) -> LocalBounds<'a> {
        let a = self.local(bounds.lo);
        let b = self.local(bounds.hi);
        LocalBounds {
            id: bounds.id.as_deref(),
            lo: std::array::from_fn(|i| a[i].min(b[i])),
            hi: std::array::from_fn(|i| a[i].max(b[i])),
        }
    }
}

fn bearing(post: &LocalBounds<'_>, beam: &LocalBounds<'_>) -> bool {
    let width = post.hi[0] - post.lo[0];
    let depth = post.hi[1] - post.lo[1];
    width > 0.38
        && width < 0.8
        && depth > 0.4
        && depth < 0.8
        && beam.hi[1] >= post.lo[1]
        && beam.hi[1] <= post.hi[1]
        && beam.lo[0] >= post.lo[0] - 0.01
        && (post.hi[0] - beam.hi[0]).abs() < 0.065
        && (post.hi[2] - beam.hi[2]).abs() < 0.05
        && post.hi[2] - post.lo[2] > 2.55
}

fn at_foot(post: &LocalBounds<'_>, floor: &LocalBounds<'_>) -> bool {
    let root_x = post.hi[0] + 0.08;
    let root_y = post.lo[1] + 0.28;
    (floor.hi[2] - post.lo[2]).abs() < 0.035
        && floor.lo[0] <= root_x
        && floor.hi[0] >= root_x
        && floor.lo[1] <= root_y
        && floor.hi[1] >= root_y
}

fn overlaps(bounds: &LocalBounds<'_>, lo: V3, hi: V3) -> bool {
    (0..3).all(|axis| bounds.lo[axis] < hi[axis] && bounds.hi[axis] > lo[axis])
}

fn obstructed(site: &Site, surroundings: &[LocalBounds<'_>], post: &LocalBounds<'_>) -> bool {
    let samples = || site.paths.iter().flat_map(|path| path.points.iter());
    let mut lo = [f64::INFINITY; 3];
    let mut hi = [f64::NEG_INFINITY; 3];
    for sample in samples() {
        for axis in 0..3 {
            lo[axis] = lo[axis].min(sample.p[axis]);
            hi[axis] = hi[axis].max(sample.p[axis]);
        }
    }
    surroundings
        .iter()
        .filter(|bounds| {
            bounds.id != post.id
                && overlaps(
                    bounds,
                    [lo[0], lo[1] - 0.065, lo[2] + 0.005],
                    [hi[0] + 0.13, hi[1] + 0.065, hi[2] + 0.025],
                )
        })
        .any(|bounds| {
            samples().any(|sample| {
                let [x, y, z] = sample.p;
                overlaps(
                    bounds,
                    [x, y - 0.065, z + 0.005],
                    [x + 0.13, y + 0.065, z + 0.025],
                )
            })
        })
}

/// Find the outward face in local beam coordinates, including reversed ends.
pub(super) fn around_bearing(boxes: &[Bounds], beam: &Bounds) -> Option<Site> {
    let along = usize::from(beam.span(1) > beam.span(0));
    if beam.span(along) < 3.9 || beam.span(2) < 0.4 {
        return None;
    }
    for side in [1., -1.] {
        for end in [1., -1.] {
            let frame = BearingFrame { along, side, end };
            let beam = frame.bounds(beam);
            let surroundings: Vec<_> = boxes.iter().map(|b| frame.bounds(b)).collect();
            let Some(post) = surroundings.iter().find(|post| bearing(post, &beam)) else {
                continue;
            };
            if !surroundings.iter().any(|floor| at_foot(post, floor)) {
                continue;
            }
            let mut site = growth(post, &beam);
            if obstructed(&site, &surroundings, post) {
                continue;
            }
            for sample in site.paths.iter_mut().flat_map(|path| &mut path.points) {
                sample.p = frame.world(sample.p);
                sample.n = frame.world(sample.n);
            }
            return Some(site);
        }
    }
    None
}
