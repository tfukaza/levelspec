//! Bind painted finish recipes to Kowloon receiving faces.
use super::{
    bake_jobs::{Job, Recipe as RasterRecipe},
    fixture::Fixture,
    pen::Tint,
    weathered,
};
use crate::materialspec::finishes::painted::{Recipe, coordinate};
use superspec_geometry::V3;

/// A complete recipe shared by several rails and inset faces in the same local chart.
pub struct Surface {
    pub recipe: Recipe,
    pub group: String,
    pub density: f64,
}
impl Surface {
    fn validate(&self, slot: &str) -> Result<(), String> {
        self.recipe.validate()?;
        if slot.is_empty()
            || self
                .group
                .len()
                .saturating_add(slot.len())
                .saturating_add(1)
                > 4096
        {
            return Err("Paint group exceeds identity budget.".into());
        }
        super::surface::Layout::new(weathered::raster_settings(
            self.recipe.finish.bounds,
            self.density,
        ))?;
        Ok(())
    }
}
/// Replaces inherited appearance on this face, preserving its modeled bevel and winding.
pub fn face(
    drawing: &mut Fixture<'_, '_>,
    slot: &str,
    points: &[V3],
    tint: V3,
    surface: Option<&Surface>,
) -> Result<(), String> {
    let surface = surface.filter(|_| !drawing.mesh.surveying());
    if points.len() < 3 || points.len() > 4096 || points.iter().flatten().any(|v| !coordinate(*v)) {
        return Err("Painted face requires bounded geometry.".into());
    }
    let Some(surface) = surface else {
        return drawing.pen.face(
            drawing.mesh,
            slot,
            points,
            [0., 1., 0.],
            &Tint::Color(tint),
            drawing.repeat(slot),
            None,
            None,
        );
    };
    surface.validate(slot)?;
    super::bake_jobs::face(
        drawing,
        slot,
        points,
        Job {
            recipe: RasterRecipe::Paint(surface.recipe.clone()),
            density: surface.density,
        },
        format!("{}/{slot}", surface.group),
    )
}
pub fn panel(
    drawing: &mut Fixture<'_, '_>,
    slot: &str,
    bounds: [f64; 4],
    depth: f64,
    tint: V3,
    surface: Option<&Surface>,
) -> Result<(), String> {
    face(
        drawing,
        slot,
        &[
            [bounds[0], depth, bounds[1]],
            [bounds[2], depth, bounds[1]],
            [bounds[2], depth, bounds[3]],
            [bounds[0], depth, bounds[3]],
        ],
        tint,
        surface,
    )
}
pub fn cuboid(
    drawing: &mut Fixture<'_, '_>,
    slot: &str,
    low: V3,
    high: V3,
    tint: V3,
    omit: &str,
    surface: Option<&Surface>,
) -> Result<(), String> {
    if surface.is_none() || omit.contains('f') {
        return drawing.cuboid(slot, low, high, tint, omit);
    }
    if !drawing.mesh.surveying() {
        surface.unwrap().validate(slot)?;
    }
    if low.iter().chain(&high).any(|v| !coordinate(*v)) || (0..3).any(|i| low[i] >= high[i]) {
        return Err("Painted box requires positive finite dimensions.".into());
    }
    drawing.cuboid(slot, low, high, tint, &format!("{omit}f"))?;
    panel(
        drawing,
        slot,
        [low[0], low[2], high[0], high[2]],
        high[1],
        tint,
        surface,
    )
}
