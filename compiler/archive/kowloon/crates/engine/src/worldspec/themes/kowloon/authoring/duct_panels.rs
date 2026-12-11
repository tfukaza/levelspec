//! Folded longitudinal locks and transverse beads on existing duct faces.
use superspec_geometry::{
    V3,
    math::{add, cross, dot, scale, sub},
};
use superspec_model::instances::LocalMesh;

const BEAD_PITCH: f64 = 0.3048; // 12-inch centers
const END_MARGIN: f64 = 0.014;
const FLANGE_GAP: f64 = 0.065;
pub const MAX_VERTICES: usize = 1_000_000;
pub const MAX_FACES: usize = 4096;
pub const MAX_OPENINGS: usize = 256;
pub const MAX_CONTACT_POINTS: usize = 250_000;

pub struct Request<'a> {
    pub faces: &'a [Face],
    pub openings: &'a [Opening],
    pub metal_points: &'a [V3],
    pub trim: Trim,
    pub columns: f64,
    pub repeat: f64,
}

/// A single rectangular route face in the native Z-up frame.
pub struct Face {
    pub corners: [V3; 4],
    pub normal: V3,
    pub width: f64,
    pub length: f64,
    pub end_uv: [f64; 2],
    pub straight: bool,
    pub lock: bool,
}

pub struct Opening {
    pub normal: V3,
    pub min: V3,
    pub max: V3,
}

pub struct Trim {
    pub start: f64,
    pub count: f64,
}

#[derive(Clone, Copy)]
struct Vertex {
    p: V3,
    uv: [f64; 2],
}

fn lerp(a: V3, b: V3, t: f64) -> V3 {
    add(a, scale(sub(b, a), t))
}

fn length(v: V3) -> f64 {
    dot(v, v).sqrt()
}

fn normalize(v: V3) -> V3 {
    let size = length(v);
    scale(v, if size == 0. { 1. } else { size.recip() })
}

impl Face {
    fn vertex(
        &self,
        request: &Request<'_>,
        u: f64,
        v: f64,
        height: f64,
        across: f64,
        station: f64,
    ) -> Vertex {
        let [a, b, c, d] = self.corners;
        let s = u / self.width;
        Vertex {
            p: add(
                lerp(lerp(a, b, s), lerp(d, c, s), v / self.length),
                scale(self.normal, height),
            ),
            uv: [
                (request.trim.start + across * request.trim.count) / request.columns,
                station / request.repeat,
            ],
        }
    }

    fn quad(&self, mesh: &mut LocalMesh, mut vertices: [Vertex; 4]) -> Result<(), String> {
        if mesh.positions.len() + 4 > MAX_VERTICES {
            return Err("Duct panel detail exceeds its vertex allowance.".into());
        }
        let [p, q, _, s] = vertices.map(|v| v.p);
        let mut normal = normalize(cross(sub(q, p), sub(s, p)));
        if dot(normal, self.normal) < 0. {
            vertices.reverse();
            normal = scale(normal, -1.);
        }
        let i = mesh.positions.len() as u32;
        for v in vertices {
            mesh.positions.push(v.p);
            mesh.normals.push(normal);
            mesh.uvs.push(v.uv);
        }
        mesh.indices.extend([i, i + 1, i + 2, i, i + 2, i + 3]);
        Ok(())
    }

    fn lock(&self, request: &Request<'_>, mesh: &mut LocalMesh) -> Result<(), String> {
        // The buried foot avoids coplanarity where the folded pocket enters the sheet.
        let profile = [
            [0.001, -0.0003],
            [0.0025, 0.0047],
            [0.009, 0.005],
            [0.0105, 0.002],
            [0.012, -0.0003],
        ];
        let vertex = |u, v, h, station| self.vertex(request, u, v, h, (u - 0.001) / 0.011, station);
        let [start, end] = self.end_uv.map(|v| v * request.repeat);
        for part in profile.windows(2) {
            let [[u0, h0], [u1, h1]] = [part[0], part[1]];
            self.quad(
                mesh,
                [
                    vertex(u0, 0., h0, start),
                    vertex(u1, 0., h1, start),
                    vertex(u1, self.length, h1, end),
                    vertex(u0, self.length, h0, end),
                ],
            )?;
        }
        Ok(())
    }

    fn contacts(&self, points: &[V3]) -> Vec<[f64; 2]> {
        let [a, b, _, d] = self.corners;
        let axis = normalize(sub(d, a));
        let mid = lerp(a, b, 0.5);
        let mut contacts: Vec<_> = points
            .iter()
            .filter_map(|&p| {
                let delta = sub(p, mid);
                let station = dot(axis, delta);
                ((0. ..=self.length).contains(&station)
                    && length(add(delta, scale(axis, -station))) < self.width / 2. + 0.09)
                    .then_some(station)
            })
            .collect();
        contacts.sort_unstable_by(f64::total_cmp);
        let mut intervals: Vec<[f64; 2]> = Vec::new();
        for station in contacts {
            if let Some(last) = intervals
                .last_mut()
                .filter(|last| station - last[1] < FLANGE_GAP)
            {
                last[1] = station;
            } else {
                intervals.push([station, station]);
            }
        }
        intervals.push([self.length; 2]);
        intervals
    }

    fn bead(&self, request: &Request<'_>, mesh: &mut LocalMesh, v: f64) -> Result<(), String> {
        let middle = self.vertex(request, self.width / 2., v, 0., 0., 0.).p;
        if request.openings.iter().any(|opening| {
            dot(self.normal, opening.normal) > 0.95
                && (0..3).all(|axis| {
                    middle[axis] >= opening.min[axis] - 0.015
                        && middle[axis] <= opening.max[axis] + 0.015
                })
        }) {
            return Ok(());
        }
        let profile = [
            [-0.009, -0.00025],
            [-0.004, 0.0038],
            [0.002, 0.0048],
            [0.008, -0.00025],
        ];
        let ends = [
            [END_MARGIN, 0.],
            [END_MARGIN + 0.011, 1.],
            [self.width - END_MARGIN - 0.011, 1.],
            [self.width - END_MARGIN, 0.],
        ];
        let vertex = |u, offset, height, fraction| {
            self.vertex(
                request,
                u,
                v + offset,
                height * fraction,
                (offset + 0.009) / 0.017,
                u + v,
            )
        };
        for section in profile.windows(2) {
            let [[v0, h0], [v1, h1]] = [section[0], section[1]];
            for span in ends.windows(2) {
                let [[u0, f0], [u1, f1]] = [span[0], span[1]];
                self.quad(
                    mesh,
                    [
                        vertex(u0, v0, h0, f0),
                        vertex(u1, v0, h0, f1),
                        vertex(u1, v1, h1, f1),
                        vertex(u0, v1, h1, f0),
                    ],
                )?;
            }
        }
        Ok(())
    }
}

pub fn geometry(request: Request<'_>, cancelled: &dyn Fn() -> bool) -> Result<LocalMesh, String> {
    if request.faces.len() > MAX_FACES
        || request.openings.len() > MAX_OPENINGS
        || request.metal_points.len() > MAX_CONTACT_POINTS
        || request.faces.len() * request.metal_points.len() > 12_000_000
        || ![request.columns, request.repeat, request.trim.count]
            .into_iter()
            .all(|n| n.is_finite() && n > 0.)
        || !request.trim.start.is_finite()
        || request.trim.start < 0.
        || request.trim.start + request.trim.count > request.columns
    {
        return Err("Duct panel supports and trim must fit their allowances.".into());
    }
    if request
        .metal_points
        .iter()
        .flatten()
        .any(|v| !v.is_finite())
        || request.openings.iter().any(|opening| {
            opening
                .normal
                .iter()
                .chain(&opening.min)
                .chain(&opening.max)
                .any(|v| !v.is_finite())
                || (0..3).any(|axis| opening.min[axis] > opening.max[axis])
        })
    {
        return Err("Duct panel openings and fittings require finite metric coordinates.".into());
    }
    let mut mesh = LocalMesh {
        positions: Vec::new(),
        normals: Vec::new(),
        uvs: Vec::new(),
        colors: Vec::new(),
        indices: Vec::new(),
        tangents: Vec::new(),
        vertex_attributes: Default::default(),
    };
    for face in request.faces {
        if cancelled() {
            return Err("Duct panel authoring cancelled.".into());
        }
        if ![face.width, face.length]
            .into_iter()
            .all(|n| n.is_finite() && n > 0. && n <= 1000.)
            || face
                .corners
                .iter()
                .flatten()
                .chain(&face.normal)
                .chain(&face.end_uv)
                .any(|v| !v.is_finite())
        {
            return Err(
                "Duct panels require finite metric coordinates and positive dimensions.".into(),
            );
        }
        if face.lock {
            face.lock(&request, &mut mesh)?;
        }
        if face.straight && face.length >= BEAD_PITCH {
            let mut at = 0.;
            for [next, end] in face.contacts(request.metal_points) {
                let mut v = at + BEAD_PITCH / 2.;
                while v < next - FLANGE_GAP {
                    face.bead(&request, &mut mesh, v)?;
                    v += BEAD_PITCH;
                }
                at = end;
            }
        }
    }
    Ok(mesh)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fittings_restart_the_bead_spacing_and_openings_keep_their_clearance() {
        let face = Face {
            corners: [[0., 0., 0.], [0.32, 0., 0.], [0.32, 0.9, 0.], [0., 0.9, 0.]],
            normal: [0., 0., 1.],
            width: 0.32,
            length: 0.9,
            end_uv: [0.25, 0.7],
            straight: true,
            lock: true,
        };
        let opening = Opening {
            normal: [0., 0., 1.],
            min: [0.03, 0.47, -0.03],
            max: [0.29, 0.57, 0.03],
        };
        let request = Request {
            faces: &[face],
            openings: &[opening],
            metal_points: &[[0.16, 0.35, 0.03], [0.16, 0.36, 0.03]],
            trim: Trim {
                start: 36.,
                count: 20.,
            },
            columns: 100.,
            repeat: 2.,
        };
        // Four folded quads, then nine for the bead at 0.1524 m and nine at 0.8172 m.
        // The fitting restarts the next family at 0.5124 m, inside the opening.
        let mesh = geometry(request, &|| false).unwrap();
        assert_eq!(mesh.indices.len(), (4 + 2 * 9) * 6);
        assert_eq!(mesh.positions.len(), 88);
        assert!(
            mesh.positions[16..52]
                .iter()
                .all(|p| (0.14..0.17).contains(&p[1]))
        );
        assert!(
            mesh.positions[52..]
                .iter()
                .all(|p| (0.80..0.83).contains(&p[1]))
        );
        assert!(mesh.normals.iter().all(|n| n[2] > 0.));
        assert!(mesh.uvs.iter().all(|uv| (0.36..=0.56).contains(&uv[0])));
    }
}
