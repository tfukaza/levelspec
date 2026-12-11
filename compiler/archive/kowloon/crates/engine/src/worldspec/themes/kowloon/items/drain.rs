//! Lift-out slot castings, their frame, and the mortar bed under the passage drain.

use super::Arguments;
use crate::itemspec::definition::{ItemMesh, NativeOutput, Values};
use std::f64::consts::{FRAC_PI_2, TAU};
use superspec_geometry::{
    V3,
    math::{add, cross, scale, sub, unit},
    profile::bevel_offsets,
    triangulate,
};

const TEXTURE_METRES: f64 = 0.4;
const CORNER_SEGMENTS: usize = 5;
const ARC_SEGMENTS: usize = 10;

pub(super) fn drain(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut arguments = Arguments::new(name, values);
    let count = arguments.integer("modules", 3, 1..=32)?;
    let module = arguments.bounded("moduleLength", 0.8, 0.3..=2.0)?;
    let width = arguments.bounded("bedWidth", 0.224, 0.215..=0.6)?;
    arguments.finish()?;
    let total = module * count as f64;
    let mut bedding = mesh("bedding");
    for (points, normal) in bevel(
        &[rectangle(total + 0.022, width - 0.003, 0.004)],
        0.0019,
        0.0014,
    )? {
        face(&mut bedding, points, normal, [total / 2., 0., 0.0016], 0);
    }

    let mut trough = mesh("trough");
    bar(&mut trough, [0., -0.102, 0.0039], [total, 0.102, 0.00535]);
    let mut frame = mesh("frame");
    for side in [-1., 1.] {
        let y = side * 0.101;
        bar(
            &mut frame,
            [-0.003, y - 0.003, 0.0034],
            [total + 0.003, y + 0.003, 0.009],
        );
    }
    for x in [0., total] {
        bar(
            &mut frame,
            [x - 0.003, -0.098, 0.0034],
            [x + 0.003, 0.098, 0.009],
        );
    }

    let mut profile = vec![rectangle(module - 0.01, 0.193, 0.004)];
    for row in 0..4 {
        let y = (row as f64 - 1.5) * 0.043;
        let start = -module / 2. + if row == 0 { 0.089 } else { 0.046 };
        let end = module / 2. - if row == 3 { 0.089 } else { 0.046 };
        profile.push(slot(start, end, y, 0.0105));
    }
    for side in [-1., 1.] {
        let mut hole = Vec::new();
        arc(
            &mut hole,
            [side * (module / 2. - 0.039), side * 0.065],
            0.009,
            0.,
            -TAU,
        );
        hole.pop();
        profile.push(hole);
    }
    let mut iron = mesh("iron");
    let mut worn = mesh("worn");
    let plate_faces = bevel(&profile, 0.0018, 0.0011)?;
    for plate in 0..count {
        if cancelled() {
            return Err("Passage drain cancelled.".into());
        }
        let offset = [(plate as f64 + 0.5) * module, 0., 0.0071];
        for &(points, normal) in &plate_faces {
            let surface = if normal[2] > 0.12 && normal[2] < 0.92 {
                &mut worn
            } else {
                &mut iron
            };
            face(surface, points, normal, offset, plate);
        }
    }
    Ok(NativeOutput {
        meshes: vec![bedding, trough, frame, iron, worn],
        ..Default::default()
    })
}

fn mesh(slot: &str) -> ItemMesh {
    ItemMesh {
        vertex_attributes: Default::default(),
        id: slot.into(),
        material_slot: slot.into(),
        positions: Vec::new(),
        normals: Vec::new(),
        uvs: Vec::new(),
        additional_uvs: Default::default(),
        colors: Vec::new(),
        tangents: Vec::new(),
        indices: Vec::new(),
        roles: Vec::new(),
    }
}

fn rounded(x: f64) -> f64 {
    f64::from(x as f32)
}

fn face(mesh: &mut ItemMesh, points: [V3; 3], normal: V3, offset: V3, plate: usize) {
    let orientation = if plate.is_multiple_of(2) { 1. } else { -1. };
    for point in points {
        let [x, y, z] = add(point, offset);
        mesh.indices.push(mesh.positions.len() as u32);
        mesh.positions.push([x, y, z]);
        mesh.normals.push(normal.map(rounded));
        mesh.colors.push([1.; 4]);
        // Domain UVs use the opposite V orientation from an exported glTF image.
        mesh.uvs.push([
            orientation * x / TEXTURE_METRES + plate as f64 * 0.371,
            1. - (orientation * y / TEXTURE_METRES + plate as f64 * 0.273),
        ]);
    }
}

fn bar(mesh: &mut ItemMesh, lo: V3, hi: V3) {
    let center = scale(add(lo, hi), 0.5);
    let [a, b, c] = scale(sub(hi, lo), 0.5).map(rounded);
    let corners = [
        [-a, -b, -c],
        [a, -b, -c],
        [a, b, -c],
        [-a, b, -c],
        [-a, -b, c],
        [a, -b, c],
        [a, b, c],
        [-a, b, c],
    ];
    for (quad, normal) in [
        ([1, 2, 6, 5], [1., 0., 0.]),
        ([3, 0, 4, 7], [-1., 0., 0.]),
        ([2, 3, 7, 6], [0., 1., 0.]),
        ([0, 1, 5, 4], [0., -1., 0.]),
        ([4, 5, 6, 7], [0., 0., 1.]),
    ] {
        let [a, b, c, d] = quad.map(|i| corners[i]);
        face(mesh, [a, b, d], normal, center, 0);
        face(mesh, [b, c, d], normal, center, 0);
    }
}

fn bevel(rings: &[Vec<V3>], depth: f64, edge: f64) -> Result<Vec<([V3; 3], V3)>, String> {
    let mut faces = Vec::new();
    let cap = triangulate(rings.to_vec(), &[], &[])?;
    for triangle in cap.triangles {
        let points = triangle.map(|index| point_at(cap.points[index], [0.; 3], depth + edge));
        faces.push((points, [0., 0., 1.]));
    }
    for ring in rings {
        let vectors = bevel_offsets(ring)?;
        for (low, high) in [
            ([-edge, 0.], [0., edge]),
            ([0., edge], [depth, edge]),
            ([depth, edge], [depth + edge, 0.]),
        ] {
            for (a, &start) in ring.iter().enumerate() {
                let b = (a + 1) % ring.len();
                let end = ring[b];
                let a0 = point_at(start, scale(vectors[a], low[1]), low[0]);
                let b0 = point_at(end, scale(vectors[b], low[1]), low[0]);
                let a1 = point_at(start, scale(vectors[a], high[1]), high[0]);
                let b1 = point_at(end, scale(vectors[b], high[1]), high[0]);
                for triangle in [[a0, b0, a1], [b0, b1, a1]] {
                    let normal = unit(cross(
                        sub(triangle[1], triangle[0]),
                        sub(triangle[2], triangle[0]),
                    ))?;
                    if normal[2] >= -0.85 {
                        faces.push((triangle, normal));
                    }
                }
            }
        }
    }
    Ok(faces)
}

fn point_at(point: V3, outset: V3, z: f64) -> V3 {
    [point[0] + outset[0], point[1] + outset[1], z].map(rounded)
}

fn rectangle(width: f64, height: f64, radius: f64) -> Vec<V3> {
    let a = width / 2.;
    let b = height / 2.;
    let r = radius;
    let mut ring = vec![[-a + r, -b, 0.]];
    for (from, corner, to) in [
        ([a - r, -b, 0.], [a, -b, 0.], [a, -b + r, 0.]),
        ([a, b - r, 0.], [a, b, 0.], [a - r, b, 0.]),
        ([-a + r, b, 0.], [-a, b, 0.], [-a, b - r, 0.]),
        ([-a, -b + r, 0.], [-a, -b, 0.], [-a + r, -b, 0.]),
    ] {
        ring.push(from);
        for step in 1..=CORNER_SEGMENTS {
            let t = step as f64 / CORNER_SEGMENTS as f64;
            ring.push(add(
                add(
                    scale(from, (1. - t).powi(2)),
                    scale(corner, 2. * t * (1. - t)),
                ),
                scale(to, t * t),
            ));
        }
    }
    ring.pop();
    ring
}

fn slot(start: f64, end: f64, y: f64, r: f64) -> Vec<V3> {
    let mut ring = vec![[start, y + r, 0.]];
    arc(&mut ring, [end, y], r, FRAC_PI_2, -FRAC_PI_2);
    arc(&mut ring, [start, y], r, -FRAC_PI_2, -3. * FRAC_PI_2);
    ring.pop();
    ring
}

fn arc(ring: &mut Vec<V3>, center: [f64; 2], radius: f64, from: f64, to: f64) {
    for step in 0..=ARC_SEGMENTS {
        let angle = from + (to - from) * step as f64 / ARC_SEGMENTS as f64;
        let [x, y] = center;
        ring.push([x + radius * angle.cos(), y + radius * angle.sin(), 0.]);
    }
}
