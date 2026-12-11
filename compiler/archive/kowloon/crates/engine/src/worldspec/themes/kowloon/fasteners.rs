//! Solid washers and chamfered hexagonal bolt heads, in fixture-local meters.
use super::fixture::Fixture;
use crate::materialspec::color::shade;
use superspec_geometry::{V3, mesh::fasteners::HexBolt};

pub fn bolt(
    drawing: &mut Fixture<'_, '_>,
    slot: &str,
    center: V3,
    out: V3,
    radius: f64,
    tint: V3,
    weathering: Option<&super::weathered::Settings>,
) -> Result<(), String> {
    // A bolt head is a few millimetres across: no reduced level draws one.
    if drawing.mesh.graphics_detail().reduced() {
        return Ok(());
    }
    let original = drawing.pen.clone();
    if let Some(settings) = weathering {
        drawing.pen = original.with_weathering(
            drawing.mesh,
            settings.clone(),
            crate::materialspec::finishes::metal::Kind::Frame,
            None,
            vec![slot.into()],
        )?;
    }
    let result = bolt_geometry(drawing, slot, center, out, radius, tint);
    drawing.pen = original;
    result
}
fn bolt_geometry(
    drawing: &mut Fixture<'_, '_>,
    slot: &str,
    center: V3,
    out: V3,
    radius: f64,
    tint: V3,
) -> Result<(), String> {
    let bolt = HexBolt::new(center, out, radius)
        .filter(|_| tint.iter().all(|value| value.is_finite() && *value >= 0.))
        .ok_or("Bolt requires a bounded positive radius, unit outward axis and finite nonnegative tint.")?;
    drawing.tube(
        slot,
        &[center, bolt.washer_top],
        bolt.washer_radius,
        shade(tint, 0.8),
        12,
    )?;
    drawing.disc(
        slot,
        bolt.washer_top,
        bolt.washer_radius,
        out,
        shade(tint, 0.8),
        12,
    )?;
    drawing.tube(
        slot,
        &[bolt.washer_top, bolt.shoulder],
        bolt.radius,
        tint,
        6,
    )?;
    for (points, hint) in bolt.chamfer()? {
        drawing.face(slot, &points, hint, tint)?;
    }
    drawing.disc(slot, bolt.top, bolt.top_radius, out, tint, 6)
}
