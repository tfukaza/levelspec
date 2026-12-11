//! Coplanar paint and paving joints are clipped in metres and emitted as one layer per finish.
use super::*;

#[derive(Default)]
pub(super) struct Lines {
    points: Vec<V3>,
    triangles: Vec<[usize; 3]>,
}

impl Lines {
    /// A pair of tracks left by the same axle. The tread gradually narrows at
    /// the ends of a usable run; both wheels share the tangent at every station.
    pub(super) fn tire_sweep(&mut self, plot: &Plot, points: &[V3], gauge: f64) {
        let clearance = gauge * 0.5 + 0.20;
        for run in points.split(|&p| !fits(plot, p, clearance)) {
            if run.len() < 5 {
                continue;
            }
            for side in [-0.5, 0.5] {
                let mut last: Option<[V3; 2]> = None;
                for (i, &p) in run.iter().enumerate() {
                    let tangent =
                        Front::between(run[i.saturating_sub(1)], run[(i + 1).min(run.len() - 1)])
                            .axis;
                    let cross = normal(tangent);
                    let center = add(p, scale(cross, side * gauge));
                    let half = 0.12 * (i.min(run.len() - 1 - i) as f64 / 4.).clamp(0.08, 1.);
                    let pair = [
                        add(center, scale(cross, -half)),
                        add(center, scale(cross, half)),
                    ];
                    if let Some([a, b]) = last {
                        self.fill(plot, &[a, pair[0], pair[1], b]);
                    }
                    last = Some(pair);
                }
            }
        }
    }

    pub(super) fn stroke(&mut self, plot: &Plot, a: V3, b: V3, width: f64) {
        if length(sub(a, b)) < 0.04 {
            return;
        }
        let f = Front::between(a, b);
        let corners = f.bounds(0., f.span, -width / 2., width / 2.);
        // Repeated grate ribs and short pieces inside a bay already fit inside
        // this disc. Only boundary pieces need polygon clipping and triangulation.
        if fits(
            plot,
            lerp(a, b, 0.5),
            (f.span * f.span + width * width).sqrt() * 0.5 + 0.001,
        ) {
            let i = self.points.len();
            self.points.extend(corners);
            self.triangles
                .extend([[i, i + 1, i + 2], [i, i + 2, i + 3]]);
        } else {
            self.fill(plot, &corners);
        }
    }

    pub(super) fn fill(&mut self, plot: &Plot, window: &[V3]) {
        for shape in intersect_profile(plot, window) {
            self.surface(shape);
        }
    }

    pub(super) fn surface(&mut self, shape: Plot) {
        if surface_area(&shape) >= 0.0005
            && let Ok(m) = superspec_geometry::triangulate(shape, &[], &[])
        {
            let base = self.points.len();
            // Clipped paint contours can leave sub-millimetre triangle slivers
            // against a mask. They have no surface coverage at mesh precision.
            self.triangles
                .extend(m.triangles.into_iter().filter_map(|triangle| {
                    let [a, b, c] = triangle.map(|i| m.points[i]);
                    (superspec_geometry::math::orient(a, b, c).abs() >= 1e-10)
                        .then(|| triangle.map(|i| i + base))
                }));
            self.points.extend(m.points);
        }
    }

    pub(super) fn slab_grid(&mut self, plot: &Plot, frame: Front, pitch: [f64; 2], width: f64) {
        SlabGrid::new(plot, frame, pitch).joints(plot, self, width);
    }

    pub(super) fn tactile_stud(&mut self, center: V3) {
        use superspec_geometry::math::{cos, sin};
        const SIDES: usize = 8;
        let first = self.points.len();
        for (radius, z) in [(0.026, 0.), (0.016, 0.008)] {
            self.points.extend((0..SIDES).map(|i| {
                let angle = i as f64 * std::f64::consts::TAU / SIDES as f64;
                add(center, [radius * cos(angle), radius * sin(angle), z])
            }));
        }
        for i in 0..SIDES {
            let a = first + i;
            let b = first + (i + 1) % SIDES;
            self.triangles
                .extend([[a, b, b + SIDES], [a, b + SIDES, a + SIDES]]);
        }
        for i in 1..SIDES - 1 {
            self.triangles
                .push([first + SIDES, first + SIDES + i, first + SIDES + i + 1]);
        }
    }

    pub(super) fn finish(self, floor: &mut Floor<'_>, id: &str, top: f64, role: &str) {
        self.finish_on(floor, id, |p| top - p[2], role);
    }

    pub(super) fn finish_on(
        mut self,
        floor: &mut Floor<'_>,
        id: &str,
        height: impl Fn(V3) -> f64,
        role: &str,
    ) {
        if self.triangles.is_empty() {
            return;
        }
        for p in &mut self.points {
            p[2] += height(*p);
        }
        floor.children.push(generated(
            floor.source,
            "terrain",
            format!("{}/{id}", floor.source.id),
            [
                ("points", Value::Points(self.points)),
                ("triangles", Value::Triangles(self.triangles)),
                ("collidable", Value::Boolean(false)),
                ("playable", Value::Boolean(false)),
                ("material", text(role)),
            ],
        ));
    }
}

struct SlabGrid {
    frame: Front,
    limits: [(f64, f64); 2],
    pitch: [f64; 2],
}

impl SlabGrid {
    fn new(plot: &Plot, frame: Front, pitch: [f64; 2]) -> Self {
        let projections = |axis| {
            plot[0]
                .iter()
                .map(|&p| dot(sub(p, frame.start), axis))
                .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), x| {
                    (lo.min(x), hi.max(x))
                })
        };
        let limits = [projections(frame.axis), projections(normal(frame.axis))];
        // Very large survey receivers retain bounded geometry.
        let pitch = std::array::from_fn(|i| pitch[i].max((limits[i].1 - limits[i].0) / 256.));
        Self {
            frame,
            limits,
            pitch,
        }
    }

    fn stations(&self, axis: usize, offset: f64) -> std::ops::Range<i64> {
        // The outer formwork is already a boundary. Keep a full reveal at each end;
        // admitting a seam at a nominally zero projection makes tiny rounding differences
        // add or lose a half-width stripe after rotating the entire lot.
        let reveal = 0.12;
        let (lo, hi) = self.limits[axis];
        let pitch = self.pitch[axis];
        ((lo + reveal - offset) / pitch).ceil() as i64
            ..((hi - reveal - offset) / pitch).ceil() as i64
    }

    fn joints(&self, plot: &Plot, paint: &mut Lines, width: f64) {
        let [(left, right), (front, back)] = self.limits;
        let frame = self.frame;
        for i in self.stations(0, 0.) {
            let x = i as f64 * self.pitch[0];
            paint.stroke(plot, frame.at(x, front), frame.at(x, back), width);
        }
        for i in self.stations(1, 0.) {
            let y = i as f64 * self.pitch[1];
            paint.stroke(plot, frame.at(left, y), frame.at(right, y), width);
        }
    }

    fn cover_stations(&self) -> impl Iterator<Item = (f64, f64)> + '_ {
        // Follow alternate joints on broad fields. On a narrow shoulder try
        // each seam, including halfway between cross joints.
        let stations = self.stations(0, 0.);
        let alternate = stations.end - stations.start > 2;
        [0., self.pitch[1] / 2.]
            .into_iter()
            .flat_map(move |offset| {
                stations
                    .clone()
                    .filter(move |i| !alternate || i.rem_euclid(2) == 1)
                    .flat_map(move |i| {
                        self.stations(1, offset).map(move |j| {
                            (i as f64 * self.pitch[0], j as f64 * self.pitch[1] + offset)
                        })
                    })
            })
    }
}

impl Floor<'_> {
    pub(super) fn hardstand_joints(&mut self, frame: Front, utility_covers: bool) {
        let mut joints = Lines::default();
        let mut rims = Lines::default();
        let mut lids = Lines::default();
        let mut covers = Vec::new();
        for plot in &self.free {
            let grid = SlabGrid::new(plot, frame, [6., 5.]);
            if !utility_covers || covers.len() >= 12 {
                grid.joints(plot, &mut joints, 0.045);
                continue;
            }
            let mut concrete = plot.clone();
            for (x, y) in grid.cover_stations() {
                if covers.len() >= 12 {
                    break;
                }
                let center = frame.at(x, y);
                if !fits(plot, center, 0.47) || covers.iter().any(|&p| length(sub(p, center)) < 4.8)
                {
                    continue;
                }
                covers.push(center);
                let outer = frame.bounds(x - 0.2, x + 0.2, y - 0.2, y + 0.2);
                let inner = frame.bounds(x - 0.161, x + 0.161, y - 0.161, y + 0.161);
                let socket = |x, y| frame.bounds(x - 0.030, x + 0.030, y - 0.014, y + 0.014);
                let a = socket(x - 0.09, y - 0.104);
                let b = socket(x + 0.09, y + 0.104);
                concrete.push(outer.clone());
                rims.surface(vec![outer, inner.clone()]);
                rims.surface(vec![a.clone()]);
                rims.surface(vec![b.clone()]);
                lids.surface(vec![inner, a, b]);
            }
            grid.joints(&concrete, &mut joints, 0.045);
        }
        joints.finish(self, "field/casting-joints", 0.002, "plaza-expansion-joint");
        rims.finish(self, "field/utility-cover-frames", 0.002, "service-metal");
        lids.finish(
            self,
            "field/utility-cover-lids",
            0.002,
            "plaza-expansion-joint",
        );
    }
}
// Each character is a single-stroke pavement stencil in a 0.58 x 1 metre cell.
// A narrow break opens the enclosed counters at terminal-paint scale.
type Glyph = &'static [&'static [(f64, f64)]];
const P: Glyph = &[&[
    (0.08, 0.),
    (0.08, 1.),
    (0.40, 1.),
    (0.53, 0.88),
    (0.53, 0.65),
    (0.41, 0.54),
    (0.21, 0.54),
]];
const S: Glyph = &[&[
    (0.53, 0.88),
    (0.43, 0.98),
    (0.19, 0.98),
    (0.07, 0.87),
    (0.07, 0.66),
    (0.17, 0.56),
    (0.42, 0.46),
    (0.53, 0.34),
    (0.53, 0.14),
    (0.41, 0.03),
    (0.17, 0.03),
    (0.06, 0.13),
]];
const DIGITS: [Glyph; 10] = [
    &[&[
        (0.17, 0.),
        (0.06, 0.12),
        (0.06, 0.86),
        (0.17, 1.),
        (0.44, 1.),
        (0.52, 0.86),
        (0.52, 0.14),
        (0.42, 0.),
        (0.27, 0.),
    ]],
    &[
        &[(0.12, 0.81), (0.33, 1.), (0.33, 0.)],
        &[(0.14, 0.), (0.52, 0.)],
    ],
    &[&[
        (0.05, 0.78),
        (0.10, 0.93),
        (0.23, 1.),
        (0.40, 1.),
        (0.53, 0.86),
        (0.53, 0.67),
        (0.07, 0.12),
        (0.07, 0.),
        (0.54, 0.),
    ]],
    &[
        &[
            (0.05, 0.95),
            (0.42, 0.95),
            (0.53, 0.84),
            (0.53, 0.66),
            (0.41, 0.51),
            (0.22, 0.51),
        ],
        &[
            (0.37, 0.51),
            (0.53, 0.36),
            (0.53, 0.15),
            (0.40, 0.02),
            (0.07, 0.02),
        ],
    ],
    &[&[
        (0.43, 0.),
        (0.43, 1.),
        (0.05, 0.39),
        (0.05, 0.33),
        (0.55, 0.33),
    ]],
    &[&[
        (0.52, 0.98),
        (0.08, 0.98),
        (0.08, 0.54),
        (0.41, 0.54),
        (0.53, 0.42),
        (0.53, 0.14),
        (0.40, 0.02),
        (0.07, 0.02),
    ]],
    &[&[
        (0.48, 0.95),
        (0.32, 1.),
        (0.10, 0.76),
        (0.07, 0.58),
        (0.07, 0.15),
        (0.18, 0.02),
        (0.40, 0.02),
        (0.53, 0.15),
        (0.53, 0.41),
        (0.41, 0.53),
        (0.16, 0.53),
    ]],
    &[&[(0.04, 0.97), (0.53, 0.97), (0.19, 0.)]],
    &[&[
        (0.16, 0.52),
        (0.07, 0.63),
        (0.07, 0.86),
        (0.19, 0.99),
        (0.40, 0.99),
        (0.52, 0.86),
        (0.52, 0.64),
        (0.40, 0.50),
        (0.17, 0.50),
        (0.07, 0.38),
        (0.07, 0.13),
        (0.19, 0.01),
        (0.40, 0.01),
        (0.52, 0.14),
        (0.52, 0.38),
        (0.43, 0.47),
    ]],
    &[&[
        (0.10, 0.04),
        (0.27, 0.),
        (0.49, 0.26),
        (0.52, 0.45),
        (0.52, 0.85),
        (0.40, 0.98),
        (0.19, 0.98),
        (0.07, 0.85),
        (0.07, 0.59),
        (0.19, 0.47),
        (0.42, 0.47),
    ]],
];

pub(super) fn bay_number(
    f: Front,
    plot: &Plot,
    paint: &mut Lines,
    number: usize,
    x: f64,
    y: f64,
    height: f64,
) {
    stencil(
        f,
        plot,
        paint,
        &[DIGITS[number / 10 % 10], DIGITS[number % 10]],
        [x, y],
        height,
    );
}

pub(super) fn stand_number(
    f: Front,
    plot: &Plot,
    paint: &mut Lines,
    prefix: u8,
    number: usize,
    anchor: [f64; 2],
    height: f64,
) {
    let letter = match prefix {
        b'P' => P,
        b'S' => S,
        _ => unreachable!("unknown stand prefix"),
    };
    stencil(
        f,
        plot,
        paint,
        &[letter, DIGITS[number / 10 % 10], DIGITS[number % 10]],
        anchor,
        height,
    );
}

fn stencil(
    f: Front,
    plot: &Plot,
    paint: &mut Lines,
    glyphs: &[Glyph],
    [x, y]: [f64; 2],
    height: f64,
) {
    let first = x - (glyphs.len() as f64 * 0.4 - 0.11) * height;
    for (i, glyph) in glyphs.iter().enumerate() {
        let start = first + i as f64 * 0.8 * height;
        for stroke in *glyph {
            for p in stroke.windows(2) {
                let at = |(dx, dy)| f.at(start + dx * height, y + dy * height);
                paint.stroke(plot, at(p[0]), at(p[1]), 0.125 * height);
            }
        }
    }
}
