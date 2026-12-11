//! Two-sided corrugated sheets with a continuous unfolded weathering chart.
use super::{
    fixture::Fixture,
    pen::Tint,
    weathered::{Mapping, Settings},
};
use crate::materialspec::color::shade;
use crate::materialspec::finishes::metal::Kind;
use superspec_geometry::{
    V3,
    math::{dot, scale},
    mesh::corrugated::Corrugation,
};

pub fn draw(
    drawing: &mut Fixture<'_, '_>,
    slot: &str,
    corners: [V3; 4],
    pitch: f64,
    tint: V3,
    weathering: Option<&Settings>,
) -> Result<(), String> {
    let origin = corners[0];
    let corrugation = Corrugation::new(corners, pitch)?;
    if !drawing.mesh.surveying() && tint.iter().any(|v| !v.is_finite() || *v < 0.) {
        return Err("Corrugation requires finite nonnegative tint.".into());
    }
    let sheet = corrugation.prepare()?;
    let pen = if let Some(settings) = weathering.filter(|_| !drawing.mesh.surveying()) {
        let (across, along, unfolded, width, run) = (
            sheet.across,
            sheet.along,
            sheet.unfolded,
            sheet.width,
            sheet.run,
        );
        let axes = [
            scale(across, unfolded / (width * width)),
            scale(along, -1. / run),
        ];
        let format = |v| ryu_js::Buffer::new().format(v).to_owned();
        let key = format!(
            "sheet/{}/{}/{}",
            origin.map(format).join(","),
            format(width),
            format(run)
        );
        drawing.pen.with_weathering(
            drawing.mesh,
            settings.clone(),
            Kind::Sheet,
            Some(Mapping {
                bounds: [0., 0., unfolded, run],
                axes,
                offset: [-dot(origin, axes[0]), run - dot(origin, axes[1])],
                gravity: [-across[2] / unfolded, along[2] / run],
                paint: tint,
                key,
            }),
            vec![slot.into()],
        )?
    } else {
        drawing.pen.clone()
    };
    let repeat = drawing.repeat(slot);
    for (points, raised) in sheet.facets() {
        pen.sheet(
            drawing.mesh,
            slot,
            &points,
            &Tint::Color(shade(tint, if raised { 1. } else { 0.88 })),
            &Tint::Color(shade(tint, 0.6)),
            repeat,
        )?;
    }
    Ok(())
}
