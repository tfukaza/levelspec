//! Build stems and folded creeping-fig leaves along the surveyed growth paths.
use super::{Bounds, GrowthPath, MAX_SITES, Site, UP};
use std::f64::consts::{PI, TAU};
use superspec_geometry::{
    V3,
    math::{add, cos, cross, dot, length, scale, sin, sub},
};
use superspec_model::instances::LocalMesh;

struct Sequence(u32);

impl Sequence {
    fn draw(&mut self) -> f64 {
        self.0 = self.0.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        f64::from(self.0) / 4_294_967_296.
    }
}

fn unit(vector: V3) -> V3 {
    let magnitude = length(vector);
    scale(
        vector,
        if magnitude == 0. {
            1.
        } else {
            magnitude.recip()
        },
    )
}

fn add_scaled(point: V3, vector: V3, weight: f64) -> V3 {
    add(point, scale(vector, weight))
}

fn lerp(point: V3, next: V3, weight: f64) -> V3 {
    add_scaled(point, sub(next, point), weight)
}

#[derive(Default)]
struct Batch {
    positions: Vec<V3>,
    colors: Vec<V3>,
    uvs: Vec<[f64; 2]>,
    indices: Vec<u32>,
}

impl Batch {
    fn vertex(&mut self, position: V3, color: V3, uv: [f64; 2]) {
        self.positions
            .push(position.map(|value| f64::from(value as f32)));
        self.colors.push(color);
        self.uvs.push(uv);
    }

    fn quad(&mut self, [a, b, c, d]: [usize; 4]) {
        self.indices
            .extend([a, b, c, a, c, d].map(|index| index as u32));
    }

    fn mesh(self, textured: bool) -> LocalMesh {
        let mut normals = vec![[0_f32; 3]; self.positions.len()];
        // Each addition rounds at the destination vertex, as in a Float32 normal buffer.
        for &[a, b, c] in self.indices.as_chunks::<3>().0 {
            let [a, b, c] = [a, b, c].map(|index| index as usize);
            let corner_b = self.positions[b];
            let face = cross(
                sub(self.positions[c], corner_b),
                sub(self.positions[a], corner_b),
            );
            for index in [a, b, c] {
                for (value, delta) in normals[index].iter_mut().zip(face) {
                    *value = (f64::from(*value) + delta) as f32;
                }
            }
        }
        LocalMesh {
            positions: self.positions,
            normals: normals
                .into_iter()
                .map(|normal| unit(normal.map(f64::from)))
                .collect(),
            colors: self.colors,
            uvs: if textured { self.uvs } else { Vec::new() },
            indices: self.indices,
            tangents: Vec::new(),
            vertex_attributes: Default::default(),
        }
    }
}

fn stem(batch: &mut Batch, points: &[V3], start: f64, end: f64, young: bool, drape: bool) {
    const SIDES: usize = 6;
    let begin = batch.positions.len();
    let mut prior = None;
    for (i, &point) in points.iter().enumerate() {
        let tangent = unit(sub(
            points[(i + 1).min(points.len() - 1)],
            points[i.saturating_sub(1)],
        ));
        let reference = prior.unwrap_or_else(|| {
            if tangent[2].abs() > 0.8 {
                [1., 0., 0.]
            } else {
                UP
            }
        });
        let a = unit(add_scaled(reference, tangent, -dot(reference, tangent)));
        let b = cross(tangent, a);
        prior = Some(a);
        let progress = i as f64 / (points.len() - 1) as f64;
        let radius = start + ((end - start) * i as f64) / (points.len() - 1) as f64;
        let tone = if drape {
            let tip = ((progress - 0.56) / 0.44).max(0.);
            [
                0.235 + 0.078 * tip,
                0.127 - 0.018 * tip,
                0.069 - 0.013 * tip,
            ]
        } else if young {
            [0.22, 0.19, 0.074]
        } else {
            [0.25, 0.143, 0.079]
        };
        for side in 0..SIDES {
            let phase = side as f64 * TAU / SIDES as f64;
            let shade = 0.88 + 0.22 * cos(phase + 0.65 * i as f64);
            let vertex = add_scaled(
                add_scaled(point, a, cos(phase) * radius),
                b,
                sin(phase) * radius,
            );
            batch.vertex(vertex, scale(tone, shade), [0.; 2]);
            if i > 0 {
                let from = begin + (i - 1) * SIDES;
                let (a, b) = (from + side, from + (side + 1) % SIDES);
                batch.quad([a, b, b + SIDES, a + SIDES]);
            }
        }
    }
}

struct Leaf {
    origin: V3,
    axis: V3,
    normal: V3,
    width: f64,
    length: f64,
    tile: usize,
    juvenile: f64,
}

fn blade(batch: &mut Batch, leaf: Leaf, rng: &mut Sequence, seat: impl Fn(V3) -> V3) {
    let side = unit(cross(leaf.axis, leaf.normal));
    let face = unit(cross(side, leaf.axis));
    let twist = 0.09 * (rng.draw() - 0.5);
    let curl = 0.04 + 0.115 * rng.draw();
    let fold = 0.037 + rng.draw() * 0.073 + leaf.juvenile * 0.2;
    let asymmetry = 0.92 + rng.draw() * 0.15;
    let shade = 0.89 + rng.draw() * 0.11;
    let color = [
        shade * (1. + 0.035 * leaf.juvenile),
        shade * (1. - 0.14 * leaf.juvenile),
        shade * (1. - 0.11 * leaf.juvenile),
    ];
    let base = batch.positions.len();
    let rows = [
        (0.12, 0.58),
        (0.185, 0.89),
        (0.34, 1.),
        (0.53, 0.86),
        (0.74, 0.58),
        (0.87, 0.28),
        (0.955, 0.014),
    ];
    for (i, (at, width)) in rows.into_iter().enumerate() {
        for j in 0..7 {
            let s = (j as f64 - 3.) / 3.;
            let t = if i == 0 {
                0.18 - 0.15 * sin(PI * s.abs() * 0.86)
            } else {
                at
            };
            let across = s * width * if s < 0. { asymmetry } else { 1. };
            let bow = fold * (1. - s * s) * sin(PI * t.max(0.))
                + 0.038 * s * sin(5. * t + s)
                + twist * s * t
                - curl * t * t * t;
            let point = add_scaled(leaf.origin, leaf.axis, (leaf.length * (t - 0.155)) / 0.8);
            let point = add_scaled(
                point,
                side,
                leaf.width * 0.5 * across * (1. - 0.25 * leaf.juvenile),
            );
            let point = seat(add_scaled(point, face, leaf.length * bow));
            let uv = [
                ((leaf.tile % 2) as f64 + 0.5 + 0.466 * across) / 2.,
                ((leaf.tile / 2) as f64 + t) / 2.,
            ];
            batch.vertex(point, color, uv);
            if i > 0 && j > 0 {
                let d = base + i * 7 + j;
                batch.quad([d - 8, d - 7, d, d - 1]);
            }
        }
    }
}

struct Drape {
    outward: V3,
    lateral: V3,
    axis: usize,
    sign: f64,
    edge: f64,
    face: f64,
    top: f64,
    bottom: f64,
}

impl Drape {
    fn new(site: &Site, outward: V3) -> Result<Self, String> {
        let axis = site
            .axis
            .filter(|axis| *axis < 2)
            .ok_or("Drape requires a horizontal wall axis.")?;
        let coping = site
            .coping
            .as_ref()
            .ok_or("Drape requires a coping envelope.")?;
        let body = site
            .body
            .as_ref()
            .ok_or("Drape requires its wall envelope.")?;
        let sign = outward[axis];
        let plane = |bounds: &Bounds| {
            if sign < 0. {
                bounds.lo[axis]
            } else {
                bounds.hi[axis]
            }
        };
        Ok(Self {
            outward,
            lateral: cross(UP, outward),
            axis,
            sign,
            edge: plane(coping),
            face: plane(body),
            top: coping.hi[2],
            bottom: coping.lo[2],
        })
    }

    fn seat(&self, mut point: V3, rim: f64, near_lip: bool) -> V3 {
        let offset = (point[self.axis] - self.edge) * self.sign;
        if rim > 0.65 && offset < 0.003 && point[2] > self.top - 0.065 {
            point[2] = point[2].max(self.top + 0.0025);
        } else if near_lip && point[2] < self.top && point[2] > self.bottom - 0.001 {
            point[self.axis] = self.edge + self.sign * offset.max(0.0025);
        } else if near_lip && point[2] <= self.bottom {
            point[self.axis] =
                self.face + self.sign * ((point[self.axis] - self.face) * self.sign).max(0.003);
        }
        point
    }

    fn leaves(&self, path: &GrowthPath, batches: &mut Plant, rng: &mut Sequence) {
        let points = &path.points;
        let scale_by = path.scale;
        let mut cumulative = Vec::with_capacity(points.len());
        cumulative.push(0.);
        for pair in points.windows(2) {
            cumulative
                .push(cumulative.last().copied().unwrap() + length(sub(pair[0].p, pair[1].p)));
        }
        let total = cumulative.last().copied().unwrap();
        if total == 0. {
            return;
        }
        let mut distances = Vec::new();
        let mut at = if path.role.as_deref() == Some("root") {
            0.09
        } else {
            0.045
        };
        while at < total - 0.065 {
            distances.push(at);
            at += (0.066 + 0.055 * rng.draw()) * scale_by;
        }
        distances.push(total - 0.018);
        let crown = path.role.as_deref() == Some("crown");
        let mut i = 1;
        for (j, distance) in distances.into_iter().enumerate() {
            while i + 1 < cumulative.len() && cumulative[i] < distance {
                i += 1;
            }
            let progress = (distance - cumulative[i - 1]) / (cumulative[i] - cumulative[i - 1]);
            let node = lerp(points[i - 1].p, points[i].p, progress);
            let n = unit(lerp(points[i - 1].n, points[i].n, progress));
            if crown && distance < total * 0.36 {
                continue;
            }
            let inner = dot(n, self.outward) < -0.3;
            if inner && j % 2 == 1 {
                continue;
            }
            let rim = if crown {
                0.82
            } else {
                ((node[2] - self.top + 0.085) / 0.085).clamp(0., 1.)
            };
            let end = (1. - (total - distance) / (0.14 * scale_by)).max(0.);
            let surface = if inner {
                scale(self.outward, -1.)
            } else {
                self.outward
            };
            let face_normal = unit(add_scaled(
                scale(surface, 0.94 - 0.35 * rim),
                UP,
                0.31 + 0.49 * rim,
            ));
            let near_lip = (node[self.axis] - self.edge) * self.sign > -0.1;
            let across = (if j % 2 == 1 { 1. } else { -1. }) * (0.78 + 0.4 * rng.draw());
            let count = if crown && end < 0.68 {
                2
            } else if end > 0.65 {
                1
            } else if rng.draw() < 0.42 {
                2
            } else {
                1
            };
            for k in 0..count {
                let spread = if k == 0 { across } else { -across };
                let size = (0.09 + 0.057 * rng.draw())
                    * scale_by
                    * (1. - 0.59 * end)
                    * if k == 0 { 1. } else { 0.76 };
                let angle = spread * (0.43 + 0.53 * rng.draw());
                let direction = add_scaled(scale(self.lateral, angle), UP, -(0.82 - 0.58 * rim));
                let direction = unit(add_scaled(direction, surface, 0.1 + 0.28 * rim));
                let base = add_scaled(node, self.lateral, 0.033 * spread * scale_by);
                let base = add_scaled(base, surface, (0.019 - 0.011 * rim) * scale_by);
                let base = add_scaled(base, UP, (0.009 + 0.022 * rim) * scale_by);
                let seat = |point| {
                    if inner || crown {
                        point
                    } else {
                        self.seat(point, rim, near_lip)
                    }
                };
                let base = seat(base);
                let bend = add_scaled(lerp(node, base, 0.52), UP, 0.008);
                stem(
                    &mut batches.wood,
                    &[node, bend, base],
                    0.0024 * scale_by,
                    0.001 * scale_by,
                    true,
                    false,
                );
                let draw = rng.draw();
                let tile = if end > 0.6 {
                    3
                } else if draw > 0.77 {
                    2
                } else {
                    usize::from(draw > 0.34)
                };
                let width = size * (0.65 + 0.13 * rng.draw());
                blade(
                    &mut batches.leaves,
                    Leaf {
                        origin: base,
                        axis: direction,
                        normal: face_normal,
                        width,
                        length: size,
                        tile,
                        juvenile: end,
                    },
                    rng,
                    seat,
                );
                batches.count += 1;
            }
        }
    }
}

#[derive(Default)]
struct Plant {
    wood: Batch,
    leaves: Batch,
    count: usize,
}

impl Plant {
    fn climbing_leaves(&mut self, path: &GrowthPath, rng: &mut Sequence) {
        let mut travel = 0.;
        let mut next = 0.1;
        let mut cluster: usize = 0;
        for edge in path.points.windows(2) {
            let (a, b) = (&edge[0], &edge[1]);
            let distance = length(sub(a.p, b.p));
            if distance == 0. {
                continue;
            }
            while next < travel + distance {
                let t = (next - travel) / distance;
                let point = lerp(a.p, b.p, t);
                let mut normal = unit(lerp(a.n, b.n, t));
                if dot(normal, normal) < 0.9 {
                    normal = b.n;
                }
                let right = unit(if normal[2].abs() > 0.8 {
                    [1., 0., 0.]
                } else {
                    cross(UP, normal)
                });
                let down = unit(cross(right, normal));
                let sign = if cluster.is_multiple_of(2) { 1. } else { -1. };
                let count = if rng.draw() < 0.72 { 3 } else { 2 };
                for j in 0..count {
                    let size = (0.077 + 0.094 * rng.draw())
                        * (if j == 2 { 0.63 } else { 1. })
                        * path.scale;
                    let angle = sign * (if j == 1 { -1. } else { 1. }) * (0.32 + 1.26 * rng.draw());
                    let direction = add_scaled(scale(down, cos(angle)), right, sin(angle));
                    let direction = unit(add_scaled(direction, normal, 0.19 + 0.28 * rng.draw()));
                    let base = add_scaled(
                        point,
                        right,
                        sin(angle) * ((0.047 + 0.044 * rng.draw()) * path.scale),
                    );
                    let base = add_scaled(base, down, -0.012 + 0.043 * rng.draw());
                    let base = add_scaled(base, normal, 0.032 + 0.022 * rng.draw());
                    let joint = add_scaled(lerp(point, base, 0.58), down, -0.012);
                    stem(
                        &mut self.wood,
                        &[point, joint, base],
                        0.0028,
                        0.0013,
                        true,
                        false,
                    );
                    let draw = rng.draw();
                    let tile = if j == 2 && draw > 0.62 {
                        3
                    } else if draw > 0.66 {
                        2
                    } else {
                        usize::from(draw > 0.36)
                    };
                    let width = size * (0.64 + 0.19 * rng.draw());
                    blade(
                        &mut self.leaves,
                        Leaf {
                            origin: base,
                            axis: direction,
                            normal,
                            width,
                            length: size,
                            tile,
                            juvenile: 0.,
                        },
                        rng,
                        |point| point,
                    );
                    self.count += 1;
                }
                if normal[2] < 0.2 && rng.draw() < 0.42 {
                    let hold = add_scaled(point, right, 0.025 + sign * 0.054);
                    let hold = add_scaled(add_scaled(hold, down, 0.054), normal, -0.01);
                    stem(
                        &mut self.wood,
                        &[point, hold, add_scaled(hold, down, 0.023)],
                        0.0031,
                        0.0007,
                        false,
                        false,
                    );
                }
                cluster += 1;
                next += (if cluster.is_multiple_of(4) {
                    0.26 + 0.2 * rng.draw()
                } else {
                    0.093 + 0.112 * rng.draw()
                }) * path.scale;
            }
            travel += distance;
        }
    }
}

pub struct Vine {
    pub id: String,
    pub wood: LocalMesh,
    pub leaves: LocalMesh,
    pub leaf_count: usize,
}

pub(super) fn geometry(
    sites: Vec<Site>,
    cancelled: &dyn Fn() -> bool,
) -> Result<Vec<Vine>, String> {
    if sites.len() > MAX_SITES {
        return Err("Too many climbing plant sites.".into());
    }
    let mut length_left = 250.;
    let mut points_left: usize = 16_384;
    sites
        .into_iter()
        .map(|site| {
            let drape = site
                .outward
                .map(|outward| Drape::new(&site, outward))
                .transpose()?;
            let mut rng = Sequence(site.seed);
            let mut plant = Plant::default();
            for path in &site.paths {
                if cancelled() {
                    return Err("Vine growth cancelled.".into());
                }
                if path.points.len() < 2
                    || !(0.15..=4.).contains(&path.scale)
                    || !(0.0001..=0.25).contains(&path.r)
                {
                    return Err(format!("{} has an invalid growth path.", site.id));
                }
                points_left = points_left
                    .checked_sub(path.points.len())
                    .ok_or("Vine growth exceeds its path point allowance.")?;
                let length = path
                    .points
                    .windows(2)
                    .map(|pair| length(sub(pair[0].p, pair[1].p)))
                    .sum::<f64>();
                length_left -= length;
                if !length.is_finite() || length_left < 0. {
                    return Err("Vine growth exceeds its path length allowance.".into());
                }
                let points: Vec<_> = path.points.iter().map(|point| point.p).collect();
                stem(
                    &mut plant.wood,
                    &points,
                    path.r,
                    path.r * 0.14,
                    false,
                    drape.is_some(),
                );
                if let Some(drape) = &drape {
                    drape.leaves(path, &mut plant, &mut rng);
                } else {
                    plant.climbing_leaves(path, &mut rng);
                }
            }
            Ok(Vine {
                id: site.id,
                wood: plant.wood.mesh(false),
                leaves: plant.leaves.mesh(true),
                leaf_count: plant.count,
            })
        })
        .collect()
}
