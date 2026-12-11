//! Street fixtures, facade details and the geometry shared across their generators.
pub(super) mod pavement;
pub(super) mod storefronts;

use super::{Arguments, draw, fixture, on, pen, room_pen};
use crate::itemspec::definition::{Feature, NativeOutput, Reach, Values};
use crate::materialspec::color::shade;
use crate::worldspec::themes::kowloon::{
    fixture::Fixture, molding::profiled_strip, pen::Tint, pipes,
};
use superspec_geometry::{V3, mesh::molding::Strip};
use superspec_graphics::GraphicsDetail;
use superspec_types::color::srgb;
use superspec_types::rng::SeededRng;

/// A profile of `[reach, z]` points swept about the upright axis at (0, `radius`) from one
/// angle to another in `pieces` chords: reach is the distance from the axis, the angle is
/// measured from -Y toward +X, and the profile's visible side is on the right of the way it
/// runs (an outer face is listed from its foot to its head). Faces that stand turn their
/// normals with the sweep; `caps` closes both ends of a convex profile.
#[allow(clippy::too_many_arguments)]
fn swept(
    d: &mut Fixture<'_, '_>,
    slot: &str,
    radius: f64,
    profile: &[[f64; 2]],
    angles: [f64; 2],
    pieces: usize,
    caps: bool,
    tint: V3,
) -> Result<(), String> {
    swept_tinted(d, slot, radius, profile, angles, pieces, caps, &[tint])
}

/// [`swept`] with a tint for each edge of the profile in turn (the list repeating); the caps
/// take the first.
#[allow(clippy::too_many_arguments)]
fn swept_tinted(
    d: &mut Fixture<'_, '_>,
    slot: &str,
    radius: f64,
    profile: &[[f64; 2]],
    angles: [f64; 2],
    pieces: usize,
    caps: bool,
    tints: &[V3],
) -> Result<(), String> {
    use superspec_geometry::math::{cos, hypot, sin};
    let repeat = d.repeat(slot);
    let at = |[reach, z]: [f64; 2], angle: f64| -> V3 {
        [reach * sin(angle), radius - reach * cos(angle), z]
    };
    let step = |k: usize| angles[0] + (angles[1] - angles[0]) * k as f64 / pieces as f64;
    for (index, edge) in profile.windows(2).enumerate() {
        let (p, q) = (edge[0], edge[1]);
        let tint = tints[index % tints.len()];
        let size = hypot(q[0] - p[0], q[1] - p[1]);
        let across = [(q[1] - p[1]) / size, (p[0] - q[0]) / size];
        let normal =
            |angle: f64| -> V3 { [across[0] * sin(angle), -across[0] * cos(angle), across[1]] };
        for k in 0..pieces {
            let (a0, a1) = (step(k), step(k + 1));
            d.pen.face(
                d.mesh,
                slot,
                &[at(p, a0), at(p, a1), at(q, a1), at(q, a0)],
                normal((a0 + a1) / 2.),
                &Tint::Color(tint),
                repeat,
                None,
                Some(&[normal(a0), normal(a1), normal(a1), normal(a0)]),
            )?;
        }
    }
    if caps {
        for (angle, facing) in [(angles[0], -1.), (angles[1], 1.)] {
            let points: Vec<V3> = profile.iter().map(|p| at(*p, angle)).collect();
            d.pen.face(
                d.mesh,
                slot,
                &points,
                [cos(angle) * facing, sin(angle) * facing, 0.],
                &Tint::Color(tints[0]),
                repeat,
                None,
                None,
            )?;
        }
    }
    Ok(())
}

/// A `foot` feature: a closed ring on the plane z = 0 of a fixture standing on it, facing up,
/// `width` the breadth of what stands there. `reach` and `within` carry it to the receivers
/// of other items (the paving a lamp stands on); a fixture's own paving needs neither.
fn foot(points: Vec<V3>, width: f64, reach: Reach, within: f64) -> Feature {
    Feature {
        name: "foot".into(),
        part: String::new(),
        source: None,
        face: "top".into(),
        points,
        closed: true,
        normal: [0., 0., 1.],
        width,
        reach,
        within,
        zone: None,
    }
}

/// A rectangular foot `[x0, y0, x1, y1]`, counterclockwise from above.
fn square_foot([x0, y0, x1, y1]: [f64; 4], reach: Reach, within: f64) -> Feature {
    foot(
        vec![[x0, y0, 0.], [x1, y0, 0.], [x1, y1, 0.], [x0, y1, 0.]],
        (x1 - x0).min(y1 - y0),
        reach,
        within,
    )
}

/// Frame paints a parked cart is seen in.
const CART_PAINTS: [&str; 6] = [
    "#2f4a5a", "#5a2c28", "#2e2f2c", "#3f5a3a", "#8a8778", "#6b4f2e",
];

/// `kowloon/street-cart`: something parked on a pavement: a utility bicycle (`bicycle`: a
/// roadster frame on two spoked wheels under mudguards, a rear rack, a chain wheel and pedals,
/// a saddle, swept-back bars and by seed a wire basket on the front) or a flat-bed hand cart
/// (`trolley`: a steel deck on four castors with a push bar at one end, loaded by seed with a
/// stack of cartons and plastic crates). Anchor: on the ground at the cart's middle; it runs
/// along +X (the bicycle's front, the trolley's bar end toward -X). Slots: `metal` (frame,
/// wheels and fittings, tinted per vertex) and `stock` (the saddle, grips and a trolley's load,
/// coloured per vertex). Parameters: `kind` (`bicycle` | `trolley`, `bicycle`), `color` (the
/// frame's paint; the seed's when absent), `load` (a trolley's, 0–1, 0.7), `seed`.
pub(super) fn street_cart(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let trolley = match a.text("kind", "bicycle")?.as_str() {
        "bicycle" => false,
        "trolley" => true,
        _ => return Err(format!("{name}: kind must be one of bicycle, trolley.")),
    };
    let given = match a.optional_text("color")? {
        Some(_) => Some(a.color("color", "#000000")?),
        None => None,
    };
    let load = a.bounded("load", 0.7, 0. ..=1.)?;
    let mut rng = a.rng()?;
    a.finish()?;
    let paint = given.unwrap_or_else(|| shade(srgb(rng.pick(&CART_PAINTS)), rng.float(0.85, 1.1)));
    draw(cancelled, |mesh| {
        let d = &mut on(mesh, room_pen("street-cart", [0.; 3])?)?;
        if trolley {
            hand_cart(d, paint, load, &mut rng)
        } else {
            bicycle(d, paint, &mut rng)
        }
    })
}

/// Points round a circle of `radius` about `centre` in the XZ plane, from `from` to `to`
/// radians (measured from +X toward +Z), `pieces` chords.
fn arc(centre: V3, radius: f64, [from, to]: [f64; 2], pieces: usize) -> Vec<V3> {
    use superspec_geometry::math::{cos, sin};
    (0..=pieces)
        .map(|k| {
            let t = from + (to - from) * k as f64 / pieces as f64;
            [
                centre[0] + radius * cos(t),
                centre[1],
                centre[2] + radius * sin(t),
            ]
        })
        .collect()
}

/// A utility bicycle along +X, standing on z = 0 about the origin (see [`street_cart`]).
fn bicycle(d: &mut Fixture<'_, '_>, paint: V3, rng: &mut SeededRng) -> Result<(), String> {
    use std::f64::consts::{PI, TAU};
    use superspec_geometry::math::{cos, sin};
    let (tyre, steel, black) = (srgb("#1c1c1a"), srgb("#a3a59f"), srgb("#262624"));
    let radius = 0.33;
    let (rear, front) = ([-0.52, 0., radius], [0.53, 0., radius]);
    for axle in [rear, front] {
        // A fat tyre on its rim as closed rings, and six stout spokes from a heavy hub: drawn
        // as a wheel is drawn, not as it is built.
        let mut ring = arc(axle, radius - 0.024, [0., TAU], 24);
        ring.pop();
        let first = ring[0];
        ring.push(first);
        d.tube("metal", &ring, 0.024, tyre, 6)?;
        let mut rim = arc(axle, radius - 0.056, [0., TAU], 24);
        rim.pop();
        let first = rim[0];
        rim.push(first);
        d.tube("metal", &rim, 0.011, steel, 5)?;
        d.tube(
            "metal",
            &[[axle[0], -0.05, axle[2]], [axle[0], 0.05, axle[2]]],
            0.03,
            steel,
            8,
        )?;
        let turn = rng.float(0., TAU / 6.);
        for k in 0..6 {
            let angle = k as f64 * TAU / 6. + turn;
            let r = radius - 0.058;
            d.tube(
                "metal",
                &[
                    [axle[0], 0., axle[2]],
                    [axle[0] + r * cos(angle), 0., axle[2] + r * sin(angle)],
                ],
                0.009,
                steel,
                4,
            )?;
        }
        // A mudguard over the top of the wheel.
        let mut guard = arc(axle, radius + 0.032, [0.15 * PI, 0.95 * PI], 12);
        if axle[0] > 0. {
            guard = arc(axle, radius + 0.032, [0.05 * PI, 0.85 * PI], 12);
        }
        d.tube("metal", &guard, 0.022, shade(paint, 0.9), 6)?;
    }
    let bracket = [-0.06, 0., 0.29];
    let seat = [-0.21, 0., 0.84];
    let head = ([0.39, 0., 0.86], [0.43, 0., 0.7]);
    let tube =
        |d: &mut Fixture<'_, '_>, a: V3, b: V3, r: f64| d.tube("metal", &[a, b], r, paint, 8);
    // Seat tube, down tube, top tube and the head tube.
    tube(d, bracket, seat, 0.019)?;
    tube(d, bracket, head.1, 0.021)?;
    tube(d, [-0.19, 0., 0.79], [0.395, 0., 0.83], 0.018)?;
    tube(d, head.1, head.0, 0.023)?;
    // Stays to the rear axle and the fork's blades to the front, either side of the wheels.
    for y in [-0.052, 0.052] {
        tube(
            d,
            [bracket[0], y * 0.6, bracket[2]],
            [rear[0], y, rear[2]],
            0.012,
        )?;
        tube(d, [-0.2, y * 0.6, 0.77], [rear[0], y, rear[2]], 0.011)?;
        tube(
            d,
            [head.1[0], y * 0.6, head.1[2]],
            [front[0], y, front[2]],
            0.013,
        )?;
    }
    // Seat post and saddle; stem and swept-back bars with grips.
    d.tube("metal", &[seat, [-0.225, 0., 0.93]], 0.014, steel, 8)?;
    d.cuboid(
        "stock",
        [-0.335, -0.08, 0.93],
        [-0.115, 0.08, 0.99],
        black,
        "",
    )?;
    d.tube("metal", &[head.0, [0.38, 0., 0.99]], 0.015, steel, 8)?;
    let bars = [
        [0.27, -0.29, 1.0],
        [0.33, -0.22, 1.0],
        [0.38, -0.08, 0.99],
        [0.38, 0.08, 0.99],
        [0.33, 0.22, 1.0],
        [0.27, 0.29, 1.0],
    ];
    d.tube("metal", &bars, 0.012, steel, 6)?;
    for (a, b) in [(bars[0], bars[1]), (bars[5], bars[4])] {
        d.tube(
            "stock",
            &[
                a,
                [a[0] + (b[0] - a[0]) * 0.6, a[1] + (b[1] - a[1]) * 0.6, a[2]],
            ],
            0.019,
            black,
            6,
        )?;
    }
    // The chain wheel, cranks and pedals; the chain to the rear sprocket.
    d.disc(
        "metal",
        [bracket[0], 0.055, bracket[2]],
        0.095,
        [0., 1., 0.],
        steel,
        16,
    )?;
    d.disc(
        "metal",
        [bracket[0], 0.054, bracket[2]],
        0.095,
        [0., -1., 0.],
        steel,
        16,
    )?;
    let crank = rng.float(0., PI);
    for (side, turn) in [(0.065, 0.), (-0.065, PI)] {
        let (c, s) = (cos(crank + turn), sin(crank + turn));
        let end = [bracket[0] + 0.165 * c, side * 1.6, bracket[2] + 0.165 * s];
        d.tube(
            "metal",
            &[[bracket[0], side, bracket[2]], end],
            0.011,
            steel,
            6,
        )?;
        d.cuboid(
            "metal",
            [end[0] - 0.052, end[1].min(side * 2.6), end[2] - 0.013],
            [end[0] + 0.052, end[1].max(side * 2.6), end[2] + 0.013],
            black,
            "",
        )?;
    }
    for z in [bracket[2] + 0.09, bracket[2] - 0.09] {
        d.tube(
            "metal",
            &[
                [bracket[0], 0.06, z],
                [rear[0], 0.06, rear[2] + (z - bracket[2]) * 0.45],
            ],
            0.008,
            srgb("#3a3631"),
            4,
        )?;
    }
    // A rear rack over the wheel on stays, and a kickstand.
    d.cuboid(
        "metal",
        [-0.78, -0.1, 0.738],
        [-0.3, 0.1, 0.762],
        shade(paint, 0.85),
        "",
    )?;
    for y in [-0.09, 0.09] {
        d.tube(
            "metal",
            &[[-0.72, y, 0.74], [rear[0], y * 0.7, rear[2]]],
            0.01,
            steel,
            4,
        )?;
    }
    d.tube(
        "metal",
        &[[-0.3, 0.05, 0.3], [-0.38, 0.17, 0.005]],
        0.011,
        steel,
        5,
    )?;
    if rng.chance(0.6) {
        // A basket on the front in boards, its contents a dark mass.
        let (x0, x1) = (0.48, 0.8);
        d.cuboid("metal", [x0, -0.16, 0.78], [x1, 0.16, 0.8], steel, "")?;
        for (lo, hi) in [
            ([x0, -0.16, 0.8], [x1, -0.142, 1.0]),
            ([x0, 0.142, 0.8], [x1, 0.16, 1.0]),
            ([x0, -0.142, 0.8], [x0 + 0.018, 0.142, 1.0]),
            ([x1 - 0.018, -0.142, 0.8], [x1, 0.142, 1.0]),
        ] {
            d.cuboid("metal", lo, hi, steel, "")?;
        }
        if rng.chance(0.6) {
            d.cuboid(
                "stock",
                [x0 + 0.03, -0.12, 0.8],
                [x1 - 0.03, 0.12, 0.92],
                shade(srgb(rng.pick(&["#b6a27a", "#6d7a5a", "#c9c1b0"])), 0.9),
                "d",
            )?;
        }
    }
    Ok(())
}

/// A flat-bed hand cart along +X with its push bar at -X, loaded (see [`street_cart`]).
fn hand_cart(
    d: &mut Fixture<'_, '_>,
    paint: V3,
    load: f64,
    rng: &mut SeededRng,
) -> Result<(), String> {
    let (rubber, steel) = (srgb("#1c1c1a"), srgb("#9a9c96"));
    let (half_x, half_y, deck) = (0.46, 0.29, 0.17);
    d.cuboid(
        "metal",
        [-half_x, -half_y, deck - 0.04],
        [half_x, half_y, deck],
        paint,
        "",
    )?;
    for x in [-half_x + 0.08, half_x - 0.08] {
        for y in [-half_y + 0.06, half_y - 0.06] {
            // A castor: its fork plate and the wheel across it.
            d.cuboid(
                "metal",
                [x - 0.03, y - 0.03, 0.1],
                [x + 0.03, y + 0.03, deck - 0.04],
                steel,
                "",
            )?;
            d.tube(
                "metal",
                &[[x, y - 0.018, 0.065], [x, y + 0.018, 0.065]],
                0.065,
                rubber,
                12,
            )?;
        }
    }
    // The push bar: two uprights and a grip across.
    let bar = -half_x + 0.02;
    let top = 0.95;
    d.tube(
        "metal",
        &[
            [bar, -half_y + 0.03, deck],
            [bar - 0.05, -half_y + 0.03, top],
            [bar - 0.05, half_y - 0.03, top],
            [bar, half_y - 0.03, deck],
        ],
        0.017,
        steel,
        8,
    )?;
    // The load: cartons and crates stacked on the deck.
    let cardboard = ["#b08a5a", "#a3814f", "#c29a66", "#9b7a52"];
    let crates = ["#3a6a9a", "#c0402e", "#3f7a4a", "#d0b030"];
    let mut z = deck;
    let layers = (load * 4.).round() as usize;
    for layer in 0..layers {
        let crate_layer = rng.chance(0.3);
        let tint = if crate_layer {
            srgb(rng.pick(&crates))
        } else {
            shade(srgb(rng.pick(&cardboard)), rng.float(0.85, 1.05))
        };
        let height = if crate_layer {
            0.26
        } else {
            rng.float(0.22, 0.34)
        };
        let shrink = layer as f64 * 0.02 + rng.float(0., 0.03);
        let shift = rng.float(-0.03, 0.03);
        d.cuboid(
            "stock",
            [-half_x + 0.06 + shrink + shift, -half_y + 0.02 + shrink, z],
            [
                half_x - 0.02 - shrink + shift,
                half_y - 0.02 - shrink,
                z + height,
            ],
            tint,
            "d",
        )?;
        z += height;
    }
    Ok(())
}

/// Half the side of a street lamp's square base plate.
const LAMP_PLATE: f64 = 0.2;

/// Where `kowloon/street-lamp` stands (see [`street_lamp`]): its base plate's outline, given
/// to the receivers of the scene within half a meter (the paving under it).
pub(super) fn street_lamp_features(_name: &str, _values: &Values) -> Vec<Feature> {
    let plate = LAMP_PLATE;
    vec![square_foot(
        [-plate, -plate, plate, plate],
        Reach::Scene,
        0.5,
    )]
}

/// `kowloon/street-lamp`: a street lamp on a tapered steel pole: a base plate under a cast
/// collar, the pole with its number plate, and at its head either a swan-neck arm with a
/// shallow luminaire (`arm`) or a four-sided lantern under a pyramid roof (`lantern`), and
/// optionally a pair of banner brackets with a banner hung between them. Anchor: the pole's
/// foot; an arm reaches toward -Y and the banner hangs toward +X. Slots: `metal` (tinted per
/// vertex), `lamp` (the luminaire's diffuser or the lantern's glass, pale, for a material
/// that makes it glow) and `banner` (with `banner`). Parameters: `style` (`arm` |
/// `lantern`, `arm`), `height` (m to the pole's head, 2.5–14; 6 for an arm, 3.6 for a
/// lantern), `reach` (m of the arm, 0.3–3, 1.3), `arms` (1–2, 1: two reach either way),
/// `banner` (false), `color` (#3d4842), `light` (#f2ead2), `bannerColor` (#a3352c).
///
/// Features ([`street_lamp_features`]): `foot`, the base plate's outline on the plane it
/// stands on (z = 0, facing up), which reaches the paving of whatever item lies under it.
pub(super) fn street_lamp(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    use std::f64::consts::{FRAC_PI_4, TAU};
    let mut a = Arguments::new(name, values);
    let lantern = match a.text("style", "arm")?.as_str() {
        "arm" => false,
        "lantern" => true,
        _ => return Err(format!("{name}: style must be one of arm, lantern.")),
    };
    let height = a.bounded("height", if lantern { 3.6 } else { 6. }, 2.5..=14.)?;
    let reach = a.bounded("reach", 1.3, 0.3..=3.)?;
    let arms = a.integer("arms", 1, 1..=2)?;
    let banner = a.boolean("banner", false)?;
    let color = a.color("color", "#3d4842")?;
    let light = a.color("light", "#f2ead2")?;
    let cloth = a.color("bannerColor", "#a3352c")?;
    a.finish()?;
    if banner && height < 3.4 {
        return Err(format!("{name}: a banner needs a pole 3.4 m tall or more."));
    }
    let dark = shade(color, 0.75);
    draw(cancelled, |mesh| {
        let d = &mut on(mesh, room_pen("street-lamp", [0.; 3])?)?;
        let round = |d: &mut Fixture<'_, '_>, slot: &str, profile: &[[f64; 2]], tint: V3| {
            swept(d, slot, 0., profile, [0., TAU], 16, false, tint)
        };
        // The base plate with its four bolts, and the cast collar the pole rises from.
        let plate = LAMP_PLATE;
        d.cuboid(
            "metal",
            [-plate, -plate, 0.],
            [plate, plate, 0.025],
            dark,
            "d",
        )?;
        for (x, y) in [(-0.15, -0.15), (0.15, -0.15), (0.15, 0.15), (-0.15, 0.15)] {
            d.drum("metal", [x, y, 0.025], 0.016, 0.03, shade(dark, 0.8), 6)?;
        }
        round(
            d,
            "metal",
            &[
                [0.15, 0.025],
                [0.15, 0.09],
                [0.12, 0.13],
                [0.11, 0.62],
                [0.13, 0.66],
                [0.13, 0.7],
                [0.085, 0.76],
            ],
            color,
        )?;
        // The pole tapers from the collar to its head.
        let (foot, head) = (0.085, 0.06);
        round(d, "metal", &[[foot, 0.7], [head, height]], color)?;
        // A number plate at eye height on the pole's back.
        let plate = foot + (head - foot) * (2.32 - 0.7) / (height - 0.7);
        d.cuboid(
            "metal",
            [-0.05, plate - 0.004, 2.1],
            [0.05, plate + 0.008, 2.32],
            srgb("#d8cc8a"),
            "",
        )?;
        if banner {
            // Two brackets toward +X and a banner hung between them.
            let (low, high) = (height - 2.6, height - 0.6);
            for z in [low, high] {
                d.tube("metal", &[[0., 0., z], [0.72, 0., z]], 0.018, dark, 6)?;
                d.drum("metal", [0.72, 0., z - 0.028], 0.03, 0.056, dark, 8)?;
            }
            d.pen.sheet(
                d.mesh,
                "banner",
                &[
                    [0.1, 0., low + 0.04],
                    [0.66, 0., low + 0.04],
                    [0.66, 0., high - 0.03],
                    [0.1, 0., high - 0.03],
                ],
                &Tint::Color(cloth),
                &Tint::Color(shade(cloth, 0.9)),
                1.,
            )?;
        }
        if lantern {
            // A ring at the pole's head carries the lantern: glass tapering out to its
            // shoulder, a pyramid roof over it and a finial.
            let square = |d: &mut Fixture<'_, '_>, slot: &str, profile: &[[f64; 2]], tint: V3| {
                swept(
                    d,
                    slot,
                    0.,
                    profile,
                    [FRAC_PI_4, FRAC_PI_4 + TAU],
                    4,
                    false,
                    tint,
                )
            };
            round(
                d,
                "metal",
                &[
                    [head, height],
                    [0.09, height],
                    [0.09, height + 0.06],
                    [head, height + 0.1],
                ],
                dark,
            )?;
            square(
                d,
                "metal",
                &[
                    [0.05, height + 0.1],
                    [0.17, height + 0.1],
                    [0.17, height + 0.14],
                    [0.14, height + 0.14],
                ],
                dark,
            )?;
            square(
                d,
                "lamp",
                &[[0.15, height + 0.14], [0.23, height + 0.62]],
                light,
            )?;
            // Corner bars up the glass's edges.
            for k in 0..4 {
                let angle = FRAC_PI_4 + k as f64 * TAU / 4.;
                let at = |r: f64, z: f64| {
                    [
                        r * superspec_geometry::math::sin(angle),
                        -r * superspec_geometry::math::cos(angle),
                        z,
                    ]
                };
                d.tube(
                    "metal",
                    &[at(0.16, height + 0.14), at(0.24, height + 0.62)],
                    0.014,
                    dark,
                    5,
                )?;
            }
            square(
                d,
                "metal",
                &[
                    [0.22, height + 0.62],
                    [0.29, height + 0.64],
                    [0.29, height + 0.68],
                    [0.04, height + 0.88],
                ],
                dark,
            )?;
            d.drum("metal", [0., 0., height + 0.86], 0.03, 0.08, dark, 8)?;
            return Ok(());
        }
        // A cap on the pole's head, and swan-neck arms: up out of the head and over to
        // horizontal at their reach, with a brace beneath, each holding a shallow luminaire.
        d.drum(
            "metal",
            [0., 0., height - 0.04],
            head + 0.012,
            0.06,
            dark,
            12,
        )?;
        let rise = 0.45_f64.min(reach * 0.6);
        for side in [-1., 1.].into_iter().take(arms) {
            let curve = |t: f64| -> V3 {
                let s = 1. - t;
                // A quadratic Bezier from the head, up, then out along Y.
                let y = side * reach * t * t;
                let z = height - 0.15 + 2. * s * t * (rise + 0.15) + t * t * (rise + 0.15);
                [0., y, z]
            };
            let path: Vec<V3> = (0..=12).map(|k| curve(k as f64 / 12.)).collect();
            d.tube("metal", &path, 0.036, color, 10)?;
            let mid = curve(0.55);
            d.tube(
                "metal",
                &[[0., 0., height - 0.9], [0., mid[1] * 0.85, mid[2] - 0.06]],
                0.018,
                color,
                6,
            )?;
            // A scroll under the brace: a heavy ring.
            let ring: Vec<V3> = (0..=12)
                .map(|k| {
                    let angle = k as f64 / 12. * TAU;
                    [
                        0.,
                        side * (0.16 + 0.09 * superspec_geometry::math::cos(angle)),
                        height - 0.55 + 0.09 * superspec_geometry::math::sin(angle),
                    ]
                })
                .collect();
            d.tube("metal", &ring, 0.015, color, 6)?;
            // The luminaire: a housing that runs on past the arm's end, its diffuser below.
            let end = curve(1.);
            let (y0, y1) = if side < 0. {
                (end[1] - 0.55, end[1] + 0.12)
            } else {
                (end[1] - 0.12, end[1] + 0.55)
            };
            let z = end[2];
            d.cuboid(
                "metal",
                [-0.17, y0, z - 0.06],
                [0.17, y1, z + 0.05],
                color,
                "",
            )?;
            d.cuboid(
                "metal",
                [-0.12, y0 + 0.06, z + 0.05],
                [0.12, y1 - 0.06, z + 0.09],
                shade(color, 1.1),
                "d",
            )?;
            d.cuboid(
                "lamp",
                [-0.14, y0 + 0.03, z - 0.1],
                [0.14, y1 - 0.03, z - 0.06],
                light,
                "u",
            )?;
        }
        Ok(())
    })
}

/// `kowloon/tile-deck`: a flat roof's paving of square tiles laid in patches of two colours
/// (old terracotta and the grey of later repairs), with a few lifted or missing. Anchor: the
/// centre of the deck at roof level; it spans `width` by `depth` and stands `thickness` high.
/// Slot: `roof-tile` (tinted per vertex). Parameters: `width` (m, 0.5–60, 5), `depth` (m,
/// 0.5–60, 5), `tile` (m, 0.15–1, 0.3), `thickness` (m, 0.01–0.2, 0.03), `color` (#a4553f),
/// `repair` (#8c8b84), `share` (of the repair colour, 0–1, 0.4), `seed`.
pub(super) fn tile_deck(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let width = a.bounded("width", 5., 0.5..=60.)?;
    let depth = a.bounded("depth", 5., 0.5..=60.)?;
    let tile = a.bounded("tile", 0.3, 0.15..=1.)?;
    let thickness = a.bounded("thickness", 0.03, 0.01..=0.2)?;
    let color = a.color("color", "#a4553f")?;
    let repair = a.color("repair", "#8c8b84")?;
    let share = a.bounded("share", 0.4, 0. ..=1.)?;
    let key = a.seed()?;
    a.finish()?;
    let columns = (width / tile).round().max(1.) as usize;
    let rows = (depth / tile).round().max(1.) as usize;
    let (dx, dy) = (width / columns as f64, depth / rows as f64);
    // Patches: a coarse seeded grid decides each block's colour, so repairs come in areas.
    let block = 4;
    let patch = |c: usize, r: usize| {
        SeededRng::from_text(&format!("{key}/patch/{}/{}", c / block, r / block)).next_f64() < share
    };
    let mut rng = SeededRng::from_text(&key);
    draw(cancelled, |mesh| {
        let d = &mut on(mesh, room_pen("tile-deck", [-width / 2., -depth / 2., 0.])?)?;
        let bed = shade(repair, 0.5);
        // A reduced level draws the deck as one face, which is one chart of the bake and
        // nothing for a distance level to protect a seam around: the mean of the tiles'
        // colours at level 2, and at level 1 the mean of each quarter of the deck at its
        // corner, so the repairs still drift across the roof. Level 1 keeps the deck's edge.
        // Every tile still draws from the stream.
        let detail = d.mesh.graphics_detail();
        if !detail.reduced() {
            d.cuboid(
                "roof-tile",
                [0., 0., 0.],
                [width, depth, thickness * 0.6],
                bed,
                "d",
            )?;
        }
        let mut laid: Vec<V3> = vec![];
        for r in 0..rows {
            for c in 0..columns {
                let roll = rng.next_f64();
                if roll < 0.015 {
                    // A missing tile shows the bed.
                    laid.push(bed);
                    continue;
                }
                let base = if patch(c, r) != (roll > 0.95) {
                    repair
                } else {
                    color
                };
                let lift = if roll > 0.985 { 0.008 } else { 0. };
                if detail.reduced() {
                    laid.push(shade(base, rng.float(0.72, 1.08)));
                    continue;
                }
                d.cuboid(
                    "roof-tile",
                    [
                        c as f64 * dx + 0.004,
                        r as f64 * dy + 0.004,
                        thickness * 0.6,
                    ],
                    [
                        (c + 1) as f64 * dx - 0.004,
                        (r + 1) as f64 * dy - 0.004,
                        thickness + lift,
                    ],
                    shade(base, rng.float(0.72, 1.08)),
                    "d",
                )?;
            }
        }
        if detail.reduced() {
            // The mean colour of the tiles in a range of columns and rows.
            let mean =
                |columns_of: std::ops::Range<usize>, rows_of: std::ops::Range<usize>| -> V3 {
                    let tiles = (columns_of.len() * rows_of.len()) as f64;
                    std::array::from_fn(|k| {
                        rows_of
                            .clone()
                            .flat_map(|r| columns_of.clone().map(move |c| r * columns + c))
                            .map(|index| laid[index][k])
                            .sum::<f64>()
                            / tiles
                    })
                };
            // A deck one tile wide has no halves: its one tile is both.
            let halves = |count: usize| [0..count.div_ceil(2), count / 2..count];
            let (across, along) = (halves(columns), halves(rows));
            let quarters = detail == GraphicsDetail::Low;
            let tint = |local: V3| -> Result<V3, String> {
                Ok(if quarters {
                    mean(
                        across[usize::from(local[0] > width / 2.)].clone(),
                        along[usize::from(local[1] > depth / 2.)].clone(),
                    )
                } else {
                    mean(0..columns, 0..rows)
                })
            };
            d.pen.face(
                d.mesh,
                "roof-tile",
                &[
                    [0., 0., thickness],
                    [width, 0., thickness],
                    [width, depth, thickness],
                    [0., depth, thickness],
                ],
                [0., 0., 1.],
                &Tint::Field(&tint),
                1.,
                None,
                None,
            )?;
            if quarters {
                d.cuboid(
                    "roof-tile",
                    [0., 0., 0.],
                    [width, depth, thickness],
                    bed,
                    "du",
                )?;
            }
        }
        Ok(())
    })
}

/// `kowloon/cornice`: a moulded concrete string course along a wall, mitred at its ends.
/// Anchor: the wall plane at the course's start, at the level it marks (a floor line or a
/// parapet top); it runs along +X. Parameters: `length` (m, 0.05–100, 6), `profile` (`ledge`:
/// a thin splayed string course 0.11 m proud, from 0.06 below to 0.06 above the level; `coping`: a flat
/// cap 0.08 thick over a wall `thickness` deep, 0.08 proud; `storey`: a drip profile below the level).
/// `projection` and `fascia` set the `storey` profile's depth and height (m, 0.075–0.35, 0.15).
/// `thickness` (m of the coped wall, 0.05–1, 0.25), `miterStart`, `miterEnd` (the tangent of half the plan turn at
/// each end: 1 at a square corner, 0.414 at a 45 degree one, 0 for a square end; 0),
/// `color` (#ddd2bc), `bevel` (m of rounding at the section's corners, 0.012).
pub(super) fn cornice(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let length = a.bounded("length", 6., 0.05..=100.)?;
    let profile = a.text("profile", "ledge")?;
    if !["ledge", "coping", "storey"].contains(&profile.as_str()) {
        return Err(format!(
            "{name}: profile must be one of ledge, coping, storey."
        ));
    }
    let thickness = a.bounded("thickness", 0.25, 0.05..=1.)?;
    let projection = a.bounded("projection", 0.15, 0.075..=0.35)?;
    let fascia = a.bounded("fascia", 0.15, 0.075..=0.35)?;
    let start = a.bounded("miterStart", 0., -4. ..=4.)?;
    let end = a.bounded("miterEnd", 0., -4. ..=4.)?;
    let color = a.color("color", "#ddd2bc")?;
    // `bevel`: m each corner of the section (its nose above all) is rounded back, in two chords
    // with turning normals (0–0.03, 0.012; at most a quarter of either neighbouring face).
    let bevel = a.bounded("bevel", 0.012, 0. ..=0.03)?;
    a.finish()?;
    let ledge = [
        [-0.01, -0.06],
        [0.07, -0.06],
        [0.11, -0.02],
        [0.11, 0.035],
        [0.02, 0.06],
    ];
    let coping = [
        [-thickness - 0.02, 0.],
        [0.08, 0.],
        [0.08, 0.08],
        [-thickness - 0.02, 0.08],
    ];
    // The sloping underside and rounded nose pick up separate highlights at sidewalk height.
    let storey = [
        [-0.022, -fascia],
        [projection * 0.47, -fascia],
        [projection, -fascia * 0.61],
        [projection, -fascia * 0.23],
        [projection * 0.73, 0.],
        [-0.022, 0.],
    ];
    let section: &[[f64; 2]] = match profile.as_str() {
        "storey" => &storey,
        "ledge" => &ledge,
        _ => &coping,
    };
    draw(cancelled, |mesh| {
        // The rounding is a centimetre: a reduced level draws the section's own corners.
        let setback = if mesh.graphics_detail().reduced() {
            0.
        } else {
            bevel
        };
        profiled_strip(
            &pen("cornice")?,
            mesh,
            "concrete",
            &Strip {
                span: [0., length],
                section,
                omitted_edges: &[],
                miters: [(start != 0.).then_some(-start), (end != 0.).then_some(end)],
                setback,
            },
            &Tint::Color(color),
            1.,
        )
        .map(|_| ())
    })
}

/// `kowloon/conduit`: a surface electrical conduit clipped to the wall: up `rise`, along
/// `run`, then up `rise2`, with a junction box at each bend and at its foot. Anchor: the foot
/// of the first rise on the wall plane. Parameters: `rise` (m, 0–40, 2.8), `run` (m along X,
/// negative runs left, 2.7), `rise2` (m, 0–40, 0), `radius` (m, 0.005–0.05, 0.0125), `color`
/// (#4d5048), `boxes` (true), `endBox` (m; the width of a pale lidded junction box at the
/// conduit's far end, 0–1, 0: none).
pub(super) fn conduit(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let rise = a.bounded("rise", 2.8, 0. ..=40.)?;
    let run = a.bounded("run", 2.7, -40. ..=40.)?;
    let rise2 = a.bounded("rise2", 0., 0. ..=40.)?;
    let radius = a.bounded("radius", 0.0125, 0.005..=0.05)?;
    let color = a.color("color", "#4d5048")?;
    let boxes = a.boolean("boxes", true)?;
    let end_box = a.bounded("endBox", 0., 0. ..=1.)?;
    // `weight`: how heavy the clips, sockets and boxes are drawn (1 their own size, 2 the
    // weight of a drawing; 1–3, 2).
    let weight = a.bounded("weight", 2., 1. ..=3.)?;
    a.finish()?;
    let y = radius + 0.028;
    let mut points: Vec<V3> = vec![[0., y, 0.]];
    for step in [[0., rise], [run, 0.], [0., rise2]] {
        if step[0].abs() + step[1].abs() > 0.05 {
            let last = *points.last().unwrap();
            points.push([last[0] + step[0], y, last[2] + step[1]]);
        }
    }
    if points.len() < 2 {
        return Err(format!("{name}: the conduit has no length."));
    }
    let system = pipes::PipeSystem::new(pipes::Options {
        radius,
        color,
        sides: 10,
        variant: "electrical".into(),
        weathering: None,
    })?
    .weighted(weight)?;
    draw(cancelled, |mesh| {
        let d = &mut fixture(mesh, "conduit")?;
        // A conduit is a line 25 mm across with boxes the size of a hand: level 2 draws
        // none of it, and level 1 its run and its boxes without their lids.
        let detail = d.mesh.graphics_detail();
        if detail == GraphicsDetail::VeryLow {
            return Ok(());
        }
        let lidded = !detail.reduced();
        system.run(d, &points, Some(0.))?;
        if boxes {
            // A box grows with its conduit and with the weight, and so does its lid.
            let (grown, lid) = (
                (radius / 0.012).max(1.) * (0.8 + 0.2 * weight),
                0.006 + 0.005 * (weight - 1.),
            );
            for (index, p) in points.iter().enumerate().take(points.len() - 1) {
                let half = if index == 0 { 0.05 } else { 0.042 } * grown.min(1.6);
                d.cuboid(
                    "metal",
                    [p[0] - half, 0., p[2] - half * 1.25],
                    [p[0] + half, y + radius + 0.012, p[2] + half * 1.25],
                    shade(color, 1.15),
                    "b",
                )?;
                if !lidded {
                    continue;
                }
                d.cuboid(
                    "metal",
                    [p[0] - half * 0.8, y + radius + 0.012, p[2] - half],
                    [p[0] + half * 0.8, y + radius + 0.012 + lid, p[2] + half],
                    shade(color, 0.9),
                    "b",
                )?;
            }
        }
        if end_box >= 0.05 {
            let p = points[points.len() - 1];
            let (half, body) = (end_box / 2., srgb("#b9b6a8"));
            d.cuboid(
                "metal",
                [p[0] - half, 0., p[2]],
                [p[0] + half, 0.11, p[2] + end_box * 1.3],
                body,
                "b",
            )?;
            if !lidded {
                return Ok(());
            }
            d.cuboid(
                "metal",
                [p[0] - half - 0.008, 0.11, p[2] - 0.008],
                [p[0] + half + 0.008, 0.122, p[2] + end_box * 1.3 + 0.008],
                shade(body, 0.9),
                "b",
            )?;
        }
        Ok(())
    })
}

/// `kowloon/balcony-door`: a steel-framed balcony door in its opening: a solid lower panel,
/// a screened glazed upper light under a transom light, lever handle, hinges and a concrete
/// threshold. Anchor: bottom-centre of the opening on the wall plane; the leaf stands in the
/// recess behind it. Parameters: `width` (m, 0.6–2, 0.97), `height` (m, 1.8–3.2, 2.69),
/// `frame` (#3f554b), `trim` (#ddd2bc).
pub(super) fn balcony_door(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let width = a.bounded("width", 0.97, 0.6..=2.)?;
    let height = a.bounded("height", 2.69, 1.8..=3.2)?;
    let green = a.color("frame", "#3f554b")?;
    let trim = a.color("trim", "#ddd2bc")?;
    a.finish()?;
    let (left, right, bottom, top) = (-width / 2., width / 2., 0., height);
    draw(cancelled, |mesh| {
        let d = &mut fixture(mesh, "balcony-door")?;
        d.panel("pane", [left, right, bottom, top], -0.237, srgb("#252c29"))?;
        for x in [left, right - 0.065] {
            d.frame_box([x, -0.15, bottom], [x + 0.065, -0.055, top], green)?;
        }
        for z in [bottom, bottom + 0.69, top - 0.36, top - 0.065] {
            d.frame_box(
                [left + 0.065, -0.15, z],
                [right - 0.065, -0.055, z + 0.065],
                green,
            )?;
        }
        d.cuboid(
            "paint",
            [left + 0.065, -0.14, bottom + 0.065],
            [right - 0.065, -0.09, bottom + 0.69],
            green,
            "",
        )?;
        let [x0, x1, z0, z1] = [left + 0.07, right - 0.07, bottom + 0.76, top - 0.37];
        let paint = srgb("#70756a");
        for column in 0..=((x1 - x0) / 0.095) as usize {
            let x = x0 + column as f64 * 0.095;
            d.tube(
                "metal",
                &[[x, -0.105, z0], [x, -0.105, z1]],
                0.0025,
                paint,
                4,
            )?;
        }
        for row in 0..=((z1 - z0) / 0.1) as usize {
            let z = z0 + row as f64 * 0.1;
            d.tube(
                "metal",
                &[[x0, -0.105, z], [x1, -0.105, z]],
                0.0025,
                paint,
                4,
            )?;
        }
        let x = right - 0.14;
        d.tube(
            "metal",
            &[
                [x, -0.04, bottom + 1.05],
                [x, -0.015, bottom + 1.05],
                [x, -0.015, bottom + 1.24],
            ],
            0.012,
            srgb("#dfcfaa"),
            8,
        )?;
        for z in [bottom + 0.35, top - 0.45] {
            d.cuboid(
                "metal",
                [left + 0.025, -0.06, z],
                [left + 0.085, -0.035, z + 0.12],
                green,
                "",
            )?;
        }
        d.cuboid(
            "concrete",
            [left - 0.03, -0.24, bottom - 0.03],
            [right + 0.03, 0.13, bottom + 0.025],
            trim,
            "",
        )
    })
}

/// `kowloon/fan-divider`: a quarter fan of flat steel bars between two balconies, standing
/// square to the wall: bars radiate from a hinge at the wall's foot to a solid curved rim.
/// Anchor: the hinge, on the wall plane; the fan reaches `reach` out and `height` up.
/// Parameters: `reach` (m, 0.3–3, 1), `height` (m, 0.3–3, 1.6), `bars` (3–40, 9: few bold
/// bars, 2 cm thick under a 4 cm rim, read as drawn lines from the street), `color` (#3f554b).
pub(super) fn fan_divider(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let reach = a.bounded("reach", 1., 0.3..=3.)?;
    let height = a.bounded("height", 1.6, 0.3..=3.)?;
    let bars = a.integer("bars", 9, 3..=40)?;
    let color = a.color("color", "#3f554b")?;
    a.finish()?;
    draw(cancelled, |mesh| {
        let d = &mut fixture(mesh, "fan-divider")?;
        let at = |angle: f64, r: f64| {
            [
                0.,
                0.03 + r * reach * angle.cos(),
                0.03 + r * height * angle.sin(),
            ]
        };
        let quarter = std::f64::consts::FRAC_PI_2;
        for i in 0..bars {
            let angle = quarter * i as f64 / (bars - 1) as f64;
            d.tube("metal", &[at(angle, 0.05), at(angle, 1.)], 0.01, color, 6)?;
        }
        let rim: Vec<V3> = (0..=20).map(|i| at(quarter * i as f64 / 20., 1.)).collect();
        d.tube("metal", &rim, 0.02, color, 8)?;
        let inner: Vec<V3> = (0..=10)
            .map(|i| at(quarter * i as f64 / 10., 0.55))
            .collect();
        d.tube("metal", &inner, 0.012, color, 6)?;
        d.cuboid(
            "metal",
            [-0.03, 0., 0.],
            [0.03, 0.09, 0.09],
            shade(color, 0.8),
            "b",
        )
    })
}

/// `kowloon/rail`: a tubular steel guard rail on posts with base plates. Anchor: the foot of
/// its first post; it runs along +X. Parameters: `length` (m, 0.3–100, 4), `height` (m,
/// 0.2–2, 0.55), `rails` (1–4, 2), `spacing` (m between posts at most, 0.4–4, 1.6), `color`
/// (#3f554b). Its posts are 4 cm and its rails 3.6 cm thick: a drawn line against the sky.
pub(super) fn rail(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let length = a.bounded("length", 4., 0.3..=100.)?;
    let height = a.bounded("height", 0.55, 0.2..=2.)?;
    let rails = a.integer("rails", 2, 1..=4)?;
    let spacing = a.bounded("spacing", 1.6, 0.4..=4.)?;
    let color = a.color("color", "#3f554b")?;
    a.finish()?;
    draw(cancelled, |mesh| {
        let d = &mut on(mesh, room_pen("rail", [0.; 3])?)?;
        let posts = (length / spacing).ceil().max(1.) as usize;
        for i in 0..=posts {
            let x = length * i as f64 / posts as f64;
            d.tube("metal", &[[x, 0., 0.], [x, 0., height]], 0.02, color, 8)?;
            // A post's foot plate is 8 mm thick.
            if d.mesh.graphics_detail().reduced() {
                continue;
            }
            d.cuboid(
                "metal",
                [x - 0.045, -0.045, 0.],
                [x + 0.045, 0.045, 0.008],
                shade(color, 0.8),
                "d",
            )?;
        }
        for k in 0..rails {
            let z = height * (1. - k as f64 / rails as f64);
            d.tube("metal", &[[0., 0., z], [length, 0., z]], 0.018, color, 8)?;
        }
        Ok(())
    })
}

/// `kowloon/ladder`: a steel cat ladder fixed to a wall, its stiles turning over the top onto
/// the roof behind. Anchor: the wall plane below the ladder's centre, at its foot; it stands
/// 0.16 m in front of the wall. Parameters: `height` (m, 0.6–20, 2.2), `width` (m, 0.25–1,
/// 0.42), `color` (#3f554b) and `grab` (m, 0–1.5, 0): grab rails, the stiles carried this far
/// above the top and bent over in a hoop down onto the roof behind (0: they turn straight over).
/// Its stiles and grab rails are 4 cm thick, its rungs 2.4 cm and 0.34 m apart, and its wall
/// stays 2.4 cm: bolder than a real ladder's, so they read as drawn lines.
pub(super) fn ladder(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let height = a.bounded("height", 2.2, 0.6..=20.)?;
    let width = a.bounded("width", 0.42, 0.25..=1.)?;
    let color = a.color("color", "#3f554b")?;
    let grab = a.bounded("grab", 0., 0. ..=1.5)?;
    if grab > 0. && grab < 0.3 {
        return Err(format!("{name}: grab must be 0 or 0.3..1.5."));
    }
    a.finish()?;
    draw(cancelled, |mesh| {
        let d = &mut fixture(mesh, "ladder")?;
        // A ladder is all lines: level 2 draws none of it; level 1 keeps the stiles straight
        // over the top and every second rung, without the wall stays.
        let detail = d.mesh.graphics_detail();
        if detail == GraphicsDetail::VeryLow {
            return Ok(());
        }
        let y = 0.16;
        for x in [-width / 2., width / 2.] {
            if grab > 0. && detail.reduced() {
                let crown = height + grab;
                d.tube(
                    "metal",
                    &[
                        [x, y, 0.05],
                        [x, y, crown],
                        [x, y - 0.28, crown],
                        [x, y - 0.28, height + 0.02],
                    ],
                    0.02,
                    color,
                    10,
                )?;
            } else if grab > 0. {
                // Up past the top, over a hoop of 0.14 m radius and down to the roof 0.12 m
                // behind the wall, with a stay to the wall's head.
                let (radius, crown) = (0.14, height + grab - 0.14);
                let mut path = vec![[x, y, 0.05]];
                path.extend((0..=8).map(|i| {
                    let angle = std::f64::consts::PI * i as f64 / 8.;
                    [
                        x,
                        y - radius + radius * superspec_geometry::math::cos(angle),
                        crown + radius * superspec_geometry::math::sin(angle),
                    ]
                }));
                path.push([x, y - 2. * radius, height + 0.02]);
                d.tube("metal", &path, 0.02, color, 10)?;
                d.tube(
                    "metal",
                    &[[x, y, height - 0.08], [x, 0., height - 0.08]],
                    0.012,
                    color,
                    6,
                )?;
            } else {
                d.tube(
                    "metal",
                    &[
                        [x, y, 0.05],
                        [x, y, height - 0.1],
                        [x, -0.12, height + 0.02],
                    ],
                    0.02,
                    color,
                    10,
                )?;
            }
            for z in [0.5, height - 0.5] {
                if !detail.reduced() {
                    d.tube("metal", &[[x, y, z], [x, 0., z]], 0.012, color, 6)?;
                }
            }
        }
        let rungs = ((height - 0.4) / 0.34) as usize;
        for i in (0..=rungs).step_by(detail.pick(1, 2, 2)) {
            let z = 0.28 + i as f64 * 0.34;
            if z < height - 0.08 {
                d.tube(
                    "metal",
                    &[[-width / 2., y, z], [width / 2., y, z]],
                    0.012,
                    color,
                    8,
                )?;
            }
        }
        Ok(())
    })
}

/// Triangular concrete brackets under a cantilevered slab whose top is z = 0: one every
/// `spacing` at most across `width`, `depth` long and 0.29 m deep at the wall.
pub(super) fn brackets(
    d: &mut Fixture<'_, '_>,
    width: f64,
    depth: f64,
    thickness: f64,
    spacing: f64,
    color: V3,
) -> Result<(), String> {
    let count = (width / spacing).ceil().max(1.) as usize + 1;
    let inset = 0.45_f64.min(width / 4.);
    for i in 0..count {
        let x = -width / 2. + inset + (width - 2. * inset) * i as f64 / (count - 1).max(1) as f64;
        let reach = (depth - 0.11).max(0.2);
        let a = [
            [x - 0.11, 0.02, -thickness - 0.29],
            [x - 0.11, reach, -thickness],
            [x - 0.11, 0.02, -thickness],
        ];
        let b = a.map(|[x, y, z]| [x + 0.22, y, z]);
        d.face("concrete", &a, [-1., 0., 0.], color)?;
        d.face("concrete", &b, [1., 0., 0.], color)?;
        d.face(
            "concrete",
            &[a[0], a[1], b[1], b[0]],
            [0., 0.29, -1.],
            color,
        )?;
    }
    Ok(())
}

/// Steel poles from an awning's front edge down to the ground: `count` of them across
/// `[x0, x1]`, at `depth` from the wall, from `top` down to `ground`.
pub(super) fn poles(
    d: &mut Fixture<'_, '_>,
    [x0, x1]: [f64; 2],
    depth: f64,
    top: f64,
    ground: f64,
    count: usize,
) -> Result<(), String> {
    let steel = srgb("#6d6f66");
    for i in 0..count {
        let x = if count == 1 {
            (x0 + x1) / 2.
        } else {
            x0 + 0.06 + (x1 - x0 - 0.12) * i as f64 / (count - 1) as f64
        };
        d.tube(
            "metal",
            &[[x, depth - 0.04, top], [x, depth - 0.04, ground]],
            0.022,
            steel,
            8,
        )?;
        d.cuboid(
            "metal",
            [x - 0.07, depth - 0.11, ground],
            [x + 0.07, depth + 0.03, ground + 0.02],
            shade(steel, 0.8),
            "d",
        )?;
    }
    Ok(())
}

/// Keep all six faces in one material receiver. The concrete program measures the
/// member's top, foot, and convex creases across the boundaries between faces.
pub(super) fn concrete_member(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let width = a.bounded("width", 0.5, 0.05..=40.)?;
    let depth = a.bounded("depth", 0.5, 0.05..=40.)?;
    let height = a.bounded("height", 3., 0.05..=30.)?;
    a.finish()?;
    draw(cancelled, |mesh| {
        on(mesh, room_pen("concrete-member", [0.; 3])?)?.cuboid(
            "concrete",
            [0.; 3],
            [width, depth, height],
            [1.; 3],
            "",
        )
    })
}

/// A carriageway segment with its near corner at the wearing surface.
pub(super) fn road(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let length = a.bounded("length", 32., 0.1..=200.)?;
    let width = a.bounded("width", 7.3, 0.1..=50.)?;
    a.finish()?;
    draw(cancelled, |mesh| {
        on(mesh, room_pen("road", [0.; 3])?)?.cuboid(
            "asphalt",
            [0., -width, -0.1],
            [length, 0., 0.],
            srgb("#545453"),
            "",
        )
    })
}

/// Static street-tree item. Its established near appearance deliberately uses
/// TreeSpec tier 1; the item owner may select tier 2 as its authored far alternative.
pub(super) fn street_tree(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    use crate::{itemspec::definition::ItemMesh, treespec::tree};
    let mut arguments = Arguments::new(name, values);
    let level = arguments.integer("level", 1, 0..=2)?;
    arguments.finish()?;
    use super::super::planting::{STREET_ITEM, shipped_plant};
    let def = shipped_plant(STREET_ITEM)?;
    let appearance = def
        .appearance
        .as_ref()
        .ok_or("Street item needs an authored appearance.")?;
    let hull = appearance
        .hull
        .as_ref()
        .ok_or("Street item needs an authored crown.")?;
    let tree = tree::generate(&def, cancelled).map_err(|e| e.to_string())?;
    let lod = &tree.lods[level];
    let crown = lod
        .hull_mesh
        .ok_or("Street tree requires a backing canopy.")?;
    let mut meshes = vec![];
    for i in [Some(lod.trunk), lod.branches, Some(crown)]
        .into_iter()
        .flatten()
    {
        let m = &tree.meshes[i];
        let tint = srgb(if i == crown {
            &hull.color
        } else {
            &appearance.bark.color
        });
        meshes.push(ItemMesh {
            vertex_attributes: Default::default(),
            id: m.id.clone(),
            positions: m.positions.clone(),
            normals: m.normals.clone(),
            uvs: m.uvs.clone(),
            indices: m.indices.clone(),
            colors: vec![[tint[0], tint[1], tint[2], 1.]; m.positions.len()],
            material_slot: m.material_slot.clone(),
            additional_uvs: Default::default(),
            tangents: vec![],
            roles: vec![],
        });
    }
    Ok(NativeOutput {
        meshes,
        attachments: vec![],
    })
}
