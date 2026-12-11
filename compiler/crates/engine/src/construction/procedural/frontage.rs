//! Survey the authored site once, before replacing buildings with facade parts.
//! Runs are in facade stations; approach depth and headroom are in world metres.
mod meshes;
use super::*;
use crate::resolve::{Resolution, path_offsets};
use superspec_geometry::Matrix;

const CLEAR: f64 = 1.5;
const STREET: f64 = 10.;
const STEP: f64 = 0.14;
const HEAD: f64 = 2.35;
type Run = [f64; 2];

#[derive(Clone, Default)]
pub(in crate::construction) struct Approach {
    // Each successive class is a stronger indication of pedestrian access.
    runs: [Vec<Run>; 4],
}

impl Approach {
    pub(super) fn open(span: f64) -> Self {
        Self {
            runs: [vec![[0., span]], vec![], vec![], vec![]],
        }
    }

    /// Fit the actual door, preferring the existing structural grid. Move off
    /// grid only when no aligned station in a stronger class can take it.
    pub(in crate::construction) fn fit(
        &self,
        range: Run,
        width: f64,
        preferred: f64,
        pitch: f64,
    ) -> Option<(usize, f64)> {
        for (rank, runs) in self.runs.iter().enumerate().rev() {
            let best = runs
                .iter()
                .filter_map(|&[a, b]| {
                    let low = range[0].max(a + width * 0.5);
                    let high = range[1].min(b - width * 0.5);
                    if low > high {
                        return None;
                    }
                    let first = ((low - preferred) / pitch).ceil();
                    let last = ((high - preferred) / pitch).floor();
                    let aligned = first <= last;
                    let x = if aligned {
                        preferred + 0_f64.clamp(first, last) * pitch
                    } else {
                        preferred.clamp(low, high)
                    };
                    Some((!aligned, x))
                })
                .min_by(|(a, x), (b, y)| {
                    a.cmp(b)
                        .then((x - preferred).abs().total_cmp(&(y - preferred).abs()))
                });
            if let Some((_, x)) = best {
                return Some((rank, x));
            }
        }
        None
    }
}

struct Patch {
    points: Vec<V3>,
    bounds: [Run; 2],
    bottom: f64,
    top: f64,
    kind: Kind,
}
#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Solid,
    Floor,
    Walk,
    Road,
    Street,
}

#[derive(Default)]
pub(super) struct Site {
    lots: BTreeMap<String, Matrix>,
    patches: Vec<Patch>,
    meshes: Vec<meshes::Placement>,
}

impl Site {
    pub(super) fn survey(
        document: &Document,
        themed: bool,
        context: Option<SurveyInputs<'_>>,
    ) -> Result<Self, Diagnostic> {
        fn needs_site(nodes: &[Node], themed: bool) -> bool {
            nodes.iter().any(|n| match n.kind.as_str() {
                "building" => themed || n.boolean("construction-office", false),
                "group" | "assembly" => needs_site(&n.children, themed),
                _ => false,
            })
        }
        if !needs_site(&document.elements, themed) {
            return Ok(Self::default());
        }
        let r = Resolution::before_enclosures(document.clone())?;
        let mut site = Self::default();
        if let Some(inputs) = context {
            site.meshes = meshes::collect(inputs, &r)?;
        }
        // Wall axes, rails, width graphs and profile boundaries are construction
        // paths. Only free paths and connections imply pedestrian intent.
        let mut used = BTreeSet::new();
        for n in r
            .nodes
            .iter()
            .map(|n| &n.source)
            .chain(document.declarations.values())
            .chain(document.declarations.values().flat_map(|n| &n.children))
        {
            if n.kind == "connection" {
                continue;
            }
            for key in [
                "paths",
                "path",
                "left",
                "right",
                "base",
                "top",
                "lower",
                "upper",
                "width-profile",
                "underside-profile",
            ] {
                if let Some(names) = n.text(key) {
                    used.extend(names.split_whitespace().map(|s| s.trim_start_matches('-')));
                }
            }
        }
        for (id, path) in &r.paths {
            if !used.contains(id.as_str()) {
                for pair in path.windows(2) {
                    site.patch(Matrix::default(), pair, 0., 0., Kind::Street);
                }
            }
        }
        for node in &r.nodes {
            let n = &node.source;
            let m = node.matrix;
            if !n.boolean("collidable", true) && !n.boolean("visible", true) && n.kind != "building"
            {
                continue;
            }
            match n.kind.as_str() {
                "building" => {
                    let foot = Footprint::new(n)?;
                    let height = n.number("height", 3.6 * n.number("floors", 1.));
                    // Survey filled polygons rather than edges. Shared party walls
                    // lie exactly on the threshold, while their occupied side
                    // extends into the approach. Courtyard holes remain clear.
                    // Resolution of the generated footprint owns profile errors
                    // and their source IDs. Never orient an invalid polygon.
                    let Ok(lot) = superspec_geometry::triangulate(foot.rings, &[], &[]) else {
                        continue;
                    };
                    site.lots.insert(node.id.clone(), m);
                    for t in lot.triangles {
                        site.patch(m, &t.map(|i| lot.points[i]), 0., height, Kind::Solid);
                    }
                }
                "box" | "wedge" => {
                    let (w, d, h) = (
                        n.number("width", 0.),
                        n.number("depth", 0.),
                        n.number("height", 0.),
                    );
                    let (x, y) = if n.text("anchor") == Some("bottom-center") {
                        (-w * 0.5, -d * 0.5)
                    } else {
                        (0., 0.)
                    };
                    site.patch(
                        m,
                        &[
                            [x, y, 0.],
                            [x + w, y, 0.],
                            [x + w, y + d, 0.],
                            [x, y + d, 0.],
                        ],
                        0.,
                        h,
                        if n.kind == "box" {
                            Kind::Floor
                        } else {
                            Kind::Solid
                        },
                    );
                }
                "slab" | "landing" | "roof" | "canopy" | "extrusion" => {
                    if let Some(profile) = n.text("profile").and_then(|id| r.profiles.get(id)) {
                        let z = r.elevation(n)?;
                        let (low, high) = if n.kind == "extrusion" {
                            (z, z + n.number("distance", 0.))
                        } else {
                            (z - n.number("thickness", 0.2), z)
                        };
                        for t in &profile.triangles {
                            let points = t.map(|i| {
                                let mut p = profile.points[i];
                                if n.boolean("flat", false) {
                                    p[2] = 0.
                                }
                                p
                            });
                            let kind = if n.boolean("building-roadbed", false) {
                                Kind::Road
                            } else if n.boolean("building-walk-surface", false) {
                                Kind::Walk
                            } else {
                                Kind::Floor
                            };
                            site.patch(m, &points, low, high, kind);
                        }
                    }
                }
                "wall" | "stairs" | "ramp" => site.barrier(&r, n, m),
                _ => {}
            }
        }
        Ok(site)
    }

    fn patch(&mut self, m: Matrix, base: &[V3], low: f64, high: f64, kind: Kind) {
        let mut bottom = f64::INFINITY;
        let mut top = f64::NEG_INFINITY;
        let points: Vec<_> = base
            .iter()
            .map(|&p| {
                let a = m.point(add(p, [0., 0., low]));
                let b = m.point(add(p, [0., 0., high]));
                bottom = bottom.min(a[2]).min(b[2]);
                top = top.max(a[2]).max(b[2]);
                b
            })
            .collect();
        self.patches.push(Patch {
            bounds: bounds(&points),
            points,
            bottom,
            top,
            kind,
        });
    }

    fn barrier(&mut self, r: &Resolution, n: &Node, m: Matrix) {
        let path = |key| n.text(key).and_then(|id| r.paths.get(id));
        if let (Some(left), Some(right)) = (path("left"), path("right")) {
            let outline: Vec<_> = left.iter().chain(right.iter().rev()).copied().collect();
            self.patch(m, &outline, -n.number("thickness", 0.2), 0., Kind::Solid);
            return;
        }
        let Some(axis) = path("path") else { return };
        let Ok(normals) = path_offsets(axis) else {
            return;
        };
        let wall = n.kind == "wall";
        let width = if wall {
            n.number("thickness", 0.22)
        } else {
            path("width-profile")
                .into_iter()
                .flatten()
                .map(|p| p[1])
                .fold(n.number("width", 0.), f64::max)
        };
        let right = match n.text("alignment") {
            Some("left") => 0.,
            Some("right") => -width,
            _ => -width * 0.5,
        };
        let at = |i, w| add(axis[i], scale(normals[i], w));
        let low = if wall {
            0.
        } else {
            -n.number("thickness", 0.2)
        };
        let high = if wall { n.number("height", 3.) } else { 0. };
        for i in 1..axis.len() {
            self.patch(
                m,
                &[
                    at(i - 1, right),
                    at(i, right),
                    at(i, right + width),
                    at(i - 1, right + width),
                ],
                low,
                high,
                Kind::Solid,
            );
        }
    }

    pub(super) fn orient(
        &self,
        source: &Node,
        foot: &mut Footprint,
        rank: impl Fn(&Footprint) -> Option<usize>,
    ) {
        let Some(&m) = self.lots.get(&source.id) else {
            return;
        };
        // The street survey is horizontal. Tilted lots retain their authored fit.
        if m.0[0][2].abs() + m.0[1][2].abs() > 1e-7 || m.0[2][2] <= 0. {
            return;
        }
        let Ok(inv) = m.inverse() else { return };
        let pinned = source.optional_number("front-edge").is_some();
        let mut best = None;
        let mut winner = foot.front;
        let mut access = Approach::default();
        for i in 0..foot.rings[0].len() {
            let approach = self.approach(&mut foot.edges[i], m, inv);
            if pinned {
                if i == winner {
                    access = approach;
                }
                continue;
            }
            // Avoid clipping upper floor plates to compare another edge that
            // cannot improve the best fit even with an ideal door station.
            let ceiling = approach.runs.iter().rposition(|runs| !runs.is_empty());
            if best.is_some_and(|old| (ceiling, foot.edges[i].span) <= old) {
                continue;
            }
            foot.front = i;
            foot.approach = approach;
            let score = (rank(foot), foot.front_edge().span);
            if best.is_none_or(|old| score > old) {
                best = Some(score);
                winner = i;
                access = std::mem::take(&mut foot.approach);
            }
        }
        foot.front = winner;
        foot.approach = access;
    }

    fn approach(&self, e: &mut Edge, m: Matrix, inv: Matrix) -> Approach {
        let z = m.0[3][2];
        let along = length(sub(m.point(e.along), m.0[3]));
        let out = length(sub(m.point(e.outward), m.0[3]));
        let mut blocked = vec![];
        let mut paving = [vec![], vec![]];
        let mut paths = vec![];
        let mut distant = vec![];
        let mut points = vec![];
        let survey = bounds(&[m.point(e.start), m.point(e.end)]);
        let distance = if self.patches.iter().any(|p| p.kind == Kind::Street) {
            STREET
        } else {
            CLEAR
        };
        let approach_bounds = bounds(&[
            m.point(e.start),
            m.point(e.end),
            m.point(e.at(0., distance / out, 0.)),
            m.point(e.at(e.span, distance / out, 0.)),
        ]);
        let mut accept = |p: &Patch| {
            if (0..2).any(|i| {
                p.bounds[i][1] < survey[i][0] - STREET || p.bounds[i][0] > survey[i][1] + STREET
            }) {
                return;
            }
            if p.bottom >= z + HEAD || p.top < z - STEP {
                return;
            }
            points.clear();
            points.extend(p.points.iter().map(|&v| {
                let local = sub(inv.point(v), e.start);
                [dot(local, e.along), dot(local, e.outward) * out]
            }));
            let Some([a, b]) = strip(&points, 1e-5, STREET) else {
                return;
            };
            if b < 0. || a > e.span {
                return;
            }
            if p.kind == Kind::Street {
                if p.bottom >= z - STEP && p.top <= z + STEP {
                    let distance = points.iter().map(|p| p[1]).fold(STREET, f64::min);
                    paths.push(([a - 1.26, b + 1.26], distance));
                }
            } else if p.top <= z + STEP {
                if matches!(p.kind, Kind::Floor | Kind::Walk)
                    && p.points.iter().all(|v| (v[2] - z).abs() <= STEP)
                {
                    for (runs, y) in paving.iter_mut().zip([0.12, 1.25]) {
                        if let Some(run) = strip(&points, y, y) {
                            runs.push(run)
                        }
                    }
                    if p.kind == Kind::Walk {
                        let distance = points.iter().map(|p| p[1]).fold(STREET, f64::min);
                        paths.push(([a, b], distance));
                    }
                }
            } else {
                if p.top > z + 0.5
                    && let Some(run) = strip(&points, 1e-5, 0.25)
                {
                    e.screen.push(run);
                }
                if let Some([a, b]) = strip(&points, 1e-5, CLEAR) {
                    blocked.push([a - 0.1 / along, b + 0.1 / along]);
                }
                distant.push(([a, b], points.iter().map(|p| p[1]).fold(STREET, f64::min)));
            }
        };
        self.patches.iter().for_each(&mut accept);
        meshes::visit(&self.meshes, approach_bounds, z, accept);
        e.screen = merge(std::mem::take(&mut e.screen));
        let clear = subtract([0., e.span], blocked);
        let [near, far] = paving.map(merge);
        let supported = intersect(&clear, &intersect(&near, &far));
        let mut visible = vec![];
        for (run, depth) in paths {
            visible.extend(subtract(
                run,
                distant
                    .iter()
                    .filter(|(b, y)| *y < depth && b[0] < run[1] && b[1] > run[0])
                    .map(|(b, _)| *b)
                    .collect(),
            ));
        }
        let streets = intersect(&clear, &merge(visible));
        let paved_streets = intersect(&supported, &streets);
        Approach {
            runs: [clear, supported, streets, paved_streets],
        }
    }
}

// The extrema of a polygon clipped to a strip lie on its original edges.
fn strip(points: &[Run], low: f64, high: f64) -> Option<Run> {
    let (mut left, mut right) = (f64::INFINITY, f64::NEG_INFINITY);
    for (&[x, y], &[u, v]) in points.iter().zip(points.iter().cycle().skip(1)) {
        if y.max(v) < low || y.min(v) > high {
            continue;
        }
        for t in [low, high] {
            let a = if (v - y).abs() < 1e-12 {
                x
            } else {
                x + (u - x) * ((t - y) / (v - y)).clamp(0., 1.)
            };
            left = left.min(a);
            right = right.max(a);
        }
    }
    (left <= right).then_some([left, right])
}
fn merge(mut runs: Vec<Run>) -> Vec<Run> {
    runs.sort_by(|a, b| a[0].total_cmp(&b[0]));
    let mut result: Vec<Run> = vec![];
    for run in runs {
        if let Some(last) = result.last_mut()
            && run[0] <= last[1] + 1e-7
        {
            last[1] = last[1].max(run[1]);
        } else {
            result.push(run)
        }
    }
    result
}
fn subtract([mut low, high]: Run, runs: Vec<Run>) -> Vec<Run> {
    let mut result = vec![];
    for [a, b] in merge(runs) {
        if a >= high {
            break;
        }
        if a > low {
            result.push([low, a])
        }
        low = low.max(b);
    }
    if low < high {
        result.push([low, high])
    }
    result
}
fn intersect(a: &[Run], b: &[Run]) -> Vec<Run> {
    let mut result = vec![];
    let mut j = 0;
    for &[low, high] in a {
        while j < b.len() && b[j][1] <= low {
            j += 1
        }
        for &[x, y] in &b[j..] {
            if x >= high {
                break;
            }
            result.push([low.max(x), high.min(y)]);
        }
    }
    result
}

fn bounds(points: &[V3]) -> [Run; 2] {
    [0, 1].map(|i| {
        points
            .iter()
            .fold([f64::INFINITY, f64::NEG_INFINITY], |[a, b], p| {
                [a.min(p[i]), b.max(p[i])]
            })
    })
}
