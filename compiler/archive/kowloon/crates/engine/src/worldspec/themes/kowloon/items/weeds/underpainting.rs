//! Rounded weed masses with curved leaf cards and one authored pigment atlas.
use crate::itemspec::definition::{ItemMesh, delivery_tangents};
use std::f64::consts::{FRAC_PI_2, PI, TAU};
use superspec_geometry::math::{V3, cos, hypot, length, sin};

const MOUND: [[f64; 6]; 5] = [
    [-0.165, -0.002, 0.087, 0.035, 0.062, -0.26],
    [-0.066, 0.009, 0.113, 0.061, 0.151, 0.1],
    [0.028, -0.012, 0.111, 0.056, 0.1, -0.17],
    [0.114, 0.013, 0.092, 0.046, 0.085, 0.22],
    [0.189, -0.004, 0.047, 0.027, 0.039, -0.16],
];
const SEAM: [[f64; 6]; 4] = [
    [-0.174, 0.001, 0.027, 0.015, 0.024, -0.19],
    [-0.056, -0.003, 0.057, 0.022, 0.061, 0.09],
    [0.012, 0.002, 0.036, 0.018, 0.032, -0.17],
    [0.142, 0.002, 0.039, 0.019, 0.044, 0.16],
];

pub(super) fn mesh(seam: bool, cancelled: &dyn Fn() -> bool) -> Result<ItemMesh, String> {
    let (lobes, leaves): (&[[f64; 6]], usize) = if seam { (&SEAM, 6) } else { (&MOUND, 11) };
    // The source divided each lobe into four charts and used one continuous
    // card for each leaf. Preserve the charts and the unreferenced rim vertices.
    let vertices = lobes.len() * (76 + 15 * leaves);
    let indices = lobes.len() * (252 + 48 * leaves);
    let scene = usize::from(seam);
    let mut mesh = ItemMesh {
        id: format!("node/{scene}/mesh/{scene}/primitive/0"),
        material_slot: "undergrowth".into(),
        positions: Vec::with_capacity(vertices),
        normals: Vec::with_capacity(vertices),
        uvs: Vec::with_capacity(vertices),
        additional_uvs: Default::default(),
        colors: Vec::with_capacity(vertices),
        tangents: Vec::new(),
        vertex_attributes: Default::default(),
        indices: Vec::with_capacity(indices),
        roles: Vec::new(),
    };
    for (index, &[x, y, width, depth, height, angle]) in lobes.iter().enumerate() {
        if cancelled() {
            return Err("Weed underpainting generation cancelled.".into());
        }
        let lobe = Lobe {
            index,
            center: [x, y],
            width,
            depth,
            height,
            rotation: [cos(angle), sin(angle)],
        };
        lobe.body(&mut mesh);
        lobe.leaves(&mut mesh, leaves);
    }
    // The packed normal image is in glTF chart space. Keep that handedness
    // while the ItemSpec vertex stream uses bottom-origin V.
    mesh.tangents = delivery_tangents(&mesh)?;
    for uv in &mut mesh.uvs {
        uv[1] = 1. - uv[1];
    }
    Ok(mesh)
}

fn source_precision(value: f64) -> f64 {
    f64::from(value as f32)
}

struct Lobe {
    index: usize,
    center: [f64; 2],
    width: f64,
    depth: f64,
    height: f64,
    rotation: [f64; 2],
}

impl Lobe {
    fn vertex(
        &self,
        mesh: &mut ItemMesh,
        [x, y, z]: V3,
        normal: V3,
        [u, v]: [f64; 2],
        chart: usize,
        fresh: bool,
    ) {
        let [ca, sa] = self.rotation;
        let [cx, cy] = self.center;
        mesh.positions
            .push([cx + ca * x - sa * y, cy + sa * x + ca * y, z].map(source_precision));
        let [nx, ny, nz] = normal;
        let len = length(normal);
        mesh.normals.push(
            [
                (ca * nx - sa * ny) / len,
                (sa * nx + ca * ny) / len,
                nz / len,
            ]
            .map(source_precision),
        );
        mesh.uvs.push(
            [
                ((chart % 2) as f64 + u) / 2.,
                ((chart >> 1) as f64 + 1. - v) / 2.,
            ]
            .map(source_precision),
        );
        // Cooler rooted pigment gives way to olive at the exposed leaf tips.
        let age = ((if fresh { 0.22 } else { -0.08 })
            + 0.86 * z / self.height
            + 0.07 * sin((self.index * 4) as f64))
        .clamp(0., 1.);
        mesh.colors
            .push([0.49 + 0.51 * age, 0.6 + 0.4 * age, 0.9 - 0.22 * age, 1.].map(source_precision));
    }

    fn body(&self, mesh: &mut ItemMesh) {
        const ROWS: u32 = 4;
        const COLS: u32 = 3;
        let tile = self.index as f64;
        for sector in 0..4 {
            let first = mesh.positions.len() as u32;
            for j in 0..=ROWS {
                for i in 0..=COLS {
                    // One apex vertex for each final fan corner.
                    if j == ROWS && i == 0 {
                        continue;
                    }
                    let [u, v] = [
                        f64::from(i) / f64::from(COLS),
                        f64::from(j) / f64::from(ROWS),
                    ];
                    let theta = (f64::from(sector) + u) * FRAC_PI_2;
                    let phi = v * FRAC_PI_2;
                    let [c, s, cp, sp] = [cos(theta), sin(theta), cos(phi), sin(phi)];
                    let wobble =
                        1. + 0.055 * sin(3. * theta + tile) + 0.023 * sin(5. * theta - 0.7 * tile);
                    let radius = cp * (0.72 + 0.32 * sin(2. * phi)) * wobble;
                    let position = [
                        0.86 * self.width * (radius * c + sp * sp * 0.22 * cos(tile + 0.4)),
                        0.85 * self.depth * (radius * s + sp * sp * 0.19 * sin(tile + 1.)),
                        0.82 * self.height * sp,
                    ];
                    let u = if sector % 2 == 1 { 1. - u } else { u };
                    self.vertex(
                        mesh,
                        position,
                        [cp * c, cp * s, 0.22 + 0.92 * sp],
                        [0.3 + 0.4 * u, 0.3 + 0.4 * v],
                        self.index % 2,
                        false,
                    );
                }
            }
            for j in 0..ROWS {
                for i in 0..COLS {
                    let a = first + j * (COLS + 1) + i;
                    let [b, d, c] = [a + 1, a + COLS + 1, a + COLS + 2];
                    if j + 1 == ROWS {
                        mesh.indices.extend([a, b, d]);
                    } else {
                        mesh.indices.extend([a, b, c, a, c, d]);
                    }
                }
            }
        }
    }

    fn leaves(&self, mesh: &mut ItemMesh, count: usize) {
        const ROWS: u32 = 4;
        const COLS: u32 = 2;
        let tile = self.index as f64;
        for k in 0..count {
            let leaf = k as f64;
            let phase = (leaf * 0.61803398875 + tile * 0.279) % 1.;
            let theta = (leaf + 0.32 * tile + 0.22 * sin(leaf * 7. + tile)) * TAU / count as f64;
            let [cs, sn] = [cos(theta), sin(theta)];
            let side = hypot(self.width * sn, self.depth * cs);
            let [tx, ty] = [-self.width * sn / side, self.depth * cs / side];
            let low = k % 3 == 0;
            let [root, end, root_z, tip_z, arch, width] = if low {
                [
                    0.64,
                    1.38 + 0.27 * phase,
                    0.31,
                    0.018 + 0.045 * phase,
                    0.14,
                    0.32 + 0.12 * phase,
                ]
            } else {
                [
                    0.12 + 0.15 * phase,
                    0.95 + 0.33 * phase,
                    0.66 + 0.1 * phase,
                    0.18 + 0.16 * phase,
                    0.51 + 0.07 * phase,
                    0.32 + 0.24 * phase,
                ]
            };
            let [root_z, tip_z, arch] = [root_z, tip_z, arch].map(|z| z * self.height);
            let width = width * self.width;
            let reach = hypot(self.width * cs, self.depth * sn) * (end - root);
            let first = mesh.positions.len() as u32;
            for j in 0..=ROWS {
                for i in 0..=COLS {
                    let [u, v] = [
                        f64::from(i) / f64::from(COLS),
                        f64::from(j) / f64::from(ROWS),
                    ];
                    let lateral = 2. * u - 1.;
                    let radius = root + (end - root) * v;
                    let bend = sin(PI * v);
                    let dz = tip_z - root_z + PI * arch * cos(PI * v);
                    let tilt = (-dz / hypot(reach, dz)).clamp(-0.68, 0.91);
                    let nz = (1. - tilt * tilt).max(0.).sqrt();
                    let twist = width * 0.42 * bend * (phase - 0.5);
                    let fold = 0.11 * self.height * lateral * lateral * bend;
                    let z = (root_z + (tip_z - root_z) * v + arch * bend - fold).max(0.001);
                    let position = [
                        self.width * cs * radius + tx * (width * lateral + twist),
                        self.depth * sn * radius + ty * (width * lateral + twist),
                        z,
                    ];
                    let normal = [
                        cs * tilt + tx * lateral * 0.26,
                        sn * tilt + ty * lateral * 0.26,
                        nz,
                    ];
                    self.vertex(mesh, position, normal, [u, v], 2 + k % 2, !low);
                }
            }
            for j in 0..ROWS {
                for i in 0..COLS {
                    let a = first + j * (COLS + 1) + i;
                    let [b, d, c] = [a + 1, a + COLS + 1, a + COLS + 2];
                    mesh.indices.extend([a, c, b, a, d, c]);
                }
            }
        }
    }
}
