//! Binds profiled trim to a fixture's material slot.
use super::{
    mesh::Mesh,
    pen::{Pen, Tint},
};
use superspec_geometry::mesh::molding::{Edge, Face, Strip};

/// Emits trim without changing its original envelope. Returned edges identify trimmed original edges.
pub fn profiled_strip(
    pen: &Pen,
    mesh: &mut Mesh<'_>,
    slot: &str,
    strip: &Strip<'_>,
    tint: &Tint<'_>,
    repeat: f64,
) -> Result<Vec<Edge>, String> {
    let profile = strip.validate()?;
    mesh.check_work(strip.section.len() * 12)?;
    profile.emit(repeat, |face| match face {
        Face::Side {
            points,
            hint,
            uv,
            normals,
        } => pen.face(
            mesh,
            slot,
            &points,
            hint,
            tint,
            repeat,
            Some(&uv),
            Some(&normals),
        ),
        Face::Cap { points, hint } => pen.face(mesh, slot, &points, hint, tint, repeat, None, None),
    })
}
