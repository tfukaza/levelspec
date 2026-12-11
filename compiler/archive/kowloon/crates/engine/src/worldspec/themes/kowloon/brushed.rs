//! Repeating stainless material charts in fixture-local meters. Curved explicit UVs pass through.
use super::{
    mesh::Mesh,
    pen::{Pen, Tint},
};
use crate::materialspec::finishes::{brushed::coordinates, timber::seed_key, wall::finish_seed};
use superspec_geometry::V3;

#[derive(Clone)]
pub(super) struct Brushed {
    repeat: f64,
    phase: [f64; 2],
    material: &'static str,
}
impl Brushed {
    pub(super) fn new(pen: &Pen, repeat: f64, material: &'static str) -> Result<Self, String> {
        if !repeat.is_finite() || repeat <= 0. {
            return Err("Brushed metal repeat must be positive and finite.".into());
        }
        // The board and stainless finishes use the same exact Three column-major frame serialization.
        let seed = finish_seed(&seed_key(&pen.part, &pen.matrix, &[])?);
        Ok(Self {
            repeat,
            phase: [(seed & 65535) as f64 / 65536., (seed >> 16) as f64 / 65536.],
            material,
        })
    }
    pub(super) fn derived(&self, pen: &Pen) -> Result<Self, String> {
        Self::new(pen, self.repeat, self.material)
    }
    #[allow(clippy::too_many_arguments)]
    pub(super) fn face(
        &self,
        pen: &Pen,
        mesh: &mut Mesh<'_>,
        slot: &str,
        points: &[V3],
        hint: V3,
        tint: &Tint<'_>,
        repeat: f64,
        uv: Option<&[[f64; 2]]>,
        normals: Option<&[V3]>,
    ) -> Result<(), String> {
        if slot != "metal" {
            return pen.face_raw(mesh, slot, points, hint, tint, repeat, uv, normals);
        }
        if uv.is_some() || mesh.surveying() || !(3..=4096).contains(&points.len()) {
            return pen.face_raw(mesh, self.material, points, hint, tint, repeat, uv, normals);
        }
        let coordinates = coordinates(points, hint, self.repeat, self.phase);
        pen.face_raw(
            mesh,
            self.material,
            points,
            hint,
            tint,
            repeat,
            Some(&coordinates),
            normals,
        )
    }
}
