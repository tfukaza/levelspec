//! Street and service fixtures for the shared Ultra facade.
use super::{Arguments, draw, fixture, weathering};
use crate::itemspec::definition::{NativeOutput, Values};
use crate::materialspec::color::shade;
use crate::worldspec::themes::kowloon::{
    fixture::Fixture,
    household,
    pen::Tint,
    signs::lettering::{self, Direction, Face, Style},
};
use superspec_types::color::srgb;
use superspec_types::rng::SeededRng;

/// Digits use the same atlas as the storefront signs.
fn number_tile(d: &mut Fixture<'_, '_>, x: f64, z: f64, rng: &mut SeededRng) -> Result<(), String> {
    let body = srgb(rng.pick(&["#d2c4a1", "#dad3bb", "#a3b4ad"]));
    let ink = srgb(rng.pick(&["#233737", "#273544", "#723d31"]));
    d.cuboid(
        "paint",
        [x - 0.121, 0., z],
        [x + 0.121, 0.015, z + 0.132],
        shade(body, 0.81),
        "b",
    )?;
    d.panel(
        "paint",
        [x - 0.112, x + 0.112, z + 0.009, z + 0.123],
        0.0155,
        ink,
    )?;
    d.panel(
        "paint",
        [x - 0.106, x + 0.106, z + 0.015, z + 0.117],
        0.016,
        body,
    )?;
    let address = rng.integer(8, 148).to_string();
    for glyph in lettering::letter(
        &address,
        [x - 0.093, z + 0.028, 0.186, 0.076],
        Style {
            face: Face::Hei,
            direction: Direction::Ltr,
            ink,
            lift: 0.018,
            shadow: None,
        },
        true,
        1.,
    )? {
        let points: Vec<_> = glyph
            .points
            .iter()
            .map(|&[x, z]| [x, glyph.lift, z])
            .collect();
        let uvs: Vec<_> = glyph
            .points
            .iter()
            .map(|&[x, z]| glyph.mapping.at(x, z))
            .collect();
        d.pen.face(
            d.mesh,
            &glyph.slot,
            &points,
            [0., 1., 0.],
            &Tint::Color(glyph.tint),
            1.,
            Some(&uvs),
            None,
        )?;
    }
    for offset in [-0.096, 0.096] {
        d.disc(
            "metal",
            [x + offset, 0.0175, z + 0.066],
            0.005,
            [0., 1., 0.],
            ink,
            7,
        )?;
    }
    Ok(())
}

/// Attach a caged bulkhead and address to the solid lintel above a ground bay.
pub(super) fn entry_details(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let height = a.bounded("height", 3.3, 3.2..=6.)?;
    let lamp = a.boolean("lamp", true)?;
    let seed = a.seed()?;
    a.finish()?;
    let mut rng = SeededRng::from_text(&seed);
    draw(cancelled, |mesh| {
        let d = &mut fixture(mesh, "entry-details")?;
        if lamp {
            household::bulkhead_with_rise(
                d,
                0.,
                height - 0.38,
                &weathering(&seed, 0.),
                Some(0.013),
                0.30,
            )?;
        }
        let side = if rng.chance(0.5) { -1. } else { 1. };
        number_tile(d, side * 0.29, height - 0.323, &mut rng)
    })
}

/// Cardboard folded against the service wall with its feet flush with the paving.
fn folded_cardboard(d: &mut Fixture<'_, '_>, x: f64, rng: &mut SeededRng) -> Result<(), String> {
    let tone = srgb("#af8e60");
    for (i, offset) in [-0.03, 0.13].into_iter().enumerate() {
        let left = x + offset;
        let width = rng.float(0.27, 0.38);
        let height = rng.float(0.24, 0.48);
        let foot = 0.080 + i as f64 * 0.016;
        let top = 0.024 + i as f64 * 0.016;
        let panel = [
            [left, foot, 0.003],
            [left + width, foot, 0.003],
            [left + width * 0.91, top, height],
            [left + width * 0.06, top, height * 0.94],
        ];
        let reverse = panel.map(|[x, y, z]| [x, y - 0.006, z]);
        d.face(
            "paint",
            &panel,
            [0., 1., 0.],
            shade(tone, rng.float(0.84, 1.09)),
        )?;
        d.face("paint", &reverse, [0., -1., 0.], shade(tone, 0.73))?;
        let seam = left + width * 0.60;
        d.face(
            "paint",
            &[
                [seam, foot + 0.001, 0.005],
                [seam + 0.027, foot + 0.001, 0.005],
                [seam + 0.027, top + 0.002, height * 0.90],
                [seam, top + 0.002, height * 0.90],
            ],
            [0., 1., 0.],
            shade(tone, 1.26),
        )?;
    }
    Ok(())
}

/// Meter boxes and short runs terminate at a junction on a closed service face.
pub(super) fn service_details(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let seed = a.seed()?;
    a.finish()?;
    let mut rng = SeededRng::from_text(&seed);
    let count = if rng.chance(0.66) { 2 } else { 1 };
    let x = -(count as f64 * 0.30 - 0.06) / 2.;
    let z = rng.float(0.89, 1.11);
    draw(cancelled, |mesh| {
        let d = &mut fixture(mesh, "service-details")?;
        household::meter_bank_with(d, x, z, count, &mut rng, &weathering(&seed, 0.), 1.15)?;
        let junction = d.pen.moved([x + 0.12, 0., z + 1.20])?;
        super::hardware::junction(
            &mut super::on(d.mesh, junction)?,
            [0.17, 0.15, 0.075],
            srgb(rng.pick(&["#868f88", "#798b95", "#a7a491"])),
            0,
        )?;
        if count == 2 {
            let y = 0.03;
            d.tube(
                "metal",
                &[[x + 0.21, y, z + 1.27], [x + 0.42, y, z + 1.27]],
                0.012,
                srgb("#757b73"),
                8,
            )?;
        }
        if rng.chance(0.72) {
            folded_cardboard(d, x + 0.33, &mut rng)?;
        }
        Ok(())
    })
}

/// A rolled bamboo shade, partly lowered. Origin is the top center of the
/// opening on its wall plane. Cable ties and brackets bear on the wall above it.
pub(super) fn roll_blind(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let width = a.bounded("width", 1.0, 0.4..=2.3)?;
    let drop = a.bounded("drop", 0.40, 0.16..=0.72)?;
    let seed = a.seed()?;
    a.finish()?;
    let mut rng = SeededRng::from_text(&seed);
    let bamboo = srgb(rng.pick(&["#8c7653", "#a18b69", "#8e8e70"]));
    let steel = srgb("#5b5e53");
    let half = width / 2.;
    let slats = (drop / 0.035).ceil() as usize;
    let pitch = drop / slats as f64;
    draw(cancelled, |mesh| {
        let d = &mut fixture(mesh, "roll-blind")?;
        d.tube(
            "paint",
            &[[-half, 0.055, 0.018], [half, 0.055, 0.018]],
            0.033,
            bamboo,
            11,
        )?;
        for row in 0..slats {
            let top = -(row as f64 * pitch);
            let end = rng.float(-0.005, 0.005);
            let y = 0.062 + rng.float(-0.003, 0.003);
            let tint = shade(bamboo, rng.float(0.83, 1.13));
            d.cuboid(
                "paint",
                [-half, y - 0.008, top - pitch * 0.93],
                [half + end, y + 0.007, top],
                tint,
                "b",
            )?;
        }
        for x in [-half * 0.77, half * 0.77] {
            d.cuboid(
                "metal",
                [x - 0.022, 0., 0.004],
                [x + 0.022, 0.018, 0.084],
                steel,
                "b",
            )?;
            d.bar("metal", [x, 0.008, 0.061], [x, 0.061, 0.028], 0.018, steel)?;
            d.tube(
                "paint",
                &[[x, 0.073, 0.010], [x, 0.073, -drop + 0.01]],
                0.004,
                shade(bamboo, 0.58),
                5,
            )?;
        }
        d.bar(
            "paint",
            [-half, 0.059, -drop],
            [half, 0.059, -drop],
            0.025,
            shade(bamboo, 0.80),
        )
    })
}
