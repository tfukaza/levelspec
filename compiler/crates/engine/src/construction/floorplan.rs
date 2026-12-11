//! Physical frontage and themed rooms beneath a StudioSpec exterior.
use super::procedural::generated;
use superspec_aml::architecture::Node;
use superspec_types::diagnostic::Diagnostic;

pub(super) const LEFT: f64 = -7.2;
pub(super) const FRONT: f64 = -5.2;
pub(super) const FLOOR: f64 = 3.36;
pub(super) const GROUND_BASE: f64 = 0.25;
pub(super) const STREET_GROUND_HEIGHT: f64 = 4.31;
pub(super) const FIRST_OFFICE_SILL: f64 = 4.65;
pub(super) const MIN_RIBBON: f64 = 9.66;
pub(super) const GLAZING_LEFT: f64 = -6.47;

/// Bake only the authored frontage and fitted rooms for a TypeScript-built exterior.
pub(super) fn expand(
    source: &Node,
    assets: &superspec_types::asset::Reader<'_>,
) -> Result<(Node, Vec<Node>), Diagnostic> {
    let width = source.number("width", 14.4);
    let depth = source.number("depth", 10.4);
    let floors = source.number("floors", 4.);
    let grid = |value: f64, start: f64, step: f64, count: f64| {
        let n = ((value - start) / step).round();
        (0. ..=count).contains(&n) && (value - (start + n * step)).abs() < 1e-6
    };
    if !grid(width, 14.4, 1.39, 6.) || !grid(depth, 10.4, 1.3, 5.) || !grid(floors, 2., 1., 7.) {
        return Err(source.fail(
            "AML_INTERIOR",
            "Fitted frontage dimensions must match the Framed Window bay and storey grid.",
        ));
    }
    let height = 20.11 + (floors - 4.) * FLOOR;
    let mut assembly = generated(source, "assembly", source.id.clone(), []);
    let mut owner = source.clone();
    owner.id = source
        .text("floorplan-owner")
        .unwrap_or(&source.id)
        .to_owned();
    let mut declarations =
        super::framed_shell::expand(&owner, &mut assembly, width, depth, height, floors as usize);
    declarations.extend(super::interior::expand(
        &owner,
        &mut assembly,
        &super::framed_shell::ground(width, depth),
        assets,
    )?);
    Ok((assembly, declarations))
}
