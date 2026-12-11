//! Formed border, recessed throat and two blade banks for an open supply register.

use crate::itemspec::{
    definition::{ItemMesh, NativeOutput, Values},
    native::Arguments,
};
use serde::{Deserialize, Serialize};
use superspec_geometry::{
    V3,
    math::{cross, dot, length, scale, sub},
};

const DIMENSION: std::ops::RangeInclusive<f64> = 0.08..=4.;
const RIM: f64 = 0.016;
const WINDING: [usize; 6] = [0, 1, 2, 0, 2, 3];
const LABELS: [&str; 4] = ["border", "throat", "rear-vanes", "blades"];

/// Metre frame at the center of the mounting aperture.
#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Frame {
    pub origin: V3,
    pub across: V3,
    pub up: V3,
    pub outward: V3,
}

impl Frame {
    const ITEM: Self = Self {
        origin: [0.; 3],
        across: [1., 0., 0.],
        up: [0., 0., 1.],
        outward: [0., -1., 0.],
    };

    pub(crate) fn validate(self) -> Result<(), String> {
        let axes = [self.across, self.up, self.outward];
        if self
            .origin
            .iter()
            .any(|x| !x.is_finite() || x.abs() > f64::from(f32::MAX))
            || axes.iter().any(|axis| {
                (dot(*axis, *axis) - 1.).abs() > 1e-5 || axis.iter().any(|value| !value.is_finite())
            })
            || (dot(self.across, self.up).abs()
                + dot(self.across, self.outward).abs()
                + dot(self.up, self.outward).abs())
                > 1e-5
        {
            return Err("Duct register requires a finite orthonormal mounting frame.".into());
        }
        Ok(())
    }

    fn point(self, [u, v, depth]: V3) -> V3 {
        std::array::from_fn(|axis| {
            self.origin[axis]
                + self.across[axis] * u
                + self.up[axis] * v
                + self.outward[axis] * depth
        })
    }
}

pub struct Geometry {
    pub opening_half: [f64; 2],
    pub meshes: Vec<ItemMesh>,
}

/// Build render-only parts in the supplied frame. The receiver keeps its
/// opening UV interpolation and can assign a different finish to each slot.
pub fn build(
    width: f64,
    height: f64,
    frame: Frame,
    cancelled: &dyn Fn() -> bool,
) -> Result<Geometry, String> {
    if !DIMENSION.contains(&width) || !DIMENSION.contains(&height) {
        return Err("Duct register dimensions must be between 0.08 and 4 meters.".into());
    }
    frame.validate()?;
    if cancelled() {
        return Err("Duct register generation cancelled.".into());
    }
    let [u, v] = [width / 2., height / 2.];
    let [inner_u, inner_v] = [u - RIM, v - RIM];
    let mut meshes = LABELS.map(part);
    let outer = rectangle(u, v, 0.001);
    let hem = rectangle(u - 0.003, v - 0.003, 0.012);
    let rim = rectangle(inner_u, inner_v, 0.008);
    let back = rectangle(inner_u, inner_v, -0.042);
    ring(&mut meshes[0], frame, outer, hem)?;
    ring(&mut meshes[0], frame, hem, rim)?;
    ring(&mut meshes[1], frame, rim, back)?;
    quad(&mut meshes[1], frame, back)?;

    let mut y = -inner_v + 0.021;
    while y < inner_v - 0.005 {
        quad(
            &mut meshes[2],
            frame,
            [
                [-inner_u, y, -0.033],
                [inner_u, y, -0.033],
                [inner_u, y + 0.008, -0.018],
                [-inner_u, y + 0.008, -0.018],
            ],
        )?;
        y += 0.03;
    }
    let count = (2. * inner_u / 0.01905).floor() as usize;
    for index in 0..count {
        if cancelled() {
            return Err("Duct register generation cancelled.".into());
        }
        let x = -inner_u + 2. * inner_u * (index as f64 + 0.5) / count as f64;
        let profile = [
            [x - 0.006, -0.018],
            [x + 0.002, 0.004],
            [x + 0.005, 0.005],
            [x + 0.005, -0.003],
        ];
        for side in 0..profile.len() {
            let [a, at] = profile[side];
            let [b, bt] = profile[(side + 1) % profile.len()];
            quad(
                &mut meshes[3],
                frame,
                [
                    [a, -inner_v, at],
                    [b, -inner_v, bt],
                    [b, inner_v, bt],
                    [a, inner_v, at],
                ],
            )?;
        }
    }
    Ok(Geometry {
        opening_half: [inner_u, inner_v],
        meshes: meshes.into(),
    })
}

pub(super) fn item(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut arguments = Arguments::new(name, values);
    let width = arguments.bounded("width", 0.56, DIMENSION)?;
    let height = arguments.bounded("height", 0.19, DIMENSION)?;
    arguments.finish()?;
    Ok(NativeOutput {
        meshes: build(width, height, Frame::ITEM, cancelled)?.meshes,
        ..Default::default()
    })
}

fn part(slot: &str) -> ItemMesh {
    ItemMesh {
        id: slot.into(),
        material_slot: slot.into(),
        positions: Vec::new(),
        normals: Vec::new(),
        uvs: Vec::new(),
        additional_uvs: Default::default(),
        vertex_attributes: Default::default(),
        colors: Vec::new(),
        tangents: Vec::new(),
        indices: Vec::new(),
        roles: Vec::new(),
    }
}

fn rectangle(u: f64, v: f64, depth: f64) -> [V3; 4] {
    [
        [-u, -v, depth],
        [u, -v, depth],
        [u, v, depth],
        [-u, v, depth],
    ]
}

fn ring(mesh: &mut ItemMesh, frame: Frame, a: [V3; 4], b: [V3; 4]) -> Result<(), String> {
    for side in 0..a.len() {
        let next = (side + 1) % a.len();
        quad(mesh, frame, [a[side], a[next], b[next], b[side]])?;
    }
    Ok(())
}

fn quad(mesh: &mut ItemMesh, frame: Frame, points: [V3; 4]) -> Result<(), String> {
    let p = points.map(|point| frame.point(point));
    let normal = cross(sub(p[1], p[0]), sub(p[2], p[0]));
    let normal_length = length(normal);
    if !normal_length.is_finite() || normal_length == 0. {
        return Err("Duct register frame produces a degenerate face.".into());
    }
    let normal = scale(normal, 1. / normal_length);
    // Map each fold in meters along its own surface, independent of the mounting frame.
    let across = sub(points[1], points[0]);
    let across = scale(across, 1. / length(across));
    let up = sub(points[3], points[0]);
    let up = sub(up, scale(across, dot(up, across)));
    let up = scale(up, 1. / length(up));
    let uvs = points.map(|point| {
        let offset = sub(point, points[0]);
        [dot(offset, across), dot(offset, up)]
    });
    let first = mesh.positions.len() as u32;
    mesh.positions.extend(WINDING.map(|index| p[index]));
    mesh.normals.extend([normal; WINDING.len()]);
    mesh.uvs.extend(WINDING.map(|index| uvs[index]));
    mesh.colors.extend([[1.; 4]; WINDING.len()]);
    mesh.indices.extend(first..first + WINDING.len() as u32);
    Ok(())
}
