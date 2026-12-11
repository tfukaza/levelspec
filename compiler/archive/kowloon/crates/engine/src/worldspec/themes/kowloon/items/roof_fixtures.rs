//! Native rooftop tanks, access structures and furnishings.
use super::signage::sign_settings;
use super::{Arguments, NativeOutput, Values, binding, draw, kit, on, room_pen, weathering};
use crate::worldspec::themes::kowloon::{roof_access, rooftop, water_tanks};
use superspec_graphics::GraphicsDetail;
use superspec_types::rng::SeededRng;

/// `kowloon/water-tank`: a rooftop water tank on its stand, round stainless or boxed, with
/// inlet pipework (roof frame). Anchor: bottom-centre of the stand. Parameters: `kind`
/// (`round` | `box`, `round`), `seed`, and what a round tank may fix instead of its seed:
/// `radius` (m, 0.3–1.5), `height` (m of shell, 0.6–3), `stand` (m of stand under it, 0.2–3),
/// `ribs` (rolled ribs round the shell, 0–24; three hoops when left out) and `lid` (m of rise
/// of a conical lid, 0–1, 0: the flat top), `shell` (a colour tinting the stainless shell, its
/// lid and ribs; none: the plain metal). Either kind takes `ladder` (degrees from +X of the side
/// its access ladder stands on; the whole tank turns about its anchor, 180 when left out).
pub(super) fn water_tank(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let round = a.text("kind", "round")?;
    if round != "round" && round != "box" {
        return Err(format!("{name}: kind must be one of round, box."));
    }
    let ladder = a.optional_number("ladder")?;
    if ladder.is_some_and(|angle| !(-360. ..=360.).contains(&angle)) {
        return Err(format!("{name}: ladder must lie in -360..360 degrees."));
    }
    let shell = if values.contains_key("shell") {
        Some(a.color("shell", "#ffffff")?)
    } else {
        None
    };
    let key = a.seed()?;
    let shape = water_tanks::RoundShape {
        radius: a.optional_number("radius")?,
        height: a.optional_number("height")?,
        stand: a.optional_number("stand")?,
        ribs: match a.optional_number("ribs")? {
            None => None,
            Some(n) if n.fract() == 0. && (0. ..=24.).contains(&n) => Some(n as usize),
            Some(_) => return Err(format!("{name}: ribs must be a whole number in 0..24.")),
        },
        lid: a.bounded("lid", 0., 0. ..=1.)?,
        shell,
    };
    a.finish()?;
    if round == "box"
        && ["radius", "height", "stand", "ribs", "lid", "shell"]
            .iter()
            .any(|key| values.contains_key(*key))
    {
        return Err(format!(
            "{name}: radius, height, stand, ribs, lid and shell shape a round tank only."
        ));
    }
    let settings = water_tanks::Settings {
        weathering: weathering(&key, 0.),
        brushed: binding("brushed-metal"),
    };
    draw(cancelled, |mesh| {
        let mut pen = room_pen("water-tank", [0.; 3])?;
        if let Some(angle) = ladder {
            // A round tank draws its ladder on -X (180 degrees): turn the whole tank by
            // `angle` - 180 so the ladder stands at `angle`; a box tank turns alike.
            let turn = (angle - 180.).to_radians();
            let (c, s) = (
                superspec_geometry::math::cos(turn),
                superspec_geometry::math::sin(turn),
            );
            pen = pen.facing([0.; 3], [c, s, 0.], [-s, c, 0.])?;
        }
        let d = &mut on(mesh, pen)?;
        let rng = &mut SeededRng::from_text(&key);
        if round == "round" {
            water_tanks::shaped_round_tank(d, [0.; 3], rng, &settings, &shape)
        } else {
            water_tanks::box_tank(d, [0.; 3], rng, &settings)
        }
    })
}

/// `kowloon/stair-hut`: a rooftop stair access hut with door, vents and parapet coping
/// (roof frame). Anchor: the centre of its footprint at roof level. Parameters: `width` (m,
/// 1.6–20, 2.4), `depth` (m, 1.5–20, 2.8), `height` (m, 2.3–10, 2.3), `color` (wall tint,
/// #a9c4a8), `seed` (cladding).
pub(super) fn stair_hut(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let width = a.number("width", 2.4)?;
    let depth = a.number("depth", 2.8)?;
    let height = a.number("height", 2.3)?;
    let wall_tint = a.color("color", "#a9c4a8")?;
    let key = a.seed()?;
    a.finish()?;
    let settings = roof_access::Settings {
        weathering: weathering(&key, 64.),
        wall: binding("wall"),
        concrete: binding("concrete"),
        wall_tint,
        lot_key: key.clone(),
        masonry: None,
    };
    draw(cancelled, |mesh| {
        roof_access::stair_hut(
            &mut on(mesh, room_pen("stair-hut", [0.; 3])?)?,
            roof_access::Plot {
                x0: -width / 2.,
                x1: width / 2.,
                y0: -depth / 2.,
                y1: depth / 2.,
            },
            height,
            &settings,
        )
    })
}

/// `kowloon/aerial`: a rooftop TV aerial mast with one or two seeded arrays (roof frame).
/// Anchor: the mast foot. Parameters: `height` (m, 0.9–10, 2.4), `seed`, `size` (how many
/// times as long the arrays' booms and elements are, 0.5–3, 1), `stays` (guy wires from a
/// collar 0.7 up the mast to plates on the roof, 0–4, 0), `spread` (m from the mast to the
/// stays' feet, 0.2–5, 0.8) and `bearing` (degrees of the first stay from +X, 0).
pub(super) fn aerial(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let height = a.bounded("height", 2.4, 0.9..=10.)?;
    let key = a.seed()?;
    let shape = rooftop::Aerial {
        size: a.bounded("size", 1., 0.5..=3.)?,
        stays: a.integer("stays", 0, 0..=4)?,
        spread: a.bounded("spread", 0.8, 0.2..=5.)?,
        bearing: a.bounded("bearing", 0., -360. ..=360.)?.to_radians(),
        // Drawn bold, to read against the sky from the street: `mast` (m, 0.004–0.1, 0.04),
        // `boom` (0.026), `element` (0.02; an array has `elements`, 2–9, 4) and `stay` (a guy
        // wire, 0.014), where the facades' aerials have a 30 mm mast, 12 mm elements in fives
        // and 6 mm stays.
        mast: a.bounded("mast", 0.04, 0.004..=0.1)?,
        boom: a.bounded("boom", 0.026, 0.004..=0.1)?,
        element: a.bounded("element", 0.02, 0.004..=0.1)?,
        elements: a.integer("elements", 4, 2..=9)?,
        stay: a.bounded("stay", 0.014, 0.004..=0.1)?,
    };
    a.finish()?;
    let kit = kit(&key, 1, 0.)?;
    draw(cancelled, |mesh| {
        // A mast and its elements are lines against the sky: level 2 draws no aerial.
        if mesh.graphics_detail() == GraphicsDetail::VeryLow {
            return Ok(());
        }
        rooftop::aerial_with(
            &mut on(mesh, room_pen("aerial", [0.; 3])?)?,
            [0.; 3],
            height,
            &mut SeededRng::from_text(&key),
            &kit,
            &shape,
        )
    })
}

/// `kowloon/rooftop-shack`: a corrugated-sheet rooftop squatter shack with door, window and
/// lean-to roof, seeded color (roof frame). Anchor: the centre of its footprint at roof
/// level; the door wall faces -Y. Parameters: `width` (m, 1–10, 2.8), `depth` (m, 1–10,
/// 2.5), `height` (m, 1.8–4, 2.1), `seed`.
pub(super) fn rooftop_shack(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let width = a.bounded("width", 2.8, 1. ..=10.)?;
    let depth = a.bounded("depth", 2.5, 1. ..=10.)?;
    let height = a.bounded("height", 2.1, 1.8..=4.)?;
    let key = a.seed()?;
    a.finish()?;
    let kit = kit(&key, 1, 0.)?;
    draw(cancelled, |mesh| {
        rooftop::shack(
            &mut on(mesh, room_pen("rooftop-shack", [0.; 3])?)?,
            roof_access::Plot {
                x0: -width / 2.,
                x1: width / 2.,
                y0: -depth / 2.,
                y1: depth / 2.,
            },
            height,
            &mut SeededRng::from_text(&key),
            &kit,
        )
    })
}

/// `kowloon/rooftop`: a complete tenement roof's equipment: stair hut, water tanks, shack,
/// drying lines, plants, vents, aerials, perimeter fence and hoarding sign, all reserved
/// on one seeded deck (roof frame; the deck itself is not drawn). Anchor: the centre of the
/// deck at roof level; the street edge is at y = -depth/2. Parameters: `width` (m, 1–40,
/// 10), `depth` (m, 1–44, 11), `parapet` (m, 0–3, 0.65), `ceiling` (m of clear height for
/// aerials, 0–20, 4.8), `perimeter` (fixtures on the parapet, true), `color` (wall tint,
/// #a9c4a8), `detail` (0–2, 2), `textured` (plant and cloth atlases, true), `seed`.
pub(super) fn rooftop_deck(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let width = a.number("width", 10.)?;
    let depth = a.number("depth", 11.)?;
    let parapet = a.number("parapet", 0.65)?;
    let ceiling = a.number("ceiling", 4.8)?;
    let perimeter = a.boolean("perimeter", true)?;
    let wall_tint = a.color("color", "#a9c4a8")?;
    let detail = a.integer("detail", 2, 0..=2)?;
    let textured = a.boolean("textured", true)?;
    let key = a.seed()?;
    a.finish()?;
    // The stair hut's masonry refuses zero density; signs still draw vertex artwork.
    let kit = kit(&key, detail as u8, 64.)?;
    let signage = sign_settings(&key);
    let request = rooftop::Request {
        lot_key: key.clone(),
        tenement: true,
        wall_tint,
        width,
        depth,
        parapet,
        ceiling,
        perimeter,
    };
    draw(cancelled, |mesh| {
        let proposals = rooftop::draw(
            &mut on(mesh, room_pen("rooftop", [-width / 2., -depth / 2., 0.])?)?,
            &request,
            &rooftop::Settings {
                kit: &kit,
                wall: binding("wall"),
                concrete: binding("concrete"),
                brushed: binding("brushed-metal"),
                plants: textured,
                cloth: textured,
            },
        )?;
        for proposal in &proposals {
            proposal.draw(mesh, &|_| 1., &signage)?;
        }
        Ok(())
    })
}
