//! Render geometry for an inspection station in the pipe's local frame.
use super::Arguments;
use crate::itemspec::definition::{ItemMesh, NativeOutput, Values};
use std::f64::consts::{PI, TAU};
use std::ops::RangeInclusive;
use superspec_geometry::{
    V3,
    math::{add, cross, scale, sub, unit},
    profile::bevel_offsets,
    triangulate,
};

struct Station {
    pub radius: f64,
    pub reach: f64,
    pub mark_x: f64,
    pub mark_z: f64,
    pub variant: usize,
}

const RADIUS: RangeInclusive<f64> = 0.018..=0.24;
const REACH: RangeInclusive<f64> = 0.04..=1.;

pub(in crate::worldspec::themes::kowloon) fn hardware_fits(radius: f64, reach: f64) -> bool {
    RADIUS.contains(&radius) && REACH.contains(&reach) && reach > radius + 0.005
}

struct Surface {
    pub slot: &'static str,
    pub positions: Vec<V3>,
    pub normals: Vec<V3>,
    pub uvs: Vec<[f64; 2]>,
}

impl Surface {
    fn new(slot: &'static str) -> Self {
        Self {
            slot,
            positions: Vec::new(),
            normals: Vec::new(),
            uvs: Vec::new(),
        }
    }

    fn triangle(&mut self, positions: [V3; 3], normals: [V3; 3], uv: [[f64; 2]; 3]) {
        self.positions.extend(positions);
        self.normals.extend(normals);
        self.uvs.extend(uv.map(|[u, v]| [u, 1. - v]));
    }

    fn solid(&mut self, vertices: [(V3, V3); 3], translation: V3) {
        let positions =
            vertices.map(|(p, _)| add(p.map(f32_precision), translation).map(f32_precision));
        let normals = vertices.map(|(_, n)| n.map(f32_precision));
        let uv = std::array::from_fn(|i| {
            let [x, y, z] = positions[i];
            let normal = normals[i];
            if normal[2].abs() > 0.6 {
                [x * 3., y * 3.]
            } else {
                [if normal[0].abs() > 0.6 { y } else { x } * 3., z * 3.]
            }
        });
        self.triangle(positions, normals, uv);
    }
}

fn f32_precision(value: f64) -> f64 {
    f64::from(value as f32)
}

fn clamp_half(
    target: &mut Surface,
    inner: f64,
    outer: f64,
    angles: [f64; 2],
    depth: f64,
) -> Result<(), String> {
    const DIVISIONS: usize = 32;
    const BEVEL: f64 = 0.001;
    let [start, end] = angles;
    let outline: Vec<_> = [(outer, start, end), (inner, end, start)]
        .into_iter()
        .flat_map(|(r, first, last)| {
            (0..=DIVISIONS).map(move |i| {
                let a = first + (last - first) * (i as f64 / DIVISIONS as f64);
                [r * a.cos(), r * a.sin(), 0.]
            })
        })
        .collect();
    let profile = triangulate(vec![outline.clone()], &[], &[])?;
    let shift = [0., 0., -depth / 2.];
    for (z, sign) in [(-BEVEL, -1.), (depth + BEVEL, 1.)] {
        let n = [0., 0., sign];
        for [a, b, c] in profile.triangles.iter().copied() {
            let points = if sign < 0. { [a, c, b] } else { [a, b, c] };
            target.solid(
                points.map(|i| {
                    let [x, y, _] = profile.points[i];
                    ([x, y, z], n)
                }),
                shift,
            );
        }
    }
    let count = outline.len();
    let offsets = bevel_offsets(&outline)?;
    let vertex = |i: usize, [z, offset]: [f64; 2]| {
        let [x, y, _] = add(outline[i], scale(offsets[i], offset));
        [x, y, z].map(f32_precision)
    };
    for i in 0..count {
        let next = (i + 1) % count;
        for (low, high) in [
            ([-BEVEL, 0.], [0., BEVEL]),
            ([0., BEVEL], [depth, BEVEL]),
            ([depth, BEVEL], [depth + BEVEL, 0.]),
        ] {
            let (a, b, c, d) = (
                vertex(i, low),
                vertex(next, low),
                vertex(next, high),
                vertex(i, high),
            );
            for points in [[a, b, d], [b, c, d]] {
                let n = unit(cross(sub(points[1], points[0]), sub(points[2], points[0])))?;
                target.solid(points.map(|p| (p, n)), shift);
            }
        }
    }
    Ok(())
}

fn block(target: &mut Surface, dimensions: V3, offset: V3, radius: f64) -> Result<(), String> {
    let divisions = if radius == 0. { 1 } else { 3 };
    let extent = if radius == 0. { dimensions } else { [1.; 3] };
    for (u, v, w, du, dv, dw) in [
        (2, 1, 0, -1., -1., 1.),
        (2, 1, 0, 1., -1., -1.),
        (0, 2, 1, 1., 1., 1.),
        (0, 2, 1, 1., -1., -1.),
        (0, 1, 2, 1., -1., 1.),
        (0, 1, 2, -1., -1., -1.),
    ] {
        let mut normal = [0.; 3];
        normal[w] = dw;
        let vertex = |i: usize, j: usize| -> Result<(V3, V3), String> {
            let coord =
                |k, axis: usize| k as f64 * (extent[axis] / divisions as f64) - extent[axis] / 2.;
            let mut p = [0.; 3];
            p[u] = coord(i, u) * du;
            p[v] = coord(j, v) * dv;
            p[w] = extent[w] * dw / 2.;
            if radius == 0. {
                return Ok((p, normal));
            }
            p = p.map(f32_precision);
            let n = unit(p.map(|x| x - x.signum() * (0.5 / divisions as f64)))?;
            let point = std::array::from_fn(|k| {
                (dimensions[k] / 2. - radius) * p[k].signum() + n[k] * radius
            });
            Ok((point, n))
        };
        for j in 0..divisions {
            for i in 0..divisions {
                let (a, b, c, d) = (
                    vertex(i, j)?,
                    vertex(i, j + 1)?,
                    vertex(i + 1, j + 1)?,
                    vertex(i + 1, j)?,
                );
                target.solid([a, b, d], offset);
                target.solid([b, c, d], offset);
            }
        }
    }
    Ok(())
}

fn bolt(
    target: &mut Surface,
    radius: f64,
    depth: f64,
    sides: usize,
    offset: V3,
) -> Result<(), String> {
    let directions = (0..=sides)
        .map(|i| {
            let a = i as f64 / sides as f64 * TAU;
            [a.sin(), 0., a.cos()]
        })
        .collect::<Vec<_>>();
    let [high, low] = [depth / 2., -depth / 2.];
    for pair in directions.windows(2) {
        let side = |r: V3, y| -> Result<(V3, V3), String> {
            Ok(([r[0] * radius, y, r[2] * radius], unit(r)?))
        };
        let (a, b, c, d) = (
            side(pair[0], high)?,
            side(pair[0], low)?,
            side(pair[1], low)?,
            side(pair[1], high)?,
        );
        target.solid([a, b, d], offset);
        target.solid([b, c, d], offset);
    }
    for (y, sign) in [(high, 1.), (low, -1.)] {
        let n = [0., sign, 0.];
        for pair in directions.windows(2) {
            let end = |r: V3| ([r[0] * radius, y, r[2] * radius], n);
            let (a, b, c) = (end(pair[0]), end(pair[1]), ([0., y, 0.], n));
            target.solid(if sign > 0. { [a, b, c] } else { [b, a, c] }, offset);
        }
    }
    Ok(())
}

fn marking(target: &mut Surface, station: &Station, paper: bool) -> Result<(), String> {
    let (width, height, level, grid, thumb, row) = if paper {
        (0.26, 0.15, -0.225, 5, 1., 1.)
    } else {
        (0.68, 0.34, 0., 1, 0.13, 0.)
    };
    let point = |[u, v]: [f64; 2]| {
        let x = (u - 0.5) * width;
        let z = (0.5 - v) * height;
        let tilt = if station.variant == 0 { 0.056 } else { -0.045 } * thumb;
        let curl = if paper {
            0.01 * ((u - 0.55) / 0.45).max(0.).powi(2) * v.powi(3)
        } else {
            0.
        };
        [
            station.mark_x + x - z * tilt,
            station.reach - (0.0022 + curl),
            station.mark_z + level + z + x * tilt,
        ]
    };
    for j in 0..grid {
        for i in 0..grid {
            let [u, v, x, y] = [i, j, i + 1, j + 1].map(|k| k as f64 / grid as f64);
            for chart in [[[u, v], [u, y], [x, y]], [[u, v], [x, y], [x, v]]] {
                let p = chart.map(point);
                let n = unit(cross(sub(p[1], p[0]), sub(p[2], p[0])))?;
                target.triangle(
                    p,
                    [n; 3],
                    chart.map(|[u, v]| [(station.variant as f64 + u) / 2., (row + v) / 2.]),
                );
            }
        }
    }
    Ok(())
}

fn draw(station: &Station, cancelled: &dyn Fn() -> bool) -> Result<[Surface; 5], String> {
    let Station { radius, reach, .. } = *station;
    let (mut seat, mut zinc, mut hardware, mut ink, mut docket) = (
        Surface::new("seat"),
        Surface::new("zinc"),
        Surface::new("hardware"),
        Surface::new("ink"),
        Surface::new("docket"),
    );
    for turn in [0., PI] {
        if cancelled() {
            return Err("Maintenance station cancelled.".into());
        }
        clamp_half(
            &mut seat,
            radius - 0.0006,
            radius + 0.003,
            [turn + 0.065, turn + PI - 0.065],
            0.088,
        )?;
        clamp_half(
            &mut zinc,
            radius + 0.002,
            radius + 0.01,
            [turn + 0.08, turn + PI - 0.08],
            0.073,
        )?;
    }
    for sign in [-1., 1.] {
        let x = sign * (radius + 0.024);
        for y in [-0.011, 0.011] {
            block(&mut zinc, [0.047, 0.015, 0.046], [x, y, 0.], 0.003)?;
        }
        for (r, depth, sides, y) in [
            (0.009, 0.06, 10, -0.002),
            (0.017, 0.004, 16, -0.02),
            (0.014, 0.012, 6, -0.028),
            (0.013, 0.01, 6, 0.024),
        ] {
            bolt(&mut hardware, r, depth, sides, [x, y, 0.])?;
        }
    }
    block(
        &mut zinc,
        [0.029, reach - radius - 0.005, 0.042],
        [0., (reach + radius) / 2., 0.],
        0.,
    )?;
    block(
        &mut zinc,
        [0.13, 0.007, 0.075],
        [0., reach - 0.0035, 0.],
        0.003,
    )?;
    for x in [-0.046, 0.046] {
        bolt(&mut hardware, 0.009, 0.006, 6, [x, reach - 0.009, 0.])?;
    }
    marking(&mut ink, station, false)?;
    marking(&mut docket, station, true)?;
    Ok([seat, zinc, hardware, ink, docket])
}

pub(super) fn maintenance_station(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut arguments = Arguments::new(name, values);
    let station = Station {
        radius: arguments.bounded("radius", 0.055, RADIUS)?,
        reach: arguments.bounded("reach", 0.16, REACH)?,
        mark_x: arguments.bounded("markX", 0.43, -1.5..=1.5)?,
        mark_z: arguments.bounded("markZ", 0.1, -1.5..=1.5)?,
        variant: arguments.integer("variant", 0, 0..=1)?,
    };
    arguments.finish()?;
    if !hardware_fits(station.radius, station.reach) {
        return Err(format!(
            "{name}: reach must leave room between the pipe and wall mount."
        ));
    }
    let mut meshes: Vec<_> = draw(&station, cancelled)?
        .into_iter()
        .map(|surface| ItemMesh {
            id: surface.slot.into(),
            material_slot: surface.slot.into(),
            indices: (0..surface.positions.len() as u32).collect(),
            colors: vec![[1.; 4]; surface.positions.len()],
            positions: surface.positions,
            normals: surface.normals,
            uvs: surface.uvs,
            additional_uvs: Default::default(),
            vertex_attributes: Default::default(),
            tangents: Vec::new(),
            roles: Vec::new(),
        })
        .collect();
    for mesh in &mut meshes {
        mesh.share_vertices();
    }
    Ok(NativeOutput {
        meshes,
        attachments: Vec::new(),
    })
}
